import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { writeActivity } from './activity.js';
import { accountLink, EmailDeliveryError, sendAccountEmail } from './accountEmailDelivery.js';
import { firebaseInvitationIdentity, sendFirebaseVerification, verificationUrl } from './firebaseEmailVerification.js';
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

function instructorVerificationReference(db, id) {
  return db.collection('accountEmailActions').doc(digest(`instructor:${id}:verify`));
}

function canResetPassword(profile) {
  return allowedAccountLogin(profile) && (profile.status === 'active' || !profile.status || profile.status === 'pending');
}

export function passwordNotice(db, writer, { role, id, name }, reason) {
  writeActivity(db, writer, {
    actor: { role, id, name }, module: 'Accounts', action: reason,
    description: 'Set a new account password.', targetId: id,
    notifications: [{
      recipient: { role, id }, title: 'Password updated',
      message: 'Your HelmQuest password was changed. Contact staff if you did not make this change.'
    }]
  });
}

export function createAccountEmailFlows({ db, auth, send = sendAccountEmail, now = Date.now }) {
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

  async function sendInstructorInvitation(accountId, { temporaryPassword }) {
    const ref = db.collection('instructor').doc(accountId);
    const eligible = profile => profile?.firstLoginRequired === true && profile.status !== 'inactive' &&
      !(profile.inviteSentAt > now() - RESEND_DELAY);
    const initial = (await ref.get()).data();
    if (!eligible(initial)) return false;
    if (initial.password && await bcrypt.compare(temporaryPassword, initial.password)) {
      throw Object.assign(new Error('Choose a different temporary password.'), { code: 'TEMPORARY_PASSWORD_REUSED' });
    }
    const email = normalizeAccountEmail(initial.email);
    const action = instructorVerificationReference(db, accountId);
    const secret = randomBytes(32).toString('base64url');
    const token = Buffer.from(accountId).toString('base64url') + '.' + secret;
    const continueUrl = verificationUrl('instructor', token);
    const { uid, idToken } = await firebaseInvitationIdentity(auth, email);
    const hash = await bcrypt.hash(temporaryPassword, 10);
    const invitation = await db.runTransaction(async transaction => {
      const profile = (await transaction.get(ref)).data();
      if (!eligible(profile) || profile.password !== initial.password || normalizeAccountEmail(profile.email) !== email) return false;
      const time = now();
      const expiresAt = new Date(time + TEMPORARY_LIFETIME);
      transaction.set(action, { email, firebaseUid: uid, digest: digest(secret), passwordVersion: digest(hash), expiresAt });
      transaction.update(ref, { password: hash, emailVerifiedAt: null, temporaryPasswordExpiresAt: expiresAt, inviteSentAt: time });
      return true;
    });
    if (!invitation) return false;
    try {
      await sendFirebaseVerification(idToken, continueUrl);
      return true;
    } catch (error) {
      try {
        await db.runTransaction(async transaction => {
          const profile = (await transaction.get(ref)).data();
          if (profile?.password === hash && profile.firstLoginRequired === true && !profile.emailVerifiedAt) {
            transaction.update(ref, { password: null, temporaryPasswordExpiresAt: null, inviteSentAt: null });
            transaction.delete(action);
          }
        });
      } catch (cleanupError) {
        console.error('Account invitation cleanup failed:', cleanupError.code || cleanupError.name);
      }
      throw error;
    }
  }

  async function confirmInstructorEmail(token) {
    if (typeof token !== 'string' || token.length > 600 || !/^[\w-]+\.[\w-]{43}$/.test(token)) return false;
    const [encodedId, secret] = token.split('.');
    const id = Buffer.from(encodedId, 'base64url').toString();
    if (!id || id.includes('/') || id === '.' || id === '..') return false;
    const ref = db.collection('instructor').doc(id);
    const action = instructorVerificationReference(db, id);
    const pending = (await action.get()).data();
    if (!pending?.firebaseUid || pending.digest !== digest(secret) || accountTime(pending.expiresAt) <= now()) return false;
    const user = await auth.getUserByEmail(pending.email);
    if (user.disabled || !user.emailVerified || user.uid !== pending.firebaseUid ||
        normalizeAccountEmail(user.email) !== pending.email) return false;
    return db.runTransaction(async transaction => {
      const [account, saved] = await Promise.all([transaction.get(ref), transaction.get(action)]);
      const profile = account.data(), proof = saved.data();
      const time = now();
      if (!profile?.password || profile.status === 'inactive' || profile.firstLoginRequired !== true ||
          profile.emailVerifiedAt || !proof || proof.digest !== pending.digest ||
          proof.firebaseUid !== user.uid || proof.email !== pending.email ||
          proof.email !== normalizeAccountEmail(profile.email) || proof.passwordVersion !== digest(profile.password) ||
          accountTime(proof.expiresAt) <= time || accountTime(profile.temporaryPasswordExpiresAt) <= time) return false;
      transaction.update(ref, { emailVerifiedAt: new Date(time), firebaseUid: user.uid });
      transaction.delete(action);
      return { email: proof.email };
    });
  }

  return { sendPasswordReset, consumePasswordReset, sendInstructorInvitation, confirmInstructorEmail };
}

export function emailFailure(error) {
  return error instanceof EmailDeliveryError ? error.message : error.code || error.name;
}
