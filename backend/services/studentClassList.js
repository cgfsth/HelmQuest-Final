export const compareStudentRank = (a, b) => b.xp - a.xp || b.completed - a.completed ||
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export const normalizeStudentId = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
export const validStudentId = value => value.length > 0 && value.length <= 64 && !/[\r\n,]/.test(value);
// A previous status check could have stamped an unassigned registration using
// an older Firebase verification. Keep existing enrollments and legacy records.
export function needsRegistrationLink(student) {
  return student.status === 'pending' && !student.instructorid && !student.instructorId &&
    !student.enrolledSyllabusId && Boolean(student.firebaseEmailVerifiedAt) && !student.emailLinkConfirmedAt;
}

export const hasVerifiedEmail = student => !needsRegistrationLink(student) &&
  Boolean(student.emailVerifiedAt || student.firebaseEmailVerifiedAt);

export const hasConfirmedRegistration = student => Boolean(
  student.firebaseUid && student.firebaseEmailVerifiedAt && hasVerifiedEmail(student));

// Modern registrations need an explicit subject. Older class rosters use only the instructor.
export const needsSubjectEnrollment = student => student.status === 'pending' ||
  Boolean(student.firebaseEmailVerifiedAt && (!student.enrolledSyllabusId || !(student.instructorid || student.instructorId)));

// Show the registered address for unassigned students and the instructor's own class.
export async function searchStudentDirectory(db, term, instructorId) {
  const key = term.toLowerCase();
  const byEmail = key.includes('@');
  const students = db.collection('students');
  const query = byEmail ? students.where('email', '==', key) : students;
  const snapshot = await query.select('name', 'email', 'studentId', 'studentid', 'instructorid', 'instructorId',
    'enrolledSyllabusId', 'status', 'emailVerifiedAt', 'firebaseEmailVerifiedAt', 'emailLinkConfirmedAt').get();
  const matches = [];
  for (const doc of snapshot.docs) {
    const profile = doc.data();
    const name = String(profile.name || 'Student');
    const studentId = String(profile.studentId || profile.studentid || '');
    const exact = studentId.toLowerCase() === key;
    if (!byEmail && !exact && !name.toLowerCase().includes(key) && !studentId.toLowerCase().includes(key)) continue;
    matches.push({ id: doc.id, profile, studentId, name, exact });
  }
  matches.sort((a, b) => Number(b.exact) - Number(a.exact) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const lookups = new Map();
  function lookup(collection, id) {
    if (!id || typeof id !== 'string' || id.includes('/')) return null;
    const path = collection + '/' + id;
    if (!lookups.has(path)) lookups.set(path, db.collection(collection).doc(id).get().then(doc => doc.data()));
    return lookups.get(path);
  }
  const results = await Promise.all(matches.slice(0, 10).map(async ({ id, profile, name, studentId }) => {
    const owner = profile.instructorid || profile.instructorId;
    const [instructor, subject] = await Promise.all([
      lookup('instructor', owner), lookup('syllabi', profile.enrolledSyllabusId)
    ]);
    const verified = hasVerifiedEmail(profile);
    const disabled = ['inactive', 'rejected'].includes(profile.status);
    const enrolled = Boolean(owner && !needsSubjectEnrollment(profile) && (!profile.status || profile.status === 'active'));
    return {
      id, name, studentId, verified, enrolled, disabled,
      ...((!owner || owner === instructorId) && profile.email && { email: profile.email }),
      instructorName: owner ? instructor?.name || instructor?.fullName || 'Assigned instructor' : '',
      subjectTitle: owner && subject?.instructorId === owner ? subject.title || '' : '',
      canEnroll: verified && !disabled && !!studentId && (!owner || owner === instructorId),
      currentSubjectId: owner === instructorId ? profile.enrolledSyllabusId || '' : ''
    };
  }));
  return { students: results, more: matches.length > results.length };
}

export async function loadClassMembers(db, instructorId) {
  const students = db.collection('students');
  const snapshots = await Promise.all(['instructorid', 'instructorId'].map(field =>
    students.where(field, '==', instructorId).get()));
  const members = new Map();
  for (const snapshot of snapshots) {
    for (const doc of snapshot.docs) {
      const student = doc.data();
      if ((student.instructorid ?? student.instructorId) === instructorId) {
        members.set(doc.id, { ...student, id: doc.id });
      }
    }
  }
  return [...members.values()];
}

export const isEnrollmentCourse = (course, instructorId) => !!instructorId && course?.status === 'active' &&
  course.published !== false && course.instructorId === instructorId && !!course.storagePath &&
  typeof course.title === 'string' && !!course.title.trim();
