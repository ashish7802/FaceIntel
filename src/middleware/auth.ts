import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { tenants, users } from '../db/schema.ts';

export type UserRole = 'platform_owner' | 'org_admin' | 'operator' | 'reviewer' | 'auditor';

export interface DbUserContext {
  id: number;
  uid: string;
  tenantId: number;
  email: string;
  displayName: string;
  role: UserRole;
  mfaState: string;
  status: string;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: DbUserContext;
}

async function getOrCreateTenantAndUser(decoded: DecodedIdToken): Promise<DbUserContext> {
  try {
    const existing = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
    if (existing.length > 0) {
      return existing[0] as DbUserContext;
    }

    // Ensure default tenant exists
    let tenantRows = await db.select().from(tenants).where(eq(tenants.slug, 'primary-ops-tenant')).limit(1);
    let tenantId: number;
    if (tenantRows.length === 0) {
      const inserted = await db
        .insert(tenants)
        .values({
          name: 'Primary Operations Division',
          slug: 'primary-ops-tenant',
          status: 'active',
          policyId: 'tenant-policy-v1.1',
          retentionDays: 90,
          probeRetentionHours: 24,
          reviewThreshold: 0.58,
          highConfidenceThreshold: 0.74,
          thresholdVersion: 'tv-2026.1',
        })
        .onConflictDoNothing({ target: tenants.slug })
        .returning();

      if (inserted.length > 0) {
        tenantId = inserted[0].id;
      } else {
        tenantRows = await db.select().from(tenants).where(eq(tenants.slug, 'primary-ops-tenant')).limit(1);
        tenantId = tenantRows[0].id;
      }
    } else {
      tenantId = tenantRows[0].id;
    }

    const email = decoded.email || `${decoded.uid}@workspace.local`;
    const displayName = decoded.name || email.split('@')[0];

    const upserted = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        tenantId,
        email,
        displayName,
        role: 'org_admin',
        mfaState: 'verified_sso',
        status: 'active',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, displayName },
      })
      .returning();

    return upserted[0] as DbUserContext;
  } catch (error) {
    console.error('Database user synchronization failed:', error);
    throw new Error('Authentication profile sync failed.', { cause: error });
  }
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Empty bearer token' });
  }

  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;
    req.dbUser = await getOrCreateTenantAndUser(decodedToken);
    if (req.dbUser.status !== 'active') {
      return res.status(403).json({ error: 'Forbidden: Operator account suspended' });
    }
    return next();
  } catch (error) {
    console.error('Token verification error:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
  }
};

export const requireRoles = (allowedRoles: UserRole[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!allowedRoles.includes(req.dbUser.role)) {
      return res.status(403).json({
        error: `Forbidden: Role '${req.dbUser.role}' lacks permission for this action.`,
      });
    }
    return next();
  };
};
