/**
 * Authentication Routes
 * 
 * Handles instructor authentication against Firestore database.
 * Instructors are created through the admin panel and stored in Firestore 
 * with bcrypt-hashed passwords. This endpoint provides secure authentication
 * for instructors to access the instructor dashboard.
 * 
 * Security Features:
 * - Bcrypt password hashing
 * - Status validation (active/inactive)
 * - Firestore email indexing for performance
 * - No sensitive data in error responses
 * - Password exclusion from success responses
 */
import express from 'express';
import bcrypt from 'bcrypt';
import { db, auth } from '../config/firebase-admin.js';
import { issueTemporaryInstructorSession, issueSession } from '../services/authSession.js';
import { DEMO_USERS } from '../../shared/demoAccounts.js';
import { createAccountRouter } from './accountRouter.js';
import { logActivity } from '../services/activity.js';
import { accountTime, findAccountByEmail, limitAccountAttempts, normalizeAccountEmail, passwordFingerprint,
  validAccountEmail } from '../services/accountSecurity.js';

const router = express.Router();
router.use(createAccountRouter({ db, auth }));

router.post('/demo-login', async (req, res) => {
  const user = DEMO_USERS[String(req.body.email || '').trim().toLowerCase()];
  if (!user || (process.env.NODE_ENV === 'production' && ['admin', 'student'].includes(user.role)) ||
      (user.role === 'admin' && process.env.HELMQUEST_ADMIN_PASSWORD_HASH) ||
      req.body.password !== user.password) {
    return res.status(401).json({ error: 'Unauthorized', message: 'Invalid email or password' });
  }
  const { password, ...profile } = user;
  await logActivity(db, { actor: profile, module: 'Accounts', action: 'Sign in', description: 'Signed in to HelmQuest.' });
  res.json({ user: profile, sessionToken: issueSession(user.id, user.role) });
});

router.post('/admin-login', async (req, res) => {
  const admin = Object.values(DEMO_USERS).find(user => user.role === 'admin');
  const configuredHash = process.env.HELMQUEST_ADMIN_PASSWORD_HASH;
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = req.body?.password;
  const expectedEmail = (process.env.HELMQUEST_ADMIN_EMAIL || admin.email).trim().toLowerCase();
  if (email !== expectedEmail || typeof password !== 'string' || Buffer.byteLength(password) > 72) {
    return res.status(401).json({ message: 'Invalid administrator credentials.' });
  }
  try {
    const accepted = configuredHash ? await bcrypt.compare(password, configuredHash)
      : process.env.NODE_ENV !== 'production' && password === admin.password;
    if (!accepted) return res.status(401).json({ message: 'Invalid administrator credentials.' });
    const profile = { id: admin.id, role: 'admin', name: admin.name, email };
    await logActivity(db, { actor: profile, module: 'Accounts', action: 'Sign in', description: 'Signed in to HelmQuest.' });
    res.json({ user: profile, sessionToken: issueSession(profile.id, profile.role) });
  } catch {
    res.status(503).json({ message: 'Administrator sign-in is unavailable.' });
  }
});

const instructorLoginLimit = limitAccountAttempts({ limit: 120, windowMs: 15 * 60_000 });

router.post('/instructor-login', instructorLoginLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const email = normalizeAccountEmail(req.body?.email);
    const password = req.body?.password;
    if (!validAccountEmail(email) || typeof password !== 'string' || !password || Buffer.byteLength(password) > 512) {
      return res.status(400).json({ message: 'Enter your instructor email and password.' });
    }
    const account = await findAccountByEmail(db, 'instructor', email);
    const profile = account?.data();
    if (!profile || (profile.role && profile.role !== 'instructor') || typeof profile.password !== 'string' ||
        !await bcrypt.compare(password, profile.password)) {
      return res.status(401).json({ message: 'Invalid instructor email or password.' });
    }
    if (profile.status === 'inactive') return res.status(403).json({ message: 'Account disabled. Contact your administrator.' });
    const temporary = profile.firstLoginRequired === true;
    const expiry = accountTime(profile.temporaryPasswordExpiresAt);
    if (temporary) {
      if (expiry <= Date.now()) return res.status(403).json({
        code: 'TEMPORARY_PASSWORD_EXPIRED', message: 'Your temporary password expired. Ask your administrator for a new invitation.'
      });
      if (!profile.emailVerifiedAt) return res.status(403).json({
        code: 'INSTRUCTOR_EMAIL_UNVERIFIED', message: 'Verify your email using the link in your latest instructor invitation. If the link is missing, ask your administrator to resend it.'
      });
    }
    if (profile.emailVerifiedAt === null) {
      return res.status(403).json({ message: 'Your instructor account has not been activated. Contact your administrator.' });
    }
    await logActivity(db, {
      actor: { id: account.id, role: 'instructor', name: profile.name },
      module: 'Accounts', action: 'Sign in', description: 'Signed in to HelmQuest.'
    });
    res.json({
      success: true,
      sessionToken: temporary
        ? issueTemporaryInstructorSession(account.id, passwordFingerprint(profile.password), expiry)
        : issueSession(account.id, 'instructor'),
      instructor: { id: account.id, instructorId: account.id, role: 'instructor', name: profile.name,
        ...(temporary && { firstLoginRequired: true, temporaryPasswordExpiresAt: new Date(expiry) }),
        email: profile.email, status: profile.status || 'active', StudentCount: profile.StudentCount || 0,
        totalsessions: profile.totalsessions || 0 }
    });
  } catch (error) {
    console.error('Instructor login failed:', error.code || error.name);
    res.status(503).json({ message: 'Instructor sign-in is unavailable. Please try again.' });
  }
});

export default router;
