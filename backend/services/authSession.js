import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Without a configured secret, a server restart invalidates existing sessions.
const sessionSecret = process.env.AUTH_SESSION_SECRET || randomBytes(32).toString('hex');
const sign = payload => createHmac('sha256', sessionSecret).update(payload).digest('base64url');

function issueToken(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof session.id === 'string' && session.id && ['instructor', 'student', 'admin'].includes(session.role) &&
      session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function issueSession(id, role) {
  return issueToken({ id, role, ...(role === 'student' && { studentSessionVersion: 2 }),
    expiresAt: Date.now() + 12 * 60 * 60 * 1000 });
}

export function verifySession(token) {
  const session = verifyToken(token);
  return session && !session.purpose && (session.role !== 'student' || session.studentSessionVersion === 2) ? session : null;
}

export function issueStudentVerificationToken(id, firebaseUid, passwordVersion) {
  return issueToken({ id, firebaseUid, passwordVersion, role: 'student', purpose: 'firebase-email',
    expiresAt: Date.now() + 60 * 60 * 1000 });
}

export function verifyStudentVerificationToken(token) {
  const session = verifyToken(token);
  return session?.role === 'student' && session.purpose === 'firebase-email' ? session : null;
}

export function issueFirstPasswordToken(id, passwordVersion, credentialExpiry) {
  return issueToken({ id, role: 'instructor', purpose: 'first-password', passwordVersion,
    expiresAt: Math.min(Date.now() + 15 * 60 * 1000, credentialExpiry) });
}

export function verifyFirstPasswordToken(token) {
  const session = verifyToken(token);
  return session?.role === 'instructor' && session.purpose === 'first-password' ? session : null;
}
