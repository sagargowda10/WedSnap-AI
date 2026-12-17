export type UserRole = 'super_admin' | 'event_admin' | 'photographer';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export interface WeddingEvent {
  id: string;
  event_name: string;
  couple_names: string;
  event_date: string;
  venue: string;
  description: string;
  cover_image: string;
  qr_token: string;
  status: 'active' | 'paused' | 'archived';
  registration_enabled: number;
  retention_days: number;
  similarity_threshold: number;
  photo_count?: number;
  attendee_count?: number;
  embedding_count?: number;
  created_at: string;
}

export interface PhotoRecord {
  id: string;
  event_id: string;
  event_name?: string;
  filename: string;
  storage_path: string;
  public_preview_url?: string;
  mime_type: string;
  file_size: number;
  processing_status: 'queued' | 'processing' | 'processed' | 'failed';
  face_count: number;
  quality_score: number;
  error_message?: string;
  created_at: string;
}

export interface AttendeeRecord {
  id: string;
  event_id: string;
  event_name?: string;
  full_name: string;
  email: string;
  email_verified: number;
  consent_status: string;
  verification_status: string;
  matched_photos?: number;
  disabled: number;
  created_at: string;
}

export interface AccessLogRecord {
  id: string;
  event_id: string;
  event_name?: string;
  attendee_id?: string | null;
  session_id?: string | null;
  attendee_name: string;
  attendee_email: string;
  reference_thumb_path?: string | null;
  liveness_result: string;
  auth_result: 'GREEN' | 'RED' | 'YELLOW' | string;
  matched_count: number;
  action: 'Viewed' | 'Downloaded' | 'Emailed' | 'Failed' | string;
  verification_status: string;
  details_json: string;
  created_at: string;
}

export interface AgentLogRecord {
  id: string;
  workflow_id: string;
  event_id?: string | null;
  agent_name: string;
  task_description: string;
  status: string;
  is_simulated: number;
  duration_ms: number;
  input_summary: string;
  output_summary: string;
  error_message?: string | null;
  retry_count: number;
  created_at: string;
}

export interface SecurityAlertRecord {
  id: string;
  event_id?: string | null;
  event_name?: string | null;
  session_id?: string | null;
  alert_type: string;
  severity: 'low' | 'medium' | 'high';
  summary: string;
  reason_codes_json: string;
  resolved: number;
  created_at: string;
}

export interface EmailLogRecord {
  id: string;
  event_id: string;
  event_name?: string;
  recipient_email: string;
  photo_count: number;
  zip_size: number;
  delivery_mode: string;
  status: string;
  preview_subject?: string;
  preview_body?: string;
  error_message?: string;
  created_at: string;
  delivered_at?: string;
}

export interface AnalyticsOverview {
  totalEvents: number;
  totalAttendees: number;
  totalPhotos: number;
  totalEmbeddings: number;
  successfulAccesses: number;
  failedVerifications: number;
  uncertainVerifications: number;
  emailsSent: number;
  totalDownloads: number;
  openAlerts: number;
}
