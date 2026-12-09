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

function parseEmailAllowlist(envValue: string | undefined): Set<string> {
  if (!envValue) return new Set();
  return new Set(
    envValue
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Determines initial role for a newly provisioned user using least-privilege by default.
 * Only explicitly allowlisted emails with verified email claims receive admin/owner roles.
 */
export function resolveInitialRoleForUser(decoded: {
  email?: string;
  email_verified?: boolean;
}): UserRole {
  const email = (decoded.email || '').trim().toLowerCase();
  if (!email || decoded.email_verified !== true) {
    return 'operator';
  }
  const platformOwners = parseEmailAllowlist(process.env.PLATFORM_OWNER_EMAILS);
  if (platformOwners.has(email)) {
    return 'platform_owner';
  }
  const bootstrapAdmins = parseEmailAllowlist(process.env.BOOTSTRAP_ADMIN_EMAILS);
  if (bootstrapAdmins.has(email)) {
    return 'org_admin';
  }
  return 'operator';
}

/**
 * Extracts genuine MFA state from Firebase ID token claims.
 */
export function extractMfaState(decoded: DecodedIdToken): {
  hasMfa: boolean;
  mfaState: string;
} {
  const secondFactor = decoded.firebase?.sign_in_second_factor;
  if (typeof secondFactor === 'string' && secondFactor.length > 0) {
    return { hasMfa: true, mfaState: `verified_mfa:${secondFactor}` };
  }
  return { hasMfa: false, mfaState: 'sso_no_mfa' };
}

async function getOrCreateTenantAndUser(decoded: DecodedIdToken): Promise<DbUserContext> {
  try {
    const { mfaState } = extractMfaState(decoded);
    const email = decoded.email || `${decoded.uid}@workspace.local`;
    const displayName = decoded.name || email.split('@')[0];

    const existing = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
    if (existing.length > 0) {
      const current = existing[0];
      if (current.email !== email || current.displayName !== displayName || current.mfaState !== mfaState) {
        const [updated] = await db
          .update(users)
          .set({ email, displayName, mfaState })
          .where(eq(users.id, current.id))
          .returning();
        return updated as DbUserContext;
      }
      return current as DbUserContext;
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

    const initialRole = resolveInitialRoleForUser(decoded);

    const upserted = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        tenantId,
        email,
        displayName,
        role: initialRole,
        mfaState,
        status: 'active',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, displayName, mfaState },
      })
      .returning();

    return upserted[0] as DbUserContext;
  } catch (error) {
    console.error('Database user synchronization failed:', error);
    throw new Error('Authentication profile sync failed.', { cause: error });
  }
}

export interface AuthMiddlewareDeps {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  syncUser: (decoded: DecodedIdToken) => Promise<DbUserContext>;
  requireMfa?: () => boolean;
}

export function createAuthMiddleware(deps: AuthMiddlewareDeps) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized: Empty bearer token' });
    }

    try {
      const decodedToken = await deps.verifyIdToken(token);
      const mfaRequired = deps.requireMfa ? deps.requireMfa() : process.env.REQUIRE_MFA === 'true';
      const { hasMfa } = extractMfaState(decodedToken);
      if (mfaRequired && !hasMfa) {
        return res.status(403).json({
          error: 'Forbidden: Multi-factor authentication (MFA) verification is required.',
        });
      }

      req.user = decodedToken;
      req.dbUser = await deps.syncUser(decodedToken);
      if (req.dbUser.status !== 'active') {
        return res.status(403).json({ error: 'Forbidden: Operator account suspended' });
      }
      return next();
    } catch (error) {
      console.error('Token verification error:', error);
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
    }
  };
}

export const requireAuth = createAuthMiddleware({
  verifyIdToken: (token) => adminAuth.verifyIdToken(token, true),
  syncUser: getOrCreateTenantAndUser,
});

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
