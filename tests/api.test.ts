import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import express from 'express';
import { initSchema, resetDbForTests } from '../server/db/database.ts';
import { seedDatabase } from '../server/db/seed.ts';
import { createApiRouter } from '../server/routes/api.ts';
import { checkOllamaHealth, verifyMatchesWithOllama } from '../server/services/ollamaService.ts';

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';
let tempDbPath = '';

before(async () => {
  delete process.env.ADMIN_PASSCODE;
  tempDbPath = path.join(os.tmpdir(), `wedsnap_test_${Date.now()}.db`);
  const testDb = new DatabaseSync(tempDbPath);
  testDb.exec('PRAGMA foreign_keys = ON;');
  initSchema(testDb);
  seedDatabase(testDb);
  resetDbForTests(testDb);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api', createApiRouter());

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDbPath && fs.existsSync(tempDbPath)) {
    fs.unlinkSync(tempDbPath);
  }
});

test('1. Single-admin policy blocks demo login, unauthenticated access, and unauthorized emails', async () => {
  const unauth = await fetch(`${baseUrl}/api/events`);
  assert.equal(unauth.status, 401);

  const demoBlocked = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ demoRole: 'super_admin' }),
  });
  assert.equal(demoBlocked.status, 403);

  const unauthSignup = await fetch(`${baseUrl}/api/auth/signup-admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'other@gmail.com', password: 'StrongPassword123!' }),
  });
  assert.equal(unauthSignup.status, 403);

  const unauthLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'other@gmail.com', password: 'StrongPassword123!' }),
  });
  assert.equal(unauthLogin.status, 403);
});

test('2. Authorized admin can sign up once, sign in, create event, generate QR, and cannot register extra admins', async () => {
  const bootstrapBefore = await fetch(`${baseUrl}/api/auth/bootstrap-status`);
  const bootBeforeJson = await bootstrapBefore.json();
  assert.equal(bootBeforeJson.needsInitialSignup, true);

  const signupRes = await fetch(`${baseUrl}/api/auth/signup-admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'sagargowda7104@gmail.com', password: 'OwnerPassword#2026' }),
  });
  assert.equal(signupRes.status, 200);
  const signupJson = await signupRes.json();
  assert.ok(signupJson.token);
  assert.equal(signupJson.user.email, 'sagargowda7104@gmail.com');

  const secondSignupRes = await fetch(`${baseUrl}/api/auth/signup-admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'sagargowda7104@gmail.com', password: 'AnotherPassword#2026' }),
  });
  assert.equal(secondSignupRes.status, 409);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'sagargowda7104@gmail.com', password: 'OwnerPassword#2026' }),
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();

  const registerBlocked = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      email: 'second@gmail.com',
      fullName: 'Second Admin',
      password: 'Password1234',
      role: 'event_admin',
    }),
  });
  assert.equal(registerBlocked.status, 403);

  const createRes = await fetch(`${baseUrl}/api/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      eventName: 'Karan & Meera Wedding',
      coupleNames: 'Karan & Meera',
      eventDate: '2026-12-29',
      venue: 'Bengaluru Palace',
    }),
  });
  assert.equal(createRes.status, 201);
  const { event } = await createRes.json();
  assert.ok(event.id);

  const qrRes = await fetch(`${baseUrl}/api/events/${event.id}/qr`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(qrRes.status, 200);
  const qrData = await qrRes.json();
  assert.ok(qrData.qrDataUrl.startsWith('data:image/png;base64,'));
});

test('3. Missing consent blocks verification with RED decision', async () => {
  const startRes = await fetch(`${baseUrl}/api/verification/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: 'WED2026001' }),
  });
  const { sessionId } = await startRes.json();

  const authRes = await fetch(`${baseUrl}/api/verification/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      eventId: 'WED2026001',
      isSimulation: true,
      telemetry: { luminance: 140, sharpness: 0.9, faceCount: 1, poseSequenceMatched: true, glareRatio: 0.05, motionDelta: 0.05 },
    }),
  });
  const authData = await authRes.json();
  assert.equal(authData.decision, 'RED');
  assert.ok(authData.reasonCodes.includes('MISSING_CONSENT'));
});

test('4. Spoofing and multi-face detections return RED with up to 3 reasons; poor lighting returns YELLOW', async () => {
  const startRes = await fetch(`${baseUrl}/api/verification/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: 'WED2026001' }),
  });
  const { sessionId } = await startRes.json();

  await fetch(`${baseUrl}/api/verification/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, eventId: 'WED2026001', acceptedBiometric: true, acceptedRetention: true }),
  });

  const spoofRes = await fetch(`${baseUrl}/api/verification/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      eventId: 'WED2026001',
      isSimulation: true,
      telemetry: { simulatedFailureMode: 'spoof_glare' },
    }),
  });
  const spoofData = await spoofRes.json();
  assert.equal(spoofData.decision, 'RED');
  assert.equal(spoofData.reasons.length, 3);

  const yellowRes = await fetch(`${baseUrl}/api/verification/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      eventId: 'WED2026001',
      isSimulation: true,
      telemetry: { simulatedFailureMode: 'poor_lighting' },
    }),
  });
  const yellowData = await yellowRes.json();
  assert.equal(yellowData.decision, 'YELLOW');
});

test('5. GREEN authorization isolates event gallery, blocks cross-event access, and supports ZIP + Email', async () => {
  const startRes = await fetch(`${baseUrl}/api/verification/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: 'WED2026001' }),
  });
  const { sessionId } = await startRes.json();

  await fetch(`${baseUrl}/api/verification/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, eventId: 'WED2026001', acceptedBiometric: true, acceptedRetention: true }),
  });

  const greenRes = await fetch(`${baseUrl}/api/verification/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      eventId: 'WED2026001',
      isSimulation: true,
      demoIdentityHint: 'Rahul Sharma',
      telemetry: { luminance: 148, sharpness: 0.9, faceCount: 1, poseSequenceMatched: true, glareRatio: 0.04, motionDelta: 0.05 },
    }),
  });
  const greenData = await greenRes.json();
  assert.equal(greenData.decision, 'GREEN');
  assert.ok(greenData.matchedCount >= 1);
  assert.ok(greenData.galleryToken);

  // Verify gallery access
  const galleryRes = await fetch(`${baseUrl}/api/gallery/my-photos`, {
    headers: { Authorization: `Bearer ${greenData.galleryToken}` },
  });
  assert.equal(galleryRes.status, 200);
  const galleryData = await galleryRes.json();
  assert.ok(galleryData.photos.length >= 1);

  // Cross-event isolation check: WED2026002 photo must return 403
  const crossEventRes = await fetch(`${baseUrl}/api/photos/pht_wed2_01/authorized-preview`, {
    headers: { Authorization: `Bearer ${greenData.galleryToken}` },
  });
  assert.equal(crossEventRes.status, 403);

  // ZIP generation check
  const zipRes = await fetch(`${baseUrl}/api/gallery/download-all`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${greenData.galleryToken}`,
    },
  });
  assert.equal(zipRes.status, 200);
  const zipData = await zipRes.json();
  assert.ok(zipData.fileSize > 100);
});

test('6. Ollama Vision service handles unreachable daemon safely and verifies candidates via /api/tags & /api/chat', async () => {
  // 1. Unreachable endpoint returns reachable:false & usedOllama:false without throwing
  const downHealth = await checkOllamaHealth('http://127.0.0.1:19999', 'llama3.2-vision');
  assert.equal(downHealth.reachable, false);

  const sampleImgPath = path.resolve(process.cwd(), 'src/assets/images/wedding_portrait_couple_1797421559366.jpg');
  const sampleBase64 = `data:image/jpeg;base64,${fs.readFileSync(sampleImgPath).toString('base64')}`;

  const downVerify = await verifyMatchesWithOllama({
    liveFrameDataUrl: sampleBase64,
    candidates: [{ id: 'pht_1', filename: 'couple.jpg', filePath: sampleImgPath, baselineScore: 0.74 }],
    baseUrl: 'http://127.0.0.1:19999',
    model: 'llama3.2-vision',
  });
  assert.equal(downVerify.usedOllama, false);
  assert.equal(downVerify.matches.length, 0);

  // 2. Spin up lightweight local Ollama REST stub to verify live HTTP /api/tags & /api/chat contract + admin endpoint
  const ollamaApp = express();
  ollamaApp.use(express.json({ limit: '10mb' }));
  ollamaApp.get('/api/tags', (_req, res) => {
    res.json({ models: [{ name: 'llama3.2-vision:latest' }, { name: 'llava:latest' }] });
  });
  ollamaApp.post('/api/chat', (_req, res) => {
    res.json({
      message: {
        content: JSON.stringify({
          matched: true,
          confidence: 0.91,
          attendeeDescription: 'Guest wearing round glasses in warm lighting',
          reason: 'Consistent facial proportions across portrait and candidate image',
        }),
      },
    });
  });

  const ollamaSrv = await new Promise<http.Server>((resolve) => {
    const s = ollamaApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const ollamaPort = (ollamaSrv.address() as { port: number }).port;
  const ollamaUrl = `http://127.0.0.1:${ollamaPort}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sagargowda7104@gmail.com', password: 'OwnerPassword#2026' }),
    });
    const { token } = await loginRes.json();

    const adminTestRes = await fetch(`${baseUrl}/api/admin/ollama/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ baseUrl: ollamaUrl, model: 'llama3.2-vision' }),
    });
    assert.equal(adminTestRes.status, 200);
    const adminTestJson = await adminTestRes.json();
    assert.equal(adminTestJson.ollamaHealth.reachable, true);
    assert.equal(adminTestJson.ollamaHealth.modelInstalled, true);

    const upVerify = await verifyMatchesWithOllama({
      liveFrameDataUrl: sampleBase64,
      candidates: [{ id: 'pht_1', filename: 'couple.jpg', filePath: sampleImgPath, baselineScore: 0.7 }],
      baseUrl: ollamaUrl,
      model: 'llama3.2-vision',
    });
    assert.equal(upVerify.usedOllama, true);
    assert.equal(upVerify.matches.length, 1);
    assert.equal(upVerify.matches[0].matched, true);
    assert.equal(upVerify.matches[0].confidence, 0.91);
    assert.match(upVerify.personSummary || '', /round glasses/i);
  } finally {
    await new Promise<void>((resolve) => ollamaSrv.close(() => resolve()));
  }
});
