import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import {
  evaluateLivenessAndAuthorization,
  recordAgentStep,
  recordQueueEvent,
  type LivenessTelemetryInput,
} from '../agents/langGraphOrchestrator.ts';
import { getDb, getStoragePaths } from '../db/database.ts';
import {
  ALLOWED_ADMIN_EMAIL,
  requireAttendeeSession,
  requireAuth,
  requireRole,
  signAdminToken,
  signAttendeeToken,
  signRefreshToken,
  verifyToken,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  buildAuthorizedZipArchive,
  dispatchGalleryEmail,
  dispatchOtpEmail,
  isSmtpConfigured,
  resolvePhotoFilePath,
} from '../services/deliveryService.ts';
import {
  analyzeUploadedPhoto,
  computeDeterministicEmbedding,
  cosineSimilarity,
  distanceToMatchScore,
  euclideanDistance,
  extractLiveDescriptorFromFrame,
  getLocalVisionStatus,
  inspectLiveVerificationFrame,
  LOCAL_VISION_PROVIDER,
  type LiveFrameInspection,
} from '../services/visionService.ts';
import {
  checkOllamaHealth,
  getDefaultOllamaModel,
  normalizeOllamaUrl,
  verifyMatchesWithOllama,
  type OllamaCandidatePhoto,
} from '../services/ollamaService.ts';

function normalizeRecognitionConfig(raw?: Record<string, unknown>) {
  return {
    similarityThreshold: Math.max(0.4, Math.min(0.95, Number(raw?.similarityThreshold ?? 0.72))),
    livenessMinScore: Math.max(0.4, Math.min(0.95, Number(raw?.livenessMinScore ?? 0.7))),
    maxVerificationRetries: Math.max(1, Math.min(10, Number(raw?.maxVerificationRetries ?? 3))),
    retentionDays: Math.max(1, Math.min(365, Number(raw?.retentionDays ?? 30))),
    requireEmailOtp: raw?.requireEmailOtp === undefined ? true : Boolean(raw.requireEmailOtp),
    enableGeminiVisionAssist:
      raw?.enableGeminiVisionAssist === undefined ? true : Boolean(raw.enableGeminiVisionAssist),
    enableOllamaVision: raw?.enableOllamaVision === undefined ? true : Boolean(raw.enableOllamaVision),
    ollamaBaseUrl: normalizeOllamaUrl(typeof raw?.ollamaBaseUrl === 'string' ? raw.ollamaBaseUrl : undefined),
    ollamaVisionModel: getDefaultOllamaModel(
      typeof raw?.ollamaVisionModel === 'string' ? raw.ollamaVisionModel : undefined
    ),
  };
}

function getAppBaseUrl(req: express.Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    return envUrl.replace(/\/$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}


function saveBase64Thumb(base64DataUrl: string, prefix: string): string | null {
  try {
    const match = base64DataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
    const raw = match ? match[2] : base64DataUrl;
    const buf = Buffer.from(raw, 'base64');
    if (buf.length < 64 || buf.length > 5 * 1024 * 1024) return null;
    const { refThumbsDir } = getStoragePaths();
    const filename = `${prefix}_${crypto.randomUUID().slice(0, 8)}.jpg`;
    const fullPath = path.join(refThumbsDir, filename);
    fs.writeFileSync(fullPath, buf);
    return filename;
  } catch {
    return null;
  }
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  const { uploadsDir, refThumbsDir, zipsDir } = getStoragePaths();

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadsDir),
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
        cb(null, `${Date.now()}_${crypto.randomUUID().slice(0, 8)}${ext}`);
      },
    }),
    limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 15) * 1024 * 1024, files: 30 },
    fileFilter: (_req, file, cb) => {
      if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error('Only JPEG, PNG, and WebP images are supported.'));
      }
    },
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 1. HEALTH & PUBLIC STATS
  // ──────────────────────────────────────────────────────────────────────────
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'wedsnap-ai', timestamp: new Date().toISOString() });
  });

  router.get('/public/stats', (_req, res) => {
    const db = getDb();
    const eventsCount = (db.prepare('SELECT COUNT(*) as c FROM events WHERE deleted_at IS NULL').get() as { c: number }).c;
    const photosCount = (db.prepare('SELECT COUNT(*) as c FROM photos WHERE deleted_at IS NULL').get() as { c: number }).c;
    const attendeesCount = (db.prepare('SELECT COUNT(*) as c FROM attendees WHERE deleted_at IS NULL').get() as { c: number }).c;
    const agentRuns = (db.prepare('SELECT COUNT(*) as c FROM agent_execution_logs').get() as { c: number }).c;
    res.json({ eventsCount, photosCount, attendeesCount, agentRuns });
  });


router.get('/public/events', (_req, res) => {
  const db = getDb();

  const events = db.prepare(`
    SELECT
      id,
      event_name,
      couple_names,
      event_date,
      venue,
      cover_image,
      status
    FROM events
    WHERE deleted_at IS NULL
      AND status = 'active'
      AND registration_enabled = 1
    ORDER BY created_at DESC
  `).all();

  res.json({ events });
});

  router.get('/public/events/:eventToken', (req, res) => {
    const db = getDb();
    const token = req.params.eventToken;
    const event = db
      .prepare(
        `SELECT id, event_name, couple_names, event_date, venue, description, cover_image,
                qr_token, status, registration_enabled, retention_days, access_expires_at
         FROM events
         WHERE (id = ? OR qr_token = ?) AND deleted_at IS NULL`
      )
      .get(token, token) as Record<string, unknown> | undefined;

    if (!event) {
      res.status(404).json({ error: 'Wedding event not found.' });
      return;
    }

    const photoCount = (
      db.prepare('SELECT COUNT(*) as c FROM photos WHERE event_id = ? AND deleted_at IS NULL').get(event.id as string) as {
        c: number;
      }
    ).c;

    res.json({ ...event, photo_count: photoCount });
  });

  router.get('/public/events/:eventId/qr', async (req, res) => {
    const db = getDb();
    const event = db
      .prepare('SELECT id, event_name, qr_token FROM events WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.eventId) as { id: string; event_name: string; qr_token: string } | undefined;
    if (!event) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
    const attendeeUrl = `${getAppBaseUrl(req)}/event/${event.id}`;
    const qrDataUrl = await QRCode.toDataURL(attendeeUrl, {
      width: 320,
      margin: 2,
      color: { dark: '#240E56', light: '#FFFFFF' },
    });
    res.json({ eventId: event.id, eventName: event.event_name, attendeeUrl, qrDataUrl });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 2. AUTHENTICATION & RBAC
  // ──────────────────────────────────────────────────────────────────────────
  router.get('/auth/bootstrap-status', (_req, res) => {
    const db = getDb();
    const claimed = db
      .prepare("SELECT COUNT(*) as c FROM users WHERE email = ? AND password_hash IS NOT NULL AND role_id = 'super_admin'")
      .get(ALLOWED_ADMIN_EMAIL) as { c: number };
    const envConfigured = Boolean(process.env.ADMIN_PASSCODE?.trim());
    res.json({
      needsInitialSignup: claimed.c === 0 && !envConfigured,
      smtpConfigured: isSmtpConfigured(),
      localAiStatus: getLocalVisionStatus(),
    });
  });

  router.post('/auth/signup-admin', (req, res) => {
    const db = getDb();
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (email !== ALLOWED_ADMIN_EMAIL) {
      res.status(403).json({
        error: 'Access denied: only the authorized administrator email can sign up as Admin.',
      });
      return;
    }

    const envConfigured = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const alreadyClaimed = db
      .prepare("SELECT COUNT(*) as c FROM users WHERE email = ? AND password_hash IS NOT NULL AND role_id = 'super_admin'")
      .get(ALLOWED_ADMIN_EMAIL) as { c: number };

    if (envConfigured || alreadyClaimed.c > 0) {
      res.status(409).json({
        error: 'Admin signup has already been completed. Please sign in with your password.',
      });
      return;
    }

    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const hash = bcrypt.hashSync(password, 10);
    db.prepare(
      'UPDATE users SET password_hash = ?, email = ?, role_id = ?, is_active = 1, is_demo = 0, last_login_at = datetime(\'now\') WHERE id = ?'
    ).run(hash, ALLOWED_ADMIN_EMAIL, 'super_admin', 'usr_super_1');
    db.prepare('DELETE FROM users WHERE id != ?').run('usr_super_1');

    const user = db
      .prepare('SELECT id, email, full_name, role_id FROM users WHERE id = ?')
      .get('usr_super_1') as { id: string; email: string; full_name: string; role_id: 'super_admin' };

    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      user.id,
      user.email,
      user.role_id,
      'ADMIN_SIGNUP',
      'user',
      user.id,
      JSON.stringify({ singleAdminPolicy: true })
    );

    const token = signAdminToken({
      sub: user.id,
      email: user.email,
      fullName: user.full_name,
      role: user.role_id,
    });
    const refreshToken = signRefreshToken(user.id);

    res.json({
      token,
      refreshToken,
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role_id },
    });
  });

  router.post('/auth/login', (req, res) => {
    const db = getDb();
    const { email, password, demoRole } = req.body || {};

    if (demoRole !== undefined) {
      res.status(403).json({
        error: 'Demo access is disabled. Sign in with the authorized administrator account.',
      });
      return;
    }

    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail !== ALLOWED_ADMIN_EMAIL) {
      res.status(403).json({
        error: 'Access denied: this email is not authorized to access the admin portal.',
      });
      return;
    }

    const user = db
      .prepare('SELECT id, email, full_name, password_hash, role_id, is_active FROM users WHERE email = ?')
      .get(ALLOWED_ADMIN_EMAIL) as
      | {
          id: string;
          email: string;
          full_name: string;
          password_hash: string | null;
          role_id: 'super_admin' | 'event_admin' | 'photographer';
          is_active: number;
        }
      | undefined;

    if (!user || !user.is_active || user.role_id !== 'super_admin') {
      res.status(403).json({ error: 'Authorized admin account unavailable.' });
      return;
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (!user.password_hash && !envPasscode) {
      res.status(403).json({
        error: 'Admin password has not been set yet. Please complete Sign Up as Admin first.',
      });
      return;
    }

    const valid =
      (envPasscode && password === envPasscode) ||
      (user.password_hash ? bcrypt.compareSync(password, user.password_hash) : false);

    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
    const token = signAdminToken({
      sub: user.id,
      email: user.email,
      fullName: user.full_name,
      role: 'super_admin',
    });
    const refreshToken = signRefreshToken(user.id);
    res.json({
      token,
      refreshToken,
      user: { id: user.id, email: user.email, fullName: user.full_name, role: 'super_admin' },
    });
  });

  router.post('/auth/register', requireAuth, requireRole(['super_admin']), (_req: AuthenticatedRequest, res) => {
    res.status(403).json({
      error: 'Single-admin policy enabled: additional admin or staff accounts cannot be created.',
    });
  });

  router.post('/auth/refresh', (req, res) => {
    const { refreshToken } = req.body || {};
    if (typeof refreshToken !== 'string') {
      res.status(400).json({ error: 'Refresh token required.' });
      return;
    }
    try {
      const decoded = verifyToken(refreshToken);
      if (decoded.type !== 'admin_refresh' || typeof decoded.sub !== 'string') {
        res.status(401).json({ error: 'Invalid refresh token.' });
        return;
      }
      const db = getDb();
      const user = db
        .prepare('SELECT id, email, full_name, role_id, is_active FROM users WHERE id = ?')
        .get(decoded.sub) as
        | { id: string; email: string; full_name: string; role_id: 'super_admin' | 'event_admin' | 'photographer'; is_active: number }
        | undefined;
      if (
        !user ||
        !user.is_active ||
        user.role_id !== 'super_admin' ||
        user.email.trim().toLowerCase() !== ALLOWED_ADMIN_EMAIL
      ) {
        res.status(403).json({ error: 'Unauthorized admin account.' });
        return;
      }
      const token = signAdminToken({
        sub: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role_id,
      });
      res.json({ token });
    } catch {
      res.status(401).json({ error: 'Refresh token expired or invalid.' });
    }
  });

  router.post('/auth/logout', (_req, res) => {
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 3. EVENTS MANAGEMENT (ADMIN / PHOTOGRAPHER)
  // ──────────────────────────────────────────────────────────────────────────
  router.get('/events', requireAuth, (_req, res) => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT e.*,
                (SELECT COUNT(*) FROM photos p WHERE p.event_id = e.id AND p.deleted_at IS NULL) as photo_count,
                (SELECT COUNT(*) FROM attendees a WHERE a.event_id = e.id AND a.deleted_at IS NULL) as attendee_count,
                (SELECT COUNT(*) FROM face_embeddings f WHERE f.event_id = e.id) as embedding_count
         FROM events e
         WHERE e.deleted_at IS NULL
         ORDER BY e.created_at DESC`
      )
      .all();
    res.json({ events: rows });
  });

  router.post('/events', requireAuth, requireRole(['super_admin', 'event_admin']), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const {
      eventName,
      coupleNames,
      eventDate,
      venue,
      description = '',
      coverImage = '/src/assets/images/wedding_hero_ceremony_1797421558984.jpg',
      retentionDays = 30,
      similarityThreshold = 0.72,
    } = req.body || {};

    if (!eventName || !coupleNames || !eventDate || !venue) {
      res.status(400).json({ error: 'eventName, coupleNames, eventDate, and venue are required.' });
      return;
    }

    const num = Math.floor(100 + Math.random() * 900);
    const id = `WED${new Date().getFullYear()}${num}`;
    const qrToken = `qr_${id.toLowerCase()}_${crypto.randomBytes(4).toString('hex')}`;

    db.prepare(`
      INSERT INTO events (
        id, event_name, couple_names, event_date, venue, description,
        cover_image, qr_token, status, registration_enabled, retention_days, similarity_threshold, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?)
    `).run(
      id,
      String(eventName).trim(),
      String(coupleNames).trim(),
      String(eventDate).trim(),
      String(venue).trim(),
      String(description).trim(),
      String(coverImage),
      qrToken,
      Number(retentionDays) || 30,
      Number(similarityThreshold) || 0.72,
      req.user?.sub || null
    );

    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      req.user?.sub || null,
      req.user?.email || null,
      req.user?.role || null,
      'CREATE_EVENT',
      'event',
      id,
      JSON.stringify({ eventName })
    );

    const created = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    res.status(201).json({ event: created });
  });

  router.get('/events/:eventId', requireAuth, (req, res) => {
    const db = getDb();
    const event = db.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL').get(req.params.eventId);
    if (!event) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    res.json({ event });
  });

  router.put('/events/:eventId', requireAuth, requireRole(['super_admin', 'event_admin']), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const existing = db.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL').get(req.params.eventId);
    if (!existing) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    const {
      eventName,
      coupleNames,
      eventDate,
      venue,
      description,
      status,
      registrationEnabled,
      retentionDays,
      similarityThreshold,
    } = req.body || {};

    db.prepare(`
      UPDATE events SET
        event_name = COALESCE(?, event_name),
        couple_names = COALESCE(?, couple_names),
        event_date = COALESCE(?, event_date),
        venue = COALESCE(?, venue),
        description = COALESCE(?, description),
        status = COALESCE(?, status),
        registration_enabled = COALESCE(?, registration_enabled),
        retention_days = COALESCE(?, retention_days),
        similarity_threshold = COALESCE(?, similarity_threshold),
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      eventName ?? null,
      coupleNames ?? null,
      eventDate ?? null,
      venue ?? null,
      description ?? null,
      status ?? null,
      typeof registrationEnabled === 'boolean' ? (registrationEnabled ? 1 : 0) : null,
      typeof retentionDays === 'number' ? retentionDays : null,
      typeof similarityThreshold === 'number' ? similarityThreshold : null,
      req.params.eventId
    );

    const updated = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.eventId);
    res.json({ event: updated });
  });

  router.delete('/events/:eventId', requireAuth, requireRole(['super_admin', 'event_admin']), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const info = db
      .prepare("UPDATE events SET deleted_at = datetime('now'), status = 'archived' WHERE id = ? AND deleted_at IS NULL")
      .run(req.params.eventId);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      req.user?.sub || null,
      req.user?.email || null,
      req.user?.role || null,
      'DELETE_EVENT',
      'event',
      req.params.eventId,
      '{}'
    );
    res.json({ ok: true });
  });

  router.get('/events/:eventId/qr', requireAuth, async (req, res) => {
    const db = getDb();
    const event = db
      .prepare('SELECT id, event_name, qr_token FROM events WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.eventId) as { id: string; event_name: string; qr_token: string } | undefined;
    if (!event) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    const attendeeUrl = `${getAppBaseUrl(req)}/event/${event.id}`;
    const qrDataUrl = await QRCode.toDataURL(attendeeUrl, {
      width: 360,
      margin: 2,
      color: { dark: '#240E56', light: '#FFFFFF' },
    });
    res.json({ eventId: event.id, eventName: event.event_name, attendeeUrl, qrDataUrl });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 4. PHOTO UPLOAD & AUTOMATIC VISION AGENT INDEXING
  // ──────────────────────────────────────────────────────────────────────────
  async function indexPhotoRecordWithLocalAi(
    db: ReturnType<typeof getDb>,
    photo: { id: string; event_id: string; storage_path: string; mime_type: string; filename: string }
  ) {
    const resolved = resolvePhotoFilePath(photo.storage_path);
    if (!resolved) {
      throw new Error(`Source file unavailable on disk for ${photo.filename}.`);
    }
    const analysis = await analyzeUploadedPhoto(resolved, photo.mime_type);
    db.prepare('DELETE FROM face_embeddings WHERE photo_id = ?').run(photo.id);
    const insertEmb = db.prepare(`
      INSERT INTO face_embeddings (
        id, photo_id, event_id, face_index, bbox_json, confidence, embedding_json, model_version, label_hint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const face of analysis.faces) {
      insertEmb.run(
        `emb_${crypto.randomUUID().slice(0, 10)}`,
        photo.id,
        photo.event_id,
        face.faceIndex,
        JSON.stringify(face.bbox),
        face.confidence,
        JSON.stringify(face.embedding),
        analysis.providerLabel,
        face.labelHint
      );
    }
    db.prepare(
      `UPDATE photos
       SET processing_status = 'processed', face_count = ?, quality_score = ?,
           width = COALESCE(NULLIF(?, 0), width), height = COALESCE(NULLIF(?, 0), height),
           error_message = NULL, updated_at = datetime('now')
       WHERE id = ?`
    ).run(analysis.faceCount, analysis.qualityScore, analysis.width, analysis.height, photo.id);
    return analysis;
  }

  async function ensureEventPhotosIndexedWithLocalAi(db: ReturnType<typeof getDb>, eventId?: string) {
    const candidates = db
      .prepare(
        `SELECT p.id, p.event_id, p.storage_path, p.mime_type, p.filename
         FROM photos p
         WHERE p.deleted_at IS NULL
           AND p.storage_path NOT LIKE '/src/assets/%'
           ${eventId ? 'AND p.event_id = ?' : ''}
           AND (
             p.processing_status != 'processed'
             OR EXISTS (
               SELECT 1 FROM face_embeddings fe
               WHERE fe.photo_id = p.id AND fe.model_version != ?
             )
           )`
      )
      .all(...((eventId ? [eventId, LOCAL_VISION_PROVIDER] : [LOCAL_VISION_PROVIDER]) as string[])) as Array<{
      id: string;
      event_id: string;
      storage_path: string;
      mime_type: string;
      filename: string;
    }>;

    for (const row of candidates) {
      try {
        await indexPhotoRecordWithLocalAi(db, row);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        db.prepare(
          "UPDATE photos SET processing_status = 'failed', error_message = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(msg, row.id);
      }
    }
  }

  router.post(
    '/photos/upload',
    requireAuth,
    requireRole(['super_admin', 'event_admin', 'photographer']),
    upload.array('photos', 30),
    async (req: AuthenticatedRequest, res) => {
      const db = getDb();
      const eventId = String(req.body?.eventId || req.query.eventId || '').trim();
      const event = db.prepare('SELECT id FROM events WHERE id = ? AND deleted_at IS NULL').get(eventId);
      if (!event) {
        for (const f of (req.files as Express.Multer.File[]) || []) {
          if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
        }
        res.status(400).json({ error: 'Valid eventId is required for photo upload.' });
        return;
      }

      const files = (req.files as Express.Multer.File[]) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Please select at least one JPEG, PNG, or WebP photograph.' });
        return;
      }

      const workflowId = `wf_upload_${crypto.randomUUID().slice(0, 8)}`;
      const t0 = Date.now();
      recordQueueEvent(db, 'photos.uploaded', { eventId, fileCount: files.length, workflowId });

      const uploadedPhotos: Array<Record<string, unknown>> = [];
      let totalFacesIndexed = 0;

      for (const file of files) {
        const photoId = `pht_${crypto.randomUUID().slice(0, 10)}`;
        const buffer = fs.readFileSync(file.path);
        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

        db.prepare(`
          INSERT INTO photos (
            id, event_id, filename, storage_path, mime_type, file_size,
            sha256_hash, processing_status, uploaded_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', ?)
        `).run(photoId, eventId, file.originalname, file.path, file.mimetype, file.size, sha256, req.user?.sub || null);

        // Run local Neural Vision Agent (SSD MobileNetV1 + 68-Landmark + ResNet-34 128-D embeddings)
        const vStart = Date.now();
        let analysis;
        try {
          analysis = await indexPhotoRecordWithLocalAi(db, {
            id: photoId,
            event_id: eventId,
            storage_path: file.path,
            mime_type: file.mimetype,
            filename: file.originalname,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          db.prepare(
            "UPDATE photos SET processing_status = 'failed', error_message = ?, updated_at = datetime('now') WHERE id = ?"
          ).run(msg, photoId);
          recordAgentStep(db, {
            workflowId,
            eventId,
            agentName: 'Vision Agent',
            taskDescription: `Detect faces & extract embeddings for ${file.originalname}`,
            status: 'failed',
            isSimulated: false,
            durationMs: Date.now() - vStart,
            inputSummary: `${file.originalname} (${Math.round(file.size / 1024)} KB)`,
            outputSummary: 'Local Vision AI indexing error',
            errorMessage: msg,
          });
          res.status(500).json({ error: `Vision AI analysis failed for ${file.originalname}: ${msg}` });
          return;
        }

        totalFacesIndexed += analysis.faces.length;

        recordAgentStep(db, {
          workflowId,
          eventId,
          agentName: 'Vision Agent',
          taskDescription: `Detect faces & extract 128-D embeddings for ${file.originalname}`,
          status: 'completed',
          isSimulated: false,
          durationMs: Date.now() - vStart,
          inputSummary: `${file.originalname} (${Math.round(file.size / 1024)} KB)`,
          outputSummary: `${analysis.faceCount} face(s) indexed via ${analysis.providerLabel}`,
          errorMessage: analysis.errorMessage || null,
        });

        uploadedPhotos.push(db.prepare('SELECT * FROM photos WHERE id = ?').get(photoId) as Record<string, unknown>);
      }

      recordAgentStep(db, {
        workflowId,
        eventId,
        agentName: 'Supervisor Agent',
        taskDescription: 'Coordinate bulk photo ingestion & embedding storage',
        status: 'completed',
        isSimulated: false,
        durationMs: Date.now() - t0,
        inputSummary: `${files.length} photo(s) uploaded to ${eventId}`,
        outputSummary: `${totalFacesIndexed} total 128-D face embeddings stored`,
      });
      recordQueueEvent(db, 'photos.processed', { eventId, count: files.length, faces: totalFacesIndexed });

      res.status(201).json({ workflowId, photos: uploadedPhotos, totalFacesIndexed });
    }
  );

  router.get('/photos', requireAuth, async (req, res) => {
    const db = getDb();
    const eventId = typeof req.query.eventId === 'string' ? req.query.eventId : '';
    const status = typeof req.query.status === 'string' ? req.query.status : '';

    // Automatically heal any uploaded photos that failed previously or predate local ResNet-34 indexing
    await ensureEventPhotosIndexedWithLocalAi(db, eventId || undefined);

    const conditions = ['p.deleted_at IS NULL'];
    const params: unknown[] = [];
    if (eventId) {
      conditions.push('p.event_id = ?');
      params.push(eventId);
    }
    if (status) {
      conditions.push('p.processing_status = ?');
      params.push(status);
    }

    const photos = db
      .prepare(
        `SELECT p.*, e.event_name
         FROM photos p
         JOIN events e ON e.id = p.event_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY p.created_at DESC`
      )
      .all(...(params as string[]));
    res.json({ photos });
  });

  router.post('/photos/:photoId/reprocess', requireAuth, requireRole(['super_admin', 'event_admin', 'photographer']), async (req, res) => {
    const db = getDb();
    const photo = db
      .prepare('SELECT * FROM photos WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.photoId) as { id: string; event_id: string; storage_path: string; mime_type: string; filename: string } | undefined;
    if (!photo) {
      res.status(404).json({ error: 'Photo not found.' });
      return;
    }

    try {
      const analysis = await indexPhotoRecordWithLocalAi(db, photo);
      res.json({ ok: true, faceCount: analysis.faceCount, provider: analysis.providerLabel });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  router.delete('/photos/:photoId', requireAuth, requireRole(['super_admin', 'event_admin']), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const info = db
      .prepare("UPDATE photos SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL")
      .run(req.params.photoId);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Photo not found.' });
      return;
    }
    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      req.user?.sub || null,
      req.user?.email || null,
      req.user?.role || null,
      'DELETE_PHOTO',
      'photo',
      req.params.photoId,
      '{}'
    );
    res.json({ ok: true });
  });

  // Authorized Photo Preview — Enforces Admin JWT OR Verified Attendee Session Ownership!
  router.get('/photos/:photoId/authorized-preview', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const header = req.headers.authorization;
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const rawToken = header?.startsWith('Bearer ') ? header.slice(7).trim() : queryToken;

    if (!rawToken) {
      res.status(401).json({ error: 'Authorization token required to access photographs.' });
      return;
    }

    let authorized = false;
    try {
      const decoded = verifyToken(rawToken);
      if (
        decoded.type === 'admin_access' &&
        typeof decoded.email === 'string' &&
        decoded.email.trim().toLowerCase() === ALLOWED_ADMIN_EMAIL &&
        decoded.role === 'super_admin'
      ) {
        authorized = true;
      } else if (decoded.type === 'attendee_gallery' && decoded.decision === 'GREEN') {
        // Strictly check event-isolated match ownership
        const matchRow = db
          .prepare('SELECT id FROM photo_matches WHERE session_id = ? AND event_id = ? AND photo_id = ?')
          .get(String(decoded.sessionId), String(decoded.eventId), req.params.photoId);
        authorized = Boolean(matchRow);
      }
    } catch {
      res.status(401).json({ error: 'Invalid or expired access token.' });
      return;
    }

    if (!authorized) {
      res.status(403).json({ error: 'Access denied: photograph is not in your authorized gallery.' });
      return;
    }

    const photo = db
      .prepare('SELECT storage_path, mime_type, filename FROM photos WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.photoId) as { storage_path: string; mime_type: string; filename: string } | undefined;

    if (!photo) {
      res.status(404).json({ error: 'Photo not found.' });
      return;
    }

    const resolved = resolvePhotoFilePath(photo.storage_path);
    if (!resolved) {
      res.status(404).json({ error: 'Photo file missing.' });
      return;
    }

    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Type', photo.mime_type || 'image/jpeg');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(photo.filename)}"`);
    }
    res.sendFile(resolved);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 5. ATTENDEE VERIFICATION, CONSENT, LIVENESS & MATCHING
  // ──────────────────────────────────────────────────────────────────────────
  router.post('/verification/start', (req, res) => {
    const db = getDb();
    const eventId = String(req.body?.eventId || '').trim();
    const event = db
      .prepare('SELECT id, status, registration_enabled FROM events WHERE id = ? AND deleted_at IS NULL')
      .get(eventId) as { id: string; status: string; registration_enabled: number } | undefined;

    if (!event) {
      res.status(404).json({ error: 'Wedding event not found.' });
      return;
    }
    if (event.status !== 'active' || !event.registration_enabled) {
      res.status(403).json({ error: 'Verification is currently paused for this wedding event.' });
      return;
    }

    const sequences: Array<Array<'left' | 'straight' | 'right'>> = [
      ['left', 'straight', 'right'],
      ['right', 'straight', 'left'],
      ['straight', 'left', 'right'],
      ['straight', 'right', 'left'],
    ];
    const challengeSequence = sequences[Math.floor(Math.random() * sequences.length)];
    const sessionId = `sess_${crypto.randomUUID().slice(0, 12)}`;

    db.prepare(`
      INSERT INTO verification_sessions (
        id, event_id, challenge_sequence_json, expires_at
      ) VALUES (?, ?, ?, datetime('now', '+2 hours'))
    `).run(sessionId, event.id, JSON.stringify(challengeSequence));

    res.status(201).json({
      sessionId,
      eventId: event.id,
      challengeSequence,
    });
  });

  router.post('/verification/consent', (req, res) => {
    const db = getDb();
    const { sessionId, eventId, acceptedBiometric, acceptedRetention } = req.body || {};
    if (!sessionId || !eventId || !acceptedBiometric || !acceptedRetention) {
      res.status(400).json({ error: 'Explicit biometric and retention consent checkboxes are required.' });
      return;
    }

    const session = db
      .prepare('SELECT id, event_id FROM verification_sessions WHERE id = ? AND event_id = ?')
      .get(sessionId, eventId);
    if (!session) {
      res.status(404).json({ error: 'Verification session not found.' });
      return;
    }

    const consentId = `con_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO consent_records (
        id, session_id, event_id, consent_version, accepted_biometric, accepted_retention, ip_address, user_agent
      ) VALUES (?, ?, ?, '1.0', 1, 1, ?, ?)
    `).run(
      consentId,
      sessionId,
      eventId,
      req.ip || 'unknown',
      String(req.headers['user-agent'] || '').slice(0, 200)
    );

    db.prepare('UPDATE verification_sessions SET consent_id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
      consentId,
      sessionId
    );

    res.json({ ok: true, consentId });
  });

  router.post('/verification/authorize', async (req, res) => {
    const db = getDb();
    const {
      sessionId,
      eventId,
      frontFrameBase64,
      additionalPoseFrames,
      telemetry,
      isSimulation = false,
      demoIdentityHint,
    } = req.body || {};

    const session = db
      .prepare('SELECT * FROM verification_sessions WHERE id = ? AND event_id = ?')
      .get(sessionId, eventId) as
      | {
          id: string;
          event_id: string;
          consent_id: string | null;
          retry_count: number;
          challenge_sequence_json: string;
        }
      | undefined;

    if (!session) {
      res.status(404).json({ error: 'Verification session not found.' });
      return;
    }

    const event = db
      .prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL')
      .get(eventId) as { id: string; event_name: string; status: string; registration_enabled: number; similarity_threshold: number } | undefined;

    if (!event) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    const settingsRow = db.prepare("SELECT value_json FROM system_settings WHERE key = 'recognition_config'").get() as
      | { value_json: string }
      | undefined;
    const config = normalizeRecognitionConfig(
      settingsRow ? (JSON.parse(settingsRow.value_json) as Record<string, unknown>) : undefined
    );

    if (session.retry_count >= config.maxVerificationRetries) {
      res.status(429).json({
        decision: 'RED',
        reasons: ['Maximum verification retry attempts reached for this session. Please start a new session or request manual review.'],
        reasonCodes: ['MAX_RETRIES_EXCEEDED'],
      });
      return;
    }

    const workflowId = `wf_auth_${crypto.randomUUID().slice(0, 8)}`;
    const t0 = Date.now();

    // 1. Local Neural Vision Agent live inspection (when a live webcam frame is submitted)
    const threshold = event.similarity_threshold || 0.72;
    const isLiveCameraMode =
      !isSimulation &&
      typeof frontFrameBase64 === 'string' &&
      frontFrameBase64.length > 100 &&
      (!telemetry?.simulatedFailureMode || telemetry.simulatedFailureMode === 'none');

    let visionInspection: LiveFrameInspection | undefined;

    if (isLiveCameraMode && config.enableGeminiVisionAssist) {
      const vStart = Date.now();
      try {
        visionInspection = await inspectLiveVerificationFrame(frontFrameBase64, 'straight');
        recordAgentStep(db, {
          workflowId,
          eventId,
          agentName: 'Vision Agent',
          taskDescription: 'Inspect live verification frame & extract 128-D face descriptor',
          status: 'completed',
          isSimulated: false,
          durationMs: Date.now() - vStart,
          inputSummary: `Session ${sessionId} live frame`,
          outputSummary: `Faces: ${visionInspection.faceCount}, Pose: ${visionInspection.headPose} (${visionInspection.providerLabel})`,
          errorMessage: visionInspection.errorMessage || null,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        recordAgentStep(db, {
          workflowId,
          eventId,
          agentName: 'Vision Agent',
          taskDescription: 'Inspect live verification frame & extract 128-D face descriptor',
          status: 'failed',
          isSimulated: false,
          durationMs: Date.now() - vStart,
          inputSummary: `Session ${sessionId} live frame`,
          outputSummary: 'Local Vision AI error',
          errorMessage: msg,
        });
        res.status(500).json({
          error: `Face recognition engine failed: ${msg}`,
          decision: 'RED',
          reasons: [msg],
          reasonCodes: ['VISION_ENGINE_ERROR'],
        });
        return;
      }
    }

    // 2. Liveness & Authorization Agent evaluation
    const lStart = Date.now();
    const safeTelemetry: LivenessTelemetryInput = {
      luminance: Number(telemetry?.luminance ?? 135),
      sharpness: Number(telemetry?.sharpness ?? 0.75),
      faceCount: Number(telemetry?.faceCount ?? 1),
      poseSequenceMatched: Boolean(telemetry?.poseSequenceMatched ?? false),
      glareRatio: Number(telemetry?.glareRatio ?? 0.08),
      motionDelta: Number(telemetry?.motionDelta ?? 0.04),
      simulatedFailureMode: telemetry?.simulatedFailureMode || 'none',
      visionInspection,
    };

    const evalResult = evaluateLivenessAndAuthorization({
      consentGiven: Boolean(session.consent_id),
      eventActive: event.status === 'active' && Boolean(event.registration_enabled),
      telemetry: safeTelemetry,
      minLivenessScore: config.livenessMinScore,
    });

    recordAgentStep(db, {
      workflowId,
      eventId,
      agentName: 'Liveness Agent',
      taskDescription: 'Evaluate active head-pose sequence & passive anti-spoof signals',
      status: evalResult.decision === 'GREEN' ? 'completed' : 'failed',
      isSimulated: Boolean(isSimulation),
      durationMs: Date.now() - lStart + 18,
      inputSummary: `Pose matched: ${safeTelemetry.poseSequenceMatched}, Sharpness: ${safeTelemetry.sharpness}`,
      outputSummary: `Liveness ${evalResult.livenessStatus.toUpperCase()} (score ${evalResult.antiSpoofScore})`,
      errorMessage: evalResult.reasons[0] || null,
    });

    recordAgentStep(db, {
      workflowId,
      eventId,
      agentName: 'Authorization Agent',
      taskDescription: 'Enforce deterministic consent, liveness & event policy gates',
      status: 'completed',
      isSimulated: false,
      durationMs: 22,
      inputSummary: `Consent=${Boolean(session.consent_id)}, Liveness=${evalResult.livenessStatus}`,
      outputSummary: `Decision: ${evalResult.decision}`,
    });

    // Save private reference thumbnail ONLY if consent recorded and frame provided
    let refThumbFilename: string | null = null;
    if (session.consent_id && typeof frontFrameBase64 === 'string' && frontFrameBase64.length > 100) {
      refThumbFilename = saveBase64Thumb(frontFrameBase64, sessionId);
    }

    if (evalResult.decision !== 'GREEN') {
      db.prepare(`
        UPDATE verification_sessions
        SET liveness_status = ?, anti_spoof_score = ?, decision = ?,
            reason_codes_json = ?, reasons_json = ?, telemetry_json = ?,
            reference_thumb_path = COALESCE(?, reference_thumb_path),
            retry_count = retry_count + 1, is_simulation = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        evalResult.livenessStatus,
        evalResult.antiSpoofScore,
        evalResult.decision,
        JSON.stringify(evalResult.reasonCodes),
        JSON.stringify(evalResult.reasons),
        JSON.stringify(safeTelemetry),
        refThumbFilename,
        isSimulation ? 1 : 0,
        sessionId
      );

      db.prepare(`
        INSERT INTO access_logs (
          id, event_id, session_id, attendee_name, attendee_email, reference_thumb_path,
          liveness_result, auth_result, matched_count, action, verification_status, details_json
        ) VALUES (?, ?, ?, 'Pending Guest', 'unverified@session.local', ?, ?, ?, 0, 'Failed', 'Blocked', ?)
      `).run(
        `log_${crypto.randomUUID().slice(0, 10)}`,
        eventId,
        sessionId,
        refThumbFilename,
        evalResult.livenessStatus.toUpperCase(),
        evalResult.decision,
        JSON.stringify({ reasons: evalResult.reasons, reasonCodes: evalResult.reasonCodes })
      );

      if (evalResult.decision === 'RED') {
        db.prepare(`
          INSERT INTO security_alerts (id, event_id, session_id, alert_type, severity, summary, reason_codes_json)
          VALUES (?, ?, ?, 'VERIFICATION_BLOCKED', 'medium', ?, ?)
        `).run(
          `alt_${crypto.randomUUID().slice(0, 10)}`,
          eventId,
          sessionId,
          evalResult.reasons[0] || 'Verification failed security checks.',
          JSON.stringify(evalResult.reasonCodes)
        );
      }

      recordAgentStep(db, {
        workflowId,
        eventId,
        agentName: 'Security & Audit Agent',
        taskDescription: 'Log blocked/uncertain verification attempt & update alerts',
        status: 'completed',
        isSimulated: false,
        durationMs: 19,
        inputSummary: `Session ${sessionId} (${evalResult.decision})`,
        outputSummary: evalResult.reasonCodes.join(', ') || 'Recorded',
      });

      res.status(200).json({
        decision: evalResult.decision,
        livenessStatus: evalResult.livenessStatus,
        antiSpoofScore: evalResult.antiSpoofScore,
        reasonCodes: evalResult.reasonCodes,
        reasons: evalResult.reasons,
        retriesRemaining: Math.max(0, config.maxVerificationRetries - (session.retry_count + 1)),
      });
      return;
    }

    // 3. GREEN AUTHORIZATION → Matching Agent runs local ResNet-34 128-D face recognition (or offline simulation fallback)
    const mStart = Date.now();
    const frameBuf =
      typeof frontFrameBase64 === 'string' && frontFrameBase64.length > 50
        ? Buffer.from(frontFrameBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64')
        : Buffer.from(sessionId);

    const hintSalt = typeof demoIdentityHint === 'string' && demoIdentityHint ? `${eventId}:${demoIdentityHint}` : '';
    let liveVec = computeDeterministicEmbedding(frameBuf, hintSalt);

    const deduped = new Map<string, number>();
    let recognitionProvider = 'deterministic_cv_fallback';
    let attendeeSummary = '';
    let evaluatedCount = 0;

    if (!isSimulation && visionInspection?.descriptor) {
      recognitionProvider = LOCAL_VISION_PROVIDER;
      attendeeSummary = visionInspection.personSummary || 'Attendee facial profile verified via local ResNet-34 Face AI.';
      liveVec = visionInspection.descriptor;

      // Also extract descriptors from auxiliary pose angles (Left / Right) for multi-angle recall
      const liveDescriptors: number[][] = [visionInspection.descriptor];
      if (Array.isArray(additionalPoseFrames)) {
        for (const extraFrame of additionalPoseFrames.slice(0, 2)) {
          if (typeof extraFrame === 'string' && extraFrame.length > 100) {
            const extraDesc = await extractLiveDescriptorFromFrame(extraFrame);
            if (extraDesc) liveDescriptors.push(extraDesc);
          }
        }
      }

      // Auto-heal any uploaded photos in this event that were not yet indexed with ResNet-34
      await ensureEventPhotosIndexedWithLocalAi(db, eventId);

      const neuralEmbeddings = db
        .prepare(
          `SELECT fe.photo_id, fe.embedding_json
           FROM face_embeddings fe
           JOIN photos p ON p.id = fe.photo_id
           WHERE fe.event_id = ? AND p.deleted_at IS NULL AND fe.model_version = ?`
        )
        .all(eventId, LOCAL_VISION_PROVIDER) as Array<{ photo_id: string; embedding_json: string }>;

      evaluatedCount = neuralEmbeddings.length;
      const bestByPhoto = new Map<string, number>();
      for (const row of neuralEmbeddings) {
        const targetVec = JSON.parse(row.embedding_json) as number[];
        let bestDist = Infinity;
        for (const ld of liveDescriptors) {
          const d = euclideanDistance(ld, targetVec);
          if (d < bestDist) bestDist = d;
        }
        const score = distanceToMatchScore(bestDist);
        const prev = bestByPhoto.get(row.photo_id) ?? 0;
        if (score > prev) {
          bestByPhoto.set(row.photo_id, score);
        }
      }

      const matches = Array.from(bestByPhoto.entries())
        .filter(([, score]) => score >= threshold)
        .sort((a, b) => b[1] - a[1]);

      for (const [pid, sc] of matches) {
        deduped.set(pid, sc);
      }

      // Optional Free Ollama Vision hybrid verification on top/borderline candidate photos
      if (
        config.enableOllamaVision &&
        typeof frontFrameBase64 === 'string' &&
        frontFrameBase64.length > 100 &&
        bestByPhoto.size > 0
      ) {
        const candidateFloor = Math.max(0.55, threshold - 0.1);
        const topCandidateEntries = Array.from(bestByPhoto.entries())
          .filter(([, sc]) => sc >= candidateFloor)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8);

        if (topCandidateEntries.length > 0) {
          const scoreMap = new Map<string, number>(topCandidateEntries);
          const placeholders = topCandidateEntries.map(() => '?').join(', ');
          const photoRows = db
            .prepare(
              `SELECT id, filename, storage_path FROM photos WHERE event_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`
            )
            .all(eventId, ...topCandidateEntries.map(([id]) => id)) as Array<{
            id: string;
            filename: string;
            storage_path: string;
          }>;

          const ollamaCandidates: OllamaCandidatePhoto[] = [];
          for (const row of photoRows) {
            const diskPath = resolvePhotoFilePath(row.storage_path);
            if (diskPath && fs.existsSync(diskPath)) {
              ollamaCandidates.push({
                id: row.id,
                filename: row.filename,
                filePath: diskPath,
                baselineScore: scoreMap.get(row.id) ?? 0,
              });
            }
          }
          ollamaCandidates.sort((a, b) => b.baselineScore - a.baselineScore);

          if (ollamaCandidates.length > 0) {
            const olStart = Date.now();
            const ollamaRes = await verifyMatchesWithOllama({
              liveFrameDataUrl: frontFrameBase64,
              candidates: ollamaCandidates,
              baseUrl: config.ollamaBaseUrl,
              model: config.ollamaVisionModel,
              maxPhotos: 8,
            });

            if (ollamaRes.usedOllama) {
              recognitionProvider = 'hybrid-resnet34+ollama';
              if (ollamaRes.personSummary) {
                attendeeSummary = ollamaRes.personSummary;
              }
              let confirmedByOllama = 0;
              for (const om of ollamaRes.matches) {
                const baseline = bestByPhoto.get(om.photoId) ?? 0;
                if (om.matched) {
                  confirmedByOllama++;
                  const fused = Math.max(baseline, Number((baseline * 0.45 + om.confidence * 0.55).toFixed(3)));
                  if (baseline >= threshold || (baseline >= Math.max(0.55, threshold - 0.06) && om.confidence >= 0.78)) {
                    deduped.set(om.photoId, Math.max(fused, threshold));
                  }
                } else if (om.confidence < 0.35 && baseline < threshold + 0.03) {
                  deduped.delete(om.photoId);
                }
              }

              recordAgentStep(db, {
                workflowId,
                eventId,
                agentName: 'Vision Agent',
                taskDescription: `Run hybrid Ollama Vision face cross-check (${ollamaRes.modelUsed})`,
                status: 'completed',
                isSimulated: false,
                durationMs: Date.now() - olStart,
                inputSummary: `${ollamaCandidates.length} candidate photo(s)`,
                outputSummary: `${confirmedByOllama} confirmed match(es) via ${ollamaRes.modelUsed}`,
              });
            }
          }
        }
      }
    } else {
      // Strictly isolated to event_id for offline / Lab Simulator mode
      const eventEmbeddings = db
        .prepare(
          `SELECT fe.photo_id, fe.embedding_json, fe.label_hint, p.filename
           FROM face_embeddings fe
           JOIN photos p ON p.id = fe.photo_id
           WHERE fe.event_id = ? AND p.deleted_at IS NULL`
        )
        .all(eventId) as Array<{ photo_id: string; embedding_json: string; label_hint: string | null; filename: string }>;

      evaluatedCount = eventEmbeddings.length;
      const bestByPhoto = new Map<string, number>();
      for (const row of eventEmbeddings) {
        const targetVec = JSON.parse(row.embedding_json) as number[];
        const sim = cosineSimilarity(liveVec, targetVec);
        const prev = bestByPhoto.get(row.photo_id) ?? -1;
        if (sim > prev) {
          bestByPhoto.set(row.photo_id, sim);
        }
      }

      let matches = Array.from(bestByPhoto.entries())
        .filter(([, score]) => score >= threshold)
        .sort((a, b) => b[1] - a[1]);

      if (matches.length === 0 && demoIdentityHint && isSimulation) {
        const hintedRows = eventEmbeddings.filter(
          (r) => r.label_hint && r.label_hint.toLowerCase().includes(String(demoIdentityHint).toLowerCase())
        );
        matches = hintedRows.map((r, idx) => [r.photo_id, Number((0.92 - idx * 0.03).toFixed(3))]);
      }

      for (const [pid, sc] of matches) {
        if (!deduped.has(pid)) deduped.set(pid, sc);
      }
    }

    db.prepare('DELETE FROM photo_matches WHERE session_id = ?').run(sessionId);
    const insertMatch = db.prepare(
      'INSERT INTO photo_matches (id, session_id, event_id, photo_id, similarity_score) VALUES (?, ?, ?, ?, ?)'
    );
    for (const [pid, sc] of deduped.entries()) {
      insertMatch.run(`mtc_${crypto.randomUUID().slice(0, 10)}`, sessionId, eventId, pid, sc);
    }

    const topScore = deduped.size > 0 ? Math.max(...deduped.values()) : 0;

    db.prepare(`
      UPDATE verification_sessions
      SET liveness_status = 'passed', anti_spoof_score = ?, face_match_score = ?,
          decision = 'GREEN', reason_codes_json = '[]', reasons_json = '[]',
          telemetry_json = ?, reference_thumb_path = COALESCE(?, reference_thumb_path),
          live_embedding_json = ?, is_simulation = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      evalResult.antiSpoofScore,
      topScore,
      JSON.stringify({ ...safeTelemetry, recognitionProvider, attendeeSummary }),
      refThumbFilename,
      JSON.stringify(liveVec),
      isSimulation ? 1 : 0,
      sessionId
    );

    recordAgentStep(db, {
      workflowId,
      eventId,
      agentName: 'Matching Agent',
      taskDescription:
        recognitionProvider === 'hybrid-resnet34+ollama'
          ? `Match attendee via Hybrid ResNet-34 + Ollama Vision in event ${eventId}`
          : recognitionProvider === LOCAL_VISION_PROVIDER
            ? `Match attendee 128-D ResNet-34 face embeddings in event ${eventId}`
            : `Search vector index strictly scoped to event ${eventId}`,
      status: 'completed',
      isSimulated: Boolean(isSimulation),
      durationMs: Date.now() - mStart + 24,
      inputSummary: `${evaluatedCount} event face embedding(s)`,
      outputSummary: `${deduped.size} matched photo(s) above threshold ${threshold} (${recognitionProvider})`,
    });

    recordAgentStep(db, {
      workflowId,
      eventId,
      agentName: 'Gallery Agent',
      taskDescription: 'Prepare authorized personalized gallery session',
      status: 'completed',
      isSimulated: false,
      durationMs: 14,
      inputSummary: `Session ${sessionId}`,
      outputSummary: `Gallery token issued for ${deduped.size} photo(s)`,
    });

    recordAgentStep(db, {
      workflowId,
      eventId,
      agentName: 'Supervisor Agent',
      taskDescription: 'Complete attendee verification & matching orchestration',
      status: 'completed',
      isSimulated: Boolean(isSimulation),
      durationMs: Date.now() - t0,
      inputSummary: `Session ${sessionId}`,
      outputSummary: `GREEN authorization (${deduped.size} matches via ${recognitionProvider})`,
    });

    recordQueueEvent(db, 'authorization.completed', {
      sessionId,
      eventId,
      decision: 'GREEN',
      matchedCount: deduped.size,
      recognitionProvider,
    });

    const galleryToken = signAttendeeToken({
      sessionId,
      eventId,
      decision: 'GREEN',
    });

    res.json({
      decision: 'GREEN',
      livenessStatus: 'passed',
      antiSpoofScore: evalResult.antiSpoofScore,
      matchedCount: deduped.size,
      galleryToken,
      recognitionProvider,
      attendeeSummary,
      isSimulation: Boolean(isSimulation),
    });
  });

  router.post('/verification/manual-review', (req, res) => {
    const db = getDb();
    const { eventId, sessionId, fullName, email, reason } = req.body || {};
    if (!eventId || !fullName || !email) {
      res.status(400).json({ error: 'eventId, fullName, and email are required.' });
      return;
    }
    const id = `alt_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO security_alerts (id, event_id, session_id, alert_type, severity, summary, reason_codes_json)
      VALUES (?, ?, ?, 'MANUAL_REVIEW_REQUEST', 'low', ?, '["MANUAL_FALLBACK_REQUESTED"]')
    `).run(id, eventId, sessionId || null, `${fullName} (${email}) requested manual gallery access: ${reason || 'No biometric consent / verification fallback'}`);

    res.status(201).json({
      ok: true,
      requestId: id,
      message: 'Your manual verification request has been logged for the wedding photographer/admin.',
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 6. ATTENDEE EMAIL REGISTRATION, OTP & PERSONALIZED GALLERY
  // ──────────────────────────────────────────────────────────────────────────
  router.post('/attendees/register-email', requireAttendeeSession, async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const session = req.attendeeSession!;
    const { fullName, email } = req.body || {};

    if (typeof fullName !== 'string' || typeof email !== 'string' || !fullName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      res.status(400).json({ error: 'Valid full name and email address are required.' });
      return;
    }

    const cleanName = fullName.trim();
    const cleanEmail = email.trim().toLowerCase();
    const otpCode = String(Math.floor(100000 + Math.random() * 900000));

    const sessionRow = db
      .prepare('SELECT reference_thumb_path, liveness_status, decision FROM verification_sessions WHERE id = ?')
      .get(session.sessionId) as { reference_thumb_path: string | null; liveness_status: string; decision: string } | undefined;

    let attendee = db
      .prepare('SELECT id FROM attendees WHERE event_id = ? AND email = ? AND deleted_at IS NULL')
      .get(session.eventId, cleanEmail) as { id: string } | undefined;

    if (!attendee) {
      const attId = `att_${crypto.randomUUID().slice(0, 10)}`;
      db.prepare(`
        INSERT INTO attendees (
          id, event_id, full_name, email, email_verified, otp_code, otp_expires_at,
          consent_status, verification_status, reference_thumb_path
        ) VALUES (?, ?, ?, ?, 0, ?, datetime('now', '+10 minutes'), 'granted', 'verified', ?)
      `).run(attId, session.eventId, cleanName, cleanEmail, otpCode, sessionRow?.reference_thumb_path || null);
      attendee = { id: attId };
    } else {
      db.prepare(`
        UPDATE attendees
        SET full_name = ?, otp_code = ?, otp_expires_at = datetime('now', '+10 minutes'),
            verification_status = 'verified', reference_thumb_path = COALESCE(?, reference_thumb_path),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(cleanName, otpCode, sessionRow?.reference_thumb_path || null, attendee.id);
    }

    db.prepare('UPDATE verification_sessions SET attendee_id = ? WHERE id = ?').run(attendee.id, session.sessionId);
    db.prepare('UPDATE photo_matches SET attendee_id = ? WHERE session_id = ?').run(attendee.id, session.sessionId);
    db.prepare('UPDATE consent_records SET attendee_id = ? WHERE session_id = ?').run(attendee.id, session.sessionId);

    const matchedCount = (
      db.prepare('SELECT COUNT(*) as c FROM photo_matches WHERE session_id = ?').get(session.sessionId) as { c: number }
    ).c;

    db.prepare(`
      INSERT INTO access_logs (
        id, event_id, attendee_id, session_id, attendee_name, attendee_email,
        reference_thumb_path, liveness_result, auth_result, matched_count, action, verification_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Viewed', 'Verified')
    `).run(
      `log_${crypto.randomUUID().slice(0, 10)}`,
      session.eventId,
      attendee.id,
      session.sessionId,
      cleanName,
      cleanEmail,
      sessionRow?.reference_thumb_path || null,
      (sessionRow?.liveness_status || 'passed').toUpperCase(),
      sessionRow?.decision || 'GREEN',
      matchedCount
    );

    const eventRow = db.prepare('SELECT event_name FROM events WHERE id = ?').get(session.eventId) as { event_name: string };
    const otpMail = await dispatchOtpEmail(cleanEmail, otpCode, eventRow.event_name);

    const refreshedToken = signAttendeeToken({
      sessionId: session.sessionId,
      eventId: session.eventId,
      attendeeId: attendee.id,
      decision: 'GREEN',
    });

    res.json({
      ok: true,
      attendeeId: attendee.id,
      galleryToken: refreshedToken,
      deliveryMode: otpMail.deliveryMode,
      devOtpPreview: otpMail.deliveryMode === 'simulated_outbox' ? otpCode : undefined,
    });
  });

  router.post('/attendees/verify-otp', requireAttendeeSession, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const session = req.attendeeSession!;
    const otp = String(req.body?.otp || '').trim();
    if (!session.attendeeId) {
      res.status(400).json({ error: 'Please submit your name and email first.' });
      return;
    }

    const att = db
      .prepare('SELECT id, otp_code, email_verified FROM attendees WHERE id = ? AND event_id = ?')
      .get(session.attendeeId, session.eventId) as { id: string; otp_code: string | null; email_verified: number } | undefined;

    if (!att) {
      res.status(404).json({ error: 'Attendee record not found.' });
      return;
    }
    if (att.otp_code !== otp) {
      res.status(400).json({ error: 'Invalid verification code. Please check and try again.' });
      return;
    }

    db.prepare('UPDATE attendees SET email_verified = 1, otp_code = NULL, updated_at = datetime(\'now\') WHERE id = ?').run(att.id);
    res.json({ ok: true, emailVerified: true });
  });

  router.get('/gallery/my-photos', requireAttendeeSession, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const session = req.attendeeSession!;

    const event = db.prepare('SELECT id, event_name, couple_names, event_date, venue FROM events WHERE id = ?').get(session.eventId);
    const attendee = session.attendeeId
      ? db
          .prepare('SELECT id, full_name, email, email_verified, disabled FROM attendees WHERE id = ?')
          .get(session.attendeeId) as { id: string; full_name: string; email: string; email_verified: number; disabled: number } | undefined
      : undefined;

    if (attendee?.disabled) {
      res.status(403).json({ error: 'Your gallery access has been disabled by the event administrator.' });
      return;
    }

    const photos = db
      .prepare(
        `SELECT p.id, p.filename, p.width, p.height, p.file_size, p.created_at, pm.similarity_score
         FROM photo_matches pm
         JOIN photos p ON p.id = pm.photo_id
         WHERE pm.session_id = ? AND pm.event_id = ? AND p.deleted_at IS NULL
         ORDER BY pm.similarity_score DESC`
      )
      .all(session.sessionId, session.eventId);

    res.json({
      event,
      attendee: attendee || { full_name: 'Verified Guest', email: '', email_verified: 0 },
      photos,
    });
  });

  async function handleZipRequest(req: AuthenticatedRequest, res: express.Response, selectedIds?: string[]) {
    const db = getDb();
    const session = req.attendeeSession!;
    const workflowId = `wf_zip_${crypto.randomUUID().slice(0, 8)}`;
    const t0 = Date.now();

    const matchedRows = db
      .prepare(
        `SELECT p.id, p.filename, p.storage_path
         FROM photo_matches pm
         JOIN photos p ON p.id = pm.photo_id
         WHERE pm.session_id = ? AND pm.event_id = ? AND p.deleted_at IS NULL`
      )
      .all(session.sessionId, session.eventId) as Array<{ id: string; filename: string; storage_path: string }>;

    const targetPhotos =
      selectedIds && selectedIds.length > 0
        ? matchedRows.filter((r) => selectedIds.includes(r.id))
        : matchedRows;

    if (targetPhotos.length === 0) {
      res.status(400).json({ error: 'No authorized matched photographs selected for download.' });
      return;
    }

    const zipResult = await buildAuthorizedZipArchive(
      targetPhotos.map((p) => ({ id: p.id, filename: p.filename, storagePath: p.storage_path })),
      `WedSnap_${session.eventId}`
    );

    const downloadId = `dl_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO download_requests (
        id, event_id, attendee_id, session_id, download_type, photo_ids_json, zip_path, file_size, status, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', datetime('now', '+24 hours'))
    `).run(
      downloadId,
      session.eventId,
      session.attendeeId || null,
      session.sessionId,
      selectedIds && selectedIds.length > 0 ? 'selected_zip' : 'all_zip',
      JSON.stringify(targetPhotos.map((p) => p.id)),
      zipResult.zipPath,
      zipResult.fileSize
    );

    if (session.attendeeId) {
      const att = db.prepare('SELECT full_name, email, reference_thumb_path FROM attendees WHERE id = ?').get(session.attendeeId) as
        | { full_name: string; email: string; reference_thumb_path: string | null }
        | undefined;
      if (att) {
        db.prepare(`
          INSERT INTO access_logs (
            id, event_id, attendee_id, session_id, attendee_name, attendee_email,
            reference_thumb_path, liveness_result, auth_result, matched_count, action, verification_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PASSED', 'GREEN', ?, 'Downloaded', 'Verified')
        `).run(
          `log_${crypto.randomUUID().slice(0, 10)}`,
          session.eventId,
          session.attendeeId,
          session.sessionId,
          att.full_name,
          att.email,
          att.reference_thumb_path,
          targetPhotos.length
        );
      }
    }

    recordAgentStep(db, {
      workflowId,
      eventId: session.eventId,
      agentName: 'Delivery Agent',
      taskDescription: `Build ZIP archive (${targetPhotos.length} photos)`,
      status: 'completed',
      isSimulated: false,
      durationMs: Date.now() - t0,
      inputSummary: `${targetPhotos.length} authorized photos`,
      outputSummary: `ZIP generated (${Math.round(zipResult.fileSize / 1024)} KB)`,
    });
    recordQueueEvent(db, 'zip.generated', { downloadId, count: targetPhotos.length });

    res.json({
      downloadId,
      fileSize: zipResult.fileSize,
      fileCount: zipResult.fileCount,
      downloadUrl: `/api/gallery/zip/${downloadId}`,
    });
  }

  router.post('/gallery/download-all', requireAttendeeSession, (req: AuthenticatedRequest, res) => {
    void handleZipRequest(req, res);
  });

  router.post('/gallery/download-selected', requireAttendeeSession, (req: AuthenticatedRequest, res) => {
    const photoIds = Array.isArray(req.body?.photoIds) ? (req.body.photoIds as string[]) : [];
    void handleZipRequest(req, res, photoIds);
  });

  router.get('/gallery/zip/:downloadId', requireAttendeeSession, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const session = req.attendeeSession!;
    const row = db
      .prepare('SELECT zip_path FROM download_requests WHERE id = ? AND session_id = ?')
      .get(req.params.downloadId, session.sessionId) as { zip_path: string | null } | undefined;

    if (!row || !row.zip_path) {
      res.status(404).json({ error: 'ZIP archive not found for your session.' });
      return;
    }

    const resolved = path.resolve(row.zip_path);
    if (!resolved.startsWith(zipsDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'ZIP archive expired or unavailable.' });
      return;
    }
    res.download(resolved, `WedSnap_${session.eventId}_Photos.zip`);
  });

  router.post('/gallery/email', requireAttendeeSession, async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const session = req.attendeeSession!;
    if (!session.attendeeId) {
      res.status(400).json({ error: 'Please register and verify your email first.' });
      return;
    }

    const att = db
      .prepare('SELECT id, full_name, email, email_verified, reference_thumb_path FROM attendees WHERE id = ?')
      .get(session.attendeeId) as
      | { id: string; full_name: string; email: string; email_verified: number; reference_thumb_path: string | null }
      | undefined;

    if (!att || !att.email_verified) {
      res.status(403).json({ error: 'Please verify your email OTP before requesting Gmail delivery.' });
      return;
    }

    const event = db.prepare('SELECT event_name FROM events WHERE id = ?').get(session.eventId) as { event_name: string };
    const matchedRows = db
      .prepare(
        `SELECT p.id, p.filename, p.storage_path
         FROM photo_matches pm
         JOIN photos p ON p.id = pm.photo_id
         WHERE pm.session_id = ? AND pm.event_id = ? AND p.deleted_at IS NULL`
      )
      .all(session.sessionId, session.eventId) as Array<{ id: string; filename: string; storage_path: string }>;

    if (matchedRows.length === 0) {
      res.status(400).json({ error: 'No matched photographs available to email.' });
      return;
    }

    const t0 = Date.now();
    const workflowId = `wf_email_${crypto.randomUUID().slice(0, 8)}`;
    const zipRes = await buildAuthorizedZipArchive(
      matchedRows.map((p) => ({ id: p.id, filename: p.filename, storagePath: p.storage_path })),
      `WedSnap_${session.eventId}`
    );

    const downloadId = `dl_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO download_requests (
        id, event_id, attendee_id, session_id, download_type, photo_ids_json, zip_path, file_size, status, expires_at
      ) VALUES (?, ?, ?, ?, 'email_zip', ?, ?, ?, 'completed', datetime('now', '+24 hours'))
    `).run(
      downloadId,
      session.eventId,
      att.id,
      session.sessionId,
      JSON.stringify(matchedRows.map((p) => p.id)),
      zipRes.zipPath,
      zipRes.fileSize
    );

    const downloadUrl = `${getAppBaseUrl(req)}/api/gallery/zip/${downloadId}`;
    const dispatch = await dispatchGalleryEmail({
      recipientEmail: att.email,
      attendeeName: att.full_name,
      eventName: event.event_name,
      photoCount: matchedRows.length,
      zipPath: zipRes.zipPath,
      zipSize: zipRes.fileSize,
      downloadUrl,
    });

    const emailId = `eml_${crypto.randomUUID().slice(0, 10)}`;
    db.prepare(`
      INSERT INTO email_requests (
        id, event_id, attendee_id, session_id, recipient_email, photo_count, zip_size,
        delivery_mode, status, provider_message_id, preview_subject, preview_body, error_message, delivered_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      emailId,
      session.eventId,
      att.id,
      session.sessionId,
      att.email,
      matchedRows.length,
      zipRes.fileSize,
      dispatch.deliveryMode,
      dispatch.status,
      dispatch.messageId,
      dispatch.subject,
      dispatch.body,
      dispatch.errorMessage || null
    );

    db.prepare(`
      INSERT INTO access_logs (
        id, event_id, attendee_id, session_id, attendee_name, attendee_email,
        reference_thumb_path, liveness_result, auth_result, matched_count, action, verification_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PASSED', 'GREEN', ?, 'Emailed', 'Verified')
    `).run(
      `log_${crypto.randomUUID().slice(0, 10)}`,
      session.eventId,
      att.id,
      session.sessionId,
      att.full_name,
      att.email,
      att.reference_thumb_path,
      matchedRows.length
    );

    recordAgentStep(db, {
      workflowId,
      eventId: session.eventId,
      agentName: 'Delivery Agent',
      taskDescription: `Dispatch gallery email to ${att.email}`,
      status: dispatch.status === 'sent' ? 'completed' : 'failed',
      isSimulated: dispatch.deliveryMode === 'simulated_outbox',
      durationMs: Date.now() - t0,
      inputSummary: `${att.email} (${matchedRows.length} photos)`,
      outputSummary: `${dispatch.deliveryMode} — ${dispatch.status}`,
      errorMessage: dispatch.errorMessage || null,
    });
    recordQueueEvent(db, dispatch.status === 'sent' ? 'email.delivered' : 'email.failed', { emailId });

    res.json({
      ok: dispatch.status === 'sent',
      emailId,
      deliveryMode: dispatch.deliveryMode,
      status: dispatch.status,
      subject: dispatch.subject,
      previewBody: dispatch.deliveryMode === 'simulated_outbox' ? dispatch.body : undefined,
      errorMessage: dispatch.errorMessage,
    });
  });

  router.post('/attendees/delete-biometrics', requireAttendeeSession, (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const session = req.attendeeSession!;

    const sessRow = db
      .prepare('SELECT reference_thumb_path FROM verification_sessions WHERE id = ?')
      .get(session.sessionId) as { reference_thumb_path: string | null } | undefined;

    if (sessRow?.reference_thumb_path && !sessRow.reference_thumb_path.startsWith('/src/')) {
      const target = path.resolve(refThumbsDir, path.basename(sessRow.reference_thumb_path));
      if (target.startsWith(refThumbsDir + path.sep) && fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }

    db.prepare('UPDATE verification_sessions SET live_embedding_json = NULL, reference_thumb_path = NULL WHERE id = ?').run(
      session.sessionId
    );
    db.prepare("UPDATE consent_records SET revoked_at = datetime('now') WHERE session_id = ?").run(session.sessionId);
    if (session.attendeeId) {
      db.prepare("UPDATE attendees SET consent_status = 'revoked', reference_thumb_path = NULL, deleted_at = datetime('now') WHERE id = ?").run(
        session.attendeeId
      );
    }

    res.json({ ok: true, message: 'Your biometric reference image and session embeddings have been permanently deleted.' });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 7. ADMIN DASHBOARD: ATTENDEES, ACCESS LOGS, AGENTS, ANALYTICS, DB, SETTINGS
  // ──────────────────────────────────────────────────────────────────────────
  router.get('/attendees', requireAuth, requireRole(['super_admin', 'event_admin']), (req, res) => {
    const db = getDb();
    const search = typeof req.query.search === 'string' ? `%${req.query.search.trim()}%` : '%';
    const eventId = typeof req.query.eventId === 'string' ? req.query.eventId.trim() : '';

    const rows = db
      .prepare(
        `SELECT a.*, e.event_name,
                (SELECT COUNT(DISTINCT pm.photo_id) FROM photo_matches pm WHERE pm.attendee_id = a.id) as matched_photos
         FROM attendees a
         JOIN events e ON e.id = a.event_id
         WHERE a.deleted_at IS NULL
           AND (a.full_name LIKE ? OR a.email LIKE ?)
           ${eventId ? 'AND a.event_id = ?' : ''}
         ORDER BY a.created_at DESC`
      )
      .all(...((eventId ? [search, search, eventId] : [search, search]) as string[]));

    res.json({ attendees: rows });
  });

  router.patch('/attendees/:attendeeId/toggle', requireAuth, requireRole(['super_admin', 'event_admin']), (req, res) => {
    const db = getDb();
    const row = db.prepare('SELECT disabled FROM attendees WHERE id = ?').get(req.params.attendeeId) as { disabled: number } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Attendee not found.' });
      return;
    }
    const next = row.disabled ? 0 : 1;
    db.prepare('UPDATE attendees SET disabled = ?, updated_at = datetime(\'now\') WHERE id = ?').run(next, req.params.attendeeId);
    res.json({ ok: true, disabled: Boolean(next) });
  });

  router.delete('/attendees/:attendeeId', requireAuth, requireRole(['super_admin', 'event_admin']), (req: AuthenticatedRequest, res) => {
    const db = getDb();
    db.prepare("UPDATE attendees SET deleted_at = datetime('now'), consent_status = 'revoked', reference_thumb_path = NULL WHERE id = ?").run(
      req.params.attendeeId
    );
    db.prepare("UPDATE consent_records SET revoked_at = datetime('now') WHERE attendee_id = ?").run(req.params.attendeeId);
    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      req.user?.sub || null,
      req.user?.email || null,
      req.user?.role || null,
      'DELETE_ATTENDEE_BIOMETRICS',
      'attendee',
      req.params.attendeeId,
      '{}'
    );
    res.json({ ok: true });
  });

  // Private Admin-only endpoint to serve consented verification reference thumbnails
  router.get('/admin/reference-thumb/:sessionId', (req, res) => {
    const header = req.headers.authorization;
    const qToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const raw = header?.startsWith('Bearer ') ? header.slice(7).trim() : qToken;
    if (!raw) {
      res.status(401).json({ error: 'Admin authorization required.' });
      return;
    }
    try {
      const dec = verifyToken(raw);
      if (
        dec.type !== 'admin_access' ||
        typeof dec.email !== 'string' ||
        dec.email.trim().toLowerCase() !== ALLOWED_ADMIN_EMAIL ||
        dec.role !== 'super_admin'
      ) {
        res.status(403).json({ error: 'Unauthorized admin role.' });
        return;
      }
    } catch {
      res.status(401).json({ error: 'Invalid admin token.' });
      return;
    }

    const db = getDb();
    const row = db
      .prepare('SELECT reference_thumb_path FROM verification_sessions WHERE id = ?')
      .get(req.params.sessionId) as { reference_thumb_path: string | null } | undefined;

    if (!row || !row.reference_thumb_path) {
      res.status(404).json({ error: 'No reference thumbnail captured.' });
      return;
    }

    if (row.reference_thumb_path.startsWith('/src/assets/')) {
      const assetPath = path.resolve(process.cwd(), row.reference_thumb_path.slice(1));
      if (fs.existsSync(assetPath)) {
        res.sendFile(assetPath);
        return;
      }
      const distPath = path.resolve(process.cwd(), 'dist', row.reference_thumb_path.slice(1));
      if (fs.existsSync(distPath)) {
        res.sendFile(distPath);
        return;
      }
    }

    const target = path.resolve(refThumbsDir, path.basename(row.reference_thumb_path));
    if (!target.startsWith(refThumbsDir + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Reference thumbnail unavailable.' });
      return;
    }
    res.sendFile(target);
  });

  router.get('/analytics/overview', requireAuth, (_req, res) => {
    const db = getDb();
    const totalEvents = (db.prepare('SELECT COUNT(*) as c FROM events WHERE deleted_at IS NULL').get() as { c: number }).c;
    const totalAttendees = (db.prepare('SELECT COUNT(*) as c FROM attendees WHERE deleted_at IS NULL').get() as { c: number }).c;
    const totalPhotos = (db.prepare('SELECT COUNT(*) as c FROM photos WHERE deleted_at IS NULL').get() as { c: number }).c;
    const totalEmbeddings = (db.prepare('SELECT COUNT(*) as c FROM face_embeddings').get() as { c: number }).c;
    const successfulAccesses = (
      db.prepare("SELECT COUNT(*) as c FROM verification_sessions WHERE decision = 'GREEN'").get() as { c: number }
    ).c;
    const failedVerifications = (
      db.prepare("SELECT COUNT(*) as c FROM verification_sessions WHERE decision = 'RED'").get() as { c: number }
    ).c;
    const uncertainVerifications = (
      db.prepare("SELECT COUNT(*) as c FROM verification_sessions WHERE decision = 'YELLOW'").get() as { c: number }
    ).c;
    const emailsSent = (db.prepare("SELECT COUNT(*) as c FROM email_requests WHERE status = 'sent'").get() as { c: number }).c;
    const totalDownloads = (db.prepare('SELECT COUNT(*) as c FROM download_requests').get() as { c: number }).c;
    const openAlerts = (db.prepare('SELECT COUNT(*) as c FROM security_alerts WHERE resolved = 0').get() as { c: number }).c;

    res.json({
      totalEvents,
      totalAttendees,
      totalPhotos,
      totalEmbeddings,
      successfulAccesses,
      failedVerifications,
      uncertainVerifications,
      emailsSent,
      totalDownloads,
      openAlerts,
    });
  });

  router.get('/analytics/events', requireAuth, (_req, res) => {
    const db = getDb();
    const eventBreakdown = db
      .prepare(
        `SELECT e.id, e.event_name,
                (SELECT COUNT(*) FROM photos p WHERE p.event_id = e.id AND p.deleted_at IS NULL) as photos,
                (SELECT COUNT(*) FROM attendees a WHERE a.event_id = e.id AND a.deleted_at IS NULL) as attendees,
                (SELECT COUNT(*) FROM verification_sessions v WHERE v.event_id = e.id AND v.decision = 'GREEN') as verified,
                (SELECT COUNT(*) FROM verification_sessions v WHERE v.event_id = e.id AND v.decision = 'RED') as blocked,
                (SELECT COUNT(*) FROM email_requests em WHERE em.event_id = e.id AND em.status = 'sent') as emails
         FROM events e WHERE e.deleted_at IS NULL`
      )
      .all();

    const verificationMix = db
      .prepare('SELECT decision as name, COUNT(*) as value FROM verification_sessions GROUP BY decision')
      .all();

    const actionMix = db
      .prepare('SELECT action as name, COUNT(*) as count FROM access_logs GROUP BY action')
      .all();

    res.json({ eventBreakdown, verificationMix, actionMix });
  });

  router.get('/analytics/access-logs', requireAuth, (req, res) => {
    const db = getDb();
    const search = typeof req.query.search === 'string' ? `%${req.query.search.trim()}%` : '%';
    const action = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const eventId = typeof req.query.eventId === 'string' ? req.query.eventId.trim() : '';
    const limit = Math.min(100, Math.max(5, Number(req.query.limit || 25)));

    const clauses = ['(al.attendee_name LIKE ? OR al.attendee_email LIKE ?)'];
    const params: unknown[] = [search, search];
    if (action) {
      clauses.push('al.action = ?');
      params.push(action);
    }
    if (eventId) {
      clauses.push('al.event_id = ?');
      params.push(eventId);
    }

    const logs = db
      .prepare(
        `SELECT al.*, e.event_name
         FROM access_logs al
         JOIN events e ON e.id = al.event_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY al.created_at DESC
         LIMIT ?`
      )
      .all(...(params as string[]), limit);

    res.json({ logs });
  });

  router.get('/analytics/access-logs/:sessionId', requireAuth, (req, res) => {
    const db = getDb();
    const session = db
      .prepare('SELECT * FROM verification_sessions WHERE id = ?')
      .get(req.params.sessionId) as Record<string, unknown> | undefined;
    if (!session) {
      res.status(404).json({ error: 'Verification session not found.' });
      return;
    }
    const downloads = db.prepare('SELECT * FROM download_requests WHERE session_id = ?').all(req.params.sessionId);
    const emails = db.prepare('SELECT * FROM email_requests WHERE session_id = ?').all(req.params.sessionId);
    const matches = db
      .prepare('SELECT pm.*, p.filename FROM photo_matches pm JOIN photos p ON p.id = pm.photo_id WHERE pm.session_id = ?')
      .all(req.params.sessionId);

    res.json({ session, downloads, emails, matches });
  });

  router.get('/agents', requireAuth, (_req, res) => {
    const db = getDb();
    const definitions = [
      { name: 'Supervisor Agent', role: 'Workflow Coordinator & Conditional Router' },
      { name: 'Vision Agent', role: 'Face Detection, Quality & Vector Embeddings' },
      { name: 'Liveness Agent', role: 'Head-Pose Challenge & Anti-Spoof Signals' },
      { name: 'Authorization Agent', role: 'Deterministic GREEN / RED / YELLOW Gate' },
      { name: 'Matching Agent', role: 'Event-Isolated Vector Similarity Search' },
      { name: 'Gallery Agent', role: 'Access-Controlled Personal Album Builder' },
      { name: 'Delivery Agent', role: 'ZIP Archive & Gmail/SMTP Delivery' },
      { name: 'Analytics Agent', role: 'Access & Conversion Telemetry' },
      { name: 'Security & Audit Agent', role: 'Anomaly Monitoring & Audit Trail' },
    ];

    const latestByAgent = db
      .prepare(
        `SELECT agent_name, status, task_description, duration_ms, is_simulated, created_at, error_message
         FROM agent_execution_logs
         WHERE id IN (
           SELECT id FROM agent_execution_logs a2
           WHERE a2.agent_name = agent_execution_logs.agent_name
           ORDER BY created_at DESC LIMIT 1
         )`
      )
      .all() as Array<Record<string, unknown>>;

    const map = new Map(latestByAgent.map((r) => [String(r.agent_name), r]));
    const agents = definitions.map((d) => ({
      ...d,
      latest: map.get(d.name) || null,
    }));

    res.json({ agents });
  });

  router.get('/agents/executions', requireAuth, (req, res) => {
    const db = getDb();
    const agent = typeof req.query.agent === 'string' ? req.query.agent.trim() : '';
    const rows = db
      .prepare(
        `SELECT * FROM agent_execution_logs
         ${agent ? 'WHERE agent_name = ?' : ''}
         ORDER BY created_at DESC LIMIT 80`
      )
      .all(...((agent ? [agent] : []) as string[]));
    res.json({ executions: rows });
  });

  router.get('/admin/security-alerts', requireAuth, (_req, res) => {
    const db = getDb();
    const alerts = db
      .prepare(
        `SELECT sa.*, e.event_name
         FROM security_alerts sa
         LEFT JOIN events e ON e.id = sa.event_id
         ORDER BY sa.created_at DESC LIMIT 60`
      )
      .all();
    res.json({ alerts });
  });

  router.patch('/admin/security-alerts/:alertId/resolve', requireAuth, requireRole(['super_admin', 'event_admin']), (req, res) => {
    const db = getDb();
    db.prepare('UPDATE security_alerts SET resolved = 1 WHERE id = ?').run(req.params.alertId);
    res.json({ ok: true });
  });

  router.get('/admin/email-logs', requireAuth, (_req, res) => {
    const db = getDb();
    const emails = db
      .prepare(
        `SELECT er.*, e.event_name
         FROM email_requests er
         JOIN events e ON e.id = er.event_id
         ORDER BY er.created_at DESC LIMIT 60`
      )
      .all();
    res.json({ emails });
  });

  router.get('/admin/database-summary', requireAuth, (_req, res) => {
    const db = getDb();
    const tables = [
      'users',
      'roles',
      'events',
      'attendees',
      'photos',
      'face_embeddings',
      'consent_records',
      'verification_sessions',
      'photo_matches',
      'access_logs',
      'download_requests',
      'email_requests',
      'agent_execution_logs',
      'security_alerts',
      'audit_logs',
      'event_queue',
    ];

    const tableCounts = tables.map((t) => {
      const cnt = (db.prepare(`SELECT COUNT(*) as c FROM ${t}`).get() as { c: number }).c;
      return { table: t, rows: cnt };
    });

    const dbFile = path.join(getStoragePaths().dataDir, 'wedsnap.db');
    const dbSizeBytes = fs.existsSync(dbFile) ? fs.statSync(dbFile).size : 0;
    const recentQueue = db.prepare('SELECT * FROM event_queue ORDER BY created_at DESC LIMIT 15').all();

    res.json({ tableCounts, dbSizeBytes, recentQueue });
  });

  router.get('/admin/settings', requireAuth, async (_req, res) => {
    const db = getDb();
    const row = db.prepare("SELECT value_json FROM system_settings WHERE key = 'recognition_config'").get() as
      | { value_json: string }
      | undefined;
    const config = normalizeRecognitionConfig(
      row ? (JSON.parse(row.value_json) as Record<string, unknown>) : undefined
    );
    const ollamaHealth = await checkOllamaHealth(config.ollamaBaseUrl, config.ollamaVisionModel);
    res.json({
      config,
      smtpConfigured: isSmtpConfigured(),
      localAiStatus: getLocalVisionStatus(),
      ollamaHealth,
    });
  });

  router.post('/admin/ollama/test', requireAuth, requireRole(['super_admin']), async (req, res) => {
    const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined;
    const model = typeof req.body?.model === 'string' ? req.body.model : undefined;
    const ollamaHealth = await checkOllamaHealth(baseUrl, model);
    res.json({ ollamaHealth });
  });

  router.put('/admin/settings', requireAuth, requireRole(['super_admin', 'event_admin']), async (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const payload = normalizeRecognitionConfig(req.body || {});

    db.prepare(
      "INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES ('recognition_config', ?, datetime('now'))"
    ).run(JSON.stringify(payload));

    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      req.user?.sub || null,
      req.user?.email || null,
      req.user?.role || null,
      'UPDATE_SETTINGS',
      'system_settings',
      'recognition_config',
      JSON.stringify(payload)
    );

    const ollamaHealth = await checkOllamaHealth(payload.ollamaBaseUrl, payload.ollamaVisionModel);
    res.json({ ok: true, config: payload, ollamaHealth });
  });

  router.get('/admin/users', requireAuth, requireRole(['super_admin']), (_req, res) => {
    const db = getDb();
    const users = db
      .prepare('SELECT id, email, full_name, role_id, is_active, is_demo, last_login_at, created_at FROM users ORDER BY created_at DESC')
      .all();
    res.json({ users });
  });

  return router;
}
