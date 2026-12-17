import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileArchive,
  HelpCircle,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';

interface EventInfo {
  id: string;
  event_name: string;
  couple_names: string;
  event_date: string;
  venue: string;
  description: string;
  cover_image: string;
  status: string;
  registration_enabled: number;
  retention_days: number;
  photo_count: number;
}

interface MatchedPhoto {
  id: string;
  filename: string;
  file_size: number;
  similarity_score: number;
  created_at: string;
}

type FlowStage =
  | 'welcome'
  | 'consent'
  | 'camera'
  | 'result'
  | 'email_otp'
  | 'gallery'
  | 'manual_review';

type PoseStep = 'left' | 'straight' | 'right';

function analyzeCanvasTelemetry(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  prevGray: Float32Array | null
): {
  luminance: number;
  sharpness: number;
  glareRatio: number;
  motionDelta: number;
  nextGray: Float32Array;
} {
  const img = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const gray = new Float32Array(n);
  let lumSum = 0;
  let glarePixels = 0;

  for (let i = 0; i < n; i++) {
    const r = img[i * 4];
    const g = img[i * 4 + 1];
    const b = img[i * 4 + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = l;
    lumSum += l;
    if (l > 246) glarePixels++;
  }

  // Compute gradient sharpness (proxy for Laplacian variance)
  let edgeSum = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const idx = y * w + x;
      const dx = Math.abs(gray[idx + 1] - gray[idx - 1]);
      const dy = Math.abs(gray[idx + w] - gray[idx - w]);
      edgeSum += dx + dy;
      count++;
    }
  }
  const sharpness = Math.min(1, (edgeSum / Math.max(1, count)) / 28);

  let motionDelta = 0.04;
  if (prevGray && prevGray.length === gray.length) {
    let diff = 0;
    for (let i = 0; i < n; i += 4) {
      diff += Math.abs(gray[i] - prevGray[i]);
    }
    motionDelta = Math.min(1, diff / (n / 4) / 255);
  }

  return {
    luminance: Math.round(lumSum / Math.max(1, n)),
    sharpness: Number(sharpness.toFixed(3)),
    glareRatio: Number((glarePixels / Math.max(1, n)).toFixed(3)),
    motionDelta: Number(motionDelta.toFixed(3)),
    nextGray: gray,
  };
}

export default function AttendeeFlowPage() {
  const { eventId = 'WED2026001' } = useParams();

  const [event, setEvent] = useState<EventInfo | null>(null);
  const [loadError, setLoadError] = useState('');
  const [stage, setStage] = useState<FlowStage>('welcome');

  // Session & Consent
  const [sessionId, setSessionId] = useState('');
  const [challengeSeq, setChallengeSeq] = useState<PoseStep[]>(['left', 'straight', 'right']);
  const [consentBiometric, setConsentBiometric] = useState(false);
  const [consentRetention, setConsentRetention] = useState(false);

  // Camera & Liveness
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevGrayRef = useRef<Float32Array | null>(null);
  const peakMotionRef = useRef<number>(0);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [currentPoseIdx, setCurrentPoseIdx] = useState(0);
  const [capturedFrames, setCapturedFrames] = useState<Partial<Record<PoseStep, string>>>({});
  const [liveTelemetry, setLiveTelemetry] = useState({
    luminance: 135,
    sharpness: 0.72,
    glareRatio: 0.04,
    motionDelta: 0.03,
  });

  // Lab simulator toggle (only used when explicitly selected by user or when no webcam is present)
  const [labOpen, setLabOpen] = useState(false);
  const [labIdentity, setLabIdentity] = useState('Rahul Sharma');
  const [labFailureMode, setLabFailureMode] = useState<
    'none' | 'multi_face' | 'blurry' | 'spoof_glare' | 'poor_lighting' | 'wrong_pose' | 'uncertain'
  >('none');

  // Authorization result
  const [verifying, setVerifying] = useState(false);
  const [authDecision, setAuthDecision] = useState<'GREEN' | 'RED' | 'YELLOW' | null>(null);
  const [authReasons, setAuthReasons] = useState<string[]>([]);
  const [antiSpoofScore, setAntiSpoofScore] = useState(0);
  const [matchedCount, setMatchedCount] = useState(0);
  const [recognitionProvider, setRecognitionProvider] = useState('');
  const [galleryToken, setGalleryToken] = useState('');
  const [refThumbPreview, setRefThumbPreview] = useState('');

  // Email OTP & Attendee Registration
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [devOtpPreview, setDevOtpPreview] = useState('');
  const [emailVerified, setEmailVerified] = useState(false);
  const [otpError, setOtpError] = useState('');

  // Gallery & Delivery
  const [photos, setPhotos] = useState<MatchedPhoto[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lightboxPhoto, setLightboxPhoto] = useState<MatchedPhoto | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [deliveryBanner, setDeliveryBanner] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
    previewBody?: string;
  } | null>(null);

  // Manual Review Fallback
  const [manualName, setManualName] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualDone, setManualDone] = useState(false);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    fetch(`/api/public/events/${encodeURIComponent(eventId)}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Event not found.');
        setEvent(d);
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : 'Unable to load wedding event.');
      });
    return () => stopCamera();
  }, [eventId, stopCamera]);

  // Real-time CV telemetry loop while camera is running
  useEffect(() => {
    if (!cameraActive) return;
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || video.readyState < 2) return;
      const w = 160;
      const h = 120;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, w, h);
      const metrics = analyzeCanvasTelemetry(ctx, w, h, prevGrayRef.current);
      prevGrayRef.current = metrics.nextGray;
      if (metrics.motionDelta > peakMotionRef.current) {
        peakMotionRef.current = metrics.motionDelta;
      }
      setLiveTelemetry({
        luminance: metrics.luminance,
        sharpness: metrics.sharpness,
        glareRatio: metrics.glareRatio,
        motionDelta: metrics.motionDelta,
      });
    }, 350);
    return () => window.clearInterval(timer);
  }, [cameraActive]);

  const startSessionAndGoConsent = async () => {
    if (!event) return;
    const res = await fetch('/api/verification/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: event.id }),
    });
    const data = await res.json();
    if (res.ok) {
      setSessionId(data.sessionId);
      setChallengeSeq(data.challengeSequence);
      setStage('consent');
    } else {
      setLoadError(data.error || 'Could not start verification session.');
    }
  };

  const submitConsentAndProceed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!consentBiometric || !consentRetention || !event) return;
    const res = await fetch('/api/verification/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        eventId: event.id,
        acceptedBiometric: consentBiometric,
        acceptedRetention: consentRetention,
      }),
    });
    if (res.ok) {
      setStage('camera');
    }
  };

  const enableCamera = async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch {
      setCameraError(
        'Camera permission was denied or no webcam was found. Please grant camera permission or use the Lab Test Simulator below.'
      );
      setLabOpen(true);
    }
  };

  const capturePoseFrame = () => {
    const step = challengeSeq[currentPoseIdx];
    if (!videoRef.current || !canvasRef.current) return;
    const w = 640;
    const h = 480;
    canvasRef.current.width = w;
    canvasRef.current.height = h;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoRef.current, 0, 0, w, h);
    const dataUrl = canvasRef.current.toDataURL('image/jpeg', 0.9);
    const updated = { ...capturedFrames, [step]: dataUrl };
    setCapturedFrames(updated);
    if (step === 'straight') {
      setRefThumbPreview(dataUrl);
    }

    if (currentPoseIdx + 1 < challengeSeq.length) {
      setCurrentPoseIdx(currentPoseIdx + 1);
    } else {
      void submitVerification(updated, false);
    }
  };

  const submitVerification = async (
    frames: Partial<Record<PoseStep, string>>,
    isSimulation: boolean
  ) => {
    if (!event) return;
    stopCamera();
    setVerifying(true);
    setStage('result');

    const frontFrame = frames.straight || frames.left || frames.right || '';
    const additionalPoseFrames = [frames.left, frames.right].filter(
      (f): f is string => Boolean(f && f !== frontFrame)
    );
    const measuredMotion = Math.max(liveTelemetry.motionDelta, peakMotionRef.current);
    try {
      const res = await fetch('/api/verification/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          eventId: event.id,
          frontFrameBase64: frontFrame,
          additionalPoseFrames,
          isSimulation,
          demoIdentityHint: isSimulation ? labIdentity : undefined,
          telemetry: {
            luminance: isSimulation ? 148 : liveTelemetry.luminance,
            sharpness: isSimulation ? 0.88 : liveTelemetry.sharpness,
            glareRatio: isSimulation ? 0.05 : liveTelemetry.glareRatio,
            motionDelta: isSimulation ? 0.05 : measuredMotion,
            faceCount: 1,
            poseSequenceMatched: isSimulation ? labFailureMode !== 'wrong_pose' : Object.keys(frames).length === 3,
            simulatedFailureMode: isSimulation ? labFailureMode : 'none',
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthDecision(data.decision || 'RED');
        setAuthReasons(
          Array.isArray(data.reasons) && data.reasons.length > 0
            ? data.reasons
            : [data.error || 'Verification failed. Please try again.']
        );
        return;
      }
      setAuthDecision(data.decision);
      setAuthReasons(data.reasons || []);
      setAntiSpoofScore(data.antiSpoofScore || 0);
      setMatchedCount(data.matchedCount || 0);
      setRecognitionProvider(data.recognitionProvider || '');
      if (data.decision === 'GREEN' && data.galleryToken) {
        setGalleryToken(data.galleryToken);
        if (isSimulation && !fullName) {
          setFullName(labIdentity);
        }
      }
    } catch {
      setAuthDecision('RED');
      setAuthReasons(['Unable to reach verification service. Please retry.']);
    } finally {
      setVerifying(false);
    }
  };

  const retryVerification = async () => {
    peakMotionRef.current = 0;
    setCapturedFrames({});
    setCurrentPoseIdx(0);
    setAuthDecision(null);
    setAuthReasons([]);
    setRecognitionProvider('');
    setStage('camera');
  };

  const loadGallery = useCallback(async (tokenToUse: string) => {
    const res = await fetch('/api/gallery/my-photos', {
      headers: { Authorization: `Bearer ${tokenToUse}` },
    });
    if (res.ok) {
      const data = await res.json();
      setPhotos(data.photos || []);
      if (data.attendee?.full_name) setFullName(data.attendee.full_name);
      if (data.attendee?.email) setEmail(data.attendee.email);
      setEmailVerified(Boolean(data.attendee?.email_verified));
    }
  }, []);

  const handleRegisterEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError('');
    const res = await fetch('/api/attendees/register-email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${galleryToken}`,
      },
      body: JSON.stringify({ fullName, email }),
    });
    const data = await res.json();
    if (!res.ok) {
      setOtpError(data.error || 'Could not register email.');
      return;
    }
    if (data.galleryToken) setGalleryToken(data.galleryToken);
    if (data.devOtpPreview) setDevOtpPreview(data.devOtpPreview);
    setOtpSent(true);
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setOtpError('');
    const res = await fetch('/api/attendees/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${galleryToken}`,
      },
      body: JSON.stringify({ otp: otpCode }),
    });
    const data = await res.json();
    if (!res.ok) {
      setOtpError(data.error || 'Invalid OTP code.');
      return;
    }
    setEmailVerified(true);
    await loadGallery(galleryToken);
    setStage('gallery');
  };

  const handleSkipEmailToGallery = async () => {
    await loadGallery(galleryToken);
    setStage('gallery');
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const downloadZip = async (mode: 'all' | 'selected') => {
    setZipBusy(true);
    setDeliveryBanner(null);
    try {
      const endpoint = mode === 'all' ? '/api/gallery/download-all' : '/api/gallery/download-selected';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${galleryToken}`,
        },
        body: JSON.stringify({ photoIds: Array.from(selectedIds) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'ZIP creation failed.');

      const fileRes = await fetch(`${data.downloadUrl}?token=${encodeURIComponent(galleryToken)}`);
      if (!fileRes.ok) throw new Error('ZIP download failed.');
      const blob = await fileRes.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `WedSnap_${event?.id}_${mode}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setDeliveryBanner({
        type: 'success',
        title: `ZIP Ready (${data.fileCount} photos)`,
        detail: `Downloaded ${(data.fileSize / 1024).toFixed(0)} KB archive.`,
      });
    } catch (err) {
      setDeliveryBanner({
        type: 'error',
        title: 'Download Failed',
        detail: err instanceof Error ? err.message : 'Unable to generate ZIP archive.',
      });
    } finally {
      setZipBusy(false);
    }
  };

  const sendToGmail = async () => {
    if (!emailVerified) {
      setStage('email_otp');
      return;
    }
    setEmailBusy(true);
    setDeliveryBanner(null);
    try {
      const res = await fetch('/api/gallery/email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${galleryToken}`,
        },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Email delivery failed.');

      setDeliveryBanner({
        type: 'success',
        title:
          data.deliveryMode === 'smtp_live'
            ? 'Email Dispatched!'
            : 'Request Submitted (Dev Outbox Preview)',
        detail: `Sent gallery notification to ${email}.`,
        previewBody: data.previewBody,
      });
    } catch (err) {
      setDeliveryBanner({
        type: 'error',
        title: 'Email Delivery Failed',
        detail: err instanceof Error ? err.message : 'Could not send email.',
      });
    } finally {
      setEmailBusy(false);
    }
  };

  const handleDeleteBiometrics = async () => {
    const res = await fetch('/api/attendees/delete-biometrics', {
      method: 'POST',
      headers: { Authorization: `Bearer ${galleryToken}` },
    });
    if (res.ok) {
      setGalleryToken('');
      setPhotos([]);
      setStage('welcome');
      setDeliveryBanner({
        type: 'success',
        title: 'Biometric Data Deleted',
        detail: 'Your verification thumbnail and session embeddings have been removed.',
      });
    }
  };

  const handleManualReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!event) return;
    const res = await fetch('/api/verification/manual-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: event.id,
        sessionId: sessionId || null,
        fullName: manualName,
        email: manualEmail,
        reason: manualNote,
      }),
    });
    if (res.ok) setManualDone(true);
  };

  if (loadError) {
    return (
      <div className="min-h-screen bg-[#F8F5FF] flex items-center justify-center px-6">
        <div className="max-w-md w-full rounded-2xl border border-rose-200 bg-white p-7 text-center">
          <AlertTriangle className="w-10 h-10 text-rose-600 mx-auto mb-3" />
          <h1 className="font-display text-xl font-bold text-[#1E0B4B]">Event Unavailable</h1>
          <p className="text-sm text-[#5B4B86] mt-2">{loadError}</p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#4B20A5] px-5 py-2.5 text-sm font-semibold text-white"
          >
            <ArrowLeft className="w-4 h-4" />
            Return Home
          </Link>
        </div>
      </div>
    );
  }

  if (!event) {
    return (
      <div className="min-h-screen bg-[#F8F5FF] flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-[#4B20A5]" />
      </div>
    );
  }

  const poseLabels: Record<PoseStep, string> = {
    left: 'Turn your face slightly LEFT',
    straight: 'Look STRAIGHT at the camera',
    right: 'Turn your face slightly RIGHT',
  };

  return (
    <div className="min-h-screen bg-[#F8F5FF] text-[#1A103D]">
      {/* Compact Guest Header */}
      <header className="border-b border-[#E5DCFA] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-3.5">
          <Link to="/" className="whitespace-nowrap shrink-0">
            <BrandLogo />
          </Link>
          <div className="text-right min-w-0">
            <div className="text-xs font-bold text-[#1E0B4B] truncate">{event.event_name}</div>
            <div className="text-[11px] text-[#6B5A96] font-mono tabular-nums">{event.id}</div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-5 py-8">
        {/* Progress Indicator */}
        <div className="mb-7 flex items-center justify-center gap-2 text-xs font-medium text-[#6B5A96]">
          {[
            { id: 'welcome', label: '1. Event' },
            { id: 'consent', label: '2. Consent' },
            { id: 'camera', label: '3. Liveness' },
            { id: 'result', label: '4. Verify' },
            { id: 'gallery', label: '5. Gallery' },
          ].map((step, i) => {
            const active =
              stage === step.id ||
              (stage === 'email_otp' && step.id === 'result');
            return (
              <div key={step.id} className="flex items-center gap-2">
                {i > 0 && <span className="text-[#D7C9F7]">/</span>}
                <span className={active ? 'font-bold text-[#4B20A5]' : ''}>{step.label}</span>
              </div>
            );
          })}
        </div>

        {/* STAGE 1: EVENT WELCOME */}
        {stage === 'welcome' && (
          <div className="mx-auto max-w-2xl rounded-2xl border border-[#DFD4F8] bg-white overflow-hidden shadow-sm">
            <div className="relative h-56 bg-[#240E56]">
              <img
                src={event.cover_image || '/src/assets/images/wedding_hero_ceremony_1797421558984.jpg'}
                alt={event.event_name}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#1A0842]/90 via-[#1A0842]/30 to-transparent" />
              <div className="absolute bottom-5 left-6 right-6 text-white">
                <p className="text-xs text-[#E9DFFF] font-medium">
                  {event.couple_names} · {event.event_date}
                </p>
                <h1 className="font-display text-2xl sm:text-3xl font-bold mt-1">{event.event_name}</h1>
                <p className="text-xs text-white/85 mt-1">{event.venue}</p>
              </div>
            </div>

            <div className="p-6 sm:p-8">
              <p className="text-sm text-[#4A3B76] leading-relaxed">{event.description}</p>

              <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl bg-[#FAF8FF] border border-[#E5DCFA] p-4 text-xs">
                <div>
                  <span className="text-[#6B5A96]">Indexed Photographs</span>
                  <div className="font-display text-lg font-bold text-[#1E0B4B] tabular-nums">
                    {event.photo_count}
                  </div>
                </div>
                <div>
                  <span className="text-[#6B5A96]">Privacy Retention Window</span>
                  <div className="font-display text-lg font-bold text-[#1E0B4B] tabular-nums">
                    {event.retention_days} Days
                  </div>
                </div>
              </div>

              {deliveryBanner && (
                <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-800">
                  <div className="font-bold">{deliveryBanner.title}</div>
                  <div>{deliveryBanner.detail}</div>
                </div>
              )}

              <div className="mt-6 flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={startSessionAndGoConsent}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#4B20A5] px-6 py-3 text-sm font-semibold text-white hover:bg-[#3A1785] transition-colors cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Find My Wedding Photos
                </button>
                <button
                  type="button"
                  onClick={() => setStage('manual_review')}
                  className="rounded-xl border border-[#D7C9F7] px-5 py-3 text-xs font-semibold text-[#4B20A5] hover:bg-[#FAF8FF] transition-colors cursor-pointer"
                >
                  Prefer Not to Use Face Scan?
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STAGE 2: EXPLICIT INFORMED CONSENT */}
        {stage === 'consent' && (
          <form
            onSubmit={submitConsentAndProceed}
            className="mx-auto max-w-xl rounded-2xl border border-[#DFD4F8] bg-white p-6 sm:p-8 shadow-sm"
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-[#F3EEFF] text-[#4B20A5] flex items-center justify-center">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-display text-xl font-bold text-[#1E0B4B]">
                  Biometric Verification &amp; Privacy Consent
                </h2>
                <p className="text-xs text-[#6B5A96]">Required before camera permission is requested</p>
              </div>
            </div>

            <div className="space-y-3 rounded-xl bg-[#FAF8FF] border border-[#E5DCFA] p-4 text-xs text-[#4A3B76] leading-relaxed">
              <p>
                <strong>Why we verify:</strong> WedSnap AI performs a live 3-step head-movement check to confirm a real guest is present and matches you exclusively against photographs from <strong>{event.event_name}</strong>.
              </p>
              <p>
                <strong>Minimal capture &amp; storage:</strong> We do not continuously record video. Only minimal verification frames and a single consented reference thumbnail are stored securely for event audit and auto-purged after <strong>{event.retention_days} days</strong> (or immediately at your request).
              </p>
            </div>

            <div className="mt-5 space-y-3">
              <label className="flex items-start gap-3 rounded-xl border border-[#E5DCFA] p-3.5 cursor-pointer hover:bg-[#FAF8FF]">
                <input
                  type="checkbox"
                  checked={consentBiometric}
                  onChange={(e) => setConsentBiometric(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#4B20A5]"
                />
                <span className="text-xs text-[#1E0B4B]">
                  I give explicit consent to process my live facial image for identity liveness verification and photo matching within <strong>{event.event_name}</strong>.
                </span>
              </label>

              <label className="flex items-start gap-3 rounded-xl border border-[#E5DCFA] p-3.5 cursor-pointer hover:bg-[#FAF8FF]">
                <input
                  type="checkbox"
                  checked={consentRetention}
                  onChange={(e) => setConsentRetention(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#4B20A5]"
                />
                <span className="text-xs text-[#1E0B4B]">
                  I understand my consented reference thumbnail is visible only to authorized event admins in access logs and can be deleted anytime from my gallery.
                </span>
              </label>
            </div>

            <div className="mt-6 flex flex-col sm:flex-row gap-3">
              <button
                type="submit"
                disabled={!consentBiometric || !consentRetention}
                className="flex-1 rounded-xl bg-[#4B20A5] py-3 text-sm font-semibold text-white hover:bg-[#3A1785] disabled:opacity-45 transition-colors cursor-pointer"
              >
                Agree &amp; Continue to Camera
              </button>
              <button
                type="button"
                onClick={() => setStage('manual_review')}
                className="rounded-xl border border-[#D7C9F7] px-4 py-3 text-xs font-semibold text-[#4B20A5] hover:bg-[#FAF8FF] cursor-pointer"
              >
                Manual Request
              </button>
            </div>
          </form>
        )}

        {/* STAGE 3: LIVE FACE DETECTION & HEAD-MOVEMENT LIVENESS CHALLENGE */}
        {stage === 'camera' && (
          <div className="mx-auto max-w-2xl rounded-2xl border border-[#DFD4F8] bg-white p-6 sm:p-8 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
              <div>
                <h2 className="font-display text-xl font-bold text-[#1E0B4B]">
                  Live Face Detection &amp; Liveness Check
                </h2>
                <p className="text-xs text-[#6B5A96]">
                  Complete the randomized 3-step head movement sequence below
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-[#4B20A5] tabular-nums">
                Step {Math.min(currentPoseIdx + 1, challengeSeq.length)} / {challengeSeq.length}
              </span>
            </div>

            {/* Randomized Sequence Indicator */}
            <div className="grid grid-cols-3 gap-2 mb-5">
              {challengeSeq.map((pose, idx) => {
                const done = Boolean(capturedFrames[pose]);
                const active = idx === currentPoseIdx && !done;
                return (
                  <div
                    key={pose}
                    className={`rounded-xl border px-3 py-2 text-center text-xs font-semibold transition-colors ${
                      done
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : active
                        ? 'border-[#4B20A5] bg-[#F3EEFF] text-[#4B20A5]'
                        : 'border-[#E5DCFA] bg-[#FAF8FF] text-[#6B5A96]'
                    }`}
                  >
                    {idx + 1}. {pose.toUpperCase()} {done ? '✓' : ''}
                  </div>
                );
              })}
            </div>

            {/* Camera Preview Viewport */}
            <div className="relative rounded-2xl overflow-hidden bg-[#180A38] aspect-[4/3] flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`h-full w-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />
              <canvas ref={canvasRef} className="hidden" />

              {cameraActive ? (
                <>
                  {/* Face Alignment Bounding Box + Scan Line */}
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="relative w-48 h-60 sm:w-56 sm:h-68 rounded-2xl border-2 border-emerald-400/90">
                      <div className="absolute inset-x-0 top-0 h-0.5 bg-emerald-300 animate-scanline" />
                    </div>
                  </div>
                  <div className="absolute bottom-3 left-3 right-3 rounded-xl bg-black/70 px-4 py-2.5 text-white flex items-center justify-between gap-3">
                    <span className="text-xs font-semibold">
                      {poseLabels[challengeSeq[currentPoseIdx]]}
                    </span>
                    <span className="font-mono text-[11px] text-emerald-300 tabular-nums shrink-0">
                      Lum {liveTelemetry.luminance} · Sharp {liveTelemetry.sharpness}
                    </span>
                  </div>
                </>
              ) : (
                <div className="text-center px-6 py-8 text-white max-w-sm">
                  <Camera className="w-10 h-10 text-[#E9DFFF] mx-auto mb-3" />
                  <p className="text-sm font-semibold">Ready for Live Camera Verification</p>
                  <p className="text-xs text-white/75 mt-1">
                    Ensure even lighting, remove sunglasses, and keep only your face in view.
                  </p>
                  <button
                    type="button"
                    onClick={enableCamera}
                    className="mt-4 rounded-xl bg-[#7950D8] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#663EC6] cursor-pointer"
                  >
                    Allow Camera &amp; Start
                  </button>
                </div>
              )}
            </div>

            {cameraError && (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                {cameraError}
              </div>
            )}

            {cameraActive && (
              <div className="mt-5 flex items-center justify-between gap-3">
                <p className="text-xs text-[#5B4B86]">
                  Hold pose: <strong>{poseLabels[challengeSeq[currentPoseIdx]]}</strong>
                </p>
                <button
                  type="button"
                  onClick={capturePoseFrame}
                  className="rounded-xl bg-[#4B20A5] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] cursor-pointer whitespace-nowrap shrink-0"
                >
                  Capture Step {currentPoseIdx + 1}
                </button>
              </div>
            )}

            {/* Explicit Lab / No-Camera Test Simulator */}
            <div className="mt-6 border-t border-[#E5DCFA] pt-4">
              <button
                type="button"
                onClick={() => setLabOpen((v) => !v)}
                className="text-xs font-semibold text-[#4B20A5] hover:underline cursor-pointer"
              >
                {labOpen ? 'Hide Verification Lab Simulator' : 'No webcam available? Open Verification Lab Simulator'}
              </button>

              {labOpen && (
                <div className="mt-3 rounded-xl border border-[#DFD4F8] bg-[#FAF8FF] p-4 space-y-3">
                  <p className="text-xs text-[#4A3B76]">
                    <strong>Development Simulation Mode:</strong> Runs the full backend multi-agent authorization &amp; vector search pipeline with labeled simulation telemetry.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#1E0B4B] mb-1">
                        Simulated Guest Match Profile
                      </label>
                      <select
                        value={labIdentity}
                        onChange={(e) => setLabIdentity(e.target.value)}
                        className="w-full rounded-lg border border-[#D7C9F7] bg-white px-3 py-2 text-xs"
                      >
                        <option value="Rahul Sharma">Rahul Sharma (3 matched photos)</option>
                        <option value="Priya Nair">Priya Nair (5 matched photos)</option>
                        <option value="Sagar Gowda">Sagar Gowda (3 matched photos)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-[#1E0B4B] mb-1">
                        Liveness / Anti-Spoof Test Outcome
                      </label>
                      <select
                        value={labFailureMode}
                        onChange={(e) => setLabFailureMode(e.target.value as typeof labFailureMode)}
                        className="w-full rounded-lg border border-[#D7C9F7] bg-white px-3 py-2 text-xs"
                      >
                        <option value="none">GREEN — Genuine Live Attendee</option>
                        <option value="spoof_glare">RED — Phone Screen / Spoof Presentation</option>
                        <option value="multi_face">RED — Multiple Faces Detected</option>
                        <option value="blurry">RED — Face Not Clear (Blurred)</option>
                        <option value="wrong_pose">RED — Incorrect Head Movement</option>
                        <option value="poor_lighting">YELLOW — Poor Lighting (Inconclusive)</option>
                        <option value="uncertain">YELLOW — Uncertain Confidence</option>
                      </select>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => submitVerification({}, true)}
                    className="rounded-xl bg-[#4B20A5] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                  >
                    Run Backend Verification Pipeline
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* STAGE 4: AUTHORIZATION RESULT (GREEN / RED / YELLOW) */}
        {stage === 'result' && (
          <div className="mx-auto max-w-xl rounded-2xl border border-[#DFD4F8] bg-white p-7 shadow-sm">
            {verifying ? (
              <div className="py-12 text-center">
                <Loader2 className="w-9 h-9 animate-spin text-[#4B20A5] mx-auto mb-3" />
                <h2 className="font-display text-lg font-bold text-[#1E0B4B]">
                  Our AI Agents Are Verifying Your Session...
                </h2>
                <p className="text-xs text-[#6B5A96] mt-1">
                  Running Vision, Liveness, Authorization, and Event-Scoped Matching agents
                </p>
              </div>
            ) : authDecision === 'GREEN' ? (
              <div className="text-center">
                <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto mb-4">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <h2 className="font-display text-2xl font-bold text-emerald-900">
                  Verification Successful!
                </h2>
                <p className="text-sm text-emerald-800 mt-1.5">
                  Liveness passed (score {(antiSpoofScore * 100).toFixed(0)}%). We found{' '}
                  <strong className="tabular-nums">{matchedCount}</strong> matched photograph(s) for you in{' '}
                  {event.event_name}.
                </p>
                {recognitionProvider === 'hybrid-resnet34+ollama' ? (
                  <p className="text-xs text-emerald-700 font-medium mt-1">
                    Matched via Hybrid Face AI (ResNet-34 + Ollama Vision)
                  </p>
                ) : (
                  recognitionProvider === 'face-api-resnet34-wasm' && (
                    <p className="text-xs text-emerald-700 font-medium mt-1">
                      Matched via Local Neural Face Recognition AI (128-D ResNet-34)
                    </p>
                  )
                )}

                {refThumbPreview && (
                  <img
                    src={refThumbPreview}
                    alt="Consented reference thumbnail"
                    className="w-20 h-20 rounded-full object-cover mx-auto mt-4 border-2 border-emerald-300"
                  />
                )}

                <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
                  <button
                    type="button"
                    onClick={() => setStage('email_otp')}
                    className="rounded-xl bg-[#4B20A5] px-6 py-3 text-sm font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                  >
                    Verify Email &amp; Open My Gallery
                  </button>
                  <button
                    type="button"
                    onClick={handleSkipEmailToGallery}
                    className="rounded-xl border border-[#D7C9F7] px-5 py-3 text-xs font-semibold text-[#4B20A5] hover:bg-[#FAF8FF] cursor-pointer"
                  >
                    View Gallery Now
                  </button>
                </div>
              </div>
            ) : authDecision === 'YELLOW' ? (
              <div>
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-5">
                  <div className="flex items-center gap-2.5 text-amber-900 font-display text-lg font-bold">
                    <HelpCircle className="w-6 h-6 shrink-0" />
                    Verification Uncertain — Another Attempt Needed
                  </div>
                  <ol className="mt-3 space-y-1.5 text-sm text-amber-900 list-decimal list-inside">
                    {authReasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ol>
                </div>
                <div className="mt-5 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={retryVerification}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#4B20A5] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Try Again
                  </button>
                  <button
                    type="button"
                    onClick={() => setStage('manual_review')}
                    className="rounded-xl border border-[#D7C9F7] px-5 py-2.5 text-xs font-semibold text-[#4B20A5] cursor-pointer"
                  >
                    Request Manual Review
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-5">
                  <div className="flex items-center gap-2.5 text-rose-900 font-display text-lg font-bold">
                    <ShieldAlert className="w-6 h-6 shrink-0" />
                    Verification Unsuccessful
                  </div>
                  <p className="text-xs text-rose-800 mt-1">
                    Gallery access was blocked based on the following evidence-backed checks:
                  </p>
                  <ol className="mt-3 space-y-1.5 text-sm text-rose-900 list-decimal list-inside font-medium">
                    {authReasons.slice(0, 3).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ol>
                </div>
                <div className="mt-5 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={retryVerification}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#4B20A5] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Try Again
                  </button>
                  <button
                    type="button"
                    onClick={() => setStage('manual_review')}
                    className="rounded-xl border border-[#D7C9F7] px-5 py-2.5 text-xs font-semibold text-[#4B20A5] cursor-pointer"
                  >
                    Request Manual Review
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STAGE 5: NAME & EMAIL OTP REGISTRATION */}
        {stage === 'email_otp' && (
          <div className="mx-auto max-w-md rounded-2xl border border-[#DFD4F8] bg-white p-7 shadow-sm">
            <div className="flex items-center gap-2.5 mb-4">
              <div className="w-9 h-9 rounded-xl bg-[#F3EEFF] text-[#4B20A5] flex items-center justify-center">
                <UserCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-[#1E0B4B]">
                  Confirm Name &amp; Verify Email
                </h2>
                <p className="text-xs text-[#6B5A96]">Enables one-click Gmail gallery delivery</p>
              </div>
            </div>

            {otpError && (
              <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {otpError}
              </div>
            )}

            {!otpSent ? (
              <form onSubmit={handleRegisterEmail} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Rahul Sharma"
                    className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="rahul@gmail.com"
                    className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-xl bg-[#4B20A5] py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                >
                  Send 6-Digit Verification Code
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                {devOtpPreview && (
                  <div className="rounded-xl border border-[#C6B1F6] bg-[#F3EEFF] p-3 text-xs text-[#240E56]">
                    <strong>Dev Outbox OTP Preview:</strong> SMTP is not configured in environment. Use code{' '}
                    <span className="font-mono font-bold text-[#4B20A5]">{devOtpPreview}</span>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">
                    Enter 6-Digit Code Sent to {email}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    placeholder="123456"
                    className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 font-mono text-center text-lg tracking-widest outline-none focus:border-[#4B20A5]"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-xl bg-[#4B20A5] py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                >
                  Verify &amp; Unlock Gallery
                </button>
              </form>
            )}
          </div>
        )}

        {/* STAGE 6: PERSONALIZED WEDDING PHOTO GALLERY */}
        {stage === 'gallery' && (
          <div className="space-y-6">
            <div className="rounded-2xl border border-[#DFD4F8] bg-white p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-[#6E3FD3]">
                  {event.event_name} · Authorized Personal Gallery
                </p>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1E0B4B] mt-0.5">
                  Hello, {fullName || 'Verified Guest'}!
                </h1>
                <p className="text-sm text-[#5B4B86] mt-1 tabular-nums">
                  {photos.length} Matched Photograph{photos.length === 1 ? '' : 's'} Found
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={zipBusy || photos.length === 0}
                  onClick={() => downloadZip('all')}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#4B20A5] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#3A1785] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <FileArchive className="w-4 h-4" />
                  {zipBusy ? 'Building ZIP...' : 'Download All (As ZIP)'}
                </button>

                <button
                  type="button"
                  disabled={zipBusy || selectedIds.size === 0}
                  onClick={() => downloadZip('selected')}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#D7C9F7] bg-[#FAF8FF] px-4 py-2.5 text-xs font-semibold text-[#240E56] hover:bg-[#EFE9FE] disabled:opacity-45 cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Download Selected ({selectedIds.size})
                </button>

                <button
                  type="button"
                  disabled={emailBusy || photos.length === 0}
                  onClick={sendToGmail}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#4B20A5] bg-white px-4 py-2.5 text-xs font-semibold text-[#4B20A5] hover:bg-[#F3EEFF] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Mail className="w-4 h-4" />
                  {emailBusy ? 'Sending...' : 'Send My Photos to Gmail'}
                </button>
              </div>
            </div>

            {deliveryBanner && (
              <div
                className={`rounded-xl border p-4 text-xs ${
                  deliveryBanner.type === 'success'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                <div className="font-bold text-sm">{deliveryBanner.title}</div>
                {deliveryBanner.detail && <div className="mt-0.5">{deliveryBanner.detail}</div>}
                {deliveryBanner.previewBody && (
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-white/80 p-3 font-mono text-[11px] border border-emerald-200">
                    {deliveryBanner.previewBody}
                  </pre>
                )}
              </div>
            )}

            {photos.length === 0 ? (
              <div className="rounded-2xl border border-[#DFD4F8] bg-white p-10 text-center">
                <p className="font-display text-lg font-bold text-[#1E0B4B]">
                  No Matched Photographs Found Yet
                </p>
                <p className="text-sm text-[#5B4B86] mt-1.5 max-w-md mx-auto">
                  Your live verification succeeded, but no indexed photographs in this event matched your facial embedding above the threshold. You can retry verification or request manual photographer assistance.
                </p>
                <div className="mt-5 flex justify-center gap-3">
                  <button
                    type="button"
                    onClick={retryVerification}
                    className="rounded-xl bg-[#4B20A5] px-5 py-2.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    Retry Verification
                  </button>
                  <button
                    type="button"
                    onClick={() => setStage('manual_review')}
                    className="rounded-xl border border-[#D7C9F7] px-5 py-2.5 text-xs font-semibold text-[#4B20A5] cursor-pointer"
                  >
                    Contact Photographer
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between text-xs text-[#5B4B86]">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set(photos.map((p) => p.id)))}
                      className="font-semibold text-[#4B20A5] hover:underline cursor-pointer"
                    >
                      Select All ({photos.length})
                    </button>
                    {selectedIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        className="hover:underline cursor-pointer"
                      >
                        Clear Selection
                      </button>
                    )}
                  </div>
                  <span>Click a photograph to inspect full-size or download individually</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {photos.map((photo) => {
                    const selected = selectedIds.has(photo.id);
                    const imgSrc = `/api/photos/${photo.id}/authorized-preview?token=${encodeURIComponent(
                      galleryToken
                    )}`;
                    return (
                      <div
                        key={photo.id}
                        className={`group relative rounded-2xl overflow-hidden border bg-white transition-all ${
                          selected ? 'border-[#4B20A5] ring-2 ring-[#4B20A5]/25' : 'border-[#DFD4F8]'
                        }`}
                      >
                        <div className="relative aspect-[4/3] bg-[#EFE9FE] overflow-hidden">
                          <img
                            src={imgSrc}
                            alt={photo.filename}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onClick={() => setLightboxPhoto(photo)}
                            className="h-full w-full object-cover cursor-pointer group-hover:scale-[1.02] transition-transform"
                          />
                          <button
                            type="button"
                            onClick={() => toggleSelect(photo.id)}
                            aria-label={`Select ${photo.filename}`}
                            className={`absolute top-3 left-3 w-7 h-7 rounded-lg flex items-center justify-center border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#4B20A5] border-[#4B20A5] text-white'
                                : 'bg-white/90 border-[#D7C9F7] text-transparent hover:border-[#4B20A5]'
                            }`}
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setLightboxPhoto(photo)}
                            aria-label="Preview full size"
                            className="absolute top-3 right-3 w-8 h-8 rounded-lg bg-black/55 text-white flex items-center justify-center hover:bg-black/75 cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </div>
                        <div className="p-3.5 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1E0B4B] truncate">{photo.filename}</div>
                            <div className="text-[11px] text-[#6B5A96] tabular-nums">
                              Match {(photo.similarity_score * 100).toFixed(0)}%
                            </div>
                          </div>
                          <a
                            href={`${imgSrc}&download=1`}
                            download={photo.filename}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#D7C9F7] px-2.5 py-1.5 text-[11px] font-semibold text-[#4B20A5] hover:bg-[#FAF8FF] shrink-0"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Save
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* Privacy & Deletion Control */}
            <div className="rounded-xl border border-[#E5DCFA] bg-white px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#5B4B86]">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#4B20A5] shrink-0" />
                <span>
                  Photos are served via your time-limited verified session token. You may delete your biometric data anytime.
                </span>
              </div>
              <button
                type="button"
                onClick={handleDeleteBiometrics}
                className="inline-flex items-center gap-1.5 text-rose-700 font-semibold hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete My Biometric Data
              </button>
            </div>
          </div>
        )}

        {/* MANUAL REVIEW FALLBACK */}
        {stage === 'manual_review' && (
          <div className="mx-auto max-w-md rounded-2xl border border-[#DFD4F8] bg-white p-7 shadow-sm">
            <h2 className="font-display text-xl font-bold text-[#1E0B4B]">
              Manual Verification Request
            </h2>
            <p className="text-xs text-[#5B4B86] mt-1">
              If you prefer not to use biometric face scanning or experienced lighting issues, submit your details and the event photographer will verify and share your photos directly.
            </p>
            {manualDone ? (
              <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
                <strong>Request Submitted!</strong> The event administrator has received your manual review request.
                <button
                  type="button"
                  onClick={() => setStage('welcome')}
                  className="mt-3 block font-semibold text-[#4B20A5] underline cursor-pointer"
                >
                  Return to Event Page
                </button>
              </div>
            ) : (
              <form onSubmit={handleManualReviewSubmit} className="mt-5 space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    value={manualEmail}
                    onChange={(e) => setManualEmail(e.target.value)}
                    className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Note for Photographer</label>
                  <textarea
                    rows={3}
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Optional description (e.g. attire or table number)"
                    className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-sm"
                  />
                </div>
                <div className="flex gap-2.5 pt-2">
                  <button
                    type="submit"
                    className="flex-1 rounded-xl bg-[#4B20A5] py-2.5 text-sm font-semibold text-white cursor-pointer"
                  >
                    Submit Request
                  </button>
                  <button
                    type="button"
                    onClick={() => setStage('welcome')}
                    className="rounded-xl border border-[#D7C9F7] px-4 py-2.5 text-xs font-semibold text-[#4B20A5] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </main>

      {/* Fullscreen Lightbox */}
      {lightboxPhoto && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <div className="relative max-w-4xl w-full bg-[#180A38] rounded-2xl overflow-hidden border border-white/15">
            <button
              type="button"
              onClick={() => setLightboxPhoto(null)}
              aria-label="Close preview"
              className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={`/api/photos/${lightboxPhoto.id}/authorized-preview?token=${encodeURIComponent(galleryToken)}`}
              alt={lightboxPhoto.filename}
              className="max-h-[78vh] w-full object-contain"
            />
            <div className="flex items-center justify-between px-5 py-3.5 bg-[#240E56] text-white text-xs">
              <span className="truncate font-medium">{lightboxPhoto.filename}</span>
              <a
                href={`/api/photos/${lightboxPhoto.id}/authorized-preview?token=${encodeURIComponent(
                  galleryToken
                )}&download=1`}
                download={lightboxPhoto.filename}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white text-[#240E56] px-3.5 py-1.5 font-semibold shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Download Original
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
