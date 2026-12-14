import {
  getIdToken, inMemoryPersistence, reload, sendEmailVerification, setPersistence, signInWithCustomToken, signOut
} from 'firebase/auth';
import { auth } from './config.js';

export async function startFirebaseStudentSession(customToken) {
  await setPersistence(auth, inMemoryPersistence);
  return (await signInWithCustomToken(auth, customToken)).user;
}

export function sendStudentVerificationEmail(user) {
  return sendEmailVerification(user);
}

export async function refreshStudentVerification(user) {
  await reload(user);
  const idToken = await getIdToken(user, true);
  return user.emailVerified ? idToken : null;
}

export async function closeFirebaseStudentSession(user) {
  if (auth.currentUser === user) await signOut(auth);
}
