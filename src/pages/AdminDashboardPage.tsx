import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarHeart,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Eye,
  Image as ImageIcon,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  UploadCloud,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BrandLogo } from '../components/BrandLogo';
import { useAuth } from '../context/AuthContext';
import type {
  AccessLogRecord,
  AgentLogRecord,
  AnalyticsOverview,
  AttendeeRecord,
  EmailLogRecord,
  PhotoRecord,
  SecurityAlertRecord,
  WeddingEvent,
} from '../types/wedsnap';

type AdminTab =
  | 'dashboard'
  | 'events'
  | 'attendees'
  | 'photos'
  | 'access_logs'
  | 'agents'
  | 'database'
  | 'analytics'
  | 'settings';

export default function AdminDashboardPage() {
  const { user, token, logout, authFetch } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [mobileMenu, setMobileMenu] = useState(false);

  // Core data states
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [events, setEvents] = useState<WeddingEvent[]>([]);
  const [attendees, setAttendees] = useState<AttendeeRecord[]>([]);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [accessLogs, setAccessLogs] = useState<AccessLogRecord[]>([]);
  const [agents, setAgents] = useState<Array<{ name: string; role: string; latest: AgentLogRecord | null }>>([]);
  const [agentLogs, setAgentLogs] = useState<AgentLogRecord[]>([]);
  const [alerts, setAlerts] = useState<SecurityAlertRecord[]>([]);
  const [emailLogs, setEmailLogs] = useState<EmailLogRecord[]>([]);
  const [dbSummary, setDbSummary] = useState<{
    tableCounts: Array<{ table: string; rows: number }>;
    dbSizeBytes: number;
    recentQueue: Array<Record<string, unknown>>;
  } | null>(null);
  const [analyticsCharts, setAnalyticsCharts] = useState<{
    eventBreakdown: Array<Record<string, unknown>>;
    verificationMix: Array<{ name: string; value: number }>;
    actionMix: Array<{ name: string; count: number }>;
  } | null>(null);

  // Filters & interactive modals
  const [logSearch, setLogSearch] = useState('');
  const [logActionFilter, setLogActionFilter] = useState('');
  const [attendeeSearch, setAttendeeSearch] = useState('');
  const [photoEventFilter, setPhotoEventFilter] = useState('');
  const [agentFilter, setAgentFilter] = useState('');

  // Create Event modal
  const [showCreateEvent, setShowCreateEvent] = useState(false);
  const [newEvent, setNewEvent] = useState({
    eventName: '',
    coupleNames: '',
    eventDate: '2026-12-28',
    venue: '',
    description: '',
    retentionDays: 30,
  });

  // QR Modal
  const [qrModal, setQrModal] = useState<{ eventName: string; attendeeUrl: string; qrDataUrl: string } | null>(null);

  // Session Inspector Drawer
  const [inspectSession, setInspectSession] = useState<{
    log: AccessLogRecord;
    session: Record<string, unknown>;
    downloads: Array<Record<string, unknown>>;
    emails: Array<Record<string, unknown>>;
    matches: Array<Record<string, unknown>>;
  } | null>(null);

  // Bulk Upload state
  const [uploadEventId, setUploadEventId] = useState('');
  const [uploadProgress, setUploadProgress] = useState('');
  const [uploading, setUploading] = useState(false);

  // Settings & RBAC users
  const [settingsForm, setSettingsForm] = useState({
    similarityThreshold: 0.72,
    livenessMinScore: 0.7,
    maxVerificationRetries: 3,
    retentionDays: 30,
    requireEmailOtp: true,
    enableGeminiVisionAssist: true,
    enableOllamaVision: true,
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    ollamaVisionModel: 'llama3.2-vision',
  });
  const [envStatus, setEnvStatus] = useState<{
    smtpConfigured: boolean;
    localAiStatus?: { ready: boolean; backend: string; provider: string };
    ollamaHealth?: {
      reachable: boolean;
      baseUrl: string;
      selectedModel: string;
      modelInstalled: boolean;
      availableModels: string[];
      error?: string;
    };
  }>({ smtpConfigured: false });
  const [testingOllama, setTestingOllama] = useState(false);
  const [bannerMsg, setBannerMsg] = useState('');

  const loadAll = useCallback(async () => {
    if (!token) return;
    const [ovRes, evRes, logRes, agRes, exRes] = await Promise.all([
      authFetch('/api/analytics/overview'),
      authFetch('/api/events'),
      authFetch(`/api/analytics/access-logs?search=${encodeURIComponent(logSearch)}&action=${encodeURIComponent(logActionFilter)}`),
      authFetch('/api/agents'),
      authFetch(`/api/agents/executions?agent=${encodeURIComponent(agentFilter)}`),
    ]);

    if (ovRes.ok) setOverview(await ovRes.json());
    if (evRes.ok) {
      const d = await evRes.json();
      setEvents(d.events || []);
    }
    if (logRes.ok) {
      const d = await logRes.json();
      setAccessLogs(d.logs || []);
    }
    if (agRes.ok) {
      const d = await agRes.json();
      setAgents(d.agents || []);
    }
    if (exRes.ok) {
      const d = await exRes.json();
      setAgentLogs(d.executions || []);
    }
  }, [token, authFetch, logSearch, logActionFilter, agentFilter]);

  const loadTabSpecific = useCallback(async () => {
    if (!token) return;
    if (tab === 'attendees') {
      const r = await authFetch(`/api/attendees?search=${encodeURIComponent(attendeeSearch)}`);
      if (r.ok) setAttendees((await r.json()).attendees || []);
    } else if (tab === 'photos') {
      const r = await authFetch(`/api/photos?eventId=${encodeURIComponent(photoEventFilter)}`);
      if (r.ok) setPhotos((await r.json()).photos || []);
    } else if (tab === 'access_logs') {
      const r = await authFetch('/api/admin/security-alerts');
      if (r.ok) setAlerts((await r.json()).alerts || []);
    } else if (tab === 'database') {
      const r = await authFetch('/api/admin/database-summary');
      if (r.ok) setDbSummary(await r.json());
    } else if (tab === 'analytics') {
      const [cRes, eRes] = await Promise.all([
        authFetch('/api/analytics/events'),
        authFetch('/api/admin/email-logs'),
      ]);
      if (cRes.ok) setAnalyticsCharts(await cRes.json());
      if (eRes.ok) setEmailLogs((await eRes.json()).emails || []);
    } else if (tab === 'settings') {
      const sRes = await authFetch('/api/admin/settings');
      if (sRes.ok) {
        const d = await sRes.json();
        if (d.config) setSettingsForm((prev) => ({ ...prev, ...d.config }));
        setEnvStatus({
          smtpConfigured: d.smtpConfigured,
          localAiStatus: d.localAiStatus,
          ollamaHealth: d.ollamaHealth,
        });
      }
    }
  }, [token, tab, authFetch, attendeeSearch, photoEventFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void loadTabSpecific();
  }, [loadTabSpecific]);

  useEffect(() => {
    if (events.length > 0 && !events.some((ev) => ev.id === uploadEventId)) {
      setUploadEventId(events[0].id);
    }
  }, [events, uploadEventId]);

  if (!user || !token || user.email.trim().toLowerCase() !== 'sagargowda7104@gmail.com' || user.role !== 'super_admin') {
    return <Navigate to="/login" replace />;
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard; roles: string[] }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ['super_admin', 'event_admin', 'photographer'] },
    { id: 'events', label: 'Events', icon: CalendarHeart, roles: ['super_admin', 'event_admin', 'photographer'] },
    { id: 'attendees', label: 'Attendees', icon: Users, roles: ['super_admin', 'event_admin'] },
    { id: 'photos', label: 'Photos', icon: ImageIcon, roles: ['super_admin', 'event_admin', 'photographer'] },
    { id: 'access_logs', label: 'Access Logs', icon: ShieldAlert, roles: ['super_admin', 'event_admin'] },
    { id: 'agents', label: 'Agent Monitor', icon: Workflow, roles: ['super_admin', 'event_admin'] },
    { id: 'database', label: 'Database Manager', icon: Database, roles: ['super_admin', 'event_admin'] },
    { id: 'analytics', label: 'Analytics', icon: BarChart3, roles: ['super_admin', 'event_admin'] },
    { id: 'settings', label: 'Settings', icon: Settings, roles: ['super_admin', 'event_admin'] },
  ];

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newEvent),
    });
    if (res.ok) {
      setShowCreateEvent(false);
      setNewEvent({ eventName: '', coupleNames: '', eventDate: '2026-12-28', venue: '', description: '', retentionDays: 30 });
      setBannerMsg('Wedding event created.');
      void loadAll();
    }
  };

  const handleToggleEventRegistration = async (ev: WeddingEvent) => {
    await authFetch(`/api/events/${ev.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        registrationEnabled: !ev.registration_enabled,
        status: ev.registration_enabled ? 'paused' : 'active',
      }),
    });
    void loadAll();
  };

  const handleDeleteEvent = async (evId: string) => {
    await authFetch(`/api/events/${evId}`, { method: 'DELETE' });
    setBannerMsg(`Event ${evId} archived.`);
    void loadAll();
  };

  const openQrModal = async (evId: string) => {
    const res = await authFetch(`/api/events/${evId}/qr`);
    if (res.ok) {
      setQrModal(await res.json());
    }
  };

  const handleBulkUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const targetEventId = events.some((ev) => ev.id === uploadEventId)
      ? uploadEventId
      : events[0]?.id || '';
    if (!targetEventId) {
      setUploadProgress('Please create a wedding event first before uploading photos.');
      return;
    }

    setUploading(true);
    setUploadProgress(`Uploading & indexing ${files.length} photograph(s) via Vision Agent...`);
    const form = new FormData();
    form.append('eventId', targetEventId);
    Array.from(files).forEach((f) => form.append('photos', f));

    try {
      const res = await authFetch(`/api/photos/upload?eventId=${encodeURIComponent(targetEventId)}`, {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed.');
      setUploadProgress(
        `Processed ${data.photos.length} photo(s) · Indexed ${data.totalFacesIndexed} face embedding(s).`
      );
      void loadAll();
      void loadTabSpecific();
    } catch (err) {
      setUploadProgress(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleInspectSession = async (log: AccessLogRecord) => {
    if (!log.session_id) return;
    const res = await authFetch(`/api/analytics/access-logs/${log.session_id}`);
    if (res.ok) {
      const d = await res.json();
      setInspectSession({ log, ...d });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settingsForm),
    });
    if (res.ok) {
      const d = await res.json();
      if (d.config) setSettingsForm((prev) => ({ ...prev, ...d.config }));
      if (d.ollamaHealth) setEnvStatus((prev) => ({ ...prev, ollamaHealth: d.ollamaHealth }));
      setBannerMsg('Recognition & security settings saved.');
    }
  };

  const handleTestOllama = async () => {
    setTestingOllama(true);
    try {
      const res = await authFetch('/api/admin/ollama/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: settingsForm.ollamaBaseUrl,
          model: settingsForm.ollamaVisionModel,
        }),
      });
      if (res.ok) {
        const d = await res.json();
        if (d.ollamaHealth) {
          setEnvStatus((prev) => ({ ...prev, ollamaHealth: d.ollamaHealth }));
        }
      }
    } finally {
      setTestingOllama(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const actionPill = (action: string) => {
    if (action === 'Viewed') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    if (action === 'Downloaded') return 'bg-sky-50 text-sky-700 border-sky-200';
    if (action === 'Emailed') return 'bg-violet-50 text-violet-700 border-violet-200';
    return 'bg-rose-50 text-rose-700 border-rose-200';
  };

  return (
    <div className="min-h-screen bg-[#F8F5FF] text-[#1A103D] flex">
      {/* Dark Purple Sidebar matching Reference Design */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-60 bg-[#240E56] text-white flex flex-col transition-transform lg:static lg:translate-x-0 ${
          mobileMenu ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
          <Link to="/" className="whitespace-nowrap">
            <BrandLogo inverted />
          </Link>
          <button
            type="button"
            onClick={() => setMobileMenu(false)}
            className="lg:hidden text-white/75 hover:text-white"
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems
            .filter((item) => item.roles.includes(user.role))
            .map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setMobileMenu(false);
                  }}
                  className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#6E3FD3] text-white'
                      : 'text-white/75 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
        </nav>

        <div className="border-t border-white/10 p-4 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-white truncate">{user.fullName}</div>
            <div className="text-[11px] text-[#D7C9F7] truncate">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 py-2 text-xs font-semibold text-white hover:bg-white/15 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract */}
        <header className="bg-white border-b border-[#E5DCFA] px-5 sm:px-7 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenu(true)}
              className="lg:hidden rounded-lg border border-[#D7C9F7] p-2 text-[#4B20A5]"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm font-semibold text-[#1E0B4B] truncate capitalize">
              Admin Console / {tab.replace('_', ' ')}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <Link
              to={`/event/${events[0]?.id || 'WED2026001'}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D7C9F7] px-3 py-1.5 text-xs font-semibold text-[#4B20A5] hover:bg-[#FAF8FF] whitespace-nowrap"
            >
              Guest Page
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
            <button
              type="button"
              onClick={() => {
                void loadAll();
                void loadTabSpecific();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4B20A5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3A1785] cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-7 space-y-6 max-w-[1400px] w-full mx-auto">
          {bannerMsg && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 flex items-center justify-between">
              <span>{bannerMsg}</span>
              <button type="button" onClick={() => setBannerMsg('')} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* TAB 1: DASHBOARD OVERVIEW */}
          {tab === 'dashboard' && (
            <div className="space-y-6">
              {/* 4 Main KPI Cards matching Reference Image */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    label: 'Total Attendees',
                    value: overview?.totalAttendees ?? 0,
                    sub: `${overview?.totalEvents ?? 0} active wedding events`,
                    icon: Users,
                    tone: 'bg-indigo-50 text-indigo-700',
                  },
                  {
                    label: 'Total Photos',
                    value: overview?.totalPhotos ?? 0,
                    sub: `${overview?.totalEmbeddings ?? 0} indexed face vectors`,
                    icon: ImageIcon,
                    tone: 'bg-sky-50 text-sky-700',
                  },
                  {
                    label: 'Successful Accesses',
                    value: overview?.successfulAccesses ?? 0,
                    sub: `${overview?.failedVerifications ?? 0} blocked · ${overview?.uncertainVerifications ?? 0} uncertain`,
                    icon: CheckCircle2,
                    tone: 'bg-emerald-50 text-emerald-700',
                  },
                  {
                    label: 'Emails Sent',
                    value: overview?.emailsSent ?? 0,
                    sub: `${overview?.totalDownloads ?? 0} ZIP downloads generated`,
                    icon: Mail,
                    tone: 'bg-amber-50 text-amber-700',
                  },
                ].map((kpi) => {
                  const Icon = kpi.icon;
                  return (
                    <div
                      key={kpi.label}
                      className="rounded-2xl border border-[#DFD4F8] bg-white p-5 flex items-start justify-between gap-3"
                    >
                      <div>
                        <div className="text-xs font-medium text-[#6B5A96]">{kpi.label}</div>
                        <div className="font-display text-3xl font-extrabold text-[#1E0B4B] mt-1 tabular-nums">
                          {kpi.value.toLocaleString()}
                        </div>
                        <div className="text-[11px] text-[#6B5A96] mt-1 tabular-nums">{kpi.sub}</div>
                      </div>
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${kpi.tone}`}>
                        <Icon className="w-5 h-5" />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Recent Access Logs Table */}
              <div className="rounded-2xl border border-[#DFD4F8] bg-white overflow-hidden">
                <div className="px-6 py-4 border-b border-[#E5DCFA] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#1E0B4B]">
                      Recent Access Logs
                    </h2>
                    <p className="text-xs text-[#6B5A96]">
                      Includes consented verification reference thumbnails and authorization status
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('access_logs')}
                    className="text-xs font-semibold text-[#4B20A5] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    View All →
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FAF8FF] text-[#5B4B86] border-b border-[#E5DCFA]">
                      <tr>
                        <th className="px-5 py-3 font-semibold">Name</th>
                        <th className="px-5 py-3 font-semibold">Email</th>
                        <th className="px-5 py-3 font-semibold">Ref Photo</th>
                        <th className="px-5 py-3 font-semibold">Event</th>
                        <th className="px-5 py-3 font-semibold">Time</th>
                        <th className="px-5 py-3 font-semibold">Action</th>
                        <th className="px-5 py-3 font-semibold text-right">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE9FE]">
                      {accessLogs.slice(0, 8).map((log) => (
                        <tr key={log.id} className="hover:bg-[#FAF8FF]">
                          <td className="px-5 py-3 font-semibold text-[#1E0B4B]">{log.attendee_name}</td>
                          <td className="px-5 py-3 text-[#5B4B86]">{log.attendee_email}</td>
                          <td className="px-5 py-3">
                            {log.reference_thumb_path && log.session_id ? (
                              <img
                                src={`/api/admin/reference-thumb/${log.session_id}?token=${encodeURIComponent(token)}`}
                                alt={`Reference for ${log.attendee_name}`}
                                className="w-8 h-8 rounded-lg object-cover border border-[#D7C9F7]"
                              />
                            ) : (
                              <span className="text-[11px] text-[#8E7FB5]">None</span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-[#4A3B76]">{log.event_name || log.event_id}</td>
                          <td className="px-5 py-3 font-mono text-[11px] text-[#6B5A96] tabular-nums">
                            {log.created_at}
                          </td>
                          <td className="px-5 py-3">
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${actionPill(
                                log.action
                              )}`}
                            >
                              {log.action}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-right">
                            {log.session_id && (
                              <button
                                type="button"
                                onClick={() => handleInspectSession(log)}
                                className="inline-flex items-center gap-1 text-[#4B20A5] font-semibold hover:underline cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                Details
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Multi-Agent Snapshot */}
              <div className="rounded-2xl border border-[#DFD4F8] bg-white p-6">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-display text-base font-bold text-[#1E0B4B]">
                    Multi-Agent Orchestration Snapshot
                  </h2>
                  <button
                    type="button"
                    onClick={() => setTab('agents')}
                    className="text-xs font-semibold text-[#4B20A5] hover:underline cursor-pointer"
                  >
                    Open Agent Monitor →
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  {agents.slice(0, 5).map((ag) => (
                    <div key={ag.name} className="rounded-xl border border-[#E5DCFA] bg-[#FAF8FF] p-3.5">
                      <div className="text-xs font-bold text-[#1E0B4B]">{ag.name}</div>
                      <div className="text-[11px] text-[#6B5A96] mt-0.5 line-clamp-2">
                        {ag.latest?.output_summary || ag.role}
                      </div>
                      {ag.latest && (
                        <div className="mt-2 font-mono text-[10px] text-[#4B20A5] tabular-nums">
                          {ag.latest.duration_ms} ms · {ag.latest.is_simulated ? 'Simulated' : 'Live'}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: EVENTS MANAGEMENT */}
          {tab === 'events' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-xl font-bold text-[#1E0B4B]">Wedding Events</h1>
                  <p className="text-xs text-[#6B5A96]">
                    Create events, generate unique attendee QR codes, and manage event access
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateEvent(true)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#4B20A5] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#3A1785] cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Create Event
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {events.map((ev) => (
                  <div key={ev.id} className="rounded-2xl border border-[#DFD4F8] bg-white overflow-hidden">
                    <div className="h-36 bg-[#240E56] relative">
                      <img
                        src={ev.cover_image || '/src/assets/images/wedding_hero_ceremony_1797421558984.jpg'}
                        alt={ev.event_name}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#1A0842]/85 to-transparent" />
                      <div className="absolute bottom-3 left-4 right-4 text-white flex items-end justify-between">
                        <div>
                          <div className="font-mono text-[11px] text-[#E9DFFF]">{ev.id}</div>
                          <h3 className="font-display text-lg font-bold">{ev.event_name}</h3>
                        </div>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            ev.registration_enabled
                              ? 'bg-emerald-500/90 text-white'
                              : 'bg-amber-500/90 text-white'
                          }`}
                        >
                          {ev.registration_enabled ? 'Active' : 'Paused'}
                        </span>
                      </div>
                    </div>

                    <div className="p-5 space-y-3">
                      <div className="text-xs text-[#5B4B86]">
                        <strong>{ev.couple_names}</strong> · {ev.event_date} · {ev.venue}
                      </div>
                      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#FAF8FF] border border-[#E5DCFA] p-3 text-center text-xs">
                        <div>
                          <div className="font-bold text-[#1E0B4B] tabular-nums">{ev.photo_count ?? 0}</div>
                          <div className="text-[11px] text-[#6B5A96]">Photos</div>
                        </div>
                        <div>
                          <div className="font-bold text-[#1E0B4B] tabular-nums">{ev.embedding_count ?? 0}</div>
                          <div className="text-[11px] text-[#6B5A96]">Faces</div>
                        </div>
                        <div>
                          <div className="font-bold text-[#1E0B4B] tabular-nums">{ev.attendee_count ?? 0}</div>
                          <div className="text-[11px] text-[#6B5A96]">Attendees</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => openQrModal(ev.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#4B20A5] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          QR Code
                        </button>
                        <Link
                          to={`/event/${ev.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#D7C9F7] px-3 py-1.5 text-xs font-semibold text-[#4B20A5]"
                        >
                          Guest Page
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleToggleEventRegistration(ev)}
                          className="rounded-lg border border-[#D7C9F7] px-3 py-1.5 text-xs font-semibold text-[#1E0B4B] cursor-pointer"
                        >
                          {ev.registration_enabled ? 'Pause Access' : 'Enable Access'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteEvent(ev.id)}
                          className="ml-auto text-rose-700 hover:underline text-xs font-semibold cursor-pointer"
                        >
                          Archive
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: ATTENDEES MANAGEMENT */}
          {tab === 'attendees' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-xl font-bold text-[#1E0B4B]">Attendee Management</h1>
                  <p className="text-xs text-[#6B5A96]">
                    Manage guest consent, verification status, gallery access, and biometric deletion
                  </p>
                </div>
                <div className="flex items-center rounded-xl border border-[#D7C9F7] bg-white px-3 py-2 w-full sm:w-72">
                  <Search className="w-4 h-4 text-[#7950D8] mr-2" />
                  <input
                    type="text"
                    value={attendeeSearch}
                    onChange={(e) => setAttendeeSearch(e.target.value)}
                    placeholder="Search name or email..."
                    className="w-full text-xs outline-none"
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-[#DFD4F8] bg-white overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF8FF] text-[#5B4B86] border-b border-[#E5DCFA]">
                    <tr>
                      <th className="px-5 py-3 font-semibold">Attendee</th>
                      <th className="px-5 py-3 font-semibold">Event</th>
                      <th className="px-5 py-3 font-semibold">Consent</th>
                      <th className="px-5 py-3 font-semibold">Email OTP</th>
                      <th className="px-5 py-3 font-semibold">Matched Photos</th>
                      <th className="px-5 py-3 font-semibold">Status</th>
                      <th className="px-5 py-3 font-semibold text-right">Controls</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9FE]">
                    {attendees.map((a) => (
                      <tr key={a.id}>
                        <td className="px-5 py-3">
                          <div className="font-semibold text-[#1E0B4B]">{a.full_name}</div>
                          <div className="text-[11px] text-[#6B5A96]">{a.email}</div>
                        </td>
                        <td className="px-5 py-3 text-[#4A3B76]">{a.event_name || a.event_id}</td>
                        <td className="px-5 py-3 capitalize">{a.consent_status}</td>
                        <td className="px-5 py-3">
                          {a.email_verified ? (
                            <span className="text-emerald-700 font-semibold">Verified</span>
                          ) : (
                            <span className="text-amber-700">Pending</span>
                          )}
                        </td>
                        <td className="px-5 py-3 font-mono tabular-nums">{a.matched_photos ?? 0}</td>
                        <td className="px-5 py-3">
                          {a.disabled ? (
                            <span className="text-rose-700 font-semibold">Disabled</span>
                          ) : (
                            <span className="text-emerald-700 font-semibold">Active</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right space-x-3">
                          <button
                            type="button"
                            onClick={async () => {
                              await authFetch(`/api/attendees/${a.id}/toggle`, { method: 'PATCH' });
                              void loadTabSpecific();
                            }}
                            className="font-semibold text-[#4B20A5] hover:underline cursor-pointer"
                          >
                            {a.disabled ? 'Enable' : 'Disable'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await authFetch(`/api/attendees/${a.id}`, { method: 'DELETE' });
                              void loadTabSpecific();
                              void loadAll();
                            }}
                            className="font-semibold text-rose-700 hover:underline cursor-pointer"
                          >
                            Purge Biometrics
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: BULK PHOTO UPLOAD & INDEXING */}
          {tab === 'photos' && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-[#DFD4F8] bg-white p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
                  <div>
                    <h1 className="font-display text-xl font-bold text-[#1E0B4B]">
                      Bulk Photo Upload &amp; Face Indexing
                    </h1>
                    <p className="text-xs text-[#6B5A96]">
                      Uploaded wedding photographs automatically run through the Vision Agent for face detection &amp; vector indexing
                    </p>
                  </div>
                  <select
                    value={uploadEventId}
                    onChange={(e) => setUploadEventId(e.target.value)}
                    className="rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-xs font-semibold text-[#1E0B4B]"
                  >
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.event_name} ({ev.id})
                      </option>
                    ))}
                  </select>
                </div>

                <label
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleBulkUpload(e.dataTransfer.files);
                  }}
                  className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#C6B1F6] bg-[#FAF8FF] p-8 text-center cursor-pointer hover:bg-[#F3EEFF] transition-colors"
                >
                  <UploadCloud className="w-9 h-9 text-[#4B20A5] mb-2" />
                  <span className="text-sm font-bold text-[#1E0B4B]">
                    {uploading ? 'Processing Upload Batch...' : 'Drag & drop wedding photos here, or click to select'}
                  </span>
                  <span className="text-xs text-[#6B5A96] mt-1">
                    Supports JPEG, PNG, WebP (up to 30 files per batch)
                  </span>
                  <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => {
                      void handleBulkUpload(e.target.files);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                </label>

                {uploadProgress && (
                  <div className="mt-3 rounded-xl border border-[#DFD4F8] bg-[#FAF8FF] px-4 py-2.5 text-xs font-semibold text-[#4B20A5]">
                    {uploadProgress}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold text-[#1E0B4B]">
                  Indexed Photo Library ({photos.length})
                </h2>
                <select
                  value={photoEventFilter}
                  onChange={(e) => setPhotoEventFilter(e.target.value)}
                  className="rounded-xl border border-[#D7C9F7] bg-white px-3 py-1.5 text-xs"
                >
                  <option value="">All Events</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.event_name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {photos.map((p) => (
                  <div key={p.id} className="rounded-2xl border border-[#DFD4F8] bg-white overflow-hidden">
                    <div className="aspect-[4/3] bg-[#EFE9FE]">
                      <img
                        src={`/api/photos/${p.id}/authorized-preview?token=${encodeURIComponent(token)}`}
                        alt={p.filename}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="p-4 text-xs space-y-2">
                      <div className="font-bold text-[#1E0B4B] truncate">{p.filename}</div>
                      <div className="text-[#6B5A96] flex items-center justify-between tabular-nums">
                        <span>{p.event_name || p.event_id}</span>
                        <span>{p.face_count} face(s)</span>
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-[#EFE9FE]">
                        <span className="font-semibold text-emerald-700 capitalize">{p.processing_status}</span>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={async () => {
                              await authFetch(`/api/photos/${p.id}/reprocess`, { method: 'POST' });
                              void loadTabSpecific();
                            }}
                            className="font-semibold text-[#4B20A5] hover:underline cursor-pointer"
                          >
                            Reprocess
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await authFetch(`/api/photos/${p.id}`, { method: 'DELETE' });
                              void loadTabSpecific();
                              void loadAll();
                            }}
                            className="text-rose-700 hover:underline font-semibold cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 5: ACCESS LOGS & SECURITY ALERTS */}
          {tab === 'access_logs' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-xl font-bold text-[#1E0B4B]">
                    Access Logs &amp; Liveness Audit
                  </h1>
                  <p className="text-xs text-[#6B5A96]">
                    Every gallery access records attendee identity, consented reference thumbnail, liveness result, and action
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Filter name or email..."
                    className="rounded-xl border border-[#D7C9F7] bg-white px-3 py-2 text-xs outline-none"
                  />
                  <select
                    value={logActionFilter}
                    onChange={(e) => setLogActionFilter(e.target.value)}
                    className="rounded-xl border border-[#D7C9F7] bg-white px-3 py-2 text-xs"
                  >
                    <option value="">All Actions</option>
                    <option value="Viewed">Viewed</option>
                    <option value="Downloaded">Downloaded</option>
                    <option value="Emailed">Emailed</option>
                    <option value="Failed">Failed</option>
                  </select>
                </div>
              </div>

              <div className="rounded-2xl border border-[#DFD4F8] bg-white overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF8FF] text-[#5B4B86] border-b border-[#E5DCFA]">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Attendee</th>
                      <th className="px-4 py-3 font-semibold">Ref Thumb</th>
                      <th className="px-4 py-3 font-semibold">Event</th>
                      <th className="px-4 py-3 font-semibold">Liveness</th>
                      <th className="px-4 py-3 font-semibold">Decision</th>
                      <th className="px-4 py-3 font-semibold">Matches</th>
                      <th className="px-4 py-3 font-semibold">Action</th>
                      <th className="px-4 py-3 font-semibold">Timestamp</th>
                      <th className="px-4 py-3 font-semibold text-right">History</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9FE]">
                    {accessLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-[#FAF8FF]">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#1E0B4B]">{log.attendee_name}</div>
                          <div className="text-[11px] text-[#6B5A96]">{log.attendee_email}</div>
                        </td>
                        <td className="px-4 py-3">
                          {log.reference_thumb_path && log.session_id ? (
                            <img
                              src={`/api/admin/reference-thumb/${log.session_id}?token=${encodeURIComponent(token)}`}
                              alt="Reference"
                              className="w-9 h-9 rounded-lg object-cover border border-[#D7C9F7]"
                            />
                          ) : (
                            <span className="text-[11px] text-[#8E7FB5]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">{log.event_name || log.event_id}</td>
                        <td className="px-4 py-3 font-mono text-[11px]">{log.liveness_result}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`font-bold ${
                              log.auth_result === 'GREEN'
                                ? 'text-emerald-700'
                                : log.auth_result === 'YELLOW'
                                ? 'text-amber-700'
                                : 'text-rose-700'
                            }`}
                          >
                            {log.auth_result}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">{log.matched_count}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${actionPill(log.action)}`}>
                            {log.action}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-[#6B5A96] tabular-nums">
                          {log.created_at}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {log.session_id && (
                            <button
                              type="button"
                              onClick={() => handleInspectSession(log)}
                              className="font-semibold text-[#4B20A5] hover:underline cursor-pointer"
                            >
                              Inspect
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Security & Spoofing Alerts */}
              <div className="rounded-2xl border border-[#DFD4F8] bg-white p-6">
                <h2 className="font-display text-base font-bold text-[#1E0B4B] mb-3">
                  Liveness Flags &amp; Manual Review Queue
                </h2>
                <div className="space-y-2.5">
                  {alerts.map((al) => (
                    <div
                      key={al.id}
                      className="rounded-xl border border-[#E5DCFA] bg-[#FAF8FF] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div>
                        <div className="flex items-center gap-2 font-bold text-[#1E0B4B]">
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                          {al.alert_type} · <span className="uppercase">{al.severity}</span>
                        </div>
                        <p className="text-[#4A3B76] mt-1">{al.summary}</p>
                        <p className="text-[11px] text-[#6B5A96] font-mono mt-0.5">{al.created_at}</p>
                      </div>
                      {al.resolved ? (
                        <span className="text-emerald-700 font-semibold shrink-0">Resolved</span>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            await authFetch(`/api/admin/security-alerts/${al.id}/resolve`, { method: 'PATCH' });
                            void loadTabSpecific();
                          }}
                          className="rounded-lg border border-[#D7C9F7] bg-white px-3 py-1.5 font-semibold text-[#4B20A5] hover:bg-[#EFE9FE] cursor-pointer shrink-0"
                        >
                          Mark Reviewed
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: MULTI-AGENT MONITOR */}
          {tab === 'agents' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-xl font-bold text-[#1E0B4B]">
                  Multi-Agent Workflow Monitor
                </h1>
                <p className="text-xs text-[#6B5A96]">
                  Live execution status across the Supervisor Agent and 8 specialized agents
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {agents.map((ag) => (
                  <div key={ag.name} className="rounded-2xl border border-[#DFD4F8] bg-white p-4">
                    <div className="flex items-center justify-between">
                      <span className="font-display text-sm font-bold text-[#1E0B4B]">{ag.name}</span>
                      <Activity className="w-4 h-4 text-[#4B20A5]" />
                    </div>
                    <p className="text-[11px] text-[#6B5A96] mt-0.5">{ag.role}</p>
                    {ag.latest ? (
                      <div className="mt-3 rounded-xl bg-[#FAF8FF] border border-[#E5DCFA] p-2.5 text-[11px]">
                        <div className="font-semibold text-[#1E0B4B]">{ag.latest.output_summary}</div>
                        <div className="font-mono text-[#6B5A96] mt-1 tabular-nums">
                          {ag.latest.duration_ms} ms · {ag.latest.is_simulated ? 'Simulated' : 'Live Execution'}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 text-[11px] text-[#8E7FB5]">No executions recorded yet</div>
                    )}
                  </div>
                ))}
              </div>

              <div className="rounded-2xl border border-[#DFD4F8] bg-white overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#E5DCFA] flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold text-[#1E0B4B]">Execution History</h2>
                  <select
                    value={agentFilter}
                    onChange={(e) => setAgentFilter(e.target.value)}
                    className="rounded-lg border border-[#D7C9F7] px-3 py-1.5 text-xs"
                  >
                    <option value="">All Agents</option>
                    {agents.map((a) => (
                      <option key={a.name} value={a.name}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FAF8FF] text-[#5B4B86] border-b border-[#E5DCFA]">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Agent</th>
                        <th className="px-4 py-2.5 font-semibold">Task</th>
                        <th className="px-4 py-2.5 font-semibold">Mode</th>
                        <th className="px-4 py-2.5 font-semibold">Duration</th>
                        <th className="px-4 py-2.5 font-semibold">Output</th>
                        <th className="px-4 py-2.5 font-semibold">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE9FE]">
                      {agentLogs.map((row) => (
                        <tr key={row.id}>
                          <td className="px-4 py-2.5 font-semibold text-[#1E0B4B]">{row.agent_name}</td>
                          <td className="px-4 py-2.5 text-[#4A3B76]">{row.task_description}</td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`text-[11px] font-semibold ${
                                row.is_simulated ? 'text-amber-700' : 'text-emerald-700'
                              }`}
                            >
                              {row.is_simulated ? 'Simulated' : 'Live'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums">{row.duration_ms} ms</td>
                          <td className="px-4 py-2.5 text-[#4A3B76]">{row.output_summary}</td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-[#6B5A96] tabular-nums">
                            {row.created_at}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 7: DATABASE MANAGER (CONTROLLED READ-ONLY INSPECTOR) */}
          {tab === 'database' && dbSummary && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="font-display text-xl font-bold text-[#1E0B4B]">Database Manager</h1>
                  <p className="text-xs text-[#6B5A96]">
                    Normalized relational table counts, vector index counts, and async queue history (credentials &amp; raw vectors hidden)
                  </p>
                </div>
                <div className="rounded-xl border border-[#DFD4F8] bg-white px-4 py-2 text-xs font-mono tabular-nums">
                  DB Footprint: {(dbSummary.dbSizeBytes / 1024).toFixed(1)} KB
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                {dbSummary.tableCounts.map((tc) => (
                  <div key={tc.table} className="rounded-xl border border-[#DFD4F8] bg-white p-4">
                    <div className="font-mono text-xs text-[#6B5A96]">{tc.table}</div>
                    <div className="font-display text-2xl font-bold text-[#1E0B4B] mt-1 tabular-nums">
                      {tc.rows}
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-2xl border border-[#DFD4F8] bg-white p-5">
                <h2 className="font-display text-sm font-bold text-[#1E0B4B] mb-3">
                  Async Event Queue History
                </h2>
                <div className="space-y-2 text-xs">
                  {dbSummary.recentQueue.map((q) => (
                    <div
                      key={String(q.id)}
                      className="flex items-center justify-between rounded-lg bg-[#FAF8FF] border border-[#E5DCFA] px-3.5 py-2"
                    >
                      <span className="font-mono font-semibold text-[#4B20A5]">{String(q.topic)}</span>
                      <span className="text-[#5B4B86] truncate max-w-md">{String(q.payload_json)}</span>
                      <span className="font-mono text-[11px] text-emerald-700">{String(q.status)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 8: ANALYTICS & EMAIL LOGS */}
          {tab === 'analytics' && (
            <div className="space-y-6">
              <h1 className="font-display text-xl font-bold text-[#1E0B4B]">
                Event Analytics &amp; Email Delivery
              </h1>

              {analyticsCharts && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  <div className="lg:col-span-8 rounded-2xl border border-[#DFD4F8] bg-white p-5">
                    <h2 className="font-display text-sm font-bold text-[#1E0B4B] mb-4">
                      Event-Wise Photos, Verifications &amp; Emails
                    </h2>
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={analyticsCharts.eventBreakdown}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#EFE9FE" />
                          <XAxis dataKey="id" tick={{ fontSize: 11 }} />
                          <YAxis tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Bar dataKey="photos" name="Photos" fill="#4B20A5" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="verified" name="Verified" fill="#16A34A" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="blocked" name="Blocked" fill="#DC2626" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="emails" name="Emails" fill="#7950D8" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="lg:col-span-4 rounded-2xl border border-[#DFD4F8] bg-white p-5">
                    <h2 className="font-display text-sm font-bold text-[#1E0B4B] mb-4">
                      Verification Decisions
                    </h2>
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={analyticsCharts.verificationMix}
                            dataKey="value"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            outerRadius={78}
                            label
                          >
                            {analyticsCharts.verificationMix.map((entry) => (
                              <Cell
                                key={entry.name}
                                fill={
                                  entry.name === 'GREEN'
                                    ? '#16A34A'
                                    : entry.name === 'RED'
                                    ? '#DC2626'
                                    : '#D97706'
                                }
                              />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>
              )}

              <div className="rounded-2xl border border-[#DFD4F8] bg-white overflow-x-auto">
                <div className="px-5 py-3.5 border-b border-[#E5DCFA]">
                  <h2 className="font-display text-sm font-bold text-[#1E0B4B]">Email Delivery Tracker</h2>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF8FF] text-[#5B4B86] border-b border-[#E5DCFA]">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Recipient</th>
                      <th className="px-4 py-3 font-semibold">Event</th>
                      <th className="px-4 py-3 font-semibold">Photos</th>
                      <th className="px-4 py-3 font-semibold">Mode</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                      <th className="px-4 py-3 font-semibold">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE9FE]">
                    {emailLogs.map((em) => (
                      <tr key={em.id}>
                        <td className="px-4 py-3 font-semibold text-[#1E0B4B]">{em.recipient_email}</td>
                        <td className="px-4 py-3">{em.event_name || em.event_id}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">{em.photo_count}</td>
                        <td className="px-4 py-3 font-mono text-[11px]">{em.delivery_mode}</td>
                        <td className="px-4 py-3 font-semibold text-emerald-700 capitalize">{em.status}</td>
                        <td className="px-4 py-3 font-mono text-[11px] text-[#6B5A96] tabular-nums">
                          {em.created_at}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 9: SETTINGS & RBAC */}
          {tab === 'settings' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form
                onSubmit={handleSaveSettings}
                className="lg:col-span-6 rounded-2xl border border-[#DFD4F8] bg-white p-6 space-y-4"
              >
                <h1 className="font-display text-lg font-bold text-[#1E0B4B]">
                  Recognition &amp; Security Thresholds
                </h1>

                <div>
                  <label className="flex justify-between text-xs font-semibold text-[#1E0B4B] mb-1">
                    <span>Face Similarity Threshold</span>
                    <span className="font-mono tabular-nums">{settingsForm.similarityThreshold}</span>
                  </label>
                  <input
                    type="range"
                    min="0.50"
                    max="0.90"
                    step="0.02"
                    value={settingsForm.similarityThreshold}
                    onChange={(e) =>
                      setSettingsForm((p) => ({ ...p, similarityThreshold: Number(e.target.value) }))
                    }
                    className="w-full accent-[#4B20A5]"
                  />
                </div>

                <div>
                  <label className="flex justify-between text-xs font-semibold text-[#1E0B4B] mb-1">
                    <span>Minimum Liveness Anti-Spoof Score</span>
                    <span className="font-mono tabular-nums">{settingsForm.livenessMinScore}</span>
                  </label>
                  <input
                    type="range"
                    min="0.50"
                    max="0.90"
                    step="0.05"
                    value={settingsForm.livenessMinScore}
                    onChange={(e) =>
                      setSettingsForm((p) => ({ ...p, livenessMinScore: Number(e.target.value) }))
                    }
                    className="w-full accent-[#4B20A5]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold mb-1">Max Retry Attempts</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={settingsForm.maxVerificationRetries}
                      onChange={(e) =>
                        setSettingsForm((p) => ({ ...p, maxVerificationRetries: Number(e.target.value) }))
                      }
                      className="w-full rounded-xl border border-[#D7C9F7] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1">Default Retention (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={settingsForm.retentionDays}
                      onChange={(e) =>
                        setSettingsForm((p) => ({ ...p, retentionDays: Number(e.target.value) }))
                      }
                      className="w-full rounded-xl border border-[#D7C9F7] px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={settingsForm.enableGeminiVisionAssist}
                    onChange={(e) =>
                      setSettingsForm((p) => ({ ...p, enableGeminiVisionAssist: e.target.checked }))
                    }
                    className="accent-[#4B20A5]"
                  />
                  <span>Enable Local Neural Face AI Inspection (SSD MobileNetV1 + ResNet-34)</span>
                </label>

                <div className="rounded-xl border border-[#DFD4F8] bg-[#FAF8FF] p-3.5 space-y-3">
                  <label className="flex items-center gap-2.5 text-xs font-semibold text-[#1E0B4B]">
                    <input
                      type="checkbox"
                      checked={settingsForm.enableOllamaVision}
                      onChange={(e) =>
                        setSettingsForm((p) => ({ ...p, enableOllamaVision: e.target.checked }))
                      }
                      className="accent-[#4B20A5]"
                    />
                    <span>Enable Ollama Vision Hybrid Recognition (Free Open-Source LLM)</span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#4A3B76] mb-1">
                        Ollama Server URL
                      </label>
                      <input
                        type="url"
                        value={settingsForm.ollamaBaseUrl}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, ollamaBaseUrl: e.target.value }))
                        }
                        placeholder="http://127.0.0.1:11434"
                        className="w-full rounded-xl border border-[#D7C9F7] bg-white px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-[#4A3B76] mb-1">
                        Ollama Vision Model
                      </label>
                      <input
                        type="text"
                        value={settingsForm.ollamaVisionModel}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, ollamaVisionModel: e.target.value }))
                        }
                        placeholder="llama3.2-vision"
                        className="w-full rounded-xl border border-[#D7C9F7] bg-white px-3 py-2 text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5B4B86]">
                    <span>Supports llama3.2-vision, qwen2.5vl, llava, gemma3</span>
                    <button
                      type="button"
                      onClick={handleTestOllama}
                      disabled={testingOllama}
                      className="rounded-lg border border-[#C6B1F6] bg-white px-3 py-1 text-[11px] font-semibold text-[#4B20A5] hover:bg-[#F3EEFF] cursor-pointer disabled:opacity-60"
                    >
                      {testingOllama ? 'Testing Ollama...' : 'Test Ollama'}
                    </button>
                  </div>
                </div>

                <div className="rounded-xl bg-[#FAF8FF] border border-[#E5DCFA] p-3 text-xs space-y-1.5">
                  <div>
                    Primary Face Engine:{' '}
                    <strong className="text-emerald-700">
                      Local Neural AI ({envStatus.localAiStatus?.provider || 'face-api-resnet34-wasm'}) · Free &amp; Unlimited
                    </strong>
                  </div>
                  <div>
                    Ollama Hybrid Status:{' '}
                    {envStatus.ollamaHealth?.reachable ? (
                      envStatus.ollamaHealth.modelInstalled ? (
                        <strong className="text-emerald-700">
                          Connected ({envStatus.ollamaHealth.selectedModel} ready)
                        </strong>
                      ) : (
                        <strong className="text-amber-700">
                          Daemon connected, but model &ldquo;{envStatus.ollamaHealth.selectedModel}&rdquo; is not pulled
                        </strong>
                      )
                    ) : (
                      <strong className="text-[#5B4B86]">
                        Ollama daemon not detected on {envStatus.ollamaHealth?.baseUrl || settingsForm.ollamaBaseUrl} — using built-in ResNet-34 Face AI
                      </strong>
                    )}
                  </div>
                  <div>
                    SMTP Email Provider:{' '}
                    <strong>{envStatus.smtpConfigured ? 'Configured (Live)' : 'Dev Outbox Simulator'}</strong>
                  </div>
                </div>

                <button
                  type="submit"
                  className="rounded-xl bg-[#4B20A5] px-5 py-2.5 text-xs font-semibold text-white cursor-pointer"
                >
                  Save Settings
                </button>
              </form>

              <div className="lg:col-span-6 rounded-2xl border border-[#DFD4F8] bg-white p-6 space-y-4">
                <h2 className="font-display text-lg font-bold text-[#1E0B4B]">
                  Authorized Administrator
                </h2>
                <div className="rounded-xl border border-[#E5DCFA] bg-[#FAF8FF] p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B5A96]">Administrator</span>
                    <span className="font-semibold text-[#1E0B4B]">{user.fullName}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B5A96]">Authorized Email</span>
                    <span className="font-mono font-semibold text-[#4B20A5]">{user.email}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B5A96]">Access Policy</span>
                    <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                      Single-Admin Locked
                    </span>
                  </div>
                </div>
                <p className="text-xs text-[#5B4B86] leading-relaxed">
                  Single-admin mode is strictly enforced. Additional admin or staff accounts, public signups, and quick demo logins are permanently disabled on both the client and backend API.
                </p>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Create Event Modal */}
      {showCreateEvent && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateEvent}
            className="max-w-md w-full rounded-2xl bg-white p-6 space-y-3.5 border border-[#DFD4F8]"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#1E0B4B]">Create Wedding Event</h2>
              <button type="button" onClick={() => setShowCreateEvent(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              placeholder="Event Name (e.g. Rohan & Meera Wedding)"
              value={newEvent.eventName}
              onChange={(e) => setNewEvent((p) => ({ ...p, eventName: e.target.value }))}
              className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-xs"
            />
            <input
              type="text"
              required
              placeholder="Couple Names"
              value={newEvent.coupleNames}
              onChange={(e) => setNewEvent((p) => ({ ...p, coupleNames: e.target.value }))}
              className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="date"
                required
                value={newEvent.eventDate}
                onChange={(e) => setNewEvent((p) => ({ ...p, eventDate: e.target.value }))}
                className="w-full rounded-xl border border-[#D7C9F7] px-3 py-2 text-xs"
              />
              <input
                type="number"
                min={1}
                max={365}
                value={newEvent.retentionDays}
                onChange={(e) => setNewEvent((p) => ({ ...p, retentionDays: Number(e.target.value) }))}
                placeholder="Retention days"
                className="w-full rounded-xl border border-[#D7C9F7] px-3 py-2 text-xs"
              />
            </div>
            <input
              type="text"
              required
              placeholder="Venue"
              value={newEvent.venue}
              onChange={(e) => setNewEvent((p) => ({ ...p, venue: e.target.value }))}
              className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-xs"
            />
            <textarea
              rows={2}
              placeholder="Welcome message for attendees"
              value={newEvent.description}
              onChange={(e) => setNewEvent((p) => ({ ...p, description: e.target.value }))}
              className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2 text-xs"
            />
            <button
              type="submit"
              className="w-full rounded-xl bg-[#4B20A5] py-2.5 text-xs font-semibold text-white cursor-pointer"
            >
              Create Event &amp; Generate QR Token
            </button>
          </form>
        </div>
      )}

      {/* QR Code Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
          <div className="max-w-sm w-full rounded-2xl bg-white p-6 text-center space-y-4 border border-[#DFD4F8]">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-[#1E0B4B]">{qrModal.eventName}</h2>
              <button type="button" onClick={() => setQrModal(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <img src={qrModal.qrDataUrl} alt="Event QR Code" className="w-56 h-56 mx-auto border border-[#E5DCFA] rounded-xl p-2" />
            <div className="text-[11px] font-mono text-[#5B4B86] break-all bg-[#FAF8FF] p-2 rounded-lg">
              {qrModal.attendeeUrl}
            </div>
            <div className="flex gap-2">
              <a
                href={qrModal.qrDataUrl}
                download={`${qrModal.eventName.replace(/\s+/g, '_')}_QR.png`}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#4B20A5] py-2.5 text-xs font-semibold text-white"
              >
                <Download className="w-3.5 h-3.5" />
                Download PNG
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Session Inspection Drawer */}
      {inspectSession && (
        <div className="fixed inset-0 z-50 bg-black/50 flex justify-end">
          <div className="max-w-md w-full bg-white h-full overflow-y-auto p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-[#E5DCFA] pb-3">
              <div>
                <h2 className="font-display text-base font-bold text-[#1E0B4B]">
                  Session Audit: {inspectSession.log.attendee_name}
                </h2>
                <p className="text-[11px] font-mono text-[#6B5A96]">{inspectSession.log.session_id}</p>
              </div>
              <button type="button" onClick={() => setInspectSession(null)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {inspectSession.log.reference_thumb_path && inspectSession.log.session_id && (
              <div className="flex items-center gap-3 rounded-xl bg-[#FAF8FF] border border-[#E5DCFA] p-3">
                <img
                  src={`/api/admin/reference-thumb/${inspectSession.log.session_id}?token=${encodeURIComponent(token)}`}
                  alt="Consented reference"
                  className="w-16 h-16 rounded-xl object-cover border border-[#D7C9F7]"
                />
                <div className="text-xs">
                  <div className="font-bold text-[#1E0B4B]">Consented Reference Frame</div>
                  <div className="text-[#5B4B86]">
                    Liveness: {inspectSession.log.liveness_result} · Auth: {inspectSession.log.auth_result}
                  </div>
                </div>
              </div>
            )}

            <div className="text-xs space-y-2">
              <div className="font-bold text-[#1E0B4B]">Matched Photos ({inspectSession.matches.length})</div>
              {inspectSession.matches.map((m) => (
                <div key={String(m.id)} className="flex justify-between rounded-lg bg-[#FAF8FF] px-3 py-1.5">
                  <span className="truncate">{String(m.filename)}</span>
                  <span className="font-mono tabular-nums">{(Number(m.similarity_score) * 100).toFixed(1)}%</span>
                </div>
              ))}
            </div>

            <div className="text-xs space-y-2">
              <div className="font-bold text-[#1E0B4B]">Downloads ({inspectSession.downloads.length})</div>
              {inspectSession.downloads.length === 0 ? (
                <div className="text-[#6B5A96]">No downloads recorded</div>
              ) : (
                inspectSession.downloads.map((d) => (
                  <div key={String(d.id)} className="rounded-lg bg-[#FAF8FF] px-3 py-1.5 font-mono text-[11px]">
                    {String(d.download_type)} · {(Number(d.file_size) / 1024).toFixed(0)} KB
                  </div>
                ))
              )}
            </div>

            <div className="text-xs space-y-2">
              <div className="font-bold text-[#1E0B4B]">Emails ({inspectSession.emails.length})</div>
              {inspectSession.emails.length === 0 ? (
                <div className="text-[#6B5A96]">No emails dispatched</div>
              ) : (
                inspectSession.emails.map((e) => (
                  <div key={String(e.id)} className="rounded-lg bg-[#FAF8FF] px-3 py-1.5 text-[11px]">
                    {String(e.recipient_email)} — {String(e.status)} ({String(e.delivery_mode)})
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
