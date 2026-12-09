# Platform Architecture

## Overview
FaceIntel (Vigilance Core) is a TypeScript full-stack intelligence investigation platform:

- **Frontend (`src/components/`, `src/context/WorkspaceContext.tsx`)**: React 19 + Tailwind CSS v4 + Vite 8 SPA with 15 investigation workspaces (Dashboard, Cases, Evidence Vault, Entity Correlation, Case Reports, Image Discovery, Image Search, Search Results, Source Management, Face Detection, Authorized Matching, Person Enrollment, Review Queue, Audit Logs, Settings).
- **Backend API (`server.ts`)**: Express 4 REST API (`/api/v1/*`) with Helmet, CORS origin validation, rate limiting, and `/models` static serving of `@vladmandic/face-api` weights.
- **Database (`src/db/schema.ts`, `src/db/migrate.ts`, `src/db/repository.ts`, `src/db/intelligence-repository.ts`)**: PostgreSQL 16 + `pgvector` managed via Drizzle ORM and versioned SQL migrations (`schema_migrations`).
- **Biometrics (`src/lib/faceEngine.ts`, `src/lib/biometrics.ts`)**: Browser-side neural detection (`SSD-MobileNetV1`, `FaceLandmark68Net`, `ResNet34-128d`) + server-side validation, AES-256-GCM encryption, and `pgvector` cosine similarity search.
- **Image Intelligence (`src/server/connectors.ts`, `src/lib/image-hash.ts`, `src/lib/dedup.ts`)**: Permitted public API connectors with real continuation cursors, byte-level SHA-256 verification, and `jpeg-js`/`pngjs` pixel-decoded 64-bit dHash deduplication.
