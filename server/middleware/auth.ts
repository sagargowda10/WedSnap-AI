import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';

export const ALLOWED_ADMIN_EMAIL = 'sagargowda7104@gmail.com';

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();

  if (!secret) {
    throw new Error('JWT_SECRET environment variable is required');
  }

  return secret;
}

export interface AuthUserPayload {
  sub: string;
  email: string;
  fullName: string;
  role: 'super_admin' | 'event_admin' | 'photographer';
  type: 'admin_access';
}

export interface AttendeeTokenPayload {
  sessionId: string;
  eventId: string;
  attendeeId?: string;
  decision: 'GREEN';
  type: 'attendee_gallery';
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUserPayload;
  attendeeSession?: AttendeeTokenPayload;
}

export function signAdminToken(payload: Omit<AuthUserPayload, 'type'>): string {
  return jwt.sign({ ...payload, type: 'admin_access' }, getJwtSecret(), { expiresIn: '8h' });
}

export function signRefreshToken(userId: string): string {
  return jwt.sign({ sub: userId, type: 'admin_refresh' }, getJwtSecret(), { expiresIn: '7d' });
}

export function signAttendeeToken(payload: Omit<AttendeeTokenPayload, 'type'>): string {
  return jwt.sign({ ...payload, type: 'attendee_gallery' }, getJwtSecret(), { expiresIn: '2h' });
}

export function verifyToken(token: string): Record<string, unknown> {
  return jwt.verify(token, getJwtSecret()) as Record<string, unknown>;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice(7).trim();
  try {
    const decoded = verifyToken(token);
    if (decoded.type !== 'admin_access') {
      res.status(401).json({ error: 'Invalid token type' });
      return;
    }
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    if (email !== ALLOWED_ADMIN_EMAIL || decoded.role !== 'super_admin') {
      res.status(403).json({ error: 'Access denied: unauthorized admin account' });
      return;
    }
    req.user = decoded as unknown as AuthUserPayload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token' });
  }
}

export function requireRole(allowedRoles: Array<'super_admin' | 'event_admin' | 'photographer'>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}`,
      });
      return;
    }
    next();
  };
}

export function requireAttendeeSession(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
  const rawToken = header?.startsWith('Bearer ') ? header.slice(7).trim() : queryToken;

  if (!rawToken) {
    res.status(401).json({ error: 'Authorized verification session token required' });
    return;
  }

  try {
    const decoded = verifyToken(rawToken);
    if (decoded.type !== 'attendee_gallery' || decoded.decision !== 'GREEN') {
      res.status(403).json({ error: 'Verification not authorized for gallery access' });
      return;
    }
    req.attendeeSession = decoded as unknown as AttendeeTokenPayload;
    next();
  } catch {
    res.status(401).json({ error: 'Verification session expired or invalid' });
  }
}
