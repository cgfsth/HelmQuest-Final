export const MAX_CLASS_SIZE = 150;
const clean = value => typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
const nameKey = value => clean(value).toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');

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
  if (entry.studentId !== clean(profile.studentId || profile.studentid).toUpperCase()) return false;
  const email = clean(profile.email).toLowerCase();
  if (!/^[^\s@]+@dnsc\.edu\.ph$/.test(email) || (entry.email && entry.email !== email)) return false;
  const { firstName, surname, middleInitial } = entry;
  const supplied = nameKey(profile.name);
  if (nameKey(entry.name) === supplied) return true;
  if (!firstName || !surname) {
    const parts = entry.name.split(',');
    return parts.length === 2 && nameKey(parts[1] + ' ' + parts[0]) === supplied;
  }
  const first = nameKey(firstName), last = nameKey(surname), initial = nameKey(middleInitial);
  if (supplied === last + ' ' + first) return !initial;
  const middle = supplied.startsWith(first + ' ') && supplied.endsWith(' ' + last)
    ? supplied.slice(first.length + 1, -last.length - 1)
    : supplied.startsWith(last + ' ' + first + ' ') ? supplied.slice(last.length + first.length + 2) : '';
  return Boolean(initial && middle) && (middle === initial ||
    (initial.length === 1 && middle.startsWith(initial) && /^[\p{L}\p{M}'-]+$/u.test(middle)));
}
