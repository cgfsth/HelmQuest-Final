import { afterEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { once } from 'node:events';
import bcrypt from 'bcrypt';
import { issueSession, verifySession } from '../services/authSession.js';
import { createActivityRouter } from '../routes/activityRouter.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { accountLink, EmailDeliveryError, renderAccountEmail } from '../services/accountEmailDelivery.js';
import { runActivityOpeningNotices } from '../services/activityOpeningNotices.js';
import { createLearningMaterialsService } from '../services/learningMaterials.js';
import { createStudentFirebaseAuth } from './helpers/studentFirebaseAuth.js';
import { createMaterialsAccess } from '../middleware/materialsAccess.js';

import { createActivityStore } from './helpers/activityStore.js';

const { db, records, listeners, whenIdle } = createActivityStore({
  'instructor/teacher': { role: 'instructor', name: 'Captain Sam', status: 'active' },
  'instructor/other': { role: 'instructor', name: 'Captain Lee', status: 'active' },
  'syllabi/navigation-demo': { instructorId: 'teacher', title: 'Navigation', status: 'active', published: true,
    storagePath: 'syllabi/navigation-demo/syllabus.pdf' },
  'syllabi/seamanship-demo': { instructorId: 'teacher', title: 'Seamanship', status: 'active', published: true,
    storagePath: 'syllabi/seamanship-demo/syllabus.pdf' },
  'syllabi/other-navigation': { instructorId: 'other', title: 'Navigation Section B', status: 'active', published: true,
    storagePath: 'syllabi/other-navigation/syllabus.pdf' }
});
const sentMail = [];
const sendMail = jest.fn(async (to, mail) => { sentMail.push({ to, ...mail }); });
const firebase = createStudentFirebaseAuth();
jest.unstable_mockModule('../services/accountEmailDelivery.js', () => ({
  accountLink, EmailDeliveryError, renderAccountEmail,
  sendAccountEmail: sendMail
}));
jest.unstable_mockModule('../config/firebase-admin.js', () => ({ db, auth: firebase.auth }));
jest.unstable_mockModule('../services/progression.js', () => ({
  loadRankSettings: async () => ({}), synchronizeStudentProgression: async () => null
}));
const { default: studentRoutes } = await import('../routes/students.js');
const { default: authRoutes } = await import('../routes/auth.js');
const { default: adminRoutes } = await import('../routes/admin.js');
const { default: instructorRoutes } = await import('../routes/instructors.js');
const { requireAccountUser, requireMissionUser } = await import('../middleware/missionAccess.js');
const app = express();
app.use(express.json());
app.use('/students', studentRoutes);
app.get('/materials', createMaterialsAccess({ db }), async (req, res) => {
  res.json(await createLearningMaterialsService({ db }).list(req.materialsUser));
});
app.use('/auth', authRoutes);
app.use('/admin', adminRoutes);
app.use('/instructors', instructorRoutes);
app.use('/activity', createActivityRouter({ db, authenticate: requireMissionUser, authenticateAccount: requireAccountUser, authorizeAdmin: requireAdmin }));
const token = (id, role) => 'Bearer ' + issueSession(id, role);
const emailToken = mail => new URLSearchParams(new URL(mail.link).hash.slice(1)).get('token');
const studentSession = (api, challenge, email, claims) => api.post('/students/session')
  .set('Authorization', 'Bearer ' + firebase.idToken(email, claims)).send({ verificationToken: challenge.verificationToken });

async function requestVerificationLink(api, challenge, email) {
  const idToken = firebase.idToken(email, { email_verified: false });
  const delivery = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true });
  try {
    const response = await api.post('/students/send-verification').set('Authorization', 'Bearer ' + idToken)
      .send({ verificationToken: challenge.verificationToken }).expect(200);
    expect(response.body).toEqual({ sent: true });
    expect(delivery).toHaveBeenCalledTimes(1);
    const body = JSON.parse(delivery.mock.calls[0][1].body);
    expect(body).toMatchObject({ requestType: 'VERIFY_EMAIL', idToken });
    const link = new URL(body.continueUrl);
    const params = new URLSearchParams(link.hash.slice(1));
    expect(params.get('account')).toBe('verify');
    expect(params.get('role')).toBe('student');
    return params.get('token');
  } finally {
    delivery.mockRestore();
  }
}

async function followVerificationLink(api, challenge, email) {
  const token = await requestVerificationLink(api, challenge, email);
  const user = await firebase.auth.getUserByEmail(email);
  user.emailVerified = true;
  await api.post('/students/confirm-email').send({ token }).expect(200);
}

test('enrollment sends a live notification, preserves read status, and records an admin-only audit trail', async () => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const controller = new AbortController();
  let stream;
  try {
    const teacher = token('teacher', 'instructor');
    const other = token('other', 'instructor');
    const admin = token('admin-root', 'admin');
    const streamResponse = await fetch(base + '/activity/notifications/stream', { headers: { Authorization: teacher }, signal: controller.signal });
    expect(streamResponse.status).toBe(200);
    stream = streamResponse.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    const waitFor = async predicate => {
      while (true) {
        const newline = buffer.indexOf('\n');
        if (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line) {
            const feed = JSON.parse(line);
            if (predicate(feed)) return feed;
          }
          continue;
        }
        const chunk = await stream.read();
        if (chunk.done) throw new Error('Notification stream closed before the expected update.');
        buffer += chunk.value;
      }
    };
    expect((await waitFor(() => true)).items).toEqual([]);

    const api = request(base);
    const registration = {
      studentId: 'DEMO-001', name: 'Demo Cadet', email: 'cadet@dnsc.edu.ph', password: 'demonstration-only'
    };
    const enrollment = { studentId: registration.studentId, email: registration.email, syllabusId: 'navigation-demo' };
    await api.post('/students/enroll').set('Authorization', other).send(enrollment).expect(404);
    const unregistered = await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(404);
    expect(unregistered.body.message).toMatch(/register in HelmQuest first/i);
    const emptyRoster = await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId })
      .set('Authorization', teacher).expect(200);
    expect(emptyRoster.body.students).toEqual([]);

    const signup = await api.post('/students/signup').send(registration).expect(201);
    expect(signup.body.firebaseCustomToken).toBeTruthy();
    expect(signup.body).not.toHaveProperty('sessionToken');
    const blocked = await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(409);
    expect(blocked.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(records.get('students/' + signup.body.studentId)).not.toHaveProperty('instructorid');
    expect(records.get('students/' + signup.body.studentId)).not.toHaveProperty('enrolledSyllabusId');
    await api.post('/students/enroll').set('Authorization', other)
      .send({ ...enrollment, syllabusId: 'other-navigation' }).expect(409);
    await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId }).set('Authorization', other).expect(404);
    const waiting = await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId })
      .set('Authorization', teacher).expect(200);
    expect(waiting.body.students).toEqual([]);
    expect(sentMail.some(mail => mail.to === registration.email)).toBe(false);
    await api.post('/students/signup').send(registration).expect(409);
    await api.post('/students/signup/verify').send({ email: registration.email, code: '000000' }).expect(404);
    const challenge = await api.post('/students/login').send({ email: registration.email, password: registration.password }).expect(200);
    expect(challenge.body).not.toHaveProperty('sessionToken');
    const unverified = await studentSession(api, challenge.body, registration.email, { email_verified: false }).expect(403);
    expect(unverified.body.code).toBe('EMAIL_NOT_VERIFIED');
    await api.get('/students/' + signup.body.studentId)
      .set('Authorization', 'Bearer ' + firebase.idToken(registration.email, { email_verified: false })).expect(401);
    await studentSession(api, challenge.body, registration.email, { uid: 'other-firebase-user' }).expect(401);
    const approval = '/students/' + signup.body.studentId + '/approve';
    await api.put(approval).set('Authorization', teacher).expect(404);
    expect([...records.keys()].filter(key => key.startsWith('notificationInboxes/instructor:'))).toHaveLength(0);
    await followVerificationLink(api, challenge.body, registration.email);
    const verified = await studentSession(api, challenge.body, registration.email).expect(200);
    expect(verified.body.student).toMatchObject({ status: 'pending', enrollmentPending: true });
    expect(verified.body.sessionToken).toBeTruthy();
    await api.post('/activity/session-ended').set('Authorization', 'Bearer ' + verified.body.sessionToken).expect(200);
    await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);
    await api.post('/students/enroll').set('Authorization', other)
      .send({ ...enrollment, syllabusId: 'other-navigation' }).expect(409);
    const login = await studentSession(api, challenge.body, registration.email).expect(200);
    expect(login.body.sessionToken).toBeTruthy();
    expect(login.body.student).toMatchObject({ status: 'active', instructorid: 'teacher', enrolledSyllabusId: 'navigation-demo' });
    const feed = await waitFor(value => value.items.length === 1 && value.unread === 1);
    const notice = feed.items[0];
    expect(notice).toMatchObject({ title: 'Enrollment completed', read: false });
    const noticeUrl = '/activity/notifications/' + notice.id;
    await api.patch(noticeUrl).set('Authorization', other).send({ read: true }).expect(404);
    await api.patch(noticeUrl).set('Authorization', teacher).send({ read: true }).expect(200);
    await waitFor(value => value.unread === 0 && value.items[0]?.read === true);
    await api.patch(noticeUrl).set('Authorization', teacher).send({ read: false }).expect(200);
    await waitFor(value => value.unread === 1 && value.items[0]?.read === false);

    await api.put(approval).set('Authorization', other).expect(404);
    await api.put(approval).set('Authorization', teacher).expect(409);
    const roster = await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId })
      .set('Authorization', teacher).expect(200);
    expect(roster.body.students[0].status).toBe('Enrolled');

    await api.get('/activity/activity-logs').set('x-user-id', 'admin-root').expect(401);
    await api.get('/activity/activity-logs').set('Authorization', teacher).expect(403);
    const logs = await api.get('/activity/activity-logs').query({ role: 'instructor', search: 'Enroll student' })
      .set('Authorization', admin).expect(200);
    expect(logs.body.logs).toHaveLength(1);
    expect(logs.body.logs[0]).toMatchObject({ userId: 'teacher', userName: 'Captain Sam', status: 'Approved', action: 'Enroll student' });
  } finally {
    const disconnected = whenIdle();
    controller.abort();
    if (stream) await stream.cancel().catch(() => {});
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (listeners.size) await disconnected;
  }
  expect(listeners.size).toBe(0);
}, 15_000);

test('verification uses the approved live site, reports Firebase failures and lets a failed send retry', async () => {
  const api = request(app);
  const email = 'delivery-retry@dnsc.edu.ph';
  const { body: signup } = await api.post('/students/signup')
    .send({ email, password: 'example-only', studentId: 'DELIVERY-1', name: 'Test Cadet' }).expect(201);
  const idToken = firebase.idToken(email, { email_verified: false });
  const send = () => api.post('/students/send-verification')
    .set('Authorization', 'Bearer ' + idToken).set('Origin', 'https://untrusted.example')
    .send({ verificationToken: signup.verificationToken });
  const env = jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'production',
    ALLOWED_ORIGINS: 'https://untrusted.example', HELMQUEST_PUBLIC_URL: '' });
  const delivery = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true });
  try {
    const missing = await send().expect(503);
    expect(missing.body.code).toBe('VERIFICATION_URL_ERROR');
    expect(delivery).not.toHaveBeenCalled();
    process.env.ALLOWED_ORIGINS = 'http://localhost:5174,https://helmquest-ui.onrender.com';
    for (const [message, status, code] of [
      ['UNAUTHORIZED_DOMAIN : check authorized domains', 503, 'VERIFICATION_URL_ERROR'],
      ['TOO_MANY_ATTEMPTS_TRY_LATER', 429, 'VERIFICATION_LIMIT']
    ]) {
      delivery.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: { message } }) });
      const failure = await send().expect(status);
      expect(failure.body.code).toBe(code);
      expect(JSON.stringify(failure.body)).not.toContain(idToken);
    }
    await send().expect(200);
    const sent = JSON.parse(delivery.mock.calls.at(-1)[1].body);
    expect(new URL(sent.continueUrl).origin).toBe('https://helmquest-ui.onrender.com');
    expect(sent.continueUrl).toContain('#account=verify&role=student&token=');
    await send().expect(429);
    expect(delivery).toHaveBeenCalledTimes(3);
    expect(records.get('students/' + signup.studentId).emailVerifiedAt).toBeNull();
  } finally {
    delivery.mockRestore();
    env.restore();
  }
});

test('checking a pre-verified Firebase account cannot confirm a new registration without its emailed link', async () => {
  const api = request(app);
  const email = 'reused-email@dnsc.edu.ph';
  const password = 'example-only';
  const user = await firebase.auth.createUser({ email });
  user.emailVerified = true;
  const { body: signup } = await api.post('/students/signup')
    .send({ email, password, studentId: 'REUSED-1', name: 'Returning Cadet' }).expect(201);
  expect(signup.needsEmailConfirmation).toBe(true);
  const linkToken = await requestVerificationLink(api, signup, email);
  const profile = () => records.get('students/' + signup.studentId);
  const { body: login } = await api.post('/students/login').send({ email, password }).expect(200);
  expect(login.needsEmailConfirmation).toBe(true);
  for (const challenge of [signup, signup, login]) {
    const check = await studentSession(api, challenge, email, { email_verified: true }).expect(403);
    expect(check.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(check.body).not.toHaveProperty('sessionToken');
    expect(profile().emailVerifiedAt).toBeNull();
    expect(profile()).not.toHaveProperty('firebaseEmailVerifiedAt');
  }
  const blocked = await api.post('/students/enroll').set('Authorization', token('teacher', 'instructor'))
    .send({ studentId: 'REUSED-1', email, syllabusId: 'navigation-demo' }).expect(409);
  expect(blocked.body.code).toBe('EMAIL_NOT_VERIFIED');
  const confirm = value => api.post('/students/confirm-email').send({ token: value });
  await confirm(signup.verificationToken).expect(400);
  await confirm(linkToken.slice(0, -1) + (linkToken.endsWith('x') ? 'y' : 'x')).expect(400);
  user.emailVerified = false;
  await confirm(linkToken).expect(400);
  user.emailVerified = true;
  expect(profile().emailVerifiedAt).toBeNull();
  await confirm(linkToken).expect(200);
  await confirm(linkToken).expect(400);
  expect(profile().firebaseEmailVerifiedAt).toBeInstanceOf(Date);
  const result = await studentSession(api, login, email).expect(200);
  expect(result.body.student.enrollmentPending).toBe(true);
});

test('a pending registration marked by an old Firebase check must confirm its own link before enrollment', async () => {
  const api = request(app);
  const email = 'pending-old-check@dnsc.edu.ph';
  const password = 'example-only';
  const user = await firebase.auth.createUser({ email });
  user.emailVerified = true;
  records.set('students/old-check', { email, password: await bcrypt.hash(password, 4), studentId: 'OLD-1',
    name: 'Previously Checked', status: 'pending', firebaseUid: user.uid,
    firebaseEmailVerifiedAt: new Date(), emailVerifiedAt: new Date() });
  const { body: login } = await api.post('/students/login').send({ email, password }).expect(200);
  expect(login.needsEmailConfirmation).toBe(true);
  const check = await studentSession(api, login, email).expect(403);
  expect(check.body.code).toBe('EMAIL_NOT_VERIFIED');
  const teacher = token('teacher', 'instructor');
  const find = () => api.post('/students/enrollment-search').set('Authorization', teacher).send({ query: email });
  expect((await find()).body.students[0]).toMatchObject({ verified: false, canEnroll: false });
  await api.post('/students/enroll').set('Authorization', teacher)
    .send({ email, studentId: 'OLD-1', syllabusId: 'navigation-demo' }).expect(409);
  await followVerificationLink(api, login, email);
  expect((await find()).body.students[0]).toMatchObject({ verified: true, canEnroll: true });
});

test('expired and superseded verification links cannot confirm a student', async () => {
  const api = request(app);
  const email = 'expired-email@dnsc.edu.ph';
  const { body: signup } = await api.post('/students/signup')
    .send({ email, password: 'example-only', studentId: 'EXPIRED-1', name: 'Test Cadet' }).expect(201);
  const first = await requestVerificationLink(api, signup, email);
  const [path, action] = [...records].find(([key, record]) => key.startsWith('accountEmailActions/') && record.email === email);
  (await firebase.auth.getUserByEmail(email)).emailVerified = true;
  records.set(path, { ...action, expiresAt: new Date(0), requestedAt: 0 });
  await api.post('/students/confirm-email').send({ token: first }).expect(400);
  const second = await requestVerificationLink(api, signup, email);
  await api.post('/students/confirm-email').send({ token: first }).expect(400);
  expect(records.get('students/' + signup.studentId).emailVerifiedAt).toBeNull();
  await api.post('/students/confirm-email').send({ token: second }).expect(200);
});

test('all instructors can find students and see verification and assignment, without private records', async () => {
  const api = request(app);
  const path = '/students/enrollment-search';
  const teacher = token('teacher', 'instructor');
  const other = token('other', 'instructor');
  const find = (auth, query) => api.post(path).set('Authorization', auth).send({ query });
  const registration = { name: 'Avery Reyes', studentId: 'SRCH-31', email: 'avery-reyes@dnsc.edu.ph', password: 'example-only' };
  const signup = await api.post('/students/signup').send(registration).expect(201);
  const accountId = signup.body.studentId;
  await api.post(path).send({ query: 'Reyes' }).expect(401);
  await find(token('admin-root', 'admin'), 'Reyes').expect(403);
  await find(teacher, ' ').expect(400);
  await find(teacher, 'avery@').expect(400);
  const unverified = await find(other, 'REYes').expect(200);
  expect(unverified.body.students).toEqual([{ id: accountId, studentId: registration.studentId,
    name: registration.name, email: registration.email, verified: false, enrolled: false, instructorName: '', subjectTitle: '',
    currentSubjectId: '', disabled: false, canEnroll: false }]);
  const enrollment = { accountId, studentId: registration.studentId, email: registration.email, syllabusId: 'navigation-demo' };
  const denied = await api.post('/students/enroll').set('Authorization', teacher).send({ ...enrollment, verified: true }).expect(409);
  expect(denied.body.code).toBe('EMAIL_NOT_VERIFIED');
  await followVerificationLink(api, signup.body, registration.email);
  await studentSession(api, signup.body, registration.email).expect(200);
  const found = await find(teacher, ' srch-31 ').expect(200);
  expect(found.body.students[0]).toMatchObject({ email: registration.email, verified: true, canEnroll: true, enrolled: false });
  await api.post('/students/enroll').set('Authorization', teacher).send({ ...enrollment, accountId: 'wrong' }).expect(409);
  await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);
  const own = await find(teacher, registration.studentId).expect(200);
  expect(own.body.students[0]).toMatchObject({ email: registration.email, enrolled: true, canEnroll: true });
  await find(token(accountId, 'student'), 'Avery').expect(403);
  const foreign = await find(other, registration.email.toUpperCase()).expect(200);
  expect(foreign.body.students[0]).toMatchObject({ name: 'Avery Reyes', verified: true, enrolled: true,
    instructorName: 'Captain Sam', subjectTitle: 'Navigation', canEnroll: false, currentSubjectId: '' });
  expect(JSON.stringify(foreign.body)).not.toMatch(/password|firebaseUid|xp|@dnsc|averageScore|approvedAt/);
  await api.post('/students/enroll').set('Authorization', other).send({ ...enrollment, syllabusId: 'other-navigation' }).expect(409);
  expect(records.get('students/' + accountId)).toMatchObject({ instructorid: 'teacher', enrolledSyllabusId: 'navigation-demo' });
});

test('legacy unverified accounts cannot be enrolled, including when the verification field is absent', async () => {
  const api = request(app);
  const auth = token('teacher', 'instructor');
  const profile = { studentid: 'DNSC-legacy', name: 'Legacy search', status: 'pending', email: 'legacy-search@dnsc.edu.ph' };
  records.set('students/legacy-search', profile);
  const enrollment = { studentId: profile.studentid, email: profile.email, syllabusId: 'navigation-demo' };
  const denied = await api.post('/students/enroll').set('Authorization', auth).send(enrollment).expect(409);
  expect(denied.body.code).toBe('EMAIL_NOT_VERIFIED');
  expect(records.get('students/legacy-search')).toEqual(profile);
  records.set('students/legacy-search', { ...profile, instructorId: 'other', status: 'active', emailVerifiedAt: new Date() });
  const found = await api.post('/students/enrollment-search').set('Authorization', auth).send({ query: 'dnsc-legacy' }).expect(200);
  expect(found.body.students[0]).toMatchObject({ instructorName: 'Captain Lee', enrolled: true, canEnroll: false });
});

test('an instructor can enroll a verified student who registered first, with access scoped to the chosen subject', async () => {
  const api = request(app);
  const teacher = token('teacher', 'instructor');
  const student = { studentId: 'DEMO-002', name: 'Second Cadet', email: 'cadet-two@dnsc.edu.ph', password: 'demonstration-only' };
  const signup = await api.post('/students/signup').send({ ...student, instructorId: 'other' }).expect(201);
  const accountId = signup.body.studentId;
  await followVerificationLink(api, signup.body, student.email);
  const pending = await studentSession(api, signup.body, student.email).expect(200);
  expect(pending.body.student).toMatchObject({ id: accountId, status: 'pending', enrollmentPending: true });
  expect(pending.body.student).not.toHaveProperty('password');
  const session = 'Bearer ' + pending.body.sessionToken;
  const check = () => api.get('/students/me/enrollment').set('Authorization', session);
  await api.get('/students/me/enrollment').expect(401);
  await api.get('/students/me/enrollment').set('Authorization', teacher).expect(403);
  expect((await check().expect(200)).body).toEqual({ enrolled: false });
  await api.get('/students/' + accountId).set('Authorization', session).expect(403);
  await api.get('/materials').set('Authorization', session).expect(403);
  const profile = records.get('students/' + accountId);
  records.set('students/' + accountId, { ...profile, status: 'active', instructorid: 'teacher' });
  await api.get('/materials').set('Authorization', session).expect(403);
  expect((await check().expect(200)).body).toEqual({ enrolled: false });
  records.set('students/' + accountId, { ...profile, status: 'inactive' });
  await check().expect(403);
  await studentSession(api, signup.body, student.email).expect(403);
  records.set('students/' + accountId, profile);
  expect(records.get('students/' + accountId)).not.toHaveProperty('instructorid');

  const enrollment = { email: student.email, studentId: student.studentId, syllabusId: 'seamanship-demo' };
  await api.post('/students/enroll').send(enrollment).expect(401);
  await api.post('/students/enroll').set('Authorization', teacher).send({ ...enrollment, studentId: 'WRONG' }).expect(409);
  await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);
  await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);

  expect((await check().expect(200)).body).toEqual({
    enrolled: true, instructorid: 'teacher', enrolledSyllabusId: 'seamanship-demo'
  });
  const assigned = await api.get('/materials').set('Authorization', session).expect(200);
  expect(assigned.body.syllabi.map(course => course.id)).toEqual(['seamanship-demo']);
  const login = await studentSession(api, signup.body, student.email).expect(200);
  expect(login.body.student.enrollmentPending).toBe(false);
  expect(login.body.sessionToken).toBeTruthy();
  const user = { ...login.body.student, role: 'student' };
  expect(user).toMatchObject({ status: 'active', instructorid: 'teacher', enrolledSyllabusId: 'seamanship-demo' });
  const materials = createLearningMaterialsService({ db });
  expect((await materials.list(user)).syllabi.map(course => course.id)).toEqual(['seamanship-demo']);
  await expect(materials.detail(user, 'navigation-demo')).rejects.toThrow('Material not found.');
  expect([...records.keys()].filter(key => key.startsWith('notificationInboxes/student:' + accountId + '/'))).toHaveLength(1);
});

test('student registration rejects other domains and can recover after Firebase provisioning fails', async () => {
  const api = request(app);
  const email = 'retry-verification@dnsc.edu.ph';
  const registration = { studentId: 'RETRY-001', name: 'Retry Cadet', email, password: 'demonstration-only' };
  await api.post('/students/signup').send({ ...registration, email: 'retry@gmail.com' }).expect(400);
  await api.post('/students/signup').send({ ...registration, email: 'retry@notdnsc.edu.ph' }).expect(400);
  firebase.unavailable.add(email);
  try {
    const signup = await api.post('/students/signup').send(registration).expect(201);
    expect(signup.body.message).toMatch(/account was created/i);
    expect(signup.body).not.toHaveProperty('firebaseCustomToken');
  } finally {
    firebase.unavailable.delete(email);
  }
  const challenge = await api.post('/students/login').send({ email, password: registration.password }).expect(200);
  expect(challenge.body.firebaseCustomToken).toBeTruthy();
  await studentSession(api, challenge.body, email).expect(403);
});

test('existing students verify through Firebase while retaining their approved record and prior data', async () => {
  const api = request(app);
  const id = 'existing-verification';
  const email = id + '@gmail.com';
  const password = 'existing-password';
  const emailVerifiedAt = new Date('2026-12-10T00:00:00Z');
  records.set('students/' + id, { name: 'Existing Cadet', email, status: 'active', emailVerifiedAt,
    password: await bcrypt.hash(password, 4), studentId: 'LEGACY-1', instructorid: 'teacher', approvedBy: 'teacher' });
  const challenge = await api.post('/students/login').send({ email, password }).expect(200);
  await studentSession(api, challenge.body, email, { email_verified: false }).expect(403);
  await studentSession(api, challenge.body, email, { firebase: { sign_in_provider: 'password' } }).expect(401);
  await followVerificationLink(api, challenge.body, email);
  const result = await studentSession(api, challenge.body, email).expect(200);
  expect(result.body.student.id).toBe(id);
  expect(records.get('students/' + id)).toMatchObject({ emailVerifiedAt, approvedBy: 'teacher',
    studentId: 'LEGACY-1', firebaseEmailVerifiedAt: expect.any(Date) });
});

afterEach(() => jest.restoreAllMocks());

function mockInstructorFirebase() {
  const links = [];
  const delivery = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.includes('/accounts:signInWithCustomToken?')) {
      expect(body).toMatchObject({ token: expect.stringMatching(/^custom-/), returnSecureToken: true });
      return Response.json({ idToken: 'test-instructor-id-token', refreshToken: 'test-refresh-token' });
    }
    expect(url).toContain('/accounts:sendOobCode?');
    expect(body).toMatchObject({ requestType: 'VERIFY_EMAIL', idToken: 'test-instructor-id-token' });
    expect(body.continueUrl).toContain('#account=verify&role=instructor&token=');
    links.push(body.continueUrl);
    return Response.json({});
  });
  return { links, delivery, latest: () => emailToken({ link: links.at(-1) }) };
}

test('verified instructor opens the dashboard and changes a temporary password in Settings', async () => {
  const { links, latest } = mockInstructorFirebase();
  const api = request(app);
  const response = await api.post('/admin/instructors').set('Authorization', token('admin-root', 'admin'))
    .send({ name: 'Captain Avery', email: 'Avery@dnsc.edu.ph', temporaryPassword: 'Admin-set-123' }).expect(201);
  const { id } = response.body.instructor;
  const email = 'avery@dnsc.edu.ph';
  expect(response.body).toMatchObject({ emailSent: true, instructor: { firstLoginRequired: true } });
  expect(response.body.instructor).not.toHaveProperty('password');
  expect(sentMail.some(item => item.to === email)).toBe(false);
  expect(links).toHaveLength(1);
  expect(JSON.stringify(response.body)).not.toMatch(/Admin-set-123|test-instructor-id-token|test-refresh-token/);
  expect(JSON.stringify([...records.values()])).not.toContain('Admin-set-123');
  expect(links[0]).not.toContain('Admin-set-123');
  const login = { email, password: 'Admin-set-123' };
  const original = records.get('instructor/' + id);
  const verify = () => api.post('/auth/confirm-instructor-email').send({ token: latest() });
  expect(original.temporaryPasswordExpiresAt.getTime() - original.inviteSentAt).toBe(48 * 3600000);
  expect(response.body.instructor.temporaryPasswordExpiresAt).toBe(original.temporaryPasswordExpiresAt.toISOString());
  expect(original.emailVerifiedAt).toBeNull();
  await verify().expect(400);
  const user = await firebase.auth.getUserByEmail(email);
  user.emailVerified = true;
  const uid = user.uid;
  user.uid = 'another-identity';
  await verify().expect(400);
  user.uid = uid;
  await api.post('/students/confirm-email').send({ token: latest() }).expect(400);
  expect((await api.post('/auth/instructor-login').send(login).expect(403)).body.code).toBe('INSTRUCTOR_EMAIL_UNVERIFIED');
  records.set('instructor/' + id, { ...original, status: 'inactive' });
  await verify().expect(400);
  records.set('instructor/' + id, { ...original, temporaryPasswordExpiresAt: new Date(Date.now() - 1000) });
  await verify().expect(400);
  expect((await api.post('/auth/instructor-login').send(login).expect(403)).body.code).toBe('TEMPORARY_PASSWORD_EXPIRED');
  records.set('instructor/' + id, original);
  const confirmations = await Promise.all([verify(), verify()]);
  expect(confirmations.map(result => result.status).sort()).toEqual([200, 400]);
  const confirmed = confirmations.find(result => result.status === 200);
  expect(confirmed.headers['cache-control']).toBe('no-store');
  expect(confirmed.body).toEqual({ email, message: expect.stringContaining('administrator') });
  expect(JSON.stringify(confirmed.body)).not.toContain(login.password);
  expect(confirmations.find(result => result.status === 400).body).not.toHaveProperty('temporaryPassword');
  const verified = records.get('instructor/' + id);
  expect(verified).toMatchObject({ firstLoginRequired: true, emailVerifiedAt: expect.any(Date) });
  const first = await api.post('/auth/instructor-login').send(login).expect(200);
  expect(first.body.instructor).toMatchObject({ id, firstLoginRequired: true,
    temporaryPasswordExpiresAt: original.temporaryPasswordExpiresAt.toISOString() });
  const session = first.body.sessionToken;
  expect(verifySession(session).expiresAt).toBeLessThanOrEqual(original.temporaryPasswordExpiresAt.getTime());
  const overview = credential => api.get('/instructors/' + id + '/overview').set('Authorization', 'Bearer ' + credential);
  await overview(session).expect(200);
  await api.get('/materials').set('Authorization', 'Bearer ' + session).expect(200);
  const update = body => api.post('/auth/change-password').set('Authorization', 'Bearer ' + session).send(body);
  const change = { currentPassword: login.password, newPassword: 'first-personal-pass' };
  await update({ ...change, currentPassword: 'wrong' }).expect(400);
  await update({ ...change, newPassword: login.password }).expect(400);
  records.set('instructor/' + id, { ...verified, emailVerifiedAt: null });
  await overview(session).expect(403);
  await update(change).expect(403);
  records.set('instructor/' + id, { ...verified, temporaryPasswordExpiresAt: new Date(0) });
  await overview(session).expect(403);
  records.set('instructor/' + id, verified);
  const attempts = await Promise.all([update(change), update(change)]);
  expect(attempts.map(attempt => attempt.status).sort()).toEqual([200, 409]);
  await overview(session).expect(403);
  await overview(attempts.find(attempt => attempt.status === 200).body.sessionToken).expect(200);
  await api.post('/auth/instructor-login').send(login).expect(401);
  const signedIn = await api.post('/auth/instructor-login').send({ ...login, password: change.newPassword }).expect(200);
  expect(signedIn.body.sessionToken).toBeTruthy();
  expect(signedIn.body.instructor.firstLoginRequired).toBeFalsy();
  expect(records.get('instructor/' + id)).toMatchObject({ firstLoginRequired: false, emailVerifiedAt: verified.emailVerifiedAt });
});

test('only administrators can issue or replace a DNSC instructor invitation', async () => {
  const { latest, links } = mockInstructorFirebase();
  const api = request(app);
  const admin = token('admin-root', 'admin');
  const data = { name: 'Kai', email: 'kai@dnsc.edu.ph', temporaryPassword: 'first-admin-choice' };
  const existingUser = await firebase.auth.createUser({ email: data.email });
  existingUser.emailVerified = true;
  const create = body => api.post('/admin/instructors').set('Authorization', admin).send(body);
  await api.post('/admin/instructors').set('Authorization', token('teacher', 'instructor')).send(data).expect(403);
  await create({ ...data, email: 'kai@other.test' }).expect(400);
  await create({ ...data, temporaryPassword: 'short' }).expect(400);
  await create({ ...data, temporaryPassword: undefined }).expect(400);
  const { body } = await create(data).expect(201);
  const { id } = body.instructor;
  const key = 'instructor/' + id;
  const resend = temporaryPassword => api.post('/admin/instructors/' + id + '/resend-invitation')
    .set('Authorization', admin).send({ temporaryPassword });
  const password = 'second-admin-choice';
  const first = latest();
  expect(records.get(key).emailVerifiedAt).toBeNull();
  await resend(password).expect(409);
  records.set(key, { ...records.get(key), inviteSentAt: Date.now() - 61000 });
  await resend().expect(400);
  await resend(data.temporaryPassword).expect(400);
  await resend(password).expect(200);
  const second = latest();
  const verify = token => api.post('/auth/confirm-instructor-email').send({ token });
  const login = password => api.post('/auth/instructor-login').send({ email: data.email, password });
  await verify(first).expect(400);
  expect((await verify(second).expect(200)).body).not.toHaveProperty('temporaryPassword');
  await login(data.temporaryPassword).expect(401);
  const setup = await login(password).expect(200);
  records.set(key, { ...records.get(key), inviteSentAt: Date.now() - 172800000, temporaryPasswordExpiresAt: new Date(0) });
  await api.post('/auth/forgot-password').send({ email: data.email, role: 'instructor' }).expect(202);
  expect(latest()).toBe(second);
  await resend('third-admin-choice').expect(200);
  await api.post('/auth/change-password').set('Authorization', 'Bearer ' + setup.body.sessionToken)
    .send({ currentPassword: password, newPassword: 'replacement-test' }).expect(403);
  await login(password).expect(401);
  expect(links).toHaveLength(3);
  expect(records.get(key).emailVerifiedAt).toBeNull();
  const renewed = await verify(latest()).expect(200);
  expect(renewed.body).not.toHaveProperty('temporaryPassword');
  expect((await login('third-admin-choice').expect(200)).body.sessionToken).toBeTruthy();
  await api.get('/instructors/' + id + '/overview').set('Authorization', 'Bearer ' + setup.body.sessionToken).expect(403);
});

test('a failed invitation leaves a retryable account without usable credentials or verification proof', async () => {
  const api = request(app);
  const admin = token('admin-root', 'admin');
  const email = 'retry@dnsc.edu.ph';
  const { latest, delivery } = mockInstructorFirebase();
  delivery.mockResolvedValueOnce(Response.json({ idToken: 'test-instructor-id-token' }))
    .mockResolvedValueOnce(Response.json({ error: { message: 'UNAUTHORIZED_DOMAIN : provider details' } }, { status: 400 }));
  const { body } = await api.post('/admin/instructors').set('Authorization', admin)
    .send({ name: 'Retry', email, temporaryPassword: 'retry-me-please' }).expect(201);
  expect(body.emailSent).toBe(false);
  expect(body.message).toContain('authorized domains');
  expect(body.message).not.toContain('provider details');
  const { id } = body.instructor;
  expect(records.get('instructor/' + id)).toMatchObject({ firstLoginRequired: true, password: null, temporaryPasswordExpiresAt: null });
  expect([...records.entries()].some(([key, value]) => key.startsWith('accountEmailActions/') && value.email === email)).toBe(false);
  await api.post('/admin/instructors/' + id + '/resend-invitation').set('Authorization', admin)
    .send({ temporaryPassword: 'admin-retry' }).expect(200);
  (await firebase.auth.getUserByEmail(email)).emailVerified = true;
  const confirmed = await api.post('/auth/confirm-instructor-email').send({ token: latest() }).expect(200);
  expect(confirmed.body).not.toHaveProperty('temporaryPassword');
});

test('a previously unsent invitation uses the approved production Firebase URL without any mail provider', async () => {
  const api = request(app);
  const admin = token('admin-root', 'admin');
  const email = 'existing-invitation@dnsc.edu.ph';
  const { links, delivery } = mockInstructorFirebase();
  records.set('instructor/existing-invitation', {
    email, name: 'Existing', role: 'instructor', status: 'active', firstLoginRequired: true,
    emailVerifiedAt: null, password: null, temporaryPasswordExpiresAt: null
  });
  jest.replaceProperty(process, 'env', { NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://helmquest-ui.onrender.com' });
  const resend = () => api.post('/admin/instructors/existing-invitation/resend-invitation')
    .set('Authorization', admin).set('Origin', 'https://untrusted.example').send({ temporaryPassword: 'admin-renewal' });
  delivery.mockResolvedValueOnce(Response.json({ error: { message: 'TOO_MANY_ATTEMPTS_TRY_LATER' } }, { status: 400 }));
  expect((await resend().expect(429)).body.message).toContain('Firebase');
  await resend().expect(200);
  expect(links).toHaveLength(1);
  expect(new URL(links[0]).origin).toBe('https://helmquest-ui.onrender.com');
  expect(sentMail.some(item => item.to === email)).toBe(false);
  expect(records.get('instructor/existing-invitation')).toMatchObject({
    emailVerifiedAt: null, firstLoginRequired: true, temporaryPasswordExpiresAt: expect.any(Date)
  });
});

test.each(['student', 'instructor'])('%s recovery link expires and can only reset the registered account once', async role => {
  const api = request(app);
  const id = 'reset-' + role;
  const collection = role === 'student' ? 'students' : 'instructor';
  const email = id + '@dnsc.edu.ph';
  const password = 'old-student-password';
  records.set(`${collection}/${id}`, { role, name: 'Recovery account', email, status: 'active',
    emailVerifiedAt: new Date(), password: await bcrypt.hash(password, 4) });
  const sent = await api.post('/auth/forgot-password').send({ email, role }).expect(202);
  const ignored = await api.post('/auth/forgot-password').send({ email: 'missing@dnsc.edu.ph', role }).expect(202);
  expect(ignored.body).toEqual(sent.body);
  const mail = sentMail.find(item => item.to === email);
  expect(mail).toBeTruthy();
  const action = [...records.entries()].find(([key, data]) => key.startsWith('accountEmailActions/') && data.email === email);
  records.set(action[0], { ...action[1], expiresAt: new Date(0) });
  const command = { token: emailToken(mail), newPassword: 'new-student-password' };
  await api.post('/auth/reset-password').send(command).expect(400);
  records.set(action[0], action[1]);
  await api.post('/auth/reset-password').send(command).expect(200);
  await api.post('/auth/reset-password').send(command).expect(400);
  const login = role === 'student' ? '/students/login' : '/auth/instructor-login';
  await api.post(login).send({ email, password }).expect(401);
  const signedIn = await api.post(login).send({ email, password: command.newPassword }).expect(200);
  if (role === 'student') await followVerificationLink(api, signedIn.body, email);
  const complete = role === 'student' ? await studentSession(api, signedIn.body, email).expect(200) : signedIn;
  expect(complete.body.sessionToken).toBeTruthy();
});

test('scheduled openings notify active members of the assigned class once', async () => {
  const now = Date.now();
  records.set('instructor/scheduled-teacher', { role: 'instructor', name: 'Scheduled instructor', status: 'active' });
  records.set('syllabi/course', { instructorId: 'scheduled-teacher', published: true, status: 'active', title: 'Navigation' });
  records.set('learning_activities/practice', { syllabusId: 'course', published: true, status: 'active', title: 'Docking',
    availableFrom: new Date(now - 30_000).toISOString() });
  records.set('students/eligible', { instructorid: 'scheduled-teacher', status: 'active' });
  records.set('students/unverified', { instructorid: 'scheduled-teacher', status: 'active', emailVerifiedAt: null });
  records.set('students/unrelated', { instructorid: 'other', status: 'active' });
  await runActivityOpeningNotices(db, now);
  await runActivityOpeningNotices(db, now + 60_000);
  const notices = [...records.entries()].filter(([key, data]) => key.startsWith('notificationInboxes/') && data.title === 'Scheduled activity is open');
  expect(notices.map(([key]) => key.split('/')[1]).sort()).toEqual(['instructor:scheduled-teacher', 'student:eligible']);
  expect([...records.values()].filter(data => data.action === 'Open scheduled activity')).toHaveLength(1);
});

test('a roster matches the ID without a middle initial and activates only after DNSC confirmation', async () => {
  const api = request(app);
  const teacher = token('teacher', 'instructor');
  const syllabusId = 'navigation-demo';
  const path = '/students/class-list';
  const row = { studentId: '2023-76543', firstName: 'Ari May', middleInitial: 'L.', surname: 'Cruz', phone: 'private' };
  const upload = (rows, subject = syllabusId) => api.post(path).set('Authorization', teacher).send({ rows, syllabusId: subject });
  await upload([row], 'other-navigation').expect(404);
  await upload([row, row]).expect(400);
  await upload([{ ...row, email: 'ari@example.com' }]).expect(400);
  await upload([row]).expect(200, { saved: 1, enrolled: 0, skipped: [] });
  const list = () => api.get(path).query({ syllabusId }).set('Authorization', teacher).expect(200);
  const management = async () => (await api.get('/instructors/teacher/student-management')
    .set('Authorization', teacher).expect(200)).body;
  expect((await list()).body.rows[0]).toMatchObject({ studentId: row.studentId, status: 'Awaiting signup' });
  expect((await management()).rosterEntries).toContainEqual({
    studentId: row.studentId, name: 'Ari May L. Cruz', email: '', status: 'Awaiting signup',
    enrolledSyllabusId: syllabusId, removable: true
  });
  const foreign = await api.get('/instructors/other/student-management').set('Authorization', token('other', 'instructor')).expect(200);
  expect(foreign.body.rosterEntries.some(entry => entry.studentId === row.studentId)).toBe(false);
  expect([...records.values()].some(value => value.phone === 'private')).toBe(false);
  const email = 'ari.test@dnsc.edu.ph';
  const password = 'example-only';
  const signup = { name: 'Ari May Cruz', studentId: row.studentId, email, password, instructorId: 'other' };
  await api.post('/students/signup').send({ ...signup, name: '' }).expect(400);
  const { body } = await api.post('/students/signup').send(signup).expect(201);
  await api.post('/students/signup').send({ ...signup, email: 'another@dnsc.edu.ph' }).expect(409);
  const login = await api.post('/students/login').send({ studentId: row.studentId, password }).expect(200);
  await studentSession(api, login.body, email).expect(403);
  expect((await list()).body.rows[0].status).toBe('Awaiting verification');
  const waiting = (await management()).rosterEntries.find(entry => entry.studentId === row.studentId);
  expect(waiting).toMatchObject({ status: 'Awaiting verification', email: '' });
  expect(waiting).not.toHaveProperty('id');
  await followVerificationLink(api, body, email);
  const result = await studentSession(api, login.body, email).expect(200);
  expect(result.body.student).toMatchObject({ instructorid: 'teacher', enrolledSyllabusId: syllabusId, enrollmentPending: false });
  expect((await list()).body.rows[0]).toMatchObject({ status: 'Enrolled', email, removable: false });
  await upload([row]).expect(200, { saved: 1, enrolled: 0, skipped: [] });
  const enrolled = await management();
  expect(enrolled.rosterEntries.some(entry => entry.studentId === row.studentId)).toBe(false);
  expect(enrolled.students.filter(entry => entry.studentId === row.studentId)).toHaveLength(1);
  await upload([row], 'seamanship-demo').expect(200, { saved: 0, enrolled: 0, skipped: [row.studentId] });
  await api.delete(path).set('Authorization', teacher).send({ syllabusId, studentId: row.studentId }).expect(409);
  await api.get(path).query({ syllabusId }).set('Authorization', token('other', 'instructor')).expect(404);
  await api.post(path).set('Authorization', 'Bearer ' + result.body.sessionToken).send({ syllabusId, rows: [row] }).expect(403);
});

test('a later class list enrolls an existing verified student and protects optional roster emails', async () => {
  const api = request(app);
  const path = '/students/class-list';
  const teacher = token('teacher', 'instructor');
  const syllabusId = 'seamanship-demo';
  const row = { studentId: '2023-61125', name: 'Test Student', email: 'test.late@dnsc.edu.ph' };
  const { body } = await api.post('/students/signup').send({ ...row, password: 'example-only' }).expect(201);
  await followVerificationLink(api, body, row.email);
  const pending = await studentSession(api, body, row.email).expect(200);
  expect(pending.body.student.enrollmentPending).toBe(true);
  const other = { ...row, studentId: '2023-32188', email: 'roster.other@dnsc.edu.ph' };
  await api.post(path).set('Authorization', teacher).send({ syllabusId, rows: [{ ...row, name: 'Different Name' }, other] })
    .expect(200, { saved: 2, enrolled: 1, skipped: [] });
  const check = await api.get('/students/me/enrollment').set('Authorization', 'Bearer ' + pending.body.sessionToken).expect(200);
  expect(check.body).toMatchObject({ enrolled: true, enrolledSyllabusId: syllabusId });
  const mismatch = await api.post('/students/signup').send({ ...other, email: 'wrong@dnsc.edu.ph', password: 'example-only' }).expect(409);
  expect(mismatch.body.message).toMatch(/DNSC email does not match/);
  await api.delete(path).set('Authorization', token('other', 'instructor')).send({ syllabusId, studentId: other.studentId }).expect(404);
  await api.delete(path).set('Authorization', teacher).send({ syllabusId, studentId: other.studentId }).expect(200);
});

test('removing a waiting entry only removes the roster row and leaves the signup intact', async () => {
  const api = request(app);
  const teacher = token('teacher', 'instructor');
  const syllabusId = 'navigation-demo';
  const row = { studentId: '2023-64273', name: 'Waiting Cadet', email: 'waiting.cadet@dnsc.edu.ph' };
  await api.post('/students/class-list').set('Authorization', teacher).send({ syllabusId, rows: [row] }).expect(200);
  const signup = await api.post('/students/signup').send({ ...row, password: 'sample-only' }).expect(201);
  await api.delete('/students/class-list').set('Authorization', teacher).send({ syllabusId, studentId: row.studentId }).expect(200);
  const result = await api.get('/instructors/teacher/student-management').set('Authorization', teacher).expect(200);
  expect(result.body.rosterEntries.some(entry => entry.studentId === row.studentId)).toBe(false);
  expect(records.get('students/' + signup.body.studentId)).toMatchObject({ studentId: row.studentId, status: 'pending' });
});

test('a verified student can claim a republished class at login and deletion releases the ID', async () => {
  const api = request(app);
  const teacher = token('teacher', 'instructor');
  const syllabusId = 'roster-republish';
  const subject = { ...records.get('syllabi/navigation-demo') };
  records.set('syllabi/' + syllabusId, subject);
  const row = { studentId: '2023-81615', name: 'Demo Cadet', email: 'demo.republish@dnsc.edu.ph' };
  const signup = { ...row, password: 'example-only' };
  const { body } = await api.post('/students/signup').send(signup).expect(201);
  await api.post('/students/class-list').set('Authorization', teacher).send({ syllabusId, rows: [row] })
    .expect(200, { saved: 1, enrolled: 0, skipped: [] });
  subject.published = false;
  await followVerificationLink(api, body, row.email);
  const pending = await studentSession(api, body, row.email).expect(200);
  expect(pending.body.student.enrollmentPending).toBe(true);
  subject.published = true;
  const login = await api.post('/students/login').send({ studentId: row.studentId, password: signup.password }).expect(200);
  const result = await studentSession(api, login.body, row.email).expect(200);
  expect(result.body.student).toMatchObject({ enrolledSyllabusId: syllabusId, enrollmentPending: false });
  await api.delete('/students/' + body.studentId).set('Authorization', teacher).expect(200);
  const saved = await api.get('/students/class-list').query({ syllabusId }).set('Authorization', teacher).expect(200);
  expect(saved.body.rows).toEqual([]);
});
