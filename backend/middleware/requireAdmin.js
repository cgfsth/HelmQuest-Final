import { verifySession } from '../services/authSession.js';

// Only the backend can issue an administrator session. The account ID supplied
// by an HTTP client does not identify the actor.
export function requireAdmin(req, res, next) {
  const session = verifySession(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
  if (!session) return res.status(401).json({ message: 'Sign in as an administrator.' });
  if (session.role !== 'admin') return res.status(403).json({ message: 'Administrator access is required.' });
  req.adminUser = { id: session.id, role: session.role, name: 'System Admin' };
  next();
}

export default requireAdmin;
