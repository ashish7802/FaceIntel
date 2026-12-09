import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db, withTenantTransaction } from '../db/index.ts';
import { tenantInvitations, tenantMemberships, tenants, users } from '../db/schema.ts';
import firebaseConfig from '../../firebase-applet-config.json';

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

/**
 * Validates mandatory Firebase OIDC issuer, audience, and expiration claims.
 */
export function validateTokenClaims(decoded: DecodedIdToken, expectedProjectId: string = firebaseConfig.projectId): void {
  const expectedIss = `https://securetoken.google.com/${expectedProjectId}`;
  if (!decoded.aud || decoded.aud !== expectedProjectId) {
    throw new Error('Token audience missing or mismatch.');
  }
  if (!decoded.iss || decoded.iss !== expectedIss) {
    throw new Error('Token issuer missing or mismatch.');
  }
  if (typeof decoded.exp === 'number' && decoded.exp * 1000 <= Date.now()) {
    throw new Error('Token has expired.');
  }
}

async function getOrCreateTenantAndUser(decoded: DecodedIdToken): Promise<DbUserContext> {
  try {
    const { mfaState } = extractMfaState(decoded);
    const email = (decoded.email || `${decoded.uid}@workspace.local`).trim().toLowerCase();
    const displayName = decoded.name || email.split('@')[0];

    const existing = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
    if (existing.length > 0) {
      const current = existing[0];
      // Verify active tenant membership inside RLS-scoped tenant transaction
      const membership = await withTenantTransaction(current.tenantId, async (tx) => {
        const rows = await tx
          .select()
          .from(tenantMemberships)
          .where(
            and(
              eq(tenantMemberships.userId, current.id),
              eq(tenantMemberships.tenantId, current.tenantId)
            )
          )
          .limit(1);
        return rows[0] || null;
      });

      if (membership && membership.status !== 'active') {
        throw new Error('Tenant membership suspended.');
      }

      if (current.email !== email || current.displayName !== displayName || current.mfaState !== mfaState) {
        const [updated] = await db
          .update(users)
          .set({ email, displayName, mfaState })
          .where(eq(users.id, current.id))
          .returning();
        return {
          ...(updated as DbUserContext),
          role: (membership?.role as UserRole) || (updated.role as UserRole),
        };
      }
      return {
        ...(current as DbUserContext),
        role: (membership?.role as UserRole) || (current.role as UserRole),
      };
    }

    // Provision inside a transaction so user + isolated tenant + membership are atomic
    return await db.transaction(async (tx) => {
      const initialRole = resolveInitialRoleForUser(decoded);
      let tenantId: number | null = null;
      let assignedRole: UserRole = initialRole;

      // 1. Check for a pending verified-email invitation to an existing organization
      if (decoded.email_verified === true) {
        const [invite] = await tx
          .select()
          .from(tenantInvitations)
          .where(
            and(
              eq(tenantInvitations.email, email),
              isNull(tenantInvitations.acceptedAt),
              gt(tenantInvitations.expiresAt, new Date())
            )
          )
          .orderBy(desc(tenantInvitations.createdAt))
          .limit(1);

        if (invite) {
          tenantId = invite.tenantId;
          assignedRole = (invite.role as UserRole) || 'operator';
          await tx
            .update(tenantInvitations)
            .set({ acceptedAt: new Date() })
            .where(eq(tenantInvitations.id, invite.id));
        }
      }

      // 2. Otherwise create a dedicated, isolated organization tenant (never join a shared tenant)
      if (tenantId === null) {
        const isRootOwner = initialRole === 'platform_owner';
        const slug = isRootOwner
          ? 'platform-root-tenant'
          : `org-${decoded.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 18).toLowerCase()}`;
        const orgName = isRootOwner
          ? 'Platform Governance Root'
          : `${displayName} Organization`;

        let tenantRows = await tx.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
        if (tenantRows.length === 0) {
          const inserted = await tx
            .insert(tenants)
            .values({
              name: orgName,
              slug,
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
            tenantRows = await tx.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
            tenantId = tenantRows[0].id;
          }
        } else {
          tenantId = tenantRows[0].id;
        }
      }

      const [upserted] = await tx
        .insert(users)
        .values({
          uid: decoded.uid,
          tenantId,
          email,
          displayName,
          role: assignedRole,
          mfaState,
          status: 'active',
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: { email, displayName, mfaState },
        })
        .returning();

      // Bind transaction-local tenant context so fail-closed RLS allows inserting tenant_memberships
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${String(tenantId)}, true)`);

      await tx.insert(tenantMemberships).values({
        tenantId,
        userId: upserted.id,
        role: assignedRole,
        status: 'active',
      });

      return upserted as DbUserContext;
    });
  } catch (error) {
    console.error('Database user synchronization failed:', error);
    throw new Error('Authentication profile sync failed.', { cause: error });
  }
}

export interface AuthMiddlewareDeps {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  syncUser: (decoded: DecodedIdToken) => Promise<DbUserContext>;
  requireMfa?: () => boolean;
  expectedProjectId?: string;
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

    let decodedToken: DecodedIdToken;
    try {
      decodedToken = await deps.verifyIdToken(token);
      validateTokenClaims(decodedToken, deps.expectedProjectId);
    } catch (error) {
      console.error('Token verification error:', error);
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
    }

    const mfaRequired = deps.requireMfa ? deps.requireMfa() : process.env.REQUIRE_MFA === 'true';
    const { hasMfa } = extractMfaState(decodedToken);
    if (mfaRequired && !hasMfa) {
      return res.status(403).json({
        error: 'Forbidden: Multi-factor authentication (MFA) verification is required.',
      });
    }

    try {
      req.user = decodedToken;
      req.dbUser = await deps.syncUser(decodedToken);
      if (req.dbUser.status !== 'active') {
        return res.status(403).json({ error: 'Forbidden: Operator account suspended' });
      }
      return next();
    } catch (error) {
      console.error('User membership sync error:', error);
      return res.status(403).json({ error: 'Forbidden: Tenant membership verification failed' });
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
