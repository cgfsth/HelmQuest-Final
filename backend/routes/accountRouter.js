import express from 'express';
import bcrypt from 'bcrypt';
import { verifyFirstPasswordToken, verifySession } from '../services/authSession.js';
import { DEMO_USERS } from '../../shared/demoAccounts.js';
import { createAccountEmailFlows, emailFailure } from '../services/accountEmailFlows.js';
import { hasConfirmedRegistration } from '../services/studentClassList.js';
import { accountCollection, allowedAccountLogin, findAccountByEmail, limitAccountAttempts, normalizeAccountEmail,
  validAccountEmail, validAccountPassword } from '../services/accountSecurity.js';

export function createAccountRouter({ db, now = Date.now, send }) {
  const router = express.Router();
  const emailFlows = createAccountEmailFlows({ db, send, now });
  const emailRequestLimit = limitAccountAttempts({ limit: 40, windowMs: 15 * 60_000 });
  const passwordRequestLimit = limitAccountAttempts({ limit: 35, windowMs: 15 * 60_000 });
  const emailAcknowledgement = 'If the account is eligible, an email will arrive shortly. Check your spam folder too.';
  router.post('/forgot-password', emailRequestLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const role = req.body?.role;
    const email = normalizeAccountEmail(req.body?.email);
    if (!accountCollection(role) || !validAccountEmail(email)) return res.status(400).json({ message: 'Enter a valid account email.' });
    try {
      const account = await findAccountByEmail(db, role, email);
      if (account) await emailFlows.sendPasswordReset(role, account.id);
    } catch (error) {
      // Public requests use the same response for every address.
      console.error('Account email request failed:', emailFailure(error));
    }
    res.status(202).json({ message: emailAcknowledgement });
  });

  router.post('/confirm-instructor-email', passwordRequestLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (!await emailFlows.confirmInstructorEmail(req.body?.token)) {
        return res.status(400).json({ message: 'This link is invalid, expired, or already used. Check your latest invitation or contact your administrator.' });
      }
      res.json({ message: 'Email verified. Sign in with the temporary password from your latest invitation to set your own password.' });
    } catch (error) {
      console.error('Instructor verification failed:', error.code || error.name);
      res.status(503).json({ message: 'Unable to verify your email. Please try again.' });
    }
  });

  router.post('/reset-password', passwordRequestLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { token, newPassword } = req.body || {};
    if (!validAccountPassword(newPassword)) {
      return res.status(400).json({ message: 'Choose a password of at least 8 characters and at most 72 UTF-8 bytes.' });
    }
    try {
      if (!await emailFlows.consumePasswordReset(token, newPassword)) {
        return res.status(400).json({ message: 'This link is invalid, expired, or already used. Request a new reset email from the sign-in screen.' });
      }
      res.json({ message: 'Password reset. Sign in with your new password.' });
    } catch (error) {
      console.error('Account link could not be completed:', error.code || error.name);
      res.status(503).json({ message: 'Unable to complete this request. Please try again.' });
    }
  });

  router.post('/first-password', passwordRequestLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = verifyFirstPasswordToken(req.body?.token);
    if (!session) return res.status(401).json({ message: 'This setup session expired. Sign in with your temporary password again.' });
    if (!validAccountPassword(req.body?.newPassword)) {
      return res.status(400).json({ message: 'Choose a password of at least 8 characters and at most 72 UTF-8 bytes.' });
    }
    try {
      const result = await emailFlows.completeFirstPassword(session, req.body.newPassword);
      if (result === 'same-password') return res.status(400).json({ message: 'Choose a password different from the temporary password.' });
      if (result !== 'success') return res.status(401).json({ message: 'This setup session expired or was already used. Sign in again.' });
      res.json({ message: 'Instructor account activated. Sign in with your new password.' });
    } catch (error) {
      console.error('Instructor activation failed:', error.code || error.name);
      res.status(503).json({ message: 'Unable to activate your account. Please try again.' });
    }
  });
  const attempts = new Map();
  const windowMs = 15 * 60 * 1000;
  router.post('/simulation-tour', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = verifySession(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!session) return res.status(401).json({ message: 'Please sign in again.' });
    if (session.role !== 'student' || Object.values(DEMO_USERS).some(user => user.id === session.id)) {
      return res.status(403).json({ message: 'The welcome tour is for admitted student accounts.' });
    }
    if (req.body?.alreadySeen !== undefined && typeof req.body.alreadySeen !== 'boolean') {
      return res.status(400).json({ message: 'Invalid tour state.' });
    }
    try {
      const ref = db.collection('students').doc(session.id);
      const showAutomatically = await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data().status !== 'active') return null;
        const profile = snapshot.data();
        if (profile.simulationTourSeenAt) return false;
        const hasTraining = ['xp', 'total_xp', 'completed', 'missionsCompleted', 'totalsessions', 'totalSessions']
          .some(field => Number(profile[field]) > 0);
        transaction.update(ref, { simulationTourSeenAt: new Date(now()) });
        return req.body?.alreadySeen !== true && !hasTraining;
      });
      if (showAutomatically === null) return res.status(403).json({ message: 'Your instructor must admit your account first.' });
      res.json({ showAutomatically });
    } catch {
      res.status(503).json({ message: 'Unable to check your welcome tour.' });
    }
  });
  router.post('/change-password', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = verifySession(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!session) return res.status(401).json({ message: 'Please sign in again to change your password.' });
    if (!['student', 'instructor'].includes(session.role) || Object.values(DEMO_USERS).some(user => user.id === session.id && user.role === session.role)) {
      return res.status(403).json({ message: 'Shared demo accounts cannot change their password.' });
    }
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || !currentPassword || Buffer.byteLength(currentPassword) > 512 ||
        typeof newPassword !== 'string' || newPassword.length < 8 || Buffer.byteLength(newPassword) > 72) {
      return res.status(400).json({ message: 'Enter your current password and a new password of at least 8 characters, up to 72 UTF-8 bytes.' });
    }
    if (newPassword === currentPassword) return res.status(400).json({ message: 'Choose a password different from your current password.' });
    const time = now(), key = `${session.role}:${session.id}`;
    for (const [id, value] of attempts) if (value.expiresAt <= time) attempts.delete(id);
    if (!attempts.has(key) && attempts.size >= 5000) return res.status(503).json({ message: 'Please try again later.' });
    const rate = attempts.get(key) || { count: 0, expiresAt: time + windowMs };
    if (rate.count >= 5) {
      res.set('Retry-After', String(Math.ceil((rate.expiresAt - time) / 1000)));
      return res.status(429).json({ message: 'Too many password attempts. Please try again in 15 minutes.' });
    }
    rate.count++; attempts.set(key, rate);
    try {
      const ref = db.collection(session.role === 'student' ? 'students' : 'instructor').doc(session.id);
      const snapshot = await ref.get();
      const profile = snapshot.exists ? snapshot.data() : null;
      const allowed = value => value && allowedAccountLogin(value) &&
        (session.role === 'student'
          ? value.status === 'active' || (value.status === 'pending' && hasConfirmedRegistration(value))
          : !value.status || value.status === 'active') &&
        (!value.role || value.role === session.role);
      if (!allowed(profile)) return res.status(403).json({ message: 'This account cannot change its password. Contact your instructor or administrator.' });
      if (typeof profile.password !== 'string' || !await bcrypt.compare(currentPassword, profile.password)) {
        return res.status(400).json({ message: 'Your current password is incorrect.' });
      }
      // bcrypt ignores input after 72 bytes; compare hashes too, including legacy passwords.
      if (await bcrypt.compare(newPassword, profile.password)) return res.status(400).json({ message: 'Choose a password different from your current password.' });
      const password = await bcrypt.hash(newPassword, 10);
      const changed = await db.runTransaction(async transaction => {
        const latest = await transaction.get(ref);
        if (!latest.exists || !allowed(latest.data()) || latest.data().password !== profile.password) return false;
        transaction.update(ref, { password, passwordChangedAt: new Date(now()) });
        return true;
      });
      if (!changed) return res.status(409).json({ message: 'Your account changed while saving. Check your current password and try again.' });
      attempts.delete(key);
      res.json({ message: 'Password updated. Use your new password the next time you sign in.' });
    } catch {
      res.status(503).json({ message: 'Your password could not be updated. Please try again.' });
    }
  });
  return router;
}
