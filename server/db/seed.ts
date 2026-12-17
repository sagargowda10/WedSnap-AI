import type { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ALLOWED_ADMIN_EMAIL } from '../middleware/auth.ts';

function makeDeterministicVector(seedStr: string, dims = 128): number[] {
  const vec: number[] = [];
  let normSq = 0;
  for (let i = 0; i < dims; i++) {
    const hash = crypto
      .createHash('sha256')
      .update(`${seedStr}:${i}`)
      .digest();
    // Map first 4 bytes to [-1, 1]
    const raw = hash.readInt32BE(0) / 2147483647;
    vec.push(raw);
    normSq += raw * raw;
  }
  const norm = Math.sqrt(normSq) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function enforceSingleAdminPolicy(db: DatabaseSync): void {
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  const existingAdmin = db
    .prepare('SELECT id, email, password_hash FROM users WHERE id = ?')
    .get('usr_super_1') as { id: string; email: string; password_hash: string | null } | undefined;

  if (!existingAdmin) {
    const initialHash = envPasscode ? bcrypt.hashSync(envPasscode, 10) : null;
    db.prepare(
      'INSERT INTO users (id, email, full_name, password_hash, role_id, is_active, is_demo) VALUES (?, ?, ?, ?, ?, 1, 0)'
    ).run('usr_super_1', ALLOWED_ADMIN_EMAIL, 'Sagar Gowda (Admin)', initialHash, 'super_admin');
  } else {
    const currentEmail = String(existingAdmin.email || '').trim().toLowerCase();
    const nextHash =
      currentEmail === ALLOWED_ADMIN_EMAIL
        ? existingAdmin.password_hash
        : envPasscode
          ? bcrypt.hashSync(envPasscode, 10)
          : null;
    db.prepare(
      'UPDATE users SET email = ?, full_name = ?, password_hash = ?, role_id = ?, is_active = 1, is_demo = 0 WHERE id = ?'
    ).run(ALLOWED_ADMIN_EMAIL, 'Sagar Gowda (Admin)', nextHash, 'super_admin', 'usr_super_1');
  }

  // Reassign any foreign-key references from legacy seeded accounts to the single authorized admin
  db.prepare('UPDATE events SET created_by = ? WHERE created_by IS NOT NULL AND created_by != ?').run(
    'usr_super_1',
    'usr_super_1'
  );
  db.prepare('UPDATE photos SET uploaded_by = ? WHERE uploaded_by IS NOT NULL AND uploaded_by != ?').run(
    'usr_super_1',
    'usr_super_1'
  );

  // Remove every other admin/staff/demo user account
  db.prepare('DELETE FROM users WHERE id != ?').run('usr_super_1');
}

export function seedDatabase(db: DatabaseSync): void {
  const existingRoles = db.prepare('SELECT COUNT(*) as cnt FROM roles').get() as { cnt: number };
  if (existingRoles.cnt > 0) {
    enforceSingleAdminPolicy(db);
    return;
  }

  const insertRole = db.prepare(
    'INSERT INTO roles (id, name, description, permissions_json) VALUES (?, ?, ?, ?)'
  );
  insertRole.run(
    'super_admin',
    'Super Admin',
    'Full platform control, RBAC management, system settings, and analytics.',
    JSON.stringify(['*'])
  );
  insertRole.run(
    'event_admin',
    'Event Admin',
    'Create events, manage attendees, generate QR codes, monitor AI agents and logs.',
    JSON.stringify(['events:*', 'photos:*', 'attendees:*', 'logs:read', 'agents:read', 'analytics:read'])
  );
  insertRole.run(
    'photographer',
    'Photographer',
    'Upload wedding photographs, monitor face processing queues, manage collections.',
    JSON.stringify(['events:read', 'photos:upload', 'photos:read', 'photos:reprocess'])
  );
  insertRole.run(
    'attendee',
    'Attendee',
    'Scan event QR code, complete liveness verification, access authorized gallery.',
    JSON.stringify(['gallery:own', 'download:own', 'email:own'])
  );

  // Single-admin account: password_hash is NULL until claimed via Sign Up as Admin OR env ADMIN_PASSCODE
  const insertUser = db.prepare(
    'INSERT INTO users (id, email, full_name, password_hash, role_id, is_active, is_demo) VALUES (?, ?, ?, ?, ?, 1, ?)'
  );
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  const initialHash = envPasscode ? bcrypt.hashSync(envPasscode, 10) : null;

  insertUser.run('usr_super_1', ALLOWED_ADMIN_EMAIL, 'Sagar Gowda (Admin)', initialHash, 'super_admin', 0);

  // Default System Settings
  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO system_settings (key, value_json) VALUES (?, ?)'
  );
  insertSetting.run(
    'recognition_config',
    JSON.stringify({
      similarityThreshold: 0.72,
      livenessMinScore: 0.70,
      maxVerificationRetries: 3,
      retentionDays: 30,
      requireEmailOtp: true,
      enableGeminiVisionAssist: true,
      enableOllamaVision: true,
      ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
      ollamaVisionModel: process.env.OLLAMA_VISION_MODEL || 'llama3.2-vision',
    })
  );

  // Demo Events
  const insertEvent = db.prepare(`
    INSERT INTO events (
      id, event_name, couple_names, event_date, venue, description,
      cover_image, qr_token, status, registration_enabled, retention_days, similarity_threshold, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertEvent.run(
    'WED2026001',
    'Sagar & Priya Wedding',
    'Sagar Gowda & Priya Nair',
    '2026-12-16',
    'Taj West End Courtyard, Bengaluru',
    'Welcome to Sagar & Priya’s Wedding Celebration! Verify your identity with a quick live selfie to unlock every candid moment you appear in.',
    '/src/assets/images/wedding_hero_ceremony_1797421558984.jpg',
    'qr_wed2026001_sagar_priya',
    'active',
    1,
    30,
    0.72,
    'usr_super_1'
  );

  insertEvent.run(
    'WED2026002',
    'Ananya & Vikram Reception',
    'Ananya Sharma & Vikram Mehta',
    '2026-12-20',
    'The Leela Palace Gardens, Udaipur',
    'Evening lakeside reception and sangeet celebration. Scan and verify to download your personalized reception gallery.',
    '/src/assets/images/wedding_portrait_couple_1797421559366.jpg',
    'qr_wed2026002_ananya_vikram',
    'active',
    1,
    45,
    0.74,
    'usr_super_1'
  );

  // Seed Sample Wedding Photos (referencing the generated high-res editorial wedding images)
  const insertPhoto = db.prepare(`
    INSERT INTO photos (
      id, event_id, filename, storage_path, public_preview_url, mime_type,
      file_size, width, height, sha256_hash, processing_status, face_count, quality_score, uploaded_by
    ) VALUES (?, ?, ?, ?, ?, 'image/jpeg', ?, ?, ?, ?, 'processed', ?, ?, ?)
  `);

  const samplePhotos = [
    {
      id: 'pht_wed1_01',
      eventId: 'WED2026001',
      filename: 'mandap_ceremony_golden_hour.jpg',
      url: '/src/assets/images/wedding_hero_ceremony_1797421558984.jpg',
      size: 1842310,
      w: 1600,
      h: 900,
      faces: 6,
      quality: 0.96,
      hints: ['Rahul Sharma', 'Sagar Gowda', 'Priya Nair', 'Guest A'],
    },
    {
      id: 'pht_wed1_02',
      eventId: 'WED2026001',
      filename: 'courtyard_group_portrait.jpg',
      url: '/src/assets/images/wedding_group_rahul_1_1797421559790.jpg',
      size: 1529400,
      w: 1200,
      h: 900,
      faces: 6,
      quality: 0.98,
      hints: ['Rahul Sharma', 'Sagar Gowda', 'Priya Nair', 'Meera K'],
    },
    {
      id: 'pht_wed1_03',
      eventId: 'WED2026001',
      filename: 'sangeet_fairy_lights_applause.jpg',
      url: '/src/assets/images/wedding_group_rahul_2_1797421559016.jpg',
      size: 1612800,
      w: 1200,
      h: 900,
      faces: 8,
      quality: 0.94,
      hints: ['Rahul Sharma', 'Priya Nair', 'Rohan Verma'],
    },
    {
      id: 'pht_wed1_04',
      eventId: 'WED2026001',
      filename: 'mehendi_bridesmaids_laughing.jpg',
      url: '/src/assets/images/wedding_group_priya_3_1797421559859.jpg',
      size: 1498120,
      w: 1200,
      h: 900,
      faces: 5,
      quality: 0.97,
      hints: ['Priya Nair', 'Kavya R', 'Neha S'],
    },
    {
      id: 'pht_wed1_05',
      eventId: 'WED2026001',
      filename: 'couple_twilight_portrait.jpg',
      url: '/src/assets/images/wedding_portrait_couple_1797421559366.jpg',
      size: 1384200,
      w: 1024,
      h: 1024,
      faces: 2,
      quality: 0.99,
      hints: ['Sagar Gowda', 'Priya Nair'],
    },
    {
      id: 'pht_wed2_01',
      eventId: 'WED2026002',
      filename: 'udaipur_reception_couple.jpg',
      url: '/src/assets/images/wedding_portrait_couple_1797421559366.jpg',
      size: 1384200,
      w: 1024,
      h: 1024,
      faces: 2,
      quality: 0.98,
      hints: ['Ananya Sharma', 'Vikram Mehta'],
    },
  ];

  const insertEmb = db.prepare(`
    INSERT INTO face_embeddings (
      id, photo_id, event_id, face_index, bbox_json, confidence, embedding_json, model_version, label_hint
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'wedsnap-cv-128d-v1', ?)
  `);

  for (const p of samplePhotos) {
    const hash = crypto.createHash('sha256').update(p.id).digest('hex');
    insertPhoto.run(
      p.id,
      p.eventId,
      p.filename,
      p.url,
      p.url,
      p.size,
      p.w,
      p.h,
      hash,
      p.faces,
      p.quality,
      'usr_super_1'
    );
    p.hints.forEach((hint, idx) => {
      const vec = makeDeterministicVector(`${p.eventId}:${hint}`);
      const bbox = { x: 0.15 + idx * 0.18, y: 0.22, w: 0.14, h: 0.2 };
      insertEmb.run(
        `emb_${p.id}_${idx}`,
        p.id,
        p.eventId,
        idx,
        JSON.stringify(bbox),
        0.96 - idx * 0.01,
        JSON.stringify(vec),
        hint
      );
    });
  }

  // Seed Sample Attendees, Consents, Verification Sessions, Matches, Access Logs & Emails
  const insertAttendee = db.prepare(`
    INSERT INTO attendees (
      id, event_id, full_name, email, email_verified, consent_status, verification_status, reference_thumb_path, created_at
    ) VALUES (?, ?, ?, ?, 1, 'granted', 'verified', ?, ?)
  `);

  const insertSession = db.prepare(`
    INSERT INTO verification_sessions (
      id, event_id, attendee_id, challenge_sequence_json, liveness_status, anti_spoof_score,
      face_match_score, decision, reason_codes_json, reasons_json, telemetry_json,
      reference_thumb_path, retry_count, is_simulation, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'), ?)
  `);

  const insertMatch = db.prepare(`
    INSERT INTO photo_matches (id, session_id, attendee_id, event_id, photo_id, similarity_score)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const insertAccessLog = db.prepare(`
    INSERT INTO access_logs (
      id, event_id, attendee_id, session_id, attendee_name, attendee_email,
      reference_thumb_path, liveness_result, auth_result, matched_count,
      action, verification_status, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const demoAttendees = [
    {
      id: 'att_rahul_1',
      eventId: 'WED2026001',
      name: 'Rahul Sharma',
      email: 'rahul@gmail.com',
      thumb: '/src/assets/images/wedding_group_rahul_1_1797421559790.jpg',
      time: '2026-12-16 14:45:00',
      action: 'Viewed',
      sessionId: 'sess_demo_rahul',
      matchedPhotos: ['pht_wed1_01', 'pht_wed1_02', 'pht_wed1_03'],
    },
    {
      id: 'att_priya_2',
      eventId: 'WED2026001',
      name: 'Priya Nair',
      email: 'priya@gmail.com',
      thumb: '/src/assets/images/wedding_group_priya_3_1797421559859.jpg',
      time: '2026-12-16 14:30:00',
      action: 'Downloaded',
      sessionId: 'sess_demo_priya',
      matchedPhotos: ['pht_wed1_01', 'pht_wed1_02', 'pht_wed1_03', 'pht_wed1_04', 'pht_wed1_05'],
    },
    {
      id: 'att_sagar_3',
      eventId: 'WED2026001',
      name: 'Sagar Gowda',
      email: 'sagar@gmail.com',
      thumb: '/src/assets/images/wedding_portrait_couple_1797421559366.jpg',
      time: '2026-12-16 14:20:00',
      action: 'Emailed',
      sessionId: 'sess_demo_sagar',
      matchedPhotos: ['pht_wed1_01', 'pht_wed1_02', 'pht_wed1_05'],
    },
  ];

  for (const a of demoAttendees) {
    insertAttendee.run(a.id, a.eventId, a.name, a.email, a.thumb, a.time);
    db.prepare(
      `INSERT INTO consent_records (id, attendee_id, session_id, event_id, accepted_biometric, accepted_retention, consented_at)
       VALUES (?, ?, ?, ?, 1, 1, ?)`
    ).run(`con_${a.id}`, a.id, a.sessionId, a.eventId, a.time);

    insertSession.run(
      a.sessionId,
      a.eventId,
      a.id,
      JSON.stringify(['left', 'straight', 'right']),
      'passed',
      0.95,
      0.93,
      'GREEN',
      '[]',
      '[]',
      JSON.stringify({ luminance: 148, sharpness: 0.91, faceCount: 1, poseStepsCompleted: 3 }),
      a.thumb,
      0,
      1,
      a.time
    );

    a.matchedPhotos.forEach((pid, idx) => {
      insertMatch.run(`mtc_${a.id}_${pid}`, a.sessionId, a.id, a.eventId, pid, Number((0.94 - idx * 0.03).toFixed(3)));
    });

    insertAccessLog.run(
      `log_${a.id}`,
      a.eventId,
      a.id,
      a.sessionId,
      a.name,
      a.email,
      a.thumb,
      'PASSED',
      'GREEN',
      a.matchedPhotos.length,
      a.action,
      'Verified',
      JSON.stringify({ source: 'demo_seed', challenge: ['left', 'straight', 'right'] }),
      a.time
    );
  }

  // Seed one RED security attempt for visibility in Liveness/Security monitoring
  insertSession.run(
    'sess_demo_spoof_1',
    'WED2026001',
    null,
    JSON.stringify(['right', 'straight', 'left']),
    'failed',
    0.28,
    0.0,
    'RED',
    JSON.stringify(['MULTIPLE_FACES_DETECTED', 'POSSIBLE_SCREEN_GLARE', 'LOW_SHARPNESS']),
    JSON.stringify([
      'Multiple faces detected inside the verification frame.',
      'Possible phone-screen glare or flat photograph presentation detected.',
      'Facial image clarity was below the required verification threshold.',
    ]),
    JSON.stringify({ luminance: 92, sharpness: 0.34, faceCount: 2, poseStepsCompleted: 1 }),
    null,
    1,
    1,
    '2026-12-16 14:10:00'
  );

  insertAccessLog.run(
    'log_demo_blocked_1',
    'WED2026001',
    null,
    'sess_demo_spoof_1',
    'Unverified Visitor',
    'unverified@session.local',
    null,
    'FAILED',
    'RED',
    0,
    'Failed',
    'Blocked',
    JSON.stringify({
      reasons: [
        'Multiple faces detected inside the verification frame.',
        'Possible phone-screen glare or flat photograph presentation detected.',
      ],
    }),
    '2026-12-16 14:10:00'
  );

  db.prepare(`
    INSERT INTO security_alerts (id, event_id, session_id, alert_type, severity, summary, reason_codes_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'alt_demo_1',
    'WED2026001',
    'sess_demo_spoof_1',
    'LIVENESS_PRESENTATION_WARNING',
    'high',
    'Session blocked after detecting multiple faces and flat screen reflection signals.',
    JSON.stringify(['MULTIPLE_FACES_DETECTED', 'POSSIBLE_SCREEN_GLARE']),
    '2026-12-16 14:10:00'
  );

  db.prepare(`
    INSERT INTO email_requests (
      id, event_id, attendee_id, session_id, recipient_email, photo_count, zip_size,
      delivery_mode, status, provider_message_id, preview_subject, preview_body, created_at, delivered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'eml_demo_1',
    'WED2026001',
    'att_sagar_3',
    'sess_demo_sagar',
    'sagar@gmail.com',
    3,
    4755910,
    'simulated_outbox',
    'sent',
    'demo_msg_sagar_01',
    'Your Personalized Wedding Photos — Sagar & Priya Wedding',
    'Hello Sagar Gowda, 3 matched photos from Sagar & Priya Wedding are ready for secure download.',
    '2026-12-16 14:21:00',
    '2026-12-16 14:21:03'
  );

  // Seed Agent Execution Logs for Agent Monitor
  const insertAgentLog = db.prepare(`
    INSERT INTO agent_execution_logs (
      id, workflow_id, event_id, agent_name, task_description, status, is_simulated,
      duration_ms, input_summary, output_summary, retry_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);

  const seedAgentRows = [
    ['agl_1', 'wf_seed_001', 'WED2026001', 'Supervisor Agent', 'Route photo batch ingestion workflow', 'completed', 0, 42, '5 wedding photographs queued', 'Dispatched to Vision Agent'],
    ['agl_2', 'wf_seed_001', 'WED2026001', 'Vision Agent', 'Detect faces and extract 128-d normalized embeddings', 'completed', 0, 618, '5 high-res photos', '27 face embeddings indexed'],
    ['agl_3', 'wf_seed_002', 'WED2026001', 'Liveness Agent', 'Evaluate head-pose challenge (Left → Straight → Right)', 'completed', 1, 285, '3 pose keyframes + telemetry', 'Liveness PASSED (score 0.95)'],
    ['agl_4', 'wf_seed_002', 'WED2026001', 'Authorization Agent', 'Evaluate consent, liveness, and confidence gates', 'completed', 0, 34, 'Session sess_demo_rahul', 'Decision: GREEN'],
    ['agl_5', 'wf_seed_002', 'WED2026001', 'Matching Agent', 'Cosine similarity vector search scoped to WED2026001', 'completed', 0, 58, 'Query 128-d live vector', '3 matched photos above 0.72'],
    ['agl_6', 'wf_seed_002', 'WED2026001', 'Gallery Agent', 'Assemble access-controlled gallery for Rahul Sharma', 'completed', 0, 29, '3 authorized photo IDs', 'Gallery unlocked'],
    ['agl_7', 'wf_seed_003', 'WED2026001', 'Delivery Agent', 'Build ZIP archive and dispatch Gmail delivery', 'completed', 1, 412, 'sagar@gmail.com (3 photos)', 'Dispatched (Dev Outbox Simulator)'],
    ['agl_8', 'wf_seed_003', 'WED2026001', 'Analytics Agent', 'Aggregate event access and conversion metrics', 'completed', 0, 38, 'Event WED2026001', 'Dashboard KPIs refreshed'],
    ['agl_9', 'wf_seed_004', 'WED2026001', 'Security & Audit Agent', 'Inspect failed liveness session & log alert', 'completed', 0, 44, 'Session sess_demo_spoof_1', 'Logged RED block + high alert'],
  ];

  for (const row of seedAgentRows) {
    insertAgentLog.run(row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], '2026-12-16 14:45:00');
  }

  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'aud_seed_1',
    'usr_super_1',
    ALLOWED_ADMIN_EMAIL,
    'super_admin',
    'SEED_DEMO_ENVIRONMENT',
    'event',
    'WED2026001',
    JSON.stringify({ note: 'Initialized demo wedding event WED2026001 and sample indexed photos' })
  );
}
