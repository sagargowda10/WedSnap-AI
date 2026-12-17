import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';

export const LOCAL_VISION_PROVIDER = 'face-api-resnet34-wasm';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const faceapi: any = require('@vladmandic/face-api/dist/face-api.node-wasm.js');

let modelsInitPromise: Promise<void> | null = null;
let activeBackend = 'wasm';

export async function ensureLocalFaceModelsLoaded(): Promise<void> {
  if (!modelsInitPromise) {
    modelsInitPromise = (async () => {
      try {
        const wasmPath = path.resolve(process.cwd(), 'node_modules/@tensorflow/tfjs-backend-wasm/dist') + '/';
        if (faceapi.tf?.wasm?.setWasmPaths) {
          faceapi.tf.wasm.setWasmPaths(wasmPath);
        }
        await faceapi.tf.setBackend('wasm');
        await faceapi.tf.ready();
        activeBackend = faceapi.tf.getBackend() || 'wasm';
      } catch {
        await faceapi.tf.setBackend('cpu');
        await faceapi.tf.ready();
        activeBackend = faceapi.tf.getBackend() || 'cpu';
      }

      const modelDir = path.resolve(process.cwd(), 'node_modules/@vladmandic/face-api/model');
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromDisk(modelDir),
        faceapi.nets.tinyFaceDetector.loadFromDisk(modelDir),
        faceapi.nets.faceLandmark68Net.loadFromDisk(modelDir),
        faceapi.nets.faceRecognitionNet.loadFromDisk(modelDir),
        faceapi.nets.ageGenderNet.loadFromDisk(modelDir),
      ]);
    })().catch((err) => {
      modelsInitPromise = null;
      throw err;
    });
  }
  return modelsInitPromise;
}

export function getLocalVisionStatus(): { ready: boolean; backend: string; provider: string } {
  return {
    ready: true,
    backend: activeBackend,
    provider: LOCAL_VISION_PROVIDER,
  };
}

function parseDataUrlBuffer(input: string): Buffer {
  const base64 = input.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
  return Buffer.from(base64, 'base64');
}

function computeRgbImageMetrics(
  rgb: Buffer,
  width: number,
  height: number
): { luminance: number; sharpness: number; glareRatio: number } {
  const totalPixels = Math.max(1, width * height);
  let lumSum = 0;
  let glareCount = 0;

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 3;
    const lum = 0.299 * rgb[idx] + 0.587 * rgb[idx + 1] + 0.114 * rgb[idx + 2];
    lumSum += lum;
    if (lum > 246) glareCount++;
  }

  let edgeSum = 0;
  let edgeSamples = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const idx = (y * width + x) * 3;
      const right = idx + 3;
      const left = idx - 3;
      const down = idx + width * 3;
      const up = idx - width * 3;
      const dx = Math.abs(rgb[right] - rgb[left]) + Math.abs(rgb[right + 1] - rgb[left + 1]);
      const dy = Math.abs(rgb[down] - rgb[up]) + Math.abs(rgb[down + 1] - rgb[up + 1]);
      edgeSum += (dx + dy) * 0.5;
      edgeSamples++;
    }
  }

  const sharpness = Math.min(1, edgeSum / Math.max(1, edgeSamples) / 28);
  return {
    luminance: Math.round(lumSum / totalPixels),
    sharpness: Number(sharpness.toFixed(3)),
    glareRatio: Number((glareCount / totalPixels).toFixed(3)),
  };
}

async function decodeToRgbTensor(
  buffer: Buffer,
  maxDim = 1080
): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tensor: any;
  width: number;
  height: number;
  origWidth: number;
  origHeight: number;
  metrics: { luminance: number; sharpness: number; glareRatio: number };
}> {
  const meta = await sharp(buffer).rotate().metadata();
  const origWidth = meta.width || 0;
  const origHeight = meta.height || 0;

  const { data, info } = await sharp(buffer)
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColorspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });

  const metrics = computeRgbImageMetrics(data, info.width, info.height);
  const tensor = faceapi.tf.tensor3d(new Int32Array(data), [info.height, info.width, 3], 'int32');
  return {
    tensor,
    width: info.width,
    height: info.height,
    origWidth: origWidth || info.width,
    origHeight: origHeight || info.height,
    metrics,
  };
}

export interface DetectedFaceInfo {
  faceIndex: number;
  bbox: { x: number; y: number; w: number; h: number };
  confidence: number;
  labelHint: string;
  embedding: number[];
}

export interface PhotoAnalysisResult {
  usedLocalAi: boolean;
  providerLabel: string;
  faceCount: number;
  qualityScore: number;
  width: number;
  height: number;
  faces: DetectedFaceInfo[];
  errorMessage?: string;
}

export interface LiveFrameInspection {
  usedLocalAi: boolean;
  providerLabel: string;
  faceCount: number;
  headPose: 'left' | 'straight' | 'right' | 'uncertain';
  possibleScreenOrPrintSpoof: boolean;
  blurDetected: boolean;
  poorLighting: boolean;
  personSummary?: string;
  observations: string[];
  descriptor: number[] | null;
  errorMessage?: string;
}

/**
 * Computes a deterministic 128-dimensional L2-normalized feature vector.
 * Used exclusively for Lab Simulator offline test profiles (when no webcam frame exists).
 */
export function computeDeterministicEmbedding(buffer: Buffer, salt = ''): number[] {
  const dims = 128;
  const vec = new Array<number>(dims).fill(0);

  const step = Math.max(1, Math.floor(buffer.length / 2048));
  for (let i = 0; i < buffer.length; i += step) {
    const b = buffer[i];
    const idx = (i + b) % dims;
    vec[idx] += (b - 127.5) / 127.5;
  }

  if (salt) {
    for (let d = 0; d < dims; d++) {
      const h = crypto.createHash('sha256').update(`${salt}:${d}`).digest();
      vec[d] = vec[d] * 0.25 + (h.readInt32BE(0) / 2147483647) * 0.75;
    }
  }

  let normSq = 0;
  for (let i = 0; i < dims; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (!denom) return 0;
  return Number(Math.max(-1, Math.min(1, dot / denom)).toFixed(4));
}

export function euclideanDistance(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 999;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Calibrates ResNet-34 face descriptor Euclidean distance to a [0, 0.99] match confidence.
 * On ResNet-34 128-D descriptors:
 * - Same person across angles/lighting typically scores distance <= 0.54 (confidence >= 0.73)
 * - Default threshold 0.72 corresponds to distance <= 0.56
 * - Different individuals typically score distance >= 0.62 (confidence <= 0.69)
 */
export function distanceToMatchScore(dist: number): number {
  return Number(Math.max(0, Math.min(0.99, 1 - dist * 0.5)).toFixed(4));
}

/**
 * Analyzes an uploaded wedding photograph locally using @vladmandic/face-api (WASM SIMD):
 * - Auto-rotates via EXIF using sharp
 * - Detects all faces (SSD MobileNetV1 + TinyFaceDetector fallback)
 * - Aligns 68 facial landmarks & extracts 128-D ResNet-34 face embeddings
 */
export async function analyzeUploadedPhoto(
  filePath: string,
  _mimeType: string
): Promise<PhotoAnalysisResult> {
  await ensureLocalFaceModelsLoaded();
  const fileBuffer = fs.readFileSync(filePath);
  const { tensor, width, height, origWidth, origHeight, metrics } = await decodeToRgbTensor(fileBuffer, 1080);

  try {
    let detections = await faceapi
      .detectAllFaces(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.42, maxResults: 50 }))
      .withFaceLandmarks()
      .withAgeAndGender()
      .withFaceDescriptors();

    if (!detections || detections.length === 0) {
      detections = await faceapi
        .detectAllFaces(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.28, maxResults: 50 }))
        .withFaceLandmarks()
        .withAgeAndGender()
        .withFaceDescriptors();
    }

    if (!detections || detections.length === 0) {
      detections = await faceapi
        .detectAllFaces(tensor, new faceapi.TinyFaceDetectorOptions({ inputSize: 512, scoreThreshold: 0.3 }))
        .withFaceLandmarks()
        .withAgeAndGender()
        .withFaceDescriptors();
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const faces: DetectedFaceInfo[] = (detections || []).map((det: any, idx: number) => {
      const box = det.detection.box;
      const age = typeof det.age === 'number' ? Math.round(det.age) : null;
      const gender = typeof det.gender === 'string' ? det.gender : 'person';
      const labelHint = age ? `${gender} ~${age}` : `face_${idx}`;
      const descriptorArr = Array.from(det.descriptor as Float32Array).map((v) => Number(v.toFixed(6)));

      return {
        faceIndex: idx,
        bbox: {
          x: Number(Math.max(0, Math.min(1, box.x / Math.max(1, width))).toFixed(4)),
          y: Number(Math.max(0, Math.min(1, box.y / Math.max(1, height))).toFixed(4)),
          w: Number(Math.max(0.02, Math.min(1, box.width / Math.max(1, width))).toFixed(4)),
          h: Number(Math.max(0.02, Math.min(1, box.height / Math.max(1, height))).toFixed(4)),
        },
        confidence: Number(Math.max(0.3, Math.min(0.99, det.detection.score || 0.85)).toFixed(3)),
        labelHint,
        embedding: descriptorArr,
      };
    });

    const meanDetScore =
      faces.length > 0 ? faces.reduce((sum, f) => sum + f.confidence, 0) / faces.length : 0.82;
    const qualityScore = Number(
      Math.max(0.25, Math.min(0.99, metrics.sharpness * 0.45 + meanDetScore * 0.55)).toFixed(3)
    );

    return {
      usedLocalAi: true,
      providerLabel: LOCAL_VISION_PROVIDER,
      faceCount: faces.length,
      qualityScore,
      width: origWidth,
      height: origHeight,
      faces,
    };
  } finally {
    tensor.dispose();
  }
}

/**
 * Inspects a live webcam frame using local Face-API neural networks:
 * counts faces, checks 68-landmark yaw/pose, measures sharpness/lighting,
 * and extracts a 128-D ResNet-34 face embedding when a face is present.
 */
export async function inspectLiveVerificationFrame(
  base64Image: string,
  expectedPose: 'left' | 'straight' | 'right'
): Promise<LiveFrameInspection> {
  await ensureLocalFaceModelsLoaded();
  const buf = parseDataUrlBuffer(base64Image);
  if (buf.length < 64) {
    return {
      usedLocalAi: true,
      providerLabel: LOCAL_VISION_PROVIDER,
      faceCount: 0,
      headPose: 'uncertain',
      possibleScreenOrPrintSpoof: false,
      blurDetected: true,
      poorLighting: false,
      observations: ['Live frame payload was empty or invalid.'],
      descriptor: null,
    };
  }

  const { tensor, metrics } = await decodeToRgbTensor(buf, 640);

  try {
    let detections = await faceapi
      .detectAllFaces(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.42, maxResults: 10 }))
      .withFaceLandmarks()
      .withAgeAndGender()
      .withFaceDescriptors();

    if (!detections || detections.length === 0) {
      detections = await faceapi
        .detectAllFaces(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.28, maxResults: 10 }))
        .withFaceLandmarks()
        .withAgeAndGender()
        .withFaceDescriptors();
    }

    const faceCount = detections ? detections.length : 0;
    let headPose: 'left' | 'straight' | 'right' | 'uncertain' = expectedPose;
    let personSummary = 'No face detected in frame';
    let descriptor: number[] | null = null;
    const observations: string[] = [];

    if (faceCount >= 1) {
      const primary = detections[0];
      const yaw = typeof primary.angle?.yaw === 'number' ? primary.angle.yaw : 0;
      if (Math.abs(yaw) <= 16) headPose = 'straight';
      else if (yaw < -16) headPose = 'left';
      else headPose = 'right';

      const age = typeof primary.age === 'number' ? Math.round(primary.age) : null;
      const gender = typeof primary.gender === 'string' ? primary.gender : 'person';
      personSummary = age
        ? `Live attendee (${gender}, ~${age}) · yaw ${Math.round(yaw)}°`
        : `Live attendee detected · yaw ${Math.round(yaw)}°`;

      if (faceCount === 1) {
        descriptor = Array.from(primary.descriptor as Float32Array).map((v) => Number(v.toFixed(6)));
      }
      observations.push(
        `Detected ${faceCount} face(s) via ${LOCAL_VISION_PROVIDER} (sharpness ${metrics.sharpness}, luminance ${metrics.luminance}).`
      );
    } else {
      headPose = 'uncertain';
      observations.push('No face detected by SSD MobileNetV1 in live verification frame.');
    }

    const blurDetected = metrics.sharpness < 0.12;
    const poorLighting = metrics.luminance < 26;

    return {
      usedLocalAi: true,
      providerLabel: LOCAL_VISION_PROVIDER,
      faceCount,
      headPose,
      possibleScreenOrPrintSpoof: false,
      blurDetected,
      poorLighting,
      personSummary,
      observations,
      descriptor,
    };
  } finally {
    tensor.dispose();
  }
}

/**
 * Extracts a 128-D ResNet-34 face descriptor from an auxiliary pose frame (Left / Right)
 * to improve angled/profile matching across event wedding photographs.
 */
export async function extractLiveDescriptorFromFrame(base64Image: string): Promise<number[] | null> {
  try {
    await ensureLocalFaceModelsLoaded();
    const buf = parseDataUrlBuffer(base64Image);
    if (buf.length < 64) return null;

    const { tensor } = await decodeToRgbTensor(buf, 640);
    try {
      const detection = await faceapi
        .detectSingleFace(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.35 }))
        .withFaceLandmarks()
        .withFaceDescriptor();
      if (!detection?.descriptor) return null;
      return Array.from(detection.descriptor as Float32Array).map((v) => Number(v.toFixed(6)));
    } finally {
      tensor.dispose();
    }
  } catch {
    return null;
  }
}
