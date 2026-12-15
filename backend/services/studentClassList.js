export const compareStudentRank = (a, b) => b.xp - a.xp || b.completed - a.completed ||
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

export const normalizeStudentId = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
export const validStudentId = value => value.length > 0 && value.length <= 64 && !/[\r\n,]/.test(value);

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
