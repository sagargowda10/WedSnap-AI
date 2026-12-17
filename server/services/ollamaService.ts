import fs from 'node:fs';
import sharp from 'sharp';

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  enabled: boolean;
}

export interface OllamaHealthResult {
  reachable: boolean;
  baseUrl: string;
  selectedModel: string;
  modelInstalled: boolean;
  availableModels: string[];
  error?: string;
}

export interface OllamaCandidatePhoto {
  id: string;
  filename: string;
  filePath: string;
  baselineScore: number;
}

export interface OllamaPairMatchResult {
  photoId: string;
  matched: boolean;
  confidence: number;
  reason: string;
}

export interface OllamaLiveInspectionResult {
  faceCount: number;
  possibleScreenOrPrintSpoof: boolean;
  personSummary: string;
}

export function normalizeOllamaUrl(raw?: string): string {
  const candidate = (raw || process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim();
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'http://127.0.0.1:11434';
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return 'http://127.0.0.1:11434';
  }
}

export function getDefaultOllamaModel(override?: string): string {
  return (override || process.env.OLLAMA_VISION_MODEL || 'llama3.2-vision').trim();
}

function parseJsonSafely<T>(text: string, fallback: T): T {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function toCompactBase64Jpeg(input: Buffer | string, maxDim = 768): Promise<string> {
  const buf =
    typeof input === 'string'
      ? Buffer.from(input.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, ''), 'base64')
      : input;
  const resized = await sharp(buf)
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer();
  return resized.toString('base64');
}

export async function checkOllamaHealth(
  baseUrlOverride?: string,
  modelOverride?: string
): Promise<OllamaHealthResult> {
  const baseUrl = normalizeOllamaUrl(baseUrlOverride);
  const selectedModel = getDefaultOllamaModel(modelOverride);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      return {
        reachable: false,
        baseUrl,
        selectedModel,
        modelInstalled: false,
        availableModels: [],
        error: `Ollama returned HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const availableModels = (data.models || [])
      .map((m) => m.name || m.model || '')
      .filter(Boolean);
    const normSelected = selectedModel.toLowerCase();
    const modelInstalled = availableModels.some((m) => {
      const lm = m.toLowerCase();
      return lm === normSelected || lm.startsWith(`${normSelected}:`) || normSelected.startsWith(`${lm}:`);
    });

    return {
      reachable: true,
      baseUrl,
      selectedModel,
      modelInstalled,
      availableModels,
    };
  } catch (err) {
    return {
      reachable: false,
      baseUrl,
      selectedModel,
      modelInstalled: false,
      availableModels: [],
      error: err instanceof Error ? err.message : 'Unable to connect to Ollama server',
    };
  }
}

export async function inspectLiveFrameWithOllama(params: {
  base64Frame: string;
  baseUrl?: string;
  model?: string;
}): Promise<OllamaLiveInspectionResult | null> {
  const baseUrl = normalizeOllamaUrl(params.baseUrl);
  const model = getDefaultOllamaModel(params.model);
  const imgB64 = await toCompactBase64Jpeg(params.base64Frame, 640);

  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      options: { temperature: 0.1 },
      messages: [
        {
          role: 'system',
          content:
            'You are a biometric wedding verification inspector. Inspect the webcam image and reply ONLY with JSON: {"faceCount": integer, "possibleScreenOrPrintSpoof": boolean, "personSummary": string}. Set possibleScreenOrPrintSpoof true ONLY if a phone/monitor bezel, moire screen grid, or printed photo edge is clearly visible.',
        },
        {
          role: 'user',
          content: 'Inspect this live attendee frame and return JSON.',
          images: [imgB64],
        },
      ],
    }),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as { message?: { content?: string } };
  const parsed = parseJsonSafely<Partial<OllamaLiveInspectionResult>>(data.message?.content || '', {});
  return {
    faceCount: typeof parsed.faceCount === 'number' ? parsed.faceCount : 1,
    possibleScreenOrPrintSpoof: Boolean(parsed.possibleScreenOrPrintSpoof),
    personSummary: typeof parsed.personSummary === 'string' ? parsed.personSummary : '',
  };
}

/**
 * Compares the verified live attendee portrait against candidate wedding photographs
 * using a free Ollama Vision model (e.g. llama3.2-vision, qwen2.5vl, llava).
 */
export async function verifyMatchesWithOllama(params: {
  liveFrameDataUrl: string;
  candidates: OllamaCandidatePhoto[];
  baseUrl?: string;
  model?: string;
  maxPhotos?: number;
}): Promise<{
  usedOllama: boolean;
  modelUsed: string;
  matches: OllamaPairMatchResult[];
  personSummary?: string;
}> {
  const baseUrl = normalizeOllamaUrl(params.baseUrl);
  const model = getDefaultOllamaModel(params.model);

  const health = await checkOllamaHealth(baseUrl, model);
  if (!health.reachable || !health.modelInstalled) {
    return {
      usedOllama: false,
      modelUsed: model,
      matches: [],
    };
  }

  const selfieB64 = await toCompactBase64Jpeg(params.liveFrameDataUrl, 640);
  const topCandidates = params.candidates.slice(0, params.maxPhotos ?? 8);
  const results: OllamaPairMatchResult[] = [];
  let personSummary = '';

  for (const cand of topCandidates) {
    if (!fs.existsSync(cand.filePath)) continue;
    try {
      const candBuf = fs.readFileSync(cand.filePath);
      const candB64 = await toCompactBase64Jpeg(candBuf, 768);

      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          options: { temperature: 0.1 },
          messages: [
            {
              role: 'system',
              content:
                'You are an accurate facial recognition assistant for wedding photography. Image 1 is the verified attendee selfie. Image 2 is a candidate wedding photograph (may contain multiple people). Determine if the exact person from Image 1 appears in Image 2 based on eyes, nose, eyebrows, mouth, jawline, and facial proportions. Reply ONLY with JSON: {"matched": boolean, "confidence": number (0.0 to 0.99), "attendeeDescription": string, "reason": string}.',
            },
            {
              role: 'user',
              content: `Compare Image 1 (attendee) with Image 2 (${cand.filename}) and return JSON.`,
              images: [selfieB64, candB64],
            },
          ],
        }),
      });

      if (!res.ok) continue;
      const data = (await res.json()) as { message?: { content?: string } };
      const parsed = parseJsonSafely<{
        matched?: boolean;
        confidence?: number;
        attendeeDescription?: string;
        reason?: string;
      }>(data.message?.content || '', {});

      if (parsed.attendeeDescription && !personSummary) {
        personSummary = parsed.attendeeDescription;
      }

      const conf = Math.max(0, Math.min(0.99, Number(parsed.confidence) || 0));
      results.push({
        photoId: cand.id,
        matched: Boolean(parsed.matched) && conf >= 0.65,
        confidence: Number(conf.toFixed(3)),
        reason: parsed.reason || `Verified by Ollama (${model})`,
      });
    } catch {
      // Skip failing individual candidate without aborting the session
    }
  }

  return {
    usedOllama: true,
    modelUsed: model,
    matches: results,
    personSummary: personSummary || undefined,
  };
}
