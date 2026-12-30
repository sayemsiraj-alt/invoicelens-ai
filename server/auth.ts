import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../src/lib/types';

export interface AuthContext {
  actor: string;
  role: UserRole;
  authenticated: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authContext?: AuthContext;
    }
  }
}

const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  return process.env.SESSION_SECRET?.trim() || EPHEMERAL_SIGNING_SECRET;
}

export function isAuthEnforced(): boolean {
  return process.env.AUTH_REQUIRED === 'true' && Boolean(process.env.ADMIN_PASSCODE?.trim());
}

export function signSessionToken(actor: string, role: UserRole): string {
  const payload = Buffer.from(
    JSON.stringify({ actor, role, iat: Date.now(), exp: Date.now() + 1000 * 60 * 60 * 12 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): AuthContext | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      actor?: string;
      role?: UserRole;
      exp?: number;
    };
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    if (!parsed.actor || !parsed.role) return null;
    return { actor: parsed.actor, role: parsed.role, authenticated: true };
  } catch {
    return null;
  }
}

export function verifyPasscode(passcode: string): boolean {
  const configured = process.env.ADMIN_PASSCODE?.trim();
  if (!configured) return false;
  const hashA = crypto.createHash('sha256').update(passcode).digest();
  const hashB = crypto.createHash('sha256').update(configured).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Attaches actor and role context to every request.
 * In open preview mode (AUTH_REQUIRED != 'true'), requests operate as Reviewer (admin)
 * while respecting read-only header simulations only downward if requested.
 */
export function attachAuthContext(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const verified = verifySessionToken(token);
    if (verified) {
      req.authContext = verified;
      next();
      return;
    }
  }

  if (isAuthEnforced()) {
    req.authContext = { actor: 'Anonymous', role: 'viewer', authenticated: false };
  } else {
    req.authContext = { actor: 'Workspace Reviewer', role: 'admin', authenticated: true };
  }
  next();
}

export function requireRole(...allowed: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ctx = req.authContext ?? { actor: 'Anonymous', role: 'viewer' as UserRole, authenticated: false };
    if (isAuthEnforced() && !ctx.authenticated) {
      res.status(401).json({ error: 'Authentication required. Please sign in to perform this action.' });
      return;
    }
    if (!allowed.includes(ctx.role)) {
      res.status(403).json({ error: `Role "${ctx.role}" does not have permission for this action.` });
      return;
    }
    next();
  };
}
