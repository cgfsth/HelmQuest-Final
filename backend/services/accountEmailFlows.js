import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { writeActivity } from './activity.js';
import { accountLink, EmailDeliveryError, sendAccountEmail } from './accountEmailDelivery.js';
import {
  accountCollection, accountTime, allowedAccountLogin, normalizeAccountEmail, passwordFingerprint
} from './accountSecurity.js';

const MINUTE = 60_000;
const RESEND_DELAY = MINUTE;
const RESET_LIFETIME = 30 * MINUTE;
const TEMPORARY_LIFETIME = 48 * 60 * MINUTE;
const digest = passwordFingerprint;
function resetReference(db, role, id) {
  return db.collection('accountEmailActions').doc(digest(`${role}:${id}:reset`));
}

function canResetPassword(profile) {
  return allowedAccountLogin(profile) && (profile.status === 'active' || !profile.status || profile.status === 'pending');
}

function passwordNotice(db, writer, { role, id, name }, reason) {
  writeActivity(db, writer, {
    actor: { role, id, name }, module: 'Accounts', action: reason,
    description: 'Set a new account password.', targetId: id,
    notifications: [{
      recipient: { role, id }, title: 'Password updated',
      message: 'Your HelmQuest password was changed. Contact staff if you did not make this change.'
    }]
  });
}

export function createAccountEmailFlows({ db, send = sendAccountEmail, now = Date.now }) {
  async function sendPasswordReset(role, accountId) {
    const profileRef = db.collection(accountCollection(role)).doc(accountId);
    const ref = resetReference(db, role, accountId);
    const secret = randomBytes(32).toString('base64url');
    const fingerprint = digest(secret);
    const time = now();
    const email = await db.runTransaction(async transaction => {
      const [account, previous] = await Promise.all([transaction.get(profileRef), transaction.get(ref)]);
      const profile = account.data();
      if (!profile || !canResetPassword(profile) || previous.data()?.requestedAt > time - RESEND_DELAY) return null;
      transaction.set(ref, {
        digest: fingerprint, email: normalizeAccountEmail(profile.email), requestedAt: time,
        passwordVersion: digest(profile.password),
        expiresAt: new Date(time + RESET_LIFETIME)
      });
      return normalizeAccountEmail(profile.email);
    });
    if (!email) return false;
    try {
      const token = [role, Buffer.from(accountId).toString('base64url'), secret].join('.');
      await send(email, {
        subject: 'Reset your HelmQuest password',
        button: 'Reset password',
        message: 'Use this one-time link within 30 minutes to choose a new password. If you did not request a reset, ignore this message.',
        link: accountLink({ account: 'reset', role, token })
      });
      return true;
    } catch (error) {
      // A failed attempt must not delete a replacement link from another request.
      try {
        await db.runTransaction(async transaction => {
          if ((await transaction.get(ref)).data()?.digest === fingerprint) transaction.delete(ref);
        });
      } catch (cleanupError) {
        console.error('Account email cleanup failed:', cleanupError.code || cleanupError.name);
      }
      throw error;
    }
  }

  async function consumePasswordReset(token, newPassword) {
    if (typeof token !== 'string' || token.length > 600) return false;
    const [role, id, secret, extra] = token.split('.');
    const collection = accountCollection(role);
    if (!collection || extra !== undefined || !/^[\w-]+$/.test(id || '') || !/^[\w-]{43}$/.test(secret || '')) return false;
    const accountId = Buffer.from(id, 'base64url').toString();
    if (!accountId || accountId.includes('/') || accountId === '.' || accountId === '..') return false;
    const ref = resetReference(db, role, accountId);
    const profileRef = db.collection(collection).doc(accountId);
    const hash = await bcrypt.hash(newPassword, 10);

    return db.runTransaction(async transaction => {
      const [account, saved] = await Promise.all([transaction.get(profileRef), transaction.get(ref)]);
      const profile = account.data(), record = saved.data();
      const time = now();
      if (!profile || !record || !canResetPassword(profile) || record.email !== normalizeAccountEmail(profile.email) ||
          record.digest !== digest(secret) || record.passwordVersion !== digest(profile.password) ||
          accountTime(record.expiresAt) <= time) return false;
      transaction.update(profileRef, { password: hash, passwordChangedAt: new Date(time) });
      passwordNotice(db, transaction, { role, id: accountId, name: profile.name }, 'Reset password');
      transaction.delete(ref);
      return true;
    });
  }

  async function sendInstructorInvitation(accountId, { requireExpired = false } = {}) {
    const ref = db.collection('instructor').doc(accountId);
    const temporaryPassword = randomBytes(18).toString('base64url');
    const hash = await bcrypt.hash(temporaryPassword, 10);
    const time = now();
    const link = accountLink({ account: 'sign-in', role: 'instructor' });
    const email = await db.runTransaction(async transaction => {
      const profile = (await transaction.get(ref)).data();
      if (!profile || profile.status === 'inactive' || profile.firstLoginRequired !== true ||
          profile.inviteSentAt > time - RESEND_DELAY ||
          (requireExpired && accountTime(profile.temporaryPasswordExpiresAt) > time)) return null;
      transaction.update(ref, { password: hash, temporaryPasswordExpiresAt: new Date(time + TEMPORARY_LIFETIME), inviteSentAt: time });
      return normalizeAccountEmail(profile.email);
    });
    if (!email) return false;
    try {
      await send(email, {
        subject: 'Your HelmQuest instructor account', button: 'Open Instructor Console', link, temporaryPassword,
        message: 'Sign in using this email address and the temporary password below within 48 hours. You will be asked to choose a new password before opening the instructor dashboard.'
      });
      return true;
    } catch (error) {
      try {
        await db.runTransaction(async transaction => {
          const profile = (await transaction.get(ref)).data();
          if (profile?.password === hash && profile.firstLoginRequired === true) {
            transaction.update(ref, { password: null, temporaryPasswordExpiresAt: null, inviteSentAt: null });
          }
        });
      } catch (cleanupError) {
        console.error('Account invitation cleanup failed:', cleanupError.code || cleanupError.name);
      }
      throw error;
    }
  }

  async function completeFirstPassword(session, newPassword) {
    const account = db.collection('instructor').doc(session.id);
    const snapshot = (await account.get()).data();
    if (!snapshot || digest(snapshot.password) !== session.passwordVersion || snapshot.firstLoginRequired !== true ||
        snapshot.status === 'inactive' || accountTime(snapshot.temporaryPasswordExpiresAt) <= now()) return 'expired';
    if (await bcrypt.compare(newPassword, snapshot.password)) return 'same-password';
    const password = await bcrypt.hash(newPassword, 10);
    return db.runTransaction(async transaction => {
      const profile = (await transaction.get(account)).data();
      const time = now();
      if (!profile || digest(profile.password) !== session.passwordVersion || profile.firstLoginRequired !== true ||
          profile.status === 'inactive' || accountTime(profile.temporaryPasswordExpiresAt) <= time || session.expiresAt <= time) return 'expired';
      transaction.update(account, {
        password, passwordChangedAt: new Date(time), emailVerifiedAt: new Date(time),
        firstLoginRequired: false, temporaryPasswordExpiresAt: null
      });
      passwordNotice(db, transaction, { role: 'instructor', id: session.id, name: profile.name }, 'Activate instructor account');
      return 'success';
    });
  }

  return { sendPasswordReset, consumePasswordReset, sendInstructorInvitation, completeFirstPassword };
}

export function emailFailure(error) {
  return error instanceof EmailDeliveryError ? error.message : error.code || error.name;
}
