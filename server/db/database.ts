import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const REF_THUMBS_DIR = path.join(DATA_DIR, 'reference_thumbs');
const ZIPS_DIR = path.join(DATA_DIR, 'zips');

export function ensureDataDirs(): void {
  for (const dir of [DATA_DIR, UPLOADS_DIR, REF_THUMBS_DIR, ZIPS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function getStoragePaths() {
  ensureDataDirs();
  return {
    dataDir: DATA_DIR,
    uploadsDir: UPLOADS_DIR,
    refThumbsDir: REF_THUMBS_DIR,
    zipsDir: ZIPS_DIR,
  };
}

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  ensureDataDirs();
  const dbPath = customPath ?? path.join(DATA_DIR, 'wedsnap.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function resetDbForTests(db: DatabaseSync): void {
  dbInstance = db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      permissions_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT,
      role_id TEXT NOT NULL REFERENCES roles(id),
      is_active INTEGER NOT NULL DEFAULT 1,
      is_demo INTEGER NOT NULL DEFAULT 0,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      event_name TEXT NOT NULL,
      couple_names TEXT NOT NULL,
      event_date TEXT NOT NULL,
      venue TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cover_image TEXT NOT NULL DEFAULT '',
      qr_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      registration_enabled INTEGER NOT NULL DEFAULT 1,
      retention_days INTEGER NOT NULL DEFAULT 30,
      similarity_threshold REAL NOT NULL DEFAULT 0.72,
      access_expires_at TEXT,
      created_by TEXT REFERENCES users(id),
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendees (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      otp_code TEXT,
      otp_expires_at TEXT,
      consent_status TEXT NOT NULL DEFAULT 'pending',
      verification_status TEXT NOT NULL DEFAULT 'pending',
      reference_thumb_path TEXT,
      disabled INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_attendees_event ON attendees(event_id);
    CREATE INDEX IF NOT EXISTS idx_attendees_email_event ON attendees(event_id, email);

    CREATE TABLE IF NOT EXISTS consent_records (
      id TEXT PRIMARY KEY,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE CASCADE,
      session_id TEXT,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      consent_version TEXT NOT NULL DEFAULT '1.0',
      accepted_biometric INTEGER NOT NULL DEFAULT 0,
      accepted_retention INTEGER NOT NULL DEFAULT 0,
      ip_address TEXT,
      user_agent TEXT,
      consented_at TEXT NOT NULL DEFAULT (datetime('now')),
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      public_preview_url TEXT,
      mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
      file_size INTEGER NOT NULL DEFAULT 0,
      width INTEGER DEFAULT 0,
      height INTEGER DEFAULT 0,
      sha256_hash TEXT,
      processing_status TEXT NOT NULL DEFAULT 'queued',
      face_count INTEGER NOT NULL DEFAULT 0,
      quality_score REAL DEFAULT 0,
      error_message TEXT,
      uploaded_by TEXT REFERENCES users(id),
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_photos_event ON photos(event_id);
    CREATE INDEX IF NOT EXISTS idx_photos_status ON photos(processing_status);

    CREATE TABLE IF NOT EXISTS face_embeddings (
      id TEXT PRIMARY KEY,
      photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      face_index INTEGER NOT NULL DEFAULT 0,
      bbox_json TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.9,
      embedding_json TEXT NOT NULL,
      model_version TEXT NOT NULL DEFAULT 'wedsnap-cv-128d-v1',
      label_hint TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_embeddings_event ON face_embeddings(event_id);
    CREATE INDEX IF NOT EXISTS idx_embeddings_photo ON face_embeddings(photo_id);

    CREATE TABLE IF NOT EXISTS verification_sessions (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE SET NULL,
      consent_id TEXT REFERENCES consent_records(id),
      challenge_sequence_json TEXT NOT NULL,
      liveness_status TEXT NOT NULL DEFAULT 'pending',
      anti_spoof_score REAL DEFAULT 0,
      face_match_score REAL DEFAULT 0,
      decision TEXT NOT NULL DEFAULT 'PENDING',
      reason_codes_json TEXT NOT NULL DEFAULT '[]',
      reasons_json TEXT NOT NULL DEFAULT '[]',
      telemetry_json TEXT NOT NULL DEFAULT '{}',
      reference_thumb_path TEXT,
      live_embedding_json TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      is_simulation INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_event ON verification_sessions(event_id);

    CREATE TABLE IF NOT EXISTS photo_matches (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES verification_sessions(id) ON DELETE CASCADE,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE SET NULL,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      similarity_score REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_matches_session ON photo_matches(session_id);
    CREATE INDEX IF NOT EXISTS idx_matches_event_photo ON photo_matches(event_id, photo_id);

    CREATE TABLE IF NOT EXISTS access_logs (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES verification_sessions(id) ON DELETE SET NULL,
      attendee_name TEXT NOT NULL,
      attendee_email TEXT NOT NULL,
      reference_thumb_path TEXT,
      liveness_result TEXT NOT NULL,
      auth_result TEXT NOT NULL,
      matched_count INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_access_logs_event ON access_logs(event_id);
    CREATE INDEX IF NOT EXISTS idx_access_logs_created ON access_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS download_requests (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES verification_sessions(id) ON DELETE SET NULL,
      download_type TEXT NOT NULL,
      photo_ids_json TEXT NOT NULL,
      zip_path TEXT,
      file_size INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_requests (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES verification_sessions(id) ON DELETE SET NULL,
      recipient_email TEXT NOT NULL,
      photo_count INTEGER NOT NULL DEFAULT 0,
      zip_size INTEGER NOT NULL DEFAULT 0,
      delivery_mode TEXT NOT NULL DEFAULT 'simulated_outbox',
      status TEXT NOT NULL DEFAULT 'queued',
      provider_message_id TEXT,
      preview_subject TEXT,
      preview_body TEXT,
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      delivered_at TEXT
    );

    CREATE TABLE IF NOT EXISTS agent_execution_logs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
      agent_name TEXT NOT NULL,
      task_description TEXT NOT NULL,
      status TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      input_summary TEXT,
      output_summary TEXT,
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_agent_logs_workflow ON agent_execution_logs(workflow_id);
    CREATE INDEX IF NOT EXISTS idx_agent_logs_created ON agent_execution_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS security_alerts (
      id TEXT PRIMARY KEY,
      event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES verification_sessions(id) ON DELETE SET NULL,
      alert_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'medium',
      summary TEXT NOT NULL,
      reason_codes_json TEXT NOT NULL DEFAULT '[]',
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      actor_email TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS event_queue (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      attempts INTEGER NOT NULL DEFAULT 1,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      processed_at TEXT
    );
  `);
}
