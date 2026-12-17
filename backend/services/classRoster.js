import { matchesClassEntry, validateClassList } from '../../shared/classList.js';
import { passwordFingerprint } from './accountSecurity.js';
import { hasConfirmedRegistration, isEnrollmentCourse, normalizeStudentId } from './studentClassList.js';

export class RosterError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const idOf = student => normalizeStudentId(student.studentId || student.studentid);
const ownerOf = student => student.instructorid || student.instructorId;
const roster = db => db.collection('classListEntries');
export const entryRef = (db, id) => roster(db).doc(passwordFingerprint('student:' + id));
const sameClass = (entry, instructorId, syllabusId) =>
  entry.instructorId === instructorId && entry.syllabusId === syllabusId;
const assignment = entry => ({
  instructorid: entry.instructorId, enrolledSyllabusId: entry.syllabusId,
  approvedBy: entry.instructorId, approvedAt: new Date(), status: 'active'
});

// Query current and legacy IDs in batches. Ambiguous IDs must never select an arbitrary account.
export async function studentAccounts(db, ids, reader = { get: query => query.get() }) {
  const queries = [];
  for (let i = 0; i < ids.length; i += 10) {
    for (const field of ['studentId', 'studentid']) {
      queries.push(reader.get(db.collection('students').where(field, 'in', ids.slice(i, i + 10))));
    }
  }
  const accounts = new Map();
  for (const snapshot of await Promise.all(queries)) {
    for (const doc of snapshot.docs) {
      const id = idOf(doc.data());
      if (!accounts.has(id)) accounts.set(id, doc);
      else if (accounts.get(id)?.id !== doc.id) accounts.set(id, null);
    }
  }
  return accounts;
}

export async function checkRegistration(db, transaction, profile) {
  const id = idOf(profile);
  const entry = (await transaction.get(entryRef(db, id))).data();
  if (entry?.accountId || (await studentAccounts(db, [id], transaction)).has(id)) {
    throw new RosterError(409, 'This student ID is already registered. Sign in or ask your instructor for help.');
  }
  if (entry && !matchesClassEntry(entry, profile)) {
    throw new RosterError(409, 'The DNSC email does not match the class list for this student ID. Check both or ask your instructor to update the list.');
  }
}

function eligible(entry, docId, profile) {
  return (!entry.accountId || entry.accountId === docId) && matchesClassEntry(entry, profile) &&
    (!ownerOf(profile) || ownerOf(profile) === entry.instructorId) &&
    (!profile.enrolledSyllabusId || profile.enrolledSyllabusId === entry.syllabusId) &&
    ['active', 'pending'].includes(profile.status);
}

// The caller has verified the Firebase link or an already confirmed session.
export async function claimClassEntry(db, transaction, id, profile) {
  if (profile.status !== 'pending' || ownerOf(profile) || profile.enrolledSyllabusId || !idOf(profile)) return null;
  const ref = entryRef(db, idOf(profile));
  const entry = (await transaction.get(ref)).data();
  if (!entry || !eligible(entry, id, profile)) return null;
  const course = (await transaction.get(db.collection('syllabi').doc(entry.syllabusId))).data();
  if (!isEnrollmentCourse(course, entry.instructorId)) return null;
  const instructor = (await transaction.get(db.collection('instructor').doc(entry.instructorId))).data();
  if (!instructor || (instructor.status && instructor.status !== 'active')) return null;
  transaction.update(ref, { accountId: id });
  return { course, fields: assignment(entry) };
}

async function checkCourse(db, reader, instructorId, syllabusId) {
  const course = (await reader.get(db.collection('syllabi').doc(syllabusId))).data();
  if (!isEnrollmentCourse(course, instructorId)) throw new RosterError(404, 'Choose one of your published subjects.');
}

export async function importClassList(db, instructorId, syllabusId, input) {
  let rows;
  try { rows = validateClassList(input); }
  catch (error) { throw new RosterError(400, error.message); }
  return db.runTransaction(async transaction => {
    await checkCourse(db, transaction, instructorId, syllabusId);
    const refs = rows.map(row => entryRef(db, row.studentId));
    const previous = await Promise.all(refs.map(ref => transaction.get(ref)));
    const accounts = await studentAccounts(db, rows.map(row => row.studentId), transaction);
    let enrolled = 0;
    const skipped = [];
    rows.forEach((row, index) => {
      const old = previous[index].data();
      const account = accounts.get(row.studentId);
      const profile = account?.data();
      const entry = { ...row, instructorId, syllabusId, importedAt: new Date(), accountId: old?.accountId || null };
      if ((old && !sameClass(old, instructorId, syllabusId)) || account === null ||
          (entry.accountId && !account) || (account && !eligible(entry, account.id, profile))) {
        skipped.push(row.studentId);
        return;
      }
      if (account && hasConfirmedRegistration(profile)) {
        entry.accountId = account.id;
        if (profile.status !== 'active' || !profile.enrolledSyllabusId || !ownerOf(profile)) {
          transaction.update(account.ref, assignment(entry));
          enrolled++;
        }
      }
      transaction.set(refs[index], entry);
    });
    return { saved: rows.length - skipped.length, enrolled, skipped };
  });
}

async function describeEntries(db, entries) {
  const accounts = await studentAccounts(db, entries.map(entry => entry.studentId));
  return entries.map(entry => {
    const { studentId, name, email } = entry;
    const account = accounts.get(studentId);
    const profile = account?.data();
    const matched = account && eligible(entry, account.id, profile);
    const enrolled = matched && ownerOf(profile) === entry.instructorId && profile.enrolledSyllabusId === entry.syllabusId &&
      profile.status === 'active' && hasConfirmedRegistration(profile);
    const status = enrolled ? 'Enrolled' : matched && !hasConfirmedRegistration(profile) ? 'Awaiting verification'
      : account === undefined && !entry.accountId ? 'Awaiting signup' : 'Needs review';
    return { studentId, name, email: enrolled ? profile.email : email, status, removable: !entry.accountId,
      enrolledSyllabusId: entry.syllabusId };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readClassList(db, instructorId, syllabusId) {
  await checkCourse(db, { get: ref => ref.get() }, instructorId, syllabusId);
  const snapshot = await roster(db).where('instructorId', '==', instructorId).where('syllabusId', '==', syllabusId).get();
  return describeEntries(db, snapshot.docs.map(doc => doc.data()));
}

// Keep imported rows separate from actual accounts and their training records.
export async function loadUnenrolledEntries(db, instructorId, students) {
  const snapshot = await roster(db).where('instructorId', '==', instructorId).get();
  const visible = students.filter(student => !['pending', 'rejected'].includes(student.status));
  const accounts = new Set(visible.map(student => student.id));
  const ids = new Set(visible.map(idOf));
  const entries = snapshot.docs.map(doc => doc.data()).filter(entry =>
    !accounts.has(entry.accountId) && !ids.has(entry.studentId));
  return describeEntries(db, entries);
}

// Remove the claimed entry in the same transaction as a deletion or transfer.
export async function releaseStudentEntry(db, transaction, account) {
  const id = idOf(account.data());
  if (!id) return;
  const ref = entryRef(db, id);
  if ((await transaction.get(ref)).data()?.accountId === account.id) transaction.delete(ref);
}

export async function removeClassEntry(db, instructorId, syllabusId, studentId) {
  return db.runTransaction(async transaction => {
    const ref = entryRef(db, studentId);
    const entry = (await transaction.get(ref)).data();
    if (!entry || !sameClass(entry, instructorId, syllabusId)) throw new RosterError(404, 'Class list entry not found.');
    if (entry.accountId) throw new RosterError(409, 'This account already claimed its place. Refresh the class list.');
    transaction.delete(ref);
  });
}
