import { issueStudentVerificationToken } from './authSession.js';
import { normalizeAccountEmail, passwordFingerprint } from './accountSecurity.js';
import { writeActivity } from './activity.js';
import { isEnrollmentCourse } from './studentClassList.js';

export async function startStudentVerification(auth, id, profile) {
  const email = normalizeAccountEmail(profile.email);
  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    try {
      user = await auth.createUser({ email });
    } catch (creationError) {
      if (creationError.code !== 'auth/email-already-exists') throw creationError;
      user = await auth.getUserByEmail(email);
    }
  }
  if (user.disabled || (profile.firebaseUid && profile.firebaseUid !== user.uid)) {
    throw Object.assign(new Error('Firebase student account is unavailable.'), { code: 'student/firebase-account-unavailable' });
  }
  return {
    firebaseCustomToken: await auth.createCustomToken(user.uid),
    verificationToken: issueStudentVerificationToken(id, user.uid, passwordFingerprint(profile.password))
  };
}

export function syncStudentFirebaseVerification(db, proof, decoded) {
  const ref = db.collection('students').doc(proof.id);
  return db.runTransaction(async transaction => {
    const profile = (await transaction.get(ref)).data();
    if (!profile || passwordFingerprint(profile.password) !== proof.passwordVersion ||
        normalizeAccountEmail(profile.email) !== normalizeAccountEmail(decoded.email) ||
        (profile.firebaseUid && profile.firebaseUid !== decoded.uid)) return null;
    if (['inactive', 'rejected'].includes(profile.status)) return profile;
    if (profile.firebaseEmailVerifiedAt && profile.firebaseUid === decoded.uid) return profile;

    const now = new Date();
    const instructorId = profile.instructorid || profile.instructorId;
    const course = profile.status === 'pending' && profile.enrolledSyllabusId
      ? (await transaction.get(db.collection('syllabi').doc(profile.enrolledSyllabusId))).data() : null;
    const enrolled = isEnrollmentCourse(course, instructorId);
    const updates = {
      firebaseUid: decoded.uid, firebaseEmailVerifiedAt: now, emailVerifiedAt: profile.emailVerifiedAt || now,
      ...(enrolled && { status: 'active', approvedBy: instructorId, approvedAt: now })
    };
    transaction.update(ref, updates);
    writeActivity(db, transaction, {
      actor: { id: ref.id, name: profile.name, role: 'student' }, module: 'Enrollment', action: 'Verify email',
      description: enrolled ? 'Verified the student email and activated the subject enrollment.' : 'Verified the student email.',
      targetId: ref.id, status: enrolled ? 'Approved' : 'Success',
      notifications: profile.status === 'pending' && instructorId ? [{ recipient: { role: 'instructor', id: instructorId },
        title: enrolled ? 'Enrollment completed' : 'New enrollment request',
        message: enrolled ? `${profile.name || 'A student'} is enrolled in ${course.title}.`
          : `${profile.name || 'A student'} verified their email. Review the enrollment in Students.` }] : []
    });
    return { ...profile, ...updates };
  });
}
