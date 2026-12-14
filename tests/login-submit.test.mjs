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

test('student registration opens code entry with the registered email after a single signup request', async () => {
  for (const email of ['cadet@gmail.com', 'cadet@dnsc.edu.ph']) {
    const response = deferred();
    const calls = [];
    const emailSent = email.endsWith('@gmail.com');
    const notice = emailSent ? 'Verification code sent' : 'Try Resend code';
    const dependencies = {
      authMode: ref('signup'), accountEmailToken: ref(''), authError: ref(''), authSubmitting: ref(false),
      signupVerificationNotice: ref(''), authForm: ref({ email: '', password: '' }),
      signupForm: ref({ studentId: ' S-1 ', name: ' Test Student ', email: email.toUpperCase() + ' ', password: 'test-password' }),
      firebaseApi: { createStudent: data => { calls.push(data); return response.promise; } }
    };
    const submit = new Function(...Object.keys(dependencies), `
      ${actualFunction('switchAuthMode')}
      ${actualFunction('submitStudentSignup')}
      return submitStudentSignup;
    `)(...Object.values(dependencies));
    const pending = submit();
    await submit();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { studentId: 'S-1', name: 'Test Student', email, password: 'test-password' });
    response.resolve({ emailSent, message: notice });
    await pending;
    assert.equal(dependencies.authMode.value, 'verification-code');
    assert.equal(dependencies.authForm.value.email, email);
    assert.equal(dependencies.signupVerificationNotice.value, notice);
    assert.equal(dependencies.signupForm.value.password, '');
  }
});

function login({ role = 'student', api, proceed, FormData } = {}) {
  const calls = [], users = [];
  const dependencies = {
    authSubmitting: ref(false), authError: ref(''),
    authForm: ref({ email: role === 'admin' ? 'admin@helmquest.local' : `${role}@dnsc.edu.ph`, password: 'password' }),
    adminLoginMode: ref(role === 'admin'), instructorLoginMode: ref(role === 'instructor'),
    authenticateUser, studentTotalXp, FormData,
    console: { error() {} },
    proceedWithAuthentication: async user => { users.push(user); await proceed?.(user); },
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
    ${actualFunction('submitLoginOnEnter')}
    ${actualFunction('mockAuthenticate')}
    ${actualFunction('tryStudentAuthenticationFallback')}
    return { mockAuthenticate, submitLoginOnEnter };
  `)(...Object.values(dependencies));
  return { ...dependencies, ...handlers, calls, users };
}

test('student sign-in uses the registered Gmail address', async () => {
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

test('approval and account-status checks still prevent restricted logins and release the submit lock', async () => {
  for (const status of ['pending', 'inactive', 'rejected']) {
    const view = login({ api: async () => ({ student: { id: 's1', status } }) });
    await view.mockAuthenticate();
    assert.equal(view.users.length, 0);
    assert.equal(view.authSubmitting.value, false);
    assert.match(view.authError.value, status === 'pending' ? /enroll you in your subject/ : /disabled/);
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

function handoff({ loadMissions = async () => {}, loadStudent = async () => {} } = {}) {
  const screens = [], calls = [];
  const dependencies = {
    showCinematicLoading: ref(false), loadingHint: ref(''), isAuthenticated: ref(false),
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
