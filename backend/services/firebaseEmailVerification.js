import { firebaseWebApiKey } from '../../shared/firebaseWeb.js';
import { accountLink } from './accountEmailDelivery.js';

export async function firebaseEmailUser(auth, email) {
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
  return user;
}

export function verificationUrl(role, token) {
  // Never build a link carrying a secret from a request's Origin or Host header.
  const liveSite = 'https://helmquest-ui.onrender.com';
  const production = process.env.NODE_ENV === 'production';
  let base = process.env.HELMQUEST_PUBLIC_URL?.trim();
  if (production && !base && process.env.ALLOWED_ORIGINS?.split(',').some(origin => origin.trim() === liveSite)) {
    base = liveSite;
  }
  try {
    if (production && !base) throw new Error();
    const url = new URL(accountLink({ account: 'verify', role, token }, base || undefined));
    if (url.username || url.password || (production && url.protocol !== 'https:')) throw new Error();
    return url.href;
  } catch {
    throw Object.assign(new Error('Check HELMQUEST_PUBLIC_URL.'), { code: 'INVALID_VERIFICATION_URL' });
  }
}

async function firebaseRequest(method, payload) {
  const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=' + firebaseWebApiKey, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12_000),
    body: JSON.stringify(payload)
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw Object.assign(new Error('Firebase email verification failed.'), {
      code: failure?.error?.message?.match(/^[A-Z_]+\b/)?.[0] || 'firebase/delivery-failed',
      status: response.status
    });
  }
  return response;
}

// Exchange the instructor's custom token on the server. The admin browser
// must never receive a sign-in token for the person being invited.
export async function firebaseInvitationIdentity(auth, email) {
  const user = await firebaseEmailUser(auth, email);
  if (user.disabled) throw Object.assign(new Error('Firebase account disabled.'), { code: 'USER_DISABLED' });
  const token = await auth.createCustomToken(user.uid);
  const response = await firebaseRequest('signInWithCustomToken', { token, returnSecureToken: true });
  const { idToken } = await response.json();
  if (!idToken) throw Object.assign(new Error('Missing Firebase ID token.'), { code: 'INVALID_ID_TOKEN' });
  return { uid: user.uid, idToken };
}

export async function sendFirebaseVerification(idToken, continueUrl) {
  await firebaseRequest('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken, continueUrl });
}
