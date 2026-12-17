export const MAX_CLASS_SIZE = 150;
const clean = value => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';

export function validateClassList(input) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_CLASS_SIZE) {
    throw new Error('Choose a class list with 1 to ' + MAX_CLASS_SIZE + ' students.');
  }
  const ids = new Set(), emails = new Set();
  return input.map((item, index) => {
    const studentId = clean(item?.studentId).toUpperCase();
    const surname = clean(item?.surname), firstName = clean(item?.firstName);
    const middleInitial = clean(item?.middleInitial);
    const name = surname && firstName ? [firstName, middleInitial, surname].filter(Boolean).join(' ') : clean(item?.name);
    const email = clean(item?.email).toLowerCase();
    const problem = message => { throw new Error('Student row ' + (index + 1) + ' — ' + message); };
    if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(studentId)) problem('Enter a student ID.');
    if (!name || name.length > 150 || !/[\p{L}]/u.test(name) || ((surname || firstName) && !(surname && firstName))) {
      problem('Enter the complete student name.');
    }
    if ((item.email != null && typeof item.email !== 'string') || (email && (email.length > 254 || !/^[^\s@]+@dnsc\.edu\.ph$/.test(email)))) {
      problem('Use a DNSC email address or leave the email blank.');
    }
    if (ids.has(studentId)) problem('Duplicate student ID ' + studentId + '.');
    if (email && emails.has(email)) problem('Duplicate DNSC email.');
    ids.add(studentId);
    if (email) emails.add(email);
    return { studentId, surname, firstName, middleInitial, name, email };
  });
}

export function matchesClassEntry(entry, profile) {
  const id = clean(profile.studentId || profile.studentid).toUpperCase();
  if (!id || entry.studentId !== id) return false;
  const email = clean(profile.email).toLowerCase();
  return /^[^\s@]+@dnsc\.edu\.ph$/.test(email) && (!entry.email || entry.email === email);
}
