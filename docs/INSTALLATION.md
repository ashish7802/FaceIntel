# Installation & Deployment Guide

## Prerequisites
- Node.js 22+
- PostgreSQL 16 with `pgvector` extension (`CREATE EXTENSION IF NOT EXISTS vector;`)
- Firebase Authentication project (`firebase-applet-config.json`)
- Optional: Docker & Docker Compose for self-hosted container deployment

## 1. Environment Variables
Copy `.env.example` to `.env` and populate server-side secrets (never expose secrets in frontend bundles):

- `EMBEDDING_ENCRYPTION_KEY`: 64-character hex string (32 bytes) for AES-256-GCM embedding envelope encryption. If omitted in local preview, an ephemeral runtime key is generated in memory.
- `UNSPLASH_ACCESS_KEY` *(optional)*: Official Unsplash API access key. Without this key, the Unsplash connector honestly reports `credentials_required`.
- `PEXELS_API_KEY` *(optional)*: Official Pexels API key. Without this key, the Pexels connector honestly reports `credentials_required`.
- `OPENVERSE_CLIENT_ID` / `OPENVERSE_CLIENT_SECRET` *(optional)*: Higher-quota Openverse credentials.
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`: Injected automatically in Cloud SQL runtime or configured in `docker-compose.yml`.

> **Permitted Open Sources Working Out-of-the-Box (No API Key Required):**
> - **Wikimedia Commons Official API** (`commons.wikimedia.org/w/api.php`)
> - **NASA Image & Video Library API** (`images-api.nasa.gov/search`)
> - **Openverse Anonymous Tier** (`api.openverse.org/v1/images/`)
> - **Organization Permitted Archive** (local synthetic evaluation assets)

## 2. Database Schema & Migrations (Drizzle ORM + pgvector)
```bash
npm install
npx drizzle-kit push --config=src/db/drizzle.config.ts
```

## 3. Running Locally
```bash
npm run dev
# Serves Express API + Vite SPA + local face detection model weights at http://localhost:3000
```

## 4. Running Automated Tests
```bash
npm test
npm run lint
npm run build
```

## 5. Docker Deployment (PostgreSQL + pgvector + Redis + MinIO)
```bash
docker compose up --build -d
```
