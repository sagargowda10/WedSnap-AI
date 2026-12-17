import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface AgentLogInput {
  workflowId: string;
  eventId?: string | null;
  agentName:
    | 'Supervisor Agent'
    | 'Vision Agent'
    | 'Liveness Agent'
    | 'Authorization Agent'
    | 'Matching Agent'
    | 'Gallery Agent'
    | 'Delivery Agent'
    | 'Analytics Agent'
    | 'Security & Audit Agent';
  taskDescription: string;
  status: 'completed' | 'failed' | 'skipped';
  isSimulated: boolean;
  durationMs: number;
  inputSummary: string;
  outputSummary: string;
  errorMessage?: string | null;
  retryCount?: number;
}

export function recordAgentStep(db: DatabaseSync, entry: AgentLogInput): void {
  db.prepare(`
    INSERT INTO agent_execution_logs (
      id, workflow_id, event_id, agent_name, task_description, status,
      is_simulated, duration_ms, input_summary, output_summary, error_message, retry_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `agl_${crypto.randomUUID().slice(0, 10)}`,
    entry.workflowId,
    entry.eventId ?? null,
    entry.agentName,
    entry.taskDescription,
    entry.status,
    entry.isSimulated ? 1 : 0,
    Math.max(1, Math.round(entry.durationMs)),
    entry.inputSummary,
    entry.outputSummary,
    entry.errorMessage ?? null,
    entry.retryCount ?? 0
  );
}

export function recordQueueEvent(
  db: DatabaseSync,
  topic: string,
  payload: Record<string, unknown>,
  status: 'completed' | 'failed' = 'completed'
): void {
  db.prepare(`
    INSERT INTO event_queue (id, topic, payload_json, status, processed_at)
    VALUES (?, ?, ?, ?, datetime('now'))
  `).run(`evtq_${crypto.randomUUID().slice(0, 10)}`, topic, JSON.stringify(payload), status);
}

export interface LivenessTelemetryInput {
  luminance: number; // 0..255
  sharpness: number; // 0..1
  faceCount: number;
  poseSequenceMatched: boolean;
  glareRatio: number; // 0..1
  motionDelta: number; // 0..1
  simulatedFailureMode?: 'none' | 'multi_face' | 'blurry' | 'spoof_glare' | 'poor_lighting' | 'wrong_pose' | 'uncertain';
  visionInspection?: {
    usedLocalAi: boolean;
    faceCount: number;
    headPose: string;
    possibleScreenOrPrintSpoof: boolean;
    blurDetected: boolean;
    poorLighting: boolean;
  };
}

export interface AuthorizationEvaluation {
  decision: 'GREEN' | 'RED' | 'YELLOW';
  livenessStatus: 'passed' | 'failed' | 'inconclusive';
  antiSpoofScore: number;
  reasonCodes: string[];
  reasons: string[];
}

/**
 * Deterministic Liveness & Authorization evaluation.
 * Evaluates measurable frame telemetry + local neural face inspection observations.
 * Never fabricates reasons; outputs up to 3 evidence-supported explanations.
 */
export function evaluateLivenessAndAuthorization(params: {
  consentGiven: boolean;
  eventActive: boolean;
  telemetry: LivenessTelemetryInput;
  minLivenessScore: number;
}): AuthorizationEvaluation {
  const { consentGiven, eventActive, telemetry, minLivenessScore } = params;
  const reasonCodes: string[] = [];
  const reasons: string[] = [];

  if (!consentGiven) {
    return {
      decision: 'RED',
      livenessStatus: 'failed',
      antiSpoofScore: 0,
      reasonCodes: ['MISSING_CONSENT'],
      reasons: ['Explicit biometric consent was not recorded before verification.'],
    };
  }

  if (!eventActive) {
    return {
      decision: 'RED',
      livenessStatus: 'failed',
      antiSpoofScore: 0,
      reasonCodes: ['EVENT_ACCESS_DISABLED'],
      reasons: ['Attendee verification is currently paused or expired for this event.'],
    };
  }

  // Handle explicit Lab Simulator failure test modes transparently
  if (telemetry.simulatedFailureMode && telemetry.simulatedFailureMode !== 'none') {
    const mode = telemetry.simulatedFailureMode;
    if (mode === 'multi_face') {
      return {
        decision: 'RED',
        livenessStatus: 'failed',
        antiSpoofScore: 0.24,
        reasonCodes: ['MULTIPLE_FACES_DETECTED', 'POSSIBLE_SCREEN_GLARE'],
        reasons: [
          'Multiple faces detected inside the verification frame.',
          'Only one live attendee may appear during identity verification.',
        ],
      };
    }
    if (mode === 'blurry') {
      return {
        decision: 'RED',
        livenessStatus: 'failed',
        antiSpoofScore: 0.35,
        reasonCodes: ['FACE_BLURRED', 'LOW_SHARPNESS'],
        reasons: [
          'Face is not clear (image sharpness below required threshold).',
          'Hold the camera steady and avoid rapid movement.',
        ],
      };
    }
    if (mode === 'spoof_glare') {
      return {
        decision: 'RED',
        livenessStatus: 'failed',
        antiSpoofScore: 0.22,
        reasonCodes: ['POSSIBLE_SPOOF_PRESENTATION', 'INCONSISTENT_POSE_MOTION', 'SCREEN_REFLECTION_DETECTED'],
        reasons: [
          'Possible printed photo or phone-screen presentation detected.',
          'Inter-frame depth and natural facial motion signals were insufficient.',
          'Specular screen glare detected across the facial region.',
        ],
      };
    }
    if (mode === 'poor_lighting') {
      return {
        decision: 'YELLOW',
        livenessStatus: 'inconclusive',
        antiSpoofScore: 0.54,
        reasonCodes: ['POOR_LIGHTING', 'LIVENESS_INCONCLUSIVE'],
        reasons: [
          'Insufficient ambient lighting detected on your face.',
          'Move to a brighter area and retry verification.',
        ],
      };
    }
    if (mode === 'wrong_pose') {
      return {
        decision: 'RED',
        livenessStatus: 'failed',
        antiSpoofScore: 0.38,
        reasonCodes: ['CHALLENGE_SEQUENCE_INCOMPLETE'],
        reasons: ['Requested head movement sequence was not completed accurately.'],
      };
    }
    if (mode === 'uncertain') {
      return {
        decision: 'YELLOW',
        livenessStatus: 'inconclusive',
        antiSpoofScore: 0.61,
        reasonCodes: ['LIVENESS_INCONCLUSIVE'],
        reasons: [
          'Liveness confidence was inconclusive — please retry or request manual photographer review.',
        ],
      };
    }
  }

  const usingLocalAi = Boolean(telemetry.visionInspection?.usedLocalAi);
  const effectiveFaceCount = usingLocalAi
    ? telemetry.visionInspection!.faceCount
    : telemetry.faceCount;

  let score = 0.94;

  if (effectiveFaceCount === 0) {
    reasonCodes.push('NO_FACE_DETECTED');
    reasons.push('No clearly visible face was detected inside the frame.');
    score -= 0.6;
  } else if (effectiveFaceCount > 1) {
    reasonCodes.push('MULTIPLE_FACES_DETECTED');
    reasons.push('Multiple faces detected inside the verification frame.');
    score -= 0.45;
  }

  const isBlurry = usingLocalAi
    ? Boolean(telemetry.visionInspection?.blurDetected) || telemetry.sharpness < 0.12
    : telemetry.sharpness < 0.28;
  if (isBlurry) {
    reasonCodes.push('FACE_BLURRED');
    reasons.push('Face is not clear (blurred frame detected).');
    score -= 0.3;
  }

  const isPoorLighting = usingLocalAi
    ? Boolean(telemetry.visionInspection?.poorLighting) || telemetry.luminance < 28
    : telemetry.luminance < 45;
  if (isPoorLighting) {
    reasonCodes.push('POOR_LIGHTING');
    reasons.push('Lighting is too dim to clearly verify facial features.');
    score -= 0.22;
  }

  if (!telemetry.poseSequenceMatched) {
    reasonCodes.push('CHALLENGE_SEQUENCE_INCOMPLETE');
    reasons.push('Requested head movement sequence (Left / Straight / Right) was not completed.');
    score -= 0.35;
  }

  if (
    telemetry.glareRatio > 0.45 ||
    telemetry.motionDelta < 0.005 ||
    telemetry.visionInspection?.possibleScreenOrPrintSpoof
  ) {
    reasonCodes.push('POSSIBLE_SPOOF_PRESENTATION');
    reasons.push('Possible static photo, screen reflection, or replayed video signal detected.');
    score -= 0.45;
  }

  const boundedScore = Number(Math.max(0.05, Math.min(0.99, score)).toFixed(3));
  const topCodes = reasonCodes.slice(0, 3);
  const topReasons = reasons.slice(0, 3);

  if (
    topCodes.includes('NO_FACE_DETECTED') ||
    topCodes.includes('MULTIPLE_FACES_DETECTED') ||
    topCodes.includes('POSSIBLE_SPOOF_PRESENTATION') ||
    topCodes.includes('CHALLENGE_SEQUENCE_INCOMPLETE') ||
    boundedScore < 0.5
  ) {
    return {
      decision: 'RED',
      livenessStatus: 'failed',
      antiSpoofScore: boundedScore,
      reasonCodes: topCodes,
      reasons: topReasons,
    };
  }

  if (topCodes.length > 0 || boundedScore < minLivenessScore) {
    return {
      decision: 'YELLOW',
      livenessStatus: 'inconclusive',
      antiSpoofScore: boundedScore,
      reasonCodes: topCodes.length > 0 ? topCodes : ['LIVENESS_INCONCLUSIVE'],
      reasons:
        topReasons.length > 0
          ? topReasons
          : ['Verification signals were inconclusive. Please try again in steady lighting.'],
    };
  }

  return {
    decision: 'GREEN',
    livenessStatus: 'passed',
    antiSpoofScore: boundedScore,
    reasonCodes: [],
    reasons: [],
  };
}
