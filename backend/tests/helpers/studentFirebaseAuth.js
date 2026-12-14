export function createStudentFirebaseAuth() {
  const users = new Map();
  const assertions = new Map();
  const unavailable = new Set();
  const auth = {
    async getUserByEmail(email) {
      if (unavailable.has(email)) throw new Error('Test Firebase Auth is unavailable.');
      if (!users.has(email)) throw Object.assign(new Error('User not found.'), { code: 'auth/user-not-found' });
      return users.get(email);
    },
    async createUser({ email }) {
      const user = { uid: 'firebase-student-' + (users.size + 1), email };
      users.set(email, user);
      return user;
    },
    async createCustomToken(uid) { return 'custom-' + uid; },
    async verifyIdToken(idToken, checkRevoked) {
      if (!checkRevoked || !assertions.has(idToken)) {
        throw Object.assign(new Error('Invalid Firebase ID token.'), { code: 'auth/invalid-id-token' });
      }
      return assertions.get(idToken);
    }
  };
  const idToken = (email, claims = {}) => {
    const token = 'firebase-id-' + (assertions.size + 1);
    assertions.set(token, { ...users.get(email), email, email_verified: true, firebase: { sign_in_provider: 'custom' }, ...claims });
    return token;
  };
  return { auth, idToken, unavailable };
}
