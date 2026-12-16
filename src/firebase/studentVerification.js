import {
  getIdToken, inMemoryPersistence, reload, setPersistence, signInWithCustomToken, signOut
} from 'firebase/auth';
import { auth } from './config.js';

export async function startFirebaseStudentSession(customToken) {
  await setPersistence(auth, inMemoryPersistence);
  return (await signInWithCustomToken(auth, customToken)).user;
}

export function studentEmailRequestToken(user) {
  return getIdToken(user, true);
}

export async function refreshStudentVerification(user) {
  await reload(user);
  return user.emailVerified ? getIdToken(user, true) : null;
}

export async function closeFirebaseStudentSession(user) {
  if (auth.currentUser === user) await signOut(auth);
}
