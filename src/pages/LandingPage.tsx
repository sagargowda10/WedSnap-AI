import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  Database,
  Download,
  Lock,
  Mail,
  QrCode,
  ScanFace,
  ShieldCheck,
  Users,
  Workflow,
  AlertTriangle,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';

interface PublicStats {
  eventsCount: number;
  photosCount: number;
  attendeesCount: number;
  agentRuns: number;
}


interface PublicEvent {
  id: string;
  event_name: string;
  couple_names: string;
  event_date: string;
  venue: string;
  cover_image: string;
  status: string;
}

export default function LandingPage() {
  const navigate = useNavigate();
  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventCodeInput, setEventCodeInput] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [stats, setStats] = useState<PublicStats>({
    eventsCount: 2,
    photosCount: 6,
    attendeesCount: 3,
    agentRuns: 9,
  });

  useEffect(() => {
    fetch('/api/public/events')
  .then((r) => {
    if (!r.ok) throw new Error('Failed to load events');
    return r.json();
  })
  .then((data) => {
    const loadedEvents: PublicEvent[] = data.events || [];
    setEvents(loadedEvents);

    if (loadedEvents.length > 0) {
      setEventCodeInput(loadedEvents[0].id);
    }
  })
  .catch((error) => {
    console.error('Unable to load events:', error);
  })
  .finally(() => setEventsLoading(false));
  }, []);

  
const handleOpenEvent = (e: React.FormEvent) => {
  e.preventDefault();

  const cleaned = eventCodeInput.trim();

  if (!cleaned) return;

  navigate(`/event/${encodeURIComponent(cleaned)}`);
};


  return (
    <div className="min-h-screen bg-[#F8F5FF] text-[#1A103D]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-[#E5DCFA] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-8 px-6 py-3.5">
          <Link to="/" className="whitespace-nowrap shrink-0">
            <BrandLogo />
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#4A3B76]">
            <a href="#how-it-works" className="hover:text-[#4B20A5] transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#workflow" className="hover:text-[#4B20A5] transition-colors whitespace-nowrap shrink-0">
              Guest Flow
            </a>
            <a href="#architecture" className="hover:text-[#4B20A5] transition-colors whitespace-nowrap shrink-0">
              Multi-Agent AI
            </a>
            <a href="#security" className="hover:text-[#4B20A5] transition-colors whitespace-nowrap shrink-0">
              Privacy
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/login"
              className="rounded-lg bg-[#4B20A5] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3A1785] transition-colors whitespace-nowrap shrink-0"
            >
              Admin Console
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="mx-auto max-w-[1280px] px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center">
            <p className="text-sm font-semibold text-[#6E3FD3] tracking-wide mb-3">
              Scan · Verify · Relive Your Special Moments
            </p>
            <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-[#1E0B4B] leading-[1.1] max-w-xl [text-wrap:balance]">
              Your Wedding Memories, Found by AI.
            </h1>
            <p className="mt-5 text-base text-[#4A3B76] leading-relaxed max-w-xl">
              Instead of scrolling through thousands of wedding photographs, guests scan the event QR code, complete a quick live head-movement check, and unlock a private gallery containing only the photographs they appear in.
            </p>

            {/* Primary Action + Direct Event Code Access */}
            <form onSubmit={handleOpenEvent} className="mt-8 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 max-w-lg">
              <div className="flex-1 flex items-center rounded-xl border border-[#D7C9F7] bg-white px-3.5 py-2.5 focus-within:border-[#4B20A5]">
                <QrCode className="w-4 h-4 text-[#7950D8] mr-2.5 shrink-0" />
                <input
                  type="text"
                  value={eventCodeInput}
                  onChange={(e) => setEventCodeInput(e.target.value)}
                  aria-label="Wedding Event Code"
                  placeholder="Enter Event ID (e.g. WED2026001)"
                  className="w-full text-sm font-medium text-[#1E0B4B] bg-transparent outline-none"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#4B20A5] px-6 py-3 text-sm font-semibold text-white hover:bg-[#3A1785] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Find My Photos
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            
<div className="mt-6">
  <h3 className="text-lg font-bold text-[#1E0B4B] mb-3">
    Available Wedding Events
  </h3>

  {eventsLoading ? (
    <p className="text-sm text-[#6B5A96]">
      Loading wedding events...
    </p>
  ) : events.length === 0 ? (
    <p className="text-sm text-[#6B5A96]">
      No active wedding events available.
    </p>
  ) : (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {events.map((event) => (
        <button
          key={event.id}
          type="button"
          onClick={() => {
            setEventCodeInput(event.id);
            navigate(`/event/${encodeURIComponent(event.id)}`);
          }}
          className="text-left rounded-xl border border-[#D7C9F7]
          bg-white p-4 hover:border-[#4B20A5] hover:shadow-md
          transition-all cursor-pointer"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="font-bold text-[#1E0B4B]">
                {event.event_name}
              </h4>
              <p className="text-xs text-[#6B5A96] mt-1">
                {event.couple_names}
              </p>
            </div>

            <span className="text-xs text-green-700 bg-green-50
            px-2 py-1 rounded-full">
              Active
            </span>
          </div>

          <p className="text-xs text-[#6B5A96] mt-3">
            Event ID: {event.id}
          </p>

          <p className="text-xs text-[#6B5A96] mt-1">
            {event.venue}
          </p>

          <p className="text-xs text-[#6B5A96] mt-1">
            {event.event_date}
          </p>

          <span className="inline-flex items-center gap-1
          text-xs font-semibold text-[#4B20A5] mt-3">
            Find My Photos →
          </span>
        </button>
      ))}
    </div>
  )}
</div>


            {/* Live Platform Totals (from backend) */}
            <div className="mt-10 grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-[#E5DCFA] pt-6">
              <div>
                <div className="font-display text-2xl font-bold text-[#1E0B4B] tabular-nums">{stats.eventsCount}</div>
                <div className="text-xs text-[#6B5A96] mt-0.5">Active Events</div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold text-[#1E0B4B] tabular-nums">{stats.photosCount}</div>
                <div className="text-xs text-[#6B5A96] mt-0.5">Indexed Photos</div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold text-[#1E0B4B] tabular-nums">{stats.attendeesCount}</div>
                <div className="text-xs text-[#6B5A96] mt-0.5">Verified Guests</div>
              </div>
              <div>
                <div className="font-display text-2xl font-bold text-[#1E0B4B] tabular-nums">{stats.agentRuns}</div>
                <div className="text-xs text-[#6B5A96] mt-0.5">Agent Workflows</div>
              </div>
            </div>
          </div>

          {/* Hero Visual Column */}
          <div className="lg:col-span-6 relative">
            <div className="relative h-full min-h-[380px] rounded-2xl overflow-hidden border border-[#DFD4F8] bg-[#240E56]">
              <img
                src="/src/assets/images/wedding_hero_ceremony_1797421558984.jpg"
                alt="Sagar and Priya outdoor wedding mandap ceremony"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#1A0842]/90 via-[#1A0842]/20 to-transparent" />
              <div className="absolute bottom-5 left-5 right-5 flex items-end justify-between gap-4">
                <div className="text-white">
                  <p className="text-xs font-medium text-[#E9DFFF]">Featured Event · WED2026001</p>
                  <h2 className="font-display text-xl font-bold mt-0.5">Aarav &amp; Meera Wedding</h2>
                  <p className="text-xs text-white/80 mt-1">Taj West End Courtyard, Bengaluru · 16 Dec 2026</p>
                </div>
                {qrDataUrl && (
                  <Link
                    to="/event/WED2026001"
                    className="hidden sm:flex flex-col items-center rounded-xl bg-white p-2.5 border border-[#E5DCFA] hover:scale-[1.02] transition-transform shrink-0"
                  >
                    <img src={qrDataUrl} alt="Scan QR for WED2026001" className="w-20 h-20" />
                    <span className="text-[11px] font-semibold text-[#4B20A5] mt-1">Open Guest Flow</span>
                  </Link>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 5-Step Wedding Photo Access Flow (faithful to reference image) */}
      <section id="how-it-works" className="border-t border-[#E5DCFA] bg-white py-16">
        <div className="mx-auto max-w-[1280px] px-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
            <div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1E0B4B]">
                Five-Step Wedding Photo Access Flow
              </h2>
              <p className="mt-2 text-sm text-[#5B4B86] max-w-2xl">
                No app downloads or Google Forms. Guests verify once with live head-pose liveness checks and receive only photos matched to their face within that wedding event.
              </p>
            </div>
            <Link
              to="/event/WED2026001"
              className="inline-flex items-center gap-2 text-sm font-semibold text-[#4B20A5] hover:underline whitespace-nowrap shrink-0"
            >
              Launch Live Guest Walkthrough
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>

          <div id="workflow" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
            {/* Step 1: Scan QR Code */}
            <div className="rounded-2xl border border-[#E5DCFA] bg-[#FAF8FF] p-5 flex flex-col">
              <div className="flex items-center gap-2.5 mb-3">
                <span className="w-7 h-7 rounded-full bg-[#4B20A5] text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  1
                </span>
                <h3 className="font-display text-sm font-bold text-[#1E0B4B]">Scan QR Code</h3>
              </div>
              <p className="text-xs text-[#5B4B86] mb-4">
                Open the wedding URL directly in your mobile or desktop browser.
              </p>
              <div className="mt-auto rounded-xl bg-white border border-[#E5DCFA] p-4 flex flex-col items-center">
                {qrDataUrl ? (
                  <img src={qrDataUrl} alt="Event QR Code" className="w-32 h-32" />
                ) : (
                  <QrCode className="w-28 h-28 text-[#240E56]" />
                )}
                <span className="text-xs font-semibold text-[#4B20A5] mt-2">WED2026001 · Scan Here</span>
              </div>
            </div>

            {/* Step 2: Live Face Detection */}
            <div className="rounded-2xl border border-[#E5DCFA] bg-[#FAF8FF] p-5 flex flex-col">
              <div className="flex items-center gap-2.5 mb-3">
                <span className="w-7 h-7 rounded-full bg-[#4B20A5] text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  2
                </span>
                <h3 className="font-display text-sm font-bold text-[#1E0B4B]">Live Face &amp; Liveness</h3>
              </div>
              <p className="text-xs text-[#5B4B86] mb-4">
                Explicit consent, camera check, and randomized head-movement sequence.
              </p>
              <div className="mt-auto rounded-xl bg-[#1E1438] p-3 text-white">
                <div className="relative rounded-lg overflow-hidden aspect-[4/3] bg-[#2D1E55]">
                  <img
                    src="/src/assets/images/wedding_group_rahul_1_1797421559790.jpg"
                    alt="Live camera verification preview"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover object-right opacity-90"
                  />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="w-16 h-20 border-2 border-emerald-400 rounded-md" />
                  </div>
                </div>
                <p className="text-[11px] text-center text-[#E9DFFF] mt-2.5 font-medium">
                  Please tilt your face: Left · Straight · Right
                </p>
              </div>
            </div>

            {/* Step 3: AI Authorization Result */}
            <div className="rounded-2xl border border-[#E5DCFA] bg-[#FAF8FF] p-5 flex flex-col">
              <div className="flex items-center gap-2.5 mb-3">
                <span className="w-7 h-7 rounded-full bg-[#4B20A5] text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  3
                </span>
                <h3 className="font-display text-sm font-bold text-[#1E0B4B]">AI Authorization</h3>
              </div>
              <p className="text-xs text-[#5B4B86] mb-4">
                GREEN unlocks gallery; RED blocks spoofs with 3 evidence-based reasons.
              </p>
              <div className="mt-auto space-y-2.5">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <div className="flex items-center gap-1.5 text-emerald-800 text-xs font-bold">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    Verification Successful
                  </div>
                  <p className="text-[11px] text-emerald-700 mt-1">
                    Authorized to view matched wedding photos.
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
                  <div className="flex items-center gap-1.5 text-rose-800 text-xs font-bold">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Verification Failed
                  </div>
                  <ol className="mt-1 space-y-0.5 text-[11px] text-rose-700 list-decimal list-inside">
                    <li>Multiple faces detected</li>
                    <li>Face not clear (blurred)</li>
                    <li>Possible photo / spoof detected</li>
                  </ol>
                </div>
              </div>
            </div>

            {/* Step 4: Personalized Gallery */}
            <div className="rounded-2xl border border-[#E5DCFA] bg-[#FAF8FF] p-5 flex flex-col">
              <div className="flex items-center gap-2.5 mb-3">
                <span className="w-7 h-7 rounded-full bg-[#4B20A5] text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  4
                </span>
                <h3 className="font-display text-sm font-bold text-[#1E0B4B]">Personal Gallery</h3>
              </div>
              <p className="text-xs text-[#5B4B86] mb-4">
                Event-isolated vector search gathers only your matched portraits.
              </p>
              <div className="mt-auto rounded-xl bg-white border border-[#E5DCFA] p-3">
                <div className="flex items-center justify-between text-xs font-bold text-[#1E0B4B] mb-2.5">
                  <span>Hello, Rahul!</span>
                  <span className="text-[#4B20A5] tabular-nums">3+ Matched</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <img
                    src="/src/assets/images/wedding_group_rahul_1_1797421559790.jpg"
                    alt="Matched photo 1"
                    referrerPolicy="no-referrer"
                    className="aspect-[4/3] w-full rounded-md object-cover"
                  />
                  <img
                    src="/src/assets/images/wedding_group_rahul_2_1797421559016.jpg"
                    alt="Matched photo 2"
                    referrerPolicy="no-referrer"
                    className="aspect-[4/3] w-full rounded-md object-cover"
                  />
                  <img
                    src="/src/assets/images/wedding_hero_ceremony_1797421558984.jpg"
                    alt="Matched photo 3"
                    referrerPolicy="no-referrer"
                    className="aspect-[4/3] w-full rounded-md object-cover"
                  />
                  <img
                    src="/src/assets/images/wedding_portrait_couple_1797421559366.jpg"
                    alt="Matched photo 4"
                    referrerPolicy="no-referrer"
                    className="aspect-[4/3] w-full rounded-md object-cover"
                  />
                </div>
              </div>
            </div>

            {/* Step 5: Download or Email */}
            <div className="rounded-2xl border border-[#E5DCFA] bg-[#FAF8FF] p-5 flex flex-col">
              <div className="flex items-center gap-2.5 mb-3">
                <span className="w-7 h-7 rounded-full bg-[#4B20A5] text-white text-xs font-bold flex items-center justify-center tabular-nums">
                  5
                </span>
                <h3 className="font-display text-sm font-bold text-[#1E0B4B]">Download or Email</h3>
              </div>
              <p className="text-xs text-[#5B4B86] mb-4">
                Download selected photos, export a full ZIP archive, or send to Gmail.
              </p>
              <div className="mt-auto space-y-2">
                <div className="rounded-lg bg-white border border-[#E5DCFA] px-3 py-2 flex items-center gap-2.5">
                  <Download className="w-4 h-4 text-[#4B20A5] shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-[#1E0B4B]">Download All (ZIP)</div>
                    <div className="text-[11px] text-[#6B5A96]">Single compressed archive</div>
                  </div>
                </div>
                <div className="rounded-lg bg-white border border-[#E5DCFA] px-3 py-2 flex items-center gap-2.5">
                  <Mail className="w-4 h-4 text-[#7950D8] shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-[#1E0B4B]">Send to Gmail</div>
                    <div className="text-[11px] text-[#6B5A96]">OTP-verified delivery</div>
                  </div>
                </div>
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="text-[11px] font-semibold text-emerald-800">ZIP &amp; Email Tracked</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Multi-Agent Architecture Section */}
      <section id="architecture" className="mx-auto max-w-[1280px] px-6 py-16">
        <div className="rounded-2xl border border-[#DFD4F8] bg-white p-6 sm:p-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
            <div>
              <h2 className="font-display text-2xl font-bold text-[#1E0B4B]">
                Multi-Agent Orchestration Architecture
              </h2>
              <p className="text-sm text-[#5B4B86] mt-1">
                A central Supervisor Agent coordinates specialized Vision, Liveness, Authorization, Matching, Gallery, Delivery, Analytics, and Security agents with persistent audit logging.
              </p>
            </div>
            <Link
              to="/login"
              className="inline-flex items-center gap-2 rounded-lg border border-[#D7C9F7] bg-[#FAF8FF] px-4 py-2 text-xs font-semibold text-[#4B20A5] hover:bg-[#EFE9FE] transition-colors whitespace-nowrap shrink-0"
            >
              <Workflow className="w-4 h-4" />
              Inspect Live Agent Monitor
            </Link>
          </div>

          {/* Supervisor Node */}
          <div className="flex justify-center mb-6">
            <div className="rounded-xl border border-[#C6B1F6] bg-[#F3EEFF] px-6 py-3.5 text-center max-w-md w-full">
              <div className="font-display text-sm font-bold text-[#240E56]">
                Supervisor Agent
              </div>
              <div className="text-xs text-[#5B4B86] mt-0.5">
                Coordinates stateful workflow routing, retries, and failure isolation
              </div>
            </div>
          </div>

          {/* Specialized Agents Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {[
              { icon: ScanFace, title: 'Vision Agent', desc: 'Detects faces, checks sharpness, and extracts 128-d normalized embeddings.' },
              { icon: Camera, title: 'Liveness Agent', desc: 'Generates randomized head-pose challenges and evaluates anti-spoof signals.' },
              { icon: ShieldCheck, title: 'Authorization Agent', desc: 'Evaluates deterministic consent, liveness, and confidence gates (GREEN/RED/YELLOW).' },
              { icon: Database, title: 'Matching Agent', desc: 'Performs strictly event-isolated cosine similarity vector search.' },
              { icon: Users, title: 'Gallery Agent', desc: 'Curates authorized personal albums with pagination and selection.' },
              { icon: Mail, title: 'Delivery Agent', desc: 'Builds ZIP archives and dispatches OTP-verified email delivery.' },
              { icon: Workflow, title: 'Analytics Agent', desc: 'Tracks event conversions, downloads, and email delivery rates.' },
              { icon: Lock, title: 'Security & Audit Agent', desc: 'Logs blocked attempts, flags anomalies, and enforces audit trails.' },
            ].map((agent) => {
              const Icon = agent.icon;
              return (
                <div
                  key={agent.title}
                  className="rounded-xl border border-[#E5DCFA] bg-[#FAF8FF] p-4 flex flex-col gap-1.5"
                >
                  <div className="flex items-center gap-2 text-[#4B20A5]">
                    <Icon className="w-4 h-4 shrink-0" />
                    <h3 className="font-display text-sm font-bold text-[#1E0B4B]">{agent.title}</h3>
                  </div>
                  <p className="text-xs text-[#5B4B86] leading-relaxed">{agent.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Privacy & Security Section */}
      <section id="security" className="border-t border-[#E5DCFA] bg-white py-16">
        <div className="mx-auto max-w-[1280px] px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-5">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1E0B4B]">
              Biometric Privacy &amp; Event Isolation by Design
            </h2>
            <p className="mt-3 text-sm text-[#5B4B86] leading-relaxed">
              Wedding guests only share the minimal live camera stills needed to verify presence and match within a single event. No cross-event facial tracking, no continuous recording, and instant self-service biometric deletion.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                to="/event/WED2026001"
                className="rounded-xl bg-[#4B20A5] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] transition-colors"
              >
                Try Event WED2026001
              </Link>
              <Link
                to="/login"
                className="rounded-xl border border-[#D7C9F7] px-5 py-2.5 text-sm font-semibold text-[#4B20A5] hover:bg-[#F8F5FF] transition-colors"
              >
                Admin Login
              </Link>
            </div>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {[
              {
                title: 'Informed Consent Before Camera',
                body: 'Camera permissions are never requested until the attendee explicitly agrees to biometric matching and retention terms.',
              },
              {
                title: 'Active + Passive Anti-Spoofing',
                body: 'Randomized head-pose challenges paired with sharpness, glare, and multi-face checks block printed or phone-screen spoofs.',
              },
              {
                title: 'Authorized Preview Endpoints',
                body: 'Wedding photographs and reference thumbnails are served only via verified session or admin tokens — never public bucket URLs.',
              },
              {
                title: 'Retention & One-Click Deletion',
                body: 'Event-specific retention policies and guest-initiated biometric deletion permanently purge thumbnails and embeddings.',
              },
            ].map((item) => (
              <div key={item.title} className="rounded-xl border border-[#E5DCFA] bg-[#FAF8FF] p-5">
                <h3 className="font-display text-sm font-bold text-[#1E0B4B]">{item.title}</h3>
                <p className="text-xs text-[#5B4B86] mt-1.5 leading-relaxed">{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-[#E5DCFA] bg-[#F8F5FF] py-8">
        <div className="mx-auto max-w-[1280px] px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#6B5A96]">
          <BrandLogo />
          <div className="flex items-center gap-6">
            <Link to="/event/WED2026001" className="hover:text-[#4B20A5]">Demo Event</Link>
            <Link to="/login" className="hover:text-[#4B20A5]">Admin Console</Link>
            <span>© 2026 WedSnap AI · Scan · Verify · Relive Your Special Moments</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
