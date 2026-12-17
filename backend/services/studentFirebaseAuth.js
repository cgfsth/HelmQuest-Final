import { randomBytes } from 'node:crypto';
import { firebaseEmailUser, verificationUrl, sendFirebaseVerification } from './firebaseEmailVerification.js';
import { issueStudentVerificationToken } from './authSession.js';
import { accountTime, normalizeAccountEmail, passwordFingerprint } from './accountSecurity.js';
import { writeActivity } from './activity.js';
import { hasConfirmedRegistration, isEnrollmentCourse } from './studentClassList.js';
import { claimClassEntry } from './classRoster.js';

export async function startStudentVerification(auth, id, profile) {
  const email = normalizeAccountEmail(profile.email);
  const user = await firebaseEmailUser(auth, email);
  if (user.disabled || (profile.firebaseUid && profile.firebaseUid !== user.uid)) {
    throw Object.assign(new Error('Firebase student account is unavailable.'), { code: 'student/firebase-account-unavailable' });
  }
  return {
    needsEmailConfirmation: !hasStudentConfirmation(profile, user.uid),
    firebaseCustomToken: await auth.createCustomToken(user.uid),
    verificationToken: issueStudentVerificationToken(id, user.uid, passwordFingerprint(profile.password))
  };
}

export function hasStudentConfirmation(profile, uid) {
  return profile.firebaseUid === uid && hasConfirmedRegistration(profile);
}

function matchesStudent(profile, proof, email) {
  return profile && passwordFingerprint(profile.password) === proof.passwordVersion &&
    normalizeAccountEmail(profile.email) === normalizeAccountEmail(email) &&
    (!profile.firebaseUid || profile.firebaseUid === proof.firebaseUid);
}

export async function readStudentForVerification(db, proof, email, transaction) {
  const ref = db.collection('students').doc(proof.id);
  const profile = (await (transaction ? transaction.get(ref) : ref.get())).data();
  return matchesStudent(profile, proof, email) ? profile : null;
}

export function checkPendingClass(db, proof, email) {
  return db.runTransaction(async transaction => {
    const profile = await readStudentForVerification(db, proof, email, transaction);
    if (!profile || !hasStudentConfirmation(profile, proof.firebaseUid)) return null;
    const claim = await claimClassEntry(db, transaction, proof.id, profile);
    if (!claim) return profile;
    transaction.update(db.collection('students').doc(proof.id), claim.fields);
    return { ...profile, ...claim.fields };
  });
}

// Only Firebase receives the continuation secret. Neither signup nor the status
// check can supply it, even if this email was already verified in Firebase.
export async function sendStudentConfirmation(db, proof, email, idToken) {
  const key = passwordFingerprint('student:verify:' + proof.id);
  const action = db.collection('accountEmailActions').doc(key);
  const secret = randomBytes(32).toString('base64url');
  const digest = passwordFingerprint(secret);
  const continueUrl = verificationUrl('student', key + '.' + secret);
  const reserved = await db.runTransaction(async transaction => {
    const previous = (await transaction.get(action)).data();
    const requestedAt = Date.now();
    if (previous?.requestedAt > requestedAt - 60_000) return false;
    transaction.set(action, {
      id: proof.id, firebaseUid: proof.firebaseUid, passwordVersion: proof.passwordVersion,
      email, digest, requestedAt, expiresAt: new Date(requestedAt + 60 * 60_000)
    });
    return true;
  });
  if (!reserved) return false;
  try {
    await sendFirebaseVerification(idToken, continueUrl);
    return true;
  } catch (error) {
    await db.runTransaction(async transaction => {
      if ((await transaction.get(action)).data()?.digest === digest) transaction.delete(action);
    });
    throw error;
  }
}

export async function confirmStudentEmail(db, auth, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}\.[\w-]{43}$/.test(token)) return false;
  const [key, secret] = token.split('.');
  const action = db.collection('accountEmailActions').doc(key);
  const proof = (await action.get()).data();
  if (!proof || proof.digest !== passwordFingerprint(secret) || accountTime(proof.expiresAt) <= Date.now()) return false;
  const user = await auth.getUserByEmail(proof.email);
  if (user.disabled || !user.emailVerified || user.uid !== proof.firebaseUid ||
      normalizeAccountEmail(user.email) !== normalizeAccountEmail(proof.email)) return false;
  const ref = db.collection('students').doc(proof.id);
  return db.runTransaction(async transaction => {
    const current = (await transaction.get(action)).data();
    const profile = (await transaction.get(ref)).data();
    if (current?.digest !== proof.digest || accountTime(current.expiresAt) <= Date.now() ||
        !matchesStudent(profile, proof, user.email) || ['inactive', 'rejected'].includes(profile.status)) return false;

    const now = new Date();
    const claim = await claimClassEntry(db, transaction, proof.id, profile);
    const instructorId = claim?.fields.instructorid || profile.instructorid || profile.instructorId;
    const course = claim?.course || (profile.status === 'pending' && profile.enrolledSyllabusId
      ? (await transaction.get(db.collection('syllabi').doc(profile.enrolledSyllabusId))).data() : null);
    const enrolled = isEnrollmentCourse(course, instructorId);
    const updates = {
      ...claim?.fields,
      firebaseUid: user.uid, firebaseEmailVerifiedAt: now, emailLinkConfirmedAt: now,
      emailVerifiedAt: profile.emailVerifiedAt || now,
      ...(enrolled && { status: 'active', approvedBy: instructorId, approvedAt: now })
    };
    transaction.update(ref, updates);
    transaction.delete(action);
    writeActivity(db, transaction, {
      actor: { id: ref.id, name: profile.name, role: 'student' }, module: 'Enrollment', action: 'Verify email',
      description: enrolled ? 'Verified the student email and activated the subject enrollment.' : 'Verified the student email.',
      targetId: ref.id, status: enrolled ? 'Approved' : 'Success',
      notifications: profile.status === 'pending' && instructorId ? [{ recipient: { role: 'instructor', id: instructorId },
        title: enrolled ? 'Enrollment completed' : 'New enrollment request',
        message: enrolled ? `${profile.name || 'A student'} is enrolled in ${course.title}.`
          : `${profile.name || 'A student'} verified their email. Review the enrollment in Students.` }] : []
    });
    return true;
  });
}
