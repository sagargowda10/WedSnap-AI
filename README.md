# WedSnap-AI
# WedSnap AI — Scan • Verify • Relive Your Special Moments

AI-powered wedding photography retrieval platform with live webcam verification, active head-movement liveness checks, multi-agent workflow orchestration, personalized photo galleries, ZIP exports, and email delivery.

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:3000`:
- **Landing Page**: `/`
- **Live Demo Attendee Flow**: `/event/WED2026001` (Sagar & Priya Wedding)
- **Admin Sign Up & Sign In**: `/login` (single authorized administrator access)
- **Admin Dashboard**: `/admin`

## Automated Tests

```bash
npm test
```

## Build & Typecheck

```bash
npm run lint
npm run build
```

## Configuration
Copy `.env.example` to `.env` to configure `GEMINI_API_KEY`, `ADMIN_PASSCODE`, `JWT_SECRET`, and optional `SMTP_*` email credentials. When SMTP credentials are omitted, email OTPs and gallery dispatches log transparently into the Dev Outbox Simulator.
