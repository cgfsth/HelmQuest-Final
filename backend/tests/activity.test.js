import { expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { once } from 'node:events';
import bcrypt from 'bcrypt';
import { issueSession } from '../services/authSession.js';
import { createActivityRouter } from '../routes/activityRouter.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { accountLink, EmailDeliveryError, renderAccountEmail } from '../services/accountEmailDelivery.js';
import { runActivityOpeningNotices } from '../services/activityOpeningNotices.js';
import { createLearningMaterialsService } from '../services/learningMaterials.js';
import { passwordFingerprint } from '../services/accountSecurity.js';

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
const rejectedRecipients = new Set();
jest.unstable_mockModule('../services/accountEmailDelivery.js', () => ({
  accountLink, EmailDeliveryError, renderAccountEmail,
  sendAccountEmail: async (to, mail) => {
    if (rejectedRecipients.has(to)) throw new EmailDeliveryError('Test mail unavailable.');
    sentMail.push({ to, ...mail });
  }
}));
jest.unstable_mockModule('../config/firebase-admin.js', () => ({ db }));
jest.unstable_mockModule('../services/progression.js', () => ({
  loadRankSettings: async () => ({}), synchronizeStudentProgression: async () => null
}));
const { default: studentRoutes } = await import('../routes/students.js');
const { default: authRoutes } = await import('../routes/auth.js');
const { default: adminRoutes } = await import('../routes/admin.js');
const { requireMissionUser } = await import('../middleware/missionAccess.js');
const app = express();
app.use(express.json());
app.use('/students', studentRoutes);
app.use('/auth', authRoutes);
app.use('/admin', adminRoutes);
app.use('/activity', createActivityRouter({ db, authenticate: requireMissionUser, authorizeAdmin: requireAdmin }));
const token = (id, role) => 'Bearer ' + issueSession(id, role);
const emailToken = mail => new URLSearchParams(new URL(mail.link).hash.slice(1)).get('token');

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
    expect(signup.body.emailSent).toBe(true);
    await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);
    await api.post('/students/enroll').set('Authorization', other)
      .send({ ...enrollment, syllabusId: 'other-navigation' }).expect(409);
    await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId }).set('Authorization', other).expect(404);
    const waiting = await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId })
      .set('Authorization', teacher).expect(200);
    expect(waiting.body.students).toEqual([{ studentId: registration.studentId, email: registration.email,
      status: 'Awaiting email verification' }]);
    const registrationMail = () => sentMail.filter(mail => mail.to === registration.email);
    const [verification] = registrationMail();
    expect(verification.verificationCode).toMatch(/^\d{6}$/);
    expect(verification).not.toHaveProperty('link');
    expect(signup.body).not.toHaveProperty('verificationCode');
    const rendered = renderAccountEmail(verification);
    expect(rendered.html).toContain('HelmQuest anchor logo');
    expect(rendered.html).toContain(verification.verificationCode);
    expect(rendered.text).toContain('Verification code: ' + verification.verificationCode);
    await api.post('/students/login').send({ email: registration.email, password: registration.password }).expect(403);
    await api.post('/students/signup').send(registration).expect(409);
    await api.post('/auth/request-verification').send({ email: registration.email }).expect(404);
    expect(registrationMail()).toHaveLength(1);

    const resend = '/students/signup/resend-verification';
    const [actionPath, action] = [...records.entries()].find(([key, data]) =>
      key.startsWith('accountEmailActions/') && data.email === registration.email);
    const verify = '/students/signup/verify';
    const command = { email: registration.email, code: verification.verificationCode };
    const wrongCode = command.code === '000000' ? '111111' : '000000';
    await api.post(verify).send({ ...command, email: 'unknown@dnsc.edu.ph' }).expect(400);
    for (let attempt = 0; attempt < 5; attempt++) {
      await api.post(verify).send({ ...command, code: wrongCode }).expect(400);
    }
    expect(records.get(actionPath).failedAttempts).toBe(5);
    await api.post(verify).send(command).expect(400);
    await api.post(resend).send({ email: registration.email }).expect(202);
    expect(registrationMail()).toHaveLength(1);
    records.set(actionPath, { ...records.get(actionPath), requestedAt: Date.now() - 61_000 });
    await api.post(resend).send({ email: registration.email }).expect(202);
    expect(registrationMail()).toHaveLength(2);
    const replacement = registrationMail()[1];
    const approval = '/students/' + signup.body.studentId + '/approve';
    await api.put(approval).set('Authorization', teacher).expect(409);
    expect([...records.keys()].filter(key => key.startsWith('notificationInboxes/instructor:'))).toHaveLength(0);
    const latest = records.get(actionPath);
    expect(latest.failedAttempts).toBe(0);
    records.set(actionPath, { ...latest, expiresAt: new Date(0) });
    const newCommand = { ...command, code: replacement.verificationCode };
    await api.post(verify).send(newCommand).expect(400);
    records.set(actionPath, latest);
    if (newCommand.code !== command.code) await api.post(verify).send(command).expect(400);
    const verificationAttempts = await Promise.all([api.post(verify).send(newCommand), api.post(verify).send(newCommand)]);
    expect(verificationAttempts.map(result => result.status).sort()).toEqual([200, 400]);
    const verifiedResend = await api.post(resend).send({ email: registration.email }).expect(202);
    const unknownResend = await api.post(resend).send({ email: 'unknown@dnsc.edu.ph' }).expect(202);
    expect(unknownResend.body).toEqual(verifiedResend.body);
    expect(registrationMail()).toHaveLength(2);
    expect(sentMail.some(mail => mail.to === 'unknown@dnsc.edu.ph')).toBe(false);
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
    const login = await api.post('/students/login').send({ email: registration.email, password: registration.password }).expect(200);
    expect(login.body.sessionToken).toBeTruthy();
    expect(login.body.student).toMatchObject({ status: 'active', instructorid: 'teacher', enrolledSyllabusId: 'navigation-demo' });
    const roster = await api.get('/students/enrollments').query({ syllabusId: enrollment.syllabusId })
      .set('Authorization', teacher).expect(200);
    expect(roster.body.students[0].status).toBe('Enrolled');

    await api.get('/activity/activity-logs').set('x-user-id', 'admin-root').expect(401);
    await api.get('/activity/activity-logs').set('Authorization', teacher).expect(403);
    const logs = await api.get('/activity/activity-logs').query({ role: 'instructor', search: 'Enroll student' })
      .set('Authorization', admin).expect(200);
    expect(logs.body.logs).toHaveLength(1);
    expect(logs.body.logs[0]).toMatchObject({ userId: 'teacher', userName: 'Captain Sam', status: 'Pending', action: 'Enroll student' });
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

test('an instructor can enroll a verified student who registered first, with access scoped to the chosen subject', async () => {
  const api = request(app);
  const teacher = token('teacher', 'instructor');
  const student = { studentId: 'DEMO-002', name: 'Second Cadet', email: 'cadet-two@dnsc.edu.ph', password: 'demonstration-only' };
  const signup = await api.post('/students/signup').send({ ...student, instructorId: 'other' }).expect(201);
  const accountId = signup.body.studentId;
  const { verificationCode } = sentMail.find(mail => mail.to === student.email);
  await api.post('/students/signup/verify').send({ email: student.email, code: verificationCode }).expect(200);
  const credentials = { email: student.email, password: student.password };
  const pending = await api.post('/students/login').send(credentials).expect(200);
  expect(pending.body).not.toHaveProperty('sessionToken');
  expect(pending.body.student).not.toHaveProperty('instructorid');

  const enrollment = { email: student.email, studentId: student.studentId, syllabusId: 'seamanship-demo' };
  await api.post('/students/enroll').send(enrollment).expect(401);
  await api.post('/students/enroll').set('Authorization', teacher).send({ ...enrollment, studentId: 'WRONG' }).expect(409);
  await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);
  await api.post('/students/enroll').set('Authorization', teacher).send(enrollment).expect(200);

  const login = await api.post('/students/login').send(credentials).expect(200);
  expect(login.body.sessionToken).toBeTruthy();
  const user = { ...login.body.student, role: 'student' };
  expect(user).toMatchObject({ status: 'active', instructorid: 'teacher', enrolledSyllabusId: 'seamanship-demo' });
  const materials = createLearningMaterialsService({ db });
  expect((await materials.list(user)).syllabi.map(course => course.id)).toEqual(['seamanship-demo']);
  await expect(materials.detail(user, 'navigation-demo')).rejects.toThrow('Material not found.');
  expect([...records.keys()].filter(key => key.startsWith('notificationInboxes/student:' + accountId + '/'))).toHaveLength(1);
});

test('a student can resend a code when delivery failed during registration', async () => {
  const api = request(app);
  const email = 'retry-code@dnsc.edu.ph';
  rejectedRecipients.add(email);
  try {
    const signup = await api.post('/students/signup')
      .send({ studentId: 'RETRY-001', name: 'Retry Cadet', email, password: 'demonstration-only' }).expect(201);
    expect(signup.body.emailSent).toBe(false);
    expect(sentMail.some(mail => mail.to === email)).toBe(false);
  } finally {
    rejectedRecipients.delete(email);
  }
  await api.post('/students/signup/resend-verification').send({ email }).expect(202);
  const mail = sentMail.find(item => item.to === email);
  await api.post('/students/signup/verify').send({ email, code: mail.verificationCode }).expect(200);
});

test('verification links already sent before the code rollout can still be used once', async () => {
  const api = request(app);
  const id = 'existing-verification';
  const email = id + '@dnsc.edu.ph';
  const secret = Buffer.alloc(32, 29).toString('base64url');
  records.set('students/' + id, { name: 'Existing Cadet', email, status: 'pending', emailVerifiedAt: null });
  records.set('accountEmailActions/' + passwordFingerprint('student:' + id + ':verify'), {
    digest: passwordFingerprint(secret), email, expiresAt: new Date(Date.now() + 60_000)
  });
  const token = ['student', Buffer.from(id).toString('base64url'), secret].join('.');
  await api.post('/auth/verify-email').send({ token }).expect(200);
  await api.post('/auth/verify-email').send({ token }).expect(400);
});

test('instructor invitation can only create a restricted first-login credential', async () => {
  const api = request(app);
  const response = await api.post('/admin/instructors').set('Authorization', token('admin-root', 'admin'))
    .send({ name: 'Captain Avery', email: 'avery@example.test' }).expect(201);
  const { id } = response.body.instructor;
  const mail = sentMail.find(item => item.to === 'avery@example.test');
  expect(response.body).toMatchObject({ emailSent: true, instructor: { firstLoginRequired: true } });
  expect(response.body.instructor).not.toHaveProperty('password');
  expect(mail.temporaryPassword).toHaveLength(24);
  const login = { email: mail.to, password: mail.temporaryPassword };
  const original = records.get('instructor/' + id);
  records.set('instructor/' + id, { ...original, temporaryPasswordExpiresAt: new Date(Date.now() - 1000) });
  await api.post('/auth/instructor-login').send(login).expect(403);
  records.set('instructor/' + id, original);
  const first = await api.post('/auth/instructor-login').send(login).expect(200);
  expect(first.body).not.toHaveProperty('sessionToken');
  await api.get('/activity/notifications/stream').set('Authorization', 'Bearer ' + first.body.firstPasswordToken).expect(401);
  await api.post('/auth/first-password').send({ token: first.body.firstPasswordToken, newPassword: mail.temporaryPassword }).expect(400);
  const change = { token: first.body.firstPasswordToken, newPassword: 'first-personal-pass' };
  const attempts = await Promise.all([api.post('/auth/first-password').send(change), api.post('/auth/first-password').send(change)]);
  expect(attempts.map(attempt => attempt.status).sort()).toEqual([200, 401]);
  await api.post('/auth/instructor-login').send(login).expect(401);
  const signedIn = await api.post('/auth/instructor-login').send({ ...login, password: change.newPassword }).expect(200);
  expect(signedIn.body.sessionToken).toBeTruthy();
  expect(records.get('instructor/' + id)).toMatchObject({ firstLoginRequired: false, emailVerifiedAt: expect.any(Date) });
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
  expect(signedIn.body.sessionToken).toBeTruthy();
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
