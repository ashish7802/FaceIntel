<p align="center">
  <img src="public/logo.jpg" alt="FaceIntel Logo" width="180" />
</p>

<h1 align="center">FaceIntel — Vigilance Core</h1>

<p align="center">
  <strong>Consent-Based Biometric Verification, Permitted Public Image Discovery &amp; Intelligence Investigation Platform</strong>
</p>

<p align="center">
  <a href="docs/API.md">REST API v1</a> ·
  <a href="docs/INSTALLATION.md">Installation Guide</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#security--governance-controls">Security &amp; Governance</a> ·
  <a href="#verification--testing">Verification</a>
</p>

---

## Overview

**FaceIntel (Vigilance Core)** is a full-stack intelligence investigation platform built with **TypeScript, React 19, Tailwind CSS v4, Express, Drizzle ORM, and PostgreSQL + pgvector**. It combines:

- **Authorized Face Intelligence**: Local neural-network face detection, 68-point facial landmarks, image quality gating, and 128-dimensional L2-normalized embeddings (`@vladmandic/face-api`) compared strictly against explicitly consented, non-revoked, non-expired tenant galleries via **pgvector** cosine similarity (`<=>`).
- **Permitted Public Image Discovery**: Official API connectors (Wikimedia Commons, NASA Image Library, Openverse, plus key-gated Unsplash & Pexels) with genuine continuation/pagination, SSRF host allowlisting, rate limiting, and **real SHA-256 byte checksums + pixel-decoded 64-bit perceptual dHash deduplication**.
- **Temporal & Provenance Intelligence**: Strict separation of `captured_at`, `published_at`, `modified_at`, and `indexed_at` timestamps with DST-safe IANA timezone filtering (default `Asia/Kolkata`) that never fabricates missing clock times.
- **Investigation Case Management & Evidence Vault**: Purpose-bound cases, SHA-256-verified evidence versioning, retention schedules, and auditable secure deletion.
- **Intelligence Correlation Engine**: Structured entity & relationship mapping (`organization`, `person`, `website`, `domain`, `public_record`, `document`, `image`, `location`, `event`) with entity deduplication, source provenance, confidence labels, and automatic source-conflict alerts.
- **Reporting & Tamper-Evident Audit Trail**: Case dossier exports (PDF/Print, CSV, JSON) and PostgreSQL advisory-locked SHA-256 hash-chained audit logs.

---

## Operating Boundaries

FaceIntel is engineered around strict ethical and legal boundaries:

1. **Consent-Gated Biometrics Only**: Biometric matching is isolated to explicitly enrolled, active, non-revoked, non-expired tenant records matching the case purpose. Public discovery catalogs never trigger open-web facial identification of strangers.
2. **Human-in-the-Loop Mandatory**: Similarity scores are model-specific leads—never proof of identity. Every candidate match preserves its immutable original score and requires a documented human reviewer rationale.
3. **Honest Completeness**: Missing search results or missing timestamps are never fabricated; a zero-result query means no match in the connected, permitted catalog.

---

## Architecture

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Recharts, Lucide Icons, Vite 8 |
| **Backend API** | Node.js 22+, Express 4, Helmet, Multer |
| **Database & Vector Search** | PostgreSQL 16 + `pgvector` (`vector(128)` + HNSW cosine index) via Drizzle ORM |
| **Face Inference** | `@vladmandic/face-api` (`SSD-MobileNetV1`, `FaceLandmark68Net`, `ResNet34-128d`) served from `/models` |
| **Image Hashing** | `jpeg-js` + `pngjs` pixel decoding for 64-bit dHash & Node `crypto` SHA-256 |
| **Auth & Security** | Firebase Admin OIDC token verification, 5-role RBAC, AES-256-GCM key-versioned envelopes |

---

## Security & Governance Controls

- **Least-Privilege Provisioning**: Newly authenticated Firebase users default to `operator`. `org_admin` and `platform_owner` bootstrap provisioning is restricted to verified emails in `BOOTSTRAP_ADMIN_EMAILS` / `PLATFORM_OWNER_EMAILS`.
- **Optional Enforced MFA**: Set `REQUIRE_MFA=true` to require `sign_in_second_factor` claims on all `/api/v1/*` requests.
- **Persistent Keyring & Key Rotation**: Production startup requires a 64-char hex `EMBEDDING_ENCRYPTION_KEY` (AES-256-GCM `v2:<keyId>` envelopes) and supports seamless rotation via `EMBEDDING_PREVIOUS_KEYS` and `POST /api/v1/admin/keys/rotate`.
- **Magic-Byte & Polyglot Guard**: Rejects MIME spoofing and embedded `<script>`/`<svg>` payloads on upload.
- **Transactional Audit Chain**: `appendAuditEvent` uses PostgreSQL transaction advisory locks (`pg_advisory_xact_lock`) to prevent hash-chain forks under concurrency.

---

## Quick Start

### Prerequisites
- Node.js 22+
- PostgreSQL 16 with `pgvector` (or Docker Compose)
- Firebase project (`firebase-applet-config.json`)

### 1. Install & Configure
```bash
npm install
cp .env.example .env
# Set SQL_* variables and a 64-char hex EMBEDDING_ENCRYPTION_KEY in .env
```

### 2. Push Schema & Start Locally
```bash
npx drizzle-kit push --config=src/db/drizzle.config.ts
npm run dev
# Serves Express API + Vite SPA + local /models at http://localhost:3000
```

### 3. Docker Deployment (PostgreSQL + pgvector + App)
```bash
docker compose up --build -d
```

---

## Verification & Testing

Run TypeScript checks, automated tests, and production builds:

```bash
npm run lint    # tsc --noEmit
npm test        # tsx --test src/lib/*.test.ts
npm run build   # vite build
```

---

## Documentation

- [REST API v1 Reference](docs/API.md)
- [Installation & Deployment Guide](docs/INSTALLATION.md)
