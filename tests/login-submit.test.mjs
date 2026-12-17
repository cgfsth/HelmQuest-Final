import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ref } from 'vue';
import { authenticateUser } from '../src/helpers/progressStore.js';
import { studentTotalXp } from '../shared/progression.js';

const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function actualFunction(name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf('\n}', start) + 2);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

test('student registration starts Firebase verification once and restricts new signups to DNSC', async () => {
  for (const email of ['cadet@gmail.com', 'cadet@dnsc.edu.ph']) {
    const response = deferred();
    const calls = [];
    const verificationStarts = [];
    const dependencies = {
      authMode: ref('signup'), accountEmailToken: ref(''), authError: ref(''), authSubmitting: ref(false),
      authForm: ref({ email: '', password: '' }),
      signupForm: ref({ studentId: ' S-1 ', name: ' Test Student ', email: email.toUpperCase() + ' ', password: 'test-password' }),
      firebaseApi: { createStudent: data => { calls.push(data); return response.promise; } },
      beginStudentVerification: async (...args) => { verificationStarts.push(args); dependencies.authMode.value = 'student-verification'; }
    };
    const submit = new Function(...Object.keys(dependencies), `
      ${actualFunction('switchAuthMode')}
      ${actualFunction('submitStudentSignup')}
      return submitStudentSignup;
    `)(...Object.values(dependencies));
    const pending = submit();
    await submit();
    if (email.endsWith('@gmail.com')) {
      await pending;
      assert.equal(calls.length, 0);
      assert.match(dependencies.authError.value, /@dnsc\.edu\.ph/);
      continue;
    }
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { studentId: 'S-1', name: 'Test Student', email, password: 'test-password' });
    const challenge = { firebaseCustomToken: 'test-firebase-token', verificationToken: 'test-challenge' };
    response.resolve(challenge);
    await pending;
    assert.equal(dependencies.authMode.value, 'student-verification');
    assert.equal(dependencies.authForm.value.email, email);
    assert.deepEqual(verificationStarts, [[challenge, true]]);
    assert.equal(dependencies.signupForm.value.password, '');
  }
});

function login({ role = 'student', api, proceed, FormData } = {}) {
  const calls = [], users = [];
  const dependencies = {
    authSubmitting: ref(false), authError: ref(''),
    authForm: ref({ email: role === 'admin' ? 'admin@helmquest.local' : `${role}@dnsc.edu.ph`, password: 'password' }),
    adminLoginMode: ref(role === 'admin'), instructorLoginMode: ref(role === 'instructor'),
    showPassword: ref(true), accountEmailToken: ref(''), authMode: ref('signin'),
    authenticateUser, studentTotalXp, FormData,
    console: { error() {} },
    proceedWithAuthentication: async user => { users.push(user); await proceed?.(user); },
    clearStudentFirebaseSession() {},
    async beginStudentVerification({ student }) {
      if (!['pending', 'active'].includes(student.status)) throw new Error('Account disabled. Contact your instructor.');
      await dependencies.proceedWithAuthentication({ ...student, role: 'student' });
    },
    firebaseApi: {
      loginAdmin: async (email, password) => {
        calls.push(['admin', email, password]);
        if (email !== 'admin@helmquest.local') throw new Error('Invalid administrator credentials.');
        return { user: { id: 'admin-root', role: 'admin' } };
      },
      loginDemo: async (...args) => { calls.push(['demo', ...args]); return api?.(...args) ?? { user: {} }; },
      loginStudent: async (...args) => { calls.push(['student', ...args]); return api?.(...args) ?? { student: { id: 's1', status: 'active', xp: 10 } }; },
      loginInstructor: async (...args) => { calls.push(['instructor', ...args]); return api?.(...args) ?? { instructor: { id: 'i1', status: 'active' } }; },
    },
  };
  dependencies.window = { firebaseApi: dependencies.firebaseApi };
  const handlers = new Function(...Object.keys(dependencies), `
    ${actualFunction('switchAuthMode')}
    ${actualFunction('submitLoginOnEnter')}
    ${actualFunction('mockAuthenticate')}
    ${actualFunction('tryStudentAuthenticationFallback')}
    return { mockAuthenticate, submitLoginOnEnter };
  `)(...Object.values(dependencies));
  return { ...dependencies, ...handlers, calls, users };
}

test('temporary instructor login opens Overview with the reminder and clears the sign-in password', async () => {
  const dashboard = handoff();
  const expiry = new Date(Date.now() + 60000).toISOString();
  const view = login({ role: 'instructor', proceed: dashboard.proceed, api: async () => ({
    instructor: { id: 'temp', status: 'active', firstLoginRequired: true, temporaryPasswordExpiresAt: expiry }
  }) });
  await view.mockAuthenticate();
  assert.deepEqual(dashboard.screens, ['dashboard']);
  assert.equal(dashboard.instructorTab.value, 'overview');
  assert.equal(dashboard.currentUser.value.firstLoginRequired, true);
  assert.equal(dashboard.currentUser.value.temporaryPasswordExpiresAt, expiry);
  assert.equal(view.authForm.value.password, '');
  assert.equal(view.showPassword.value, false);
});

test('an existing student can still start verification with the Gmail address on their record', async () => {
  const view = login();
  view.authForm.value.email = 'cadet@gmail.com';
  await view.mockAuthenticate();
  assert.deepEqual(view.calls, [['student', 'cadet@gmail.com', 'password']]);
  assert.equal(view.users[0].role, 'student');
});

for (const role of ['student', 'instructor']) {
  test(`${role}: the first submit starts once and remains locked until the dashboard finishes loading`, async () => {
    const request = deferred(), dashboard = deferred();
    const view = login({ role, api: () => request.promise, proceed: () => dashboard.promise });
    const first = view.mockAuthenticate();
    assert.equal(view.authSubmitting.value, true);
    assert.equal(view.calls.length, 1);
    await view.mockAuthenticate();
    assert.equal(view.calls.length, 1);
    request.resolve({ [role]: { id: 'account', status: 'active' } });
    await tick();
    assert.equal(view.users.length, 1);
    assert.equal(view.authSubmitting.value, true);
    await view.mockAuthenticate();
    assert.equal(view.calls.length, 1);
    dashboard.resolve(); await first;
    assert.equal(view.authSubmitting.value, false);
    assert.equal(view.authError.value, '');
    assert.equal(view.users[0].role, role);
  });
}

test('admin and demo users acquire a server session', async () => {
  const dashboard = deferred();
  const admin = login({ role: 'admin', proceed: () => dashboard.promise });
  const pending = admin.mockAuthenticate();
  await admin.mockAuthenticate();
  assert.deepEqual(admin.calls, [['admin', 'admin@helmquest.local', 'password']]);
  assert.equal(admin.users.length, 1);
  dashboard.resolve(); await pending;
  assert.equal(admin.authSubmitting.value, false);
  for (const role of ['student', 'instructor']) {
    const demo = login({ role });
    demo.authForm.value.email = `${role}@helmquest.local`;
    await demo.mockAuthenticate();
    assert.equal(demo.calls[0][0], 'demo');
    assert.equal(demo.users[0].role, role);
  }
});

test('a failed attempt restores the button and a single retry succeeds', async () => {
  let fail = true;
  const view = login({ api: async () => {
    if (fail) throw new Error('Failed to fetch');
    return { student: { id: 's1', status: 'active' } };
  } });
  await view.mockAuthenticate();
  assert.equal(view.authSubmitting.value, false);
  assert.match(view.authError.value, /unavailable/);
  assert.equal(view.users.length, 0);
  fail = false;
  await view.mockAuthenticate();
  assert.equal(view.users.length, 1);
  assert.equal(view.authError.value, '');
});

for (const role of ['student', 'instructor']) {
  test(`${role}: an unavailable server releases Sign In without reporting invalid credentials`, async () => {
    const view = login({ role, api: async () => { throw Object.assign(new Error('Request timed out'), { name: 'TimeoutError' }); } });
    await view.mockAuthenticate();
    assert.equal(view.authSubmitting.value, false);
    assert.equal(view.users.length, 0);
    assert.match(view.authError.value, /Unable to connect/);
    assert.doesNotMatch(view.authError.value, /taking too long/);
    assert.doesNotMatch(view.authError.value, /Invalid/);
  });
}

test('autofilled values are taken from the form before the controls are disabled', async () => {
  const form = { elements: {} };
  const view = login({ FormData: class {
    constructor(element) { assert.equal(element, form); }
    get(name) { return name === 'email' ? '  AUTOFILLED@dnsc.edu.ph  ' : 'autofilled-password'; }
  } });
  view.authForm.value = { email: '', password: '' };
  await view.mockAuthenticate({ currentTarget: form });
  assert.deepEqual(view.calls[0], ['student', 'autofilled@dnsc.edu.ph', 'autofilled-password']);
  assert.equal(view.users.length, 1);
});

test('Enter requests the native validated submit; held keys, IME, eye button and pending login cannot duplicate it', () => {
  const view = login();
  let submitted = 0, prevented = 0;
  const event = { target: { tagName: 'INPUT' }, currentTarget: { requestSubmit() { submitted++; } }, preventDefault() { prevented++; } };
  view.submitLoginOnEnter(event);
  assert.equal(submitted, 1);
  assert.equal(prevented, 1);
  view.submitLoginOnEnter({ ...event, repeat: true });
  view.submitLoginOnEnter({ ...event, isComposing: true });
  view.submitLoginOnEnter({ ...event, target: { tagName: 'BUTTON' } });
  view.authSubmitting.value = true;
  view.submitLoginOnEnter(event);
  assert.equal(submitted, 1);
});

test('verified pending students sign in while disabled accounts are still blocked', async () => {
  const pending = login({ api: async () => ({ student: { id: 's1', status: 'pending', enrollmentPending: true } }) });
  await pending.mockAuthenticate();
  assert.equal(pending.users[0].enrollmentPending, true);
  assert.equal(pending.authError.value, '');
  for (const status of ['inactive', 'rejected']) {
    const view = login({ api: async () => ({ student: { id: 's1', status } }) });
    await view.mockAuthenticate();
    assert.equal(view.users.length, 0);
    assert.equal(view.authSubmitting.value, false);
    assert.match(view.authError.value, /disabled/);
  }
  const instructor = login({ role: 'instructor', api: async () => ({ instructor: { status: 'inactive' } }) });
  await instructor.mockAuthenticate();
  assert.equal(instructor.users.length, 0);
  assert.match(instructor.authError.value, /disabled/);
  const admin = login({ role: 'admin' });
  admin.authForm.value.email = 'student@dnsc.edu.ph';
  await admin.mockAuthenticate();
  assert.equal(admin.users.length, 0);
  assert.match(admin.authError.value, /Invalid admin/);
});

test('a Firebase-verified user still sees the verification screen for an unconfirmed registration', async () => {
  const user = { emailVerified: true, uid: 'existing-user' };
  const state = {
    firebaseModule: { startFirebaseStudentSession: async () => user },
    studentFirebaseSession: ref(null), authMode: ref('signin'), accountEmailToken: ref(''), authError: ref(''),
    checkStudentVerification: () => assert.fail('Sign-in must wait for registration confirmation')
  };
  const start = new Function(...Object.keys(state), `
    ${actualFunction('switchAuthMode')}
    ${actualFunction('beginStudentVerification').replace("await import('./firebase/studentVerification.js')", 'firebaseModule')}
    return beginStudentVerification;
  `)(...Object.values(state));
  const challenge = { firebaseCustomToken: 'custom', verificationToken: 'challenge', needsEmailConfirmation: true };
  await start(challenge, true);
  assert.equal(state.authMode.value, 'student-verification');
  assert.equal(state.studentFirebaseSession.value.sendOnOpen, true);
  await start(challenge);
  assert.equal(state.authMode.value, 'student-verification');
  assert.equal(state.studentFirebaseSession.value.sendOnOpen, false);
});

for (const role of ['student', 'instructor']) test(`${role} verification opens the confirmation form and clears the secret from the address bar`, () => {
  const urls = [];
  const state = {
    window: { location: { pathname: '/', search: '', hash: `#account=verify&role=${role}&token=example-secret` },
      history: { replaceState: (_, title, url) => urls.push(url) } },
    authMode: ref('signin'), adminLoginMode: ref(false), instructorLoginMode: ref(false),
    authError: ref(''), accountEmailToken: ref(''), goToScreen: screen => assert.equal(screen, 'auth')
  };
  const open = new Function(...Object.keys(state), `
    ${actualFunction('switchAuthMode')}
    ${actualFunction('openAccountEmailLink')}
    return openAccountEmailLink;
  `)(...Object.values(state));
  open();
  assert.equal(state.authMode.value, 'verify');
  assert.equal(state.accountEmailToken.value, 'example-secret');
  assert.equal(state.instructorLoginMode.value, role === 'instructor');
  assert.deepEqual(urls, ['/']);
});

test('checking student verification refreshes the token and requires a server-approved session', async () => {
  const calls = [];
  let idToken = null;
  let approved = false;
  const dependencies = {
    studentFirebaseSession: ref({
      user: { uid: 'student-firebase-uid' }, token: 'test-challenge',
      firebase: { refreshStudentVerification: async user => { calls.push(['refresh', user.uid]); return idToken; } }
    }),
    firebaseApi: { finishStudentLogin: async (...args) => {
      calls.push(['session', ...args]);
      if (!approved) return { student: { id: 'student-id', status: 'pending', enrollmentPending: true } };
      return { student: { id: 'student-id', status: 'active', xp: 12 }, rankSettings: {} };
    } },
    studentTotalXp,
    proceedWithAuthentication: async user => { calls.push(['dashboard', user.id, user.status, user.enrollmentPending]); }
  };
  const check = new Function(...Object.keys(dependencies), `${actualFunction('checkStudentVerification')}; return checkStudentVerification;`)(
    ...Object.values(dependencies)
  );
  await assert.rejects(check(), /verification link/);
  assert.deepEqual(calls, [['refresh', 'student-firebase-uid']]);
  idToken = 'refreshed-id-token';
  await check();
  assert.deepEqual(calls.at(-2), ['session', 'refreshed-id-token', 'test-challenge']);
  assert.deepEqual(calls.at(-1), ['dashboard', 'student-id', 'pending', true]);
  approved = true;
  await check();
  assert.deepEqual(calls.at(-1), ['dashboard', 'student-id', 'active', undefined]);
});

test('the verification button stays on the email step until the server confirms the registration link', async () => {
  const component = readFileSync(new URL('../src/components/StudentEmailVerification.vue', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  const start = component.indexOf('async function check()');
  const code = component.slice(start, component.indexOf('\n}', start) + 2);
  let confirmed = false;
  const state = {
    busy: ref(false), checking: ref(false), status: ref('Email sent'), error: ref(''),
    props: { async checkVerification() {
      if (!confirmed) throw Object.assign(new Error('Open the email link.'), { code: 'EMAIL_NOT_VERIFIED' });
    } }
  };
  const check = new Function(...Object.keys(state), code + '\nreturn check;')(...Object.values(state));
  await check();
  await check();
  assert.equal(state.status.value, '');
  assert.equal(state.error.value, 'Open the email link.');
  confirmed = true;
  await check();
  assert.equal(state.checking.value, false);
  assert.equal(state.status.value, '');
  assert.equal(state.error.value, '');
});

test('the verification screen remembers the 60-second resend delay across mounts', async () => {
  const component = readFileSync(new URL('../src/components/StudentEmailVerification.vue', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
  const functions = ['refreshCooldown', 'send'].map(name => {
    const start = component.search(new RegExp(`(?:async )?function ${name}\\(`));
    return component.slice(start, component.indexOf('\n}', start) + 2);
  }).join('\n');
  const memory = new Map();
  let now = 10_000;
  let sends = 0;
  const mount = () => {
    const dependencies = {
      Date: { now: () => now }, cooldownKey: 'student-uid', resendDelay: 60_000, clock: ref(0), cooldownEnd: ref(0),
      busy: ref(false), verified: ref(false), sending: ref(false), status: ref(''), error: ref(''),
      localStorage: { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value) },
      props: { sendEmail: async () => { sends++; } }
    };
    dependencies.secondsLeft = { get value() {
      return Math.max(0, Math.ceil((dependencies.cooldownEnd.value - dependencies.clock.value) / 1000));
    } };
    return new Function(...Object.keys(dependencies), `${functions}; return send;`)(...Object.values(dependencies));
  };
  await mount()();
  now += 59_999;
  await mount()();
  assert.equal(sends, 1);
  now += 1;
  await mount()();
  assert.equal(sends, 2);
});

function handoff({ loadMissions = async () => {}, loadStudent = async () => {} } = {}) {
  const screens = [], calls = [];
  const dependencies = {
    showCinematicLoading: ref(false), loadingHint: ref(''), isAuthenticated: ref(false), instructorTab: ref('settings'),
    userRole: ref(null), currentUser: ref(null), progressData: ref({}), adminLoginMode: ref(false), hubTab: ref('missions'),
    loadProgress: () => ({}), applySavedLevelCreator() {}, loadMissionDatesFromFirestore: loadMissions,
    applyStoredStudentProgress: async options => { calls.push('student-progress'); await loadStudent(options); },
    syncStudentMotivation() { throw new Error('Student progress already syncs motivation; do not load it twice'); },
    refreshInstructorProgress() { calls.push('instructor-progress'); }, fetchInstructorRecentActivities() {},
    goToScreen: screen => screens.push(screen), showAchievement() {},
    localStorage: { getItem: () => '1' }, WELCOME_ACHIEVEMENT_KEY: 'welcome',
    firebaseApi: { clearSession() { calls.push('clear-session'); } },
  };
  const proceed = new Function(...Object.keys(dependencies), `${actualFunction('proceedWithAuthentication')}; return proceedWithAuthentication;`)(...Object.values(dependencies));
  return { ...dependencies, proceed, screens, calls };
}

test('login opens the dashboard without waiting for the mission catalog or duplicating student sync', async () => {
  const student = deferred();
  const view = handoff({ loadMissions: () => assert.fail('The dashboard watcher loads missions'), loadStudent: () => student.promise });
  const pending = view.proceed({ id: 's1', role: 'student', status: 'active' });
  assert.equal(view.showCinematicLoading.value, true);
  assert.deepEqual(view.screens, []);
  await tick();
  assert.equal(view.showCinematicLoading.value, true);
  assert.deepEqual(view.calls, ['student-progress']);
  student.resolve(); await pending;
  assert.deepEqual(view.screens, ['dashboard']);
  assert.equal(view.hubTab.value, 'overview');
  assert.equal(view.showCinematicLoading.value, false);
});

test('initialization failures release the loading overlay and return to a retryable login', async () => {
  const view = handoff({ loadStudent: async () => { throw new Error('dashboard failed'); } });
  await assert.rejects(view.proceed({ id: 's1', role: 'student' }), /dashboard failed/);
  assert.equal(view.showCinematicLoading.value, false);
  assert.equal(view.isAuthenticated.value, false);
  assert.equal(view.currentUser.value, null);
  assert.deepEqual(view.screens, ['auth']);
  assert.deepEqual(view.calls, ['student-progress', 'clear-session']);
});

test('login reuses the server profile and rank settings during dashboard initialization', async () => {
  let options;
  const view = handoff({ loadStudent: async value => { options = value; } });
  const rankSettings = { ranks: [{ id: 'deck_cadet', minXp: 0 }] };
  await view.proceed({ id: 's1', role: 'student', rankSettings });
  assert.deepEqual(options, { freshProfile: true });
  assert.deepEqual(view.progressData.value.courseSettings.ranks, rankSettings.ranks);
  assert.deepEqual(view.screens, ['dashboard']);
});

test('a verified student profile initializes the overview without any extra network requests', async () => {
  const dependencies = {
    currentUser: ref({ id: 's1', name: 'Cadet', completed: 4, xp: 500 }), userRole: ref('student'),
    progressData: ref({}), navigationMissions: [], totalXP: ref(500), demoStudent: ref({}),
    refreshCurrentUser: () => assert.fail('The server already verified the profile'),
    fetch: () => assert.fail('XP history must not hold up login'),
    getStudentMotivationSummary: () => ({ xp: 500, rank: 'Ordinary Seaman', badgesEarned: 1 }),
  };
  const sync = new Function(...Object.keys(dependencies), `${actualFunction('syncStudentMotivation')}; return syncStudentMotivation;`)(...Object.values(dependencies));
  await sync({ freshProfile: true });
  assert.equal(dependencies.demoStudent.value.name, 'Cadet');
  assert.equal(dependencies.demoStudent.value.xp, 500);
  assert.equal(dependencies.demoStudent.value.completed, 4);
});

test('instructor login leaves catalog loading to the dashboard and does not fetch it twice', async () => {
  const view = handoff({ loadMissions: () => assert.fail('The dashboard loads its own catalog') });
  await view.proceed({ id: 'i1', role: 'instructor' });
  assert.deepEqual(view.screens, ['dashboard']);
  assert.deepEqual(view.calls, []);
});
