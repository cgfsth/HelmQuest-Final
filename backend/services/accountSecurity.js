import { createHash } from 'node:crypto';

export const passwordFingerprint = value => createHash('sha256').update(String(value || '')).digest('hex');
export const accountCollection = role => role === 'student' ? 'students' : role === 'instructor' ? 'instructor' : null;
export const normalizeAccountEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
export const validAccountEmail = value => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
export const validAccountPassword = value => typeof value === 'string' && value.length >= 8 && Buffer.byteLength(value) <= 72;
export const allowedAccountLogin = profile => profile.emailVerifiedAt !== null && profile.firstLoginRequired !== true;
// Temporary sessions belong to one verified invitation. Renewing it or
// setting a personal password immediately invalidates the previous session.
export function allowedAccountSession(profile, session, now = Date.now()) {
  if (!session.temporaryPasswordVersion) return allowedAccountLogin(profile);
  return session.role === 'instructor' && profile.firstLoginRequired === true && !!profile.emailVerifiedAt &&
    !!profile.password && passwordFingerprint(profile.password) === session.temporaryPasswordVersion &&
    accountTime(profile.temporaryPasswordExpiresAt) > now && session.expiresAt > now;
}
export function accountTime(value) {
  const time = value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : Number(value || 0));
  return Number.isFinite(time) ? time : 0;
}

export async function findAccountByEmail(db, role, email) {
  const collection = db.collection(accountCollection(role));
  const exact = await collection.where('email', '==', email).limit(1).get();
  if (!exact.empty) return exact.docs[0];
  if (role === 'instructor') {
    // Older instructor records can contain mixed-case email addresses.
    const all = await collection.get();
    return all.docs.find(doc => normalizeAccountEmail(doc.data().email) === email) || null;
  }
  return null;
}

export function createNewAccount(db, role, email, writeProfile) {
  const accounts = db.collection(accountCollection(role));
  const account = accounts.doc();
  const reservation = db.collection('accountEmailReservations').doc(passwordFingerprint(`${role}:${email}`));
  return db.runTransaction(async transaction => {
    const previous = (await transaction.get(reservation)).data();
    if (previous?.accountId && (await transaction.get(accounts.doc(previous.accountId))).exists) return null;
    await writeProfile(transaction, account);
    transaction.set(reservation, { accountId: account.id });
    return account;
  });
}

export function limitAccountAttempts({ limit, windowMs }) {
  const attempts = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    if (attempts.size >= 5000) {
      for (const [ip, value] of attempts) if (value.until <= now) attempts.delete(ip);
      if (!attempts.has(key) && attempts.size >= 5000) return res.status(429).json({ message: 'Please try again later.' });
    }
    let record = attempts.get(key);
    if (!record || record.until <= now) {
      record = { count: 0, until: now + windowMs };
      attempts.set(key, record);
    }
    if (record.count >= limit) {
      res.set('Retry-After', String(Math.ceil((record.until - now) / 1000)));
      return res.status(429).json({ message: 'Too many requests. Please try again later.' });
    }
    record.count++;
    next();
  };
}
