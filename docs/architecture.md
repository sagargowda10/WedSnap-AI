# WedSnap AI — Architecture, API, Security & Privacy Documentation

## 1. System Overview
WedSnap AI is a full-stack wedding photography discovery platform using live camera verification, multi-agent workflow orchestration, event-scoped vector similarity search, and access-controlled ZIP & email delivery.

### Runtime Adaptation Note
In this Node.js 22 + Express + React 19 container environment:
- **Database**: Uses Node 22 built-in `node:sqlite` (`data/wedsnap.db`) with strict foreign keys and normalized schema mirroring the included PostgreSQL + `pgvector` production DDL (`database/schema.sql`).
- **AI & Vision**: Uses `@google/genai` (`gemini-4-hydrogen` via `ai.interactions.create`) server-side when `GEMINI_API_KEY` is configured, paired with deterministic client-side canvas CV telemetry (luminance, edge sharpness, glare ratio, motion delta) and 128-d L2-normalized vector similarity matching. When `GEMINI_API_KEY` is absent, deterministic fallback is explicitly labeled (`cv_deterministic`).
- **Multi-Agent Workflow**: Implements a stateful Supervisor + 8 specialized agents (`Vision`, `Liveness`, `Authorization`, `Matching`, `Gallery`, `Delivery`, `Analytics`, `Security & Audit`) logging every execution step to `agent_execution_logs` and asynchronous topic records to `event_queue`.

## 2. Core REST Endpoints
- **Auth & RBAC**: `POST /api/auth/login`, `POST /api/auth/claim-admin`, `POST /api/auth/register`, `POST /api/auth/refresh`, `GET /api/auth/me`
- **Public Event & QR**: `GET /api/public/events/:eventToken`, `GET /api/public/events/:eventId/qr`
- **Events (Admin)**: `GET/POST /api/events`, `PUT/DELETE /api/events/:eventId`, `GET /api/events/:eventId/qr`
- **Photos**: `POST /api/photos/upload`, `GET /api/photos`, `POST /api/photos/:photoId/reprocess`, `DELETE /api/photos/:photoId`, `GET /api/photos/:photoId/authorized-preview`
- **Verification**: `POST /api/verification/start`, `POST /api/verification/consent`, `POST /api/verification/authorize`, `POST /api/verification/manual-review`
- **Gallery & Delivery**: `POST /api/attendees/register-email`, `POST /api/attendees/verify-otp`, `GET /api/gallery/my-photos`, `POST /api/gallery/download-all`, `POST /api/gallery/download-selected`, `GET /api/gallery/zip/:downloadId`, `POST /api/gallery/email`, `POST /api/attendees/delete-biometrics`
- **Admin Monitoring**: `GET /api/analytics/overview`, `GET /api/analytics/events`, `GET /api/analytics/access-logs`, `GET /api/agents`, `GET /api/agents/executions`, `GET /api/admin/database-summary`, `GET /api/admin/security-alerts`, `GET/PUT /api/admin/settings`

## 3. Biometric Privacy & Security Controls
1. **Consent-First**: Camera permissions are requested only after explicit biometric & retention consent is recorded.
2. **Minimal Still Capture**: Captures only the pose challenge stills needed (never continuous video recording).
3. **Event-Level Isolation**: Vector similarity searches are strictly scoped by `event_id`; gallery tokens bind `(sessionId, eventId, decision='GREEN')`.
4. **Private Media Serving**: Wedding photos and consented reference thumbnails are served exclusively through authorized endpoints (`/api/photos/:id/authorized-preview` and `/api/admin/reference-thumb/:sessionId`), never public URLs.
5. **Right to Deletion**: Verified guests can delete their biometric reference thumbnail and embeddings immediately from the gallery footer.
