import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import { writeActivity } from './activity.js';
import { accountLink, EmailDeliveryError, sendAccountEmail } from './accountEmailDelivery.js';
import { isEnrollmentCourse } from './studentClassList.js';
import {
  accountCollection, accountTime, allowedAccountLogin, normalizeAccountEmail, passwordFingerprint
} from './accountSecurity.js';

const MINUTE = 60_000;
const RESEND_DELAY = MINUTE;
const VERIFY_LIFETIME = 10 * MINUTE;
const VERIFY_MAX_ATTEMPTS = 5;
const RESET_LIFETIME = 30 * MINUTE;
const TEMPORARY_LIFETIME = 48 * 60 * MINUTE;
const digest = passwordFingerprint;
const fallbackVerificationSecret = randomBytes(32);
const verificationDigest = (salt, code) => createHmac('sha256', process.env.AUTH_SESSION_SECRET || fallbackVerificationSecret)
  .update(`helmquest-email-code:${salt}:${code}`).digest('hex');

function actionReference(db, role, id, purpose) {
  return db.collection('accountEmailActions').doc(digest(`${role}:${id}:${purpose}`));
}

function canSendAction(profile, purpose) {
  if (purpose === 'verify') return profile.emailVerifiedAt === null && profile.status === 'pending';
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

async function verifyStudentEmail(db, transaction, profileRef, profile, time) {
  const instructorId = profile.instructorid || profile.instructorId;
  const course = profile.enrolledSyllabusId
    ? (await transaction.get(db.collection('syllabi').doc(profile.enrolledSyllabusId))).data() : null;
  const enrolled = isEnrollmentCourse(course, instructorId);
  transaction.update(profileRef, { emailVerifiedAt: new Date(time), ...(enrolled && {
    status: 'active', approvedBy: instructorId, approvedAt: new Date(time)
  }) });
  writeActivity(db, transaction, {
    actor: { id: profileRef.id, name: profile.name, role: 'student' }, module: 'Enrollment', action: 'Verify email',
    description: enrolled ? 'Verified the student email and activated the subject enrollment.' : 'Verified the student email.',
    targetId: profileRef.id, status: enrolled ? 'Approved' : 'Success',
    notifications: instructorId ? [{ recipient: { role: 'instructor', id: instructorId },
      title: enrolled ? 'Enrollment completed' : 'New enrollment request',
      message: enrolled ? `${profile.name || 'A student'} is enrolled in ${course.title}.`
        : `${profile.name || 'A student'} verified their email. Review the enrollment in Students.` }] : []
  });
}

export function createAccountEmailFlows({ db, send = sendAccountEmail, now = Date.now }) {
  async function sendAction(role, accountId, purpose) {
    const profileRef = db.collection(accountCollection(role)).doc(accountId);
    const ref = actionReference(db, role, accountId, purpose);
    const verification = purpose === 'verify';
    const secret = randomBytes(32).toString('base64url');
    const verificationCode = verification ? String(randomInt(1_000_000)).padStart(6, '0') : '';
    const fingerprint = verification ? verificationDigest(secret, verificationCode) : digest(secret);
    const time = now();
    const email = await db.runTransaction(async transaction => {
      const [account, previous] = await Promise.all([transaction.get(profileRef), transaction.get(ref)]);
      const profile = account.data();
      if (!profile || !canSendAction(profile, purpose) || previous.data()?.requestedAt > time - RESEND_DELAY) return null;
      transaction.set(ref, {
        digest: fingerprint, email: normalizeAccountEmail(profile.email), requestedAt: time,
        ...(verification ? { codeSalt: secret, failedAttempts: 0 } : { passwordVersion: digest(profile.password) }),
        expiresAt: new Date(time + (verification ? VERIFY_LIFETIME : RESET_LIFETIME))
      });
      return normalizeAccountEmail(profile.email);
    });
    if (!email) return false;
    try {
      if (verification) {
        await send(email, {
          subject: 'Your HelmQuest verification code',
          message: 'Enter this code on the HelmQuest verification screen within 10 minutes. If you did not register, ignore this message.',
          verificationCode
        });
      } else {
        const token = [role, Buffer.from(accountId).toString('base64url'), secret].join('.');
        await send(email, {
          subject: 'Reset your HelmQuest password',
          button: 'Reset password',
          message: 'Use this one-time link within 30 minutes to choose a new password. If you did not request a reset, ignore this message.',
          link: accountLink({ account: purpose, role, token })
        });
      }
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

  async function consumeVerificationCode(accountId, email, code) {
    const profileRef = db.collection('students').doc(accountId);
    const ref = actionReference(db, 'student', accountId, 'verify');
    return db.runTransaction(async transaction => {
      const [account, saved] = await Promise.all([transaction.get(profileRef), transaction.get(ref)]);
      const profile = account.data(), record = saved.data();
      const time = now();
      if (!profile || !canSendAction(profile, 'verify') || normalizeAccountEmail(profile.email) !== email ||
          !record?.codeSalt || record.email !== email || accountTime(record.expiresAt) <= time ||
          record.failedAttempts >= VERIFY_MAX_ATTEMPTS) return false;
      const expected = Buffer.from(record.digest, 'hex');
      const actual = Buffer.from(verificationDigest(record.codeSalt, code), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        transaction.update(ref, { failedAttempts: record.failedAttempts + 1 });
        return false;
      }
      await verifyStudentEmail(db, transaction, profileRef, profile, time);
      transaction.delete(ref);
      return true;
    });
  }

  async function consumeAction(token, purpose, newPassword) {
    if (typeof token !== 'string' || token.length > 600) return false;
    const [role, id, secret, extra] = token.split('.');
    const collection = accountCollection(role);
    if (!collection || extra !== undefined || !/^[\w-]+$/.test(id || '') || !/^[\w-]{43}$/.test(secret || '')) return false;
    if (purpose === 'verify' && role !== 'student') return false;
    const accountId = Buffer.from(id, 'base64url').toString();
    if (!accountId || accountId.includes('/') || accountId === '.' || accountId === '..') return false;
    const ref = actionReference(db, role, accountId, purpose);
    const profileRef = db.collection(collection).doc(accountId);
    const hash = purpose === 'reset' ? await bcrypt.hash(newPassword, 10) : null;

    return db.runTransaction(async transaction => {
      const [account, saved] = await Promise.all([transaction.get(profileRef), transaction.get(ref)]);
      const profile = account.data(), record = saved.data();
      const time = now();
      if (!profile || !record || record.codeSalt || !canSendAction(profile, purpose) || record.email !== normalizeAccountEmail(profile.email) ||
          record.digest !== digest(secret) || accountTime(record.expiresAt) <= time) return false;
      if (purpose === 'verify') {
        await verifyStudentEmail(db, transaction, profileRef, profile, time);
      } else {
        if (record.passwordVersion !== digest(profile.password)) return false;
        transaction.update(profileRef, { password: hash, passwordChangedAt: new Date(time) });
        passwordNotice(db, transaction, { role, id: accountId, name: profile.name }, 'Reset password');
      }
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

  return { sendAction, consumeAction, consumeVerificationCode, sendInstructorInvitation, completeFirstPassword };
}

export function emailFailure(error) {
  return error instanceof EmailDeliveryError ? error.message : error.code || error.name;
}
