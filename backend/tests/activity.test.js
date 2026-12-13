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

import { createActivityStore } from './helpers/activityStore.js';

const { db, records, listeners, whenIdle } = createActivityStore({
  'instructor/teacher': { role: 'instructor', name: 'Captain Sam', status: 'active' },
  'instructor/other': { role: 'instructor', name: 'Captain Lee', status: 'active' }
});
const sentMail = [];
jest.unstable_mockModule('../services/accountEmailDelivery.js', () => ({
  accountLink, EmailDeliveryError, renderAccountEmail,
  sendAccountEmail: async (to, mail) => { sentMail.push({ to, ...mail }); }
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
    const signup = await api.post('/students/signup').send({
      studentId: 'DEMO-001', name: 'Demo Cadet', email: 'cadet@dnsc.edu.ph', password: 'demonstration-only', instructorId: 'teacher'
    }).expect(201);
    expect(signup.body.emailSent).toBe(true);
    const verification = sentMail.find(mail => mail.to === 'cadet@dnsc.edu.ph');
    expect(renderAccountEmail(verification).html).toContain('HelmQuest anchor logo');
    await api.post('/students/login').send({ email: 'cadet@dnsc.edu.ph', password: 'demonstration-only' }).expect(403);
    const approval = '/students/' + signup.body.studentId + '/approve';
    await api.put(approval).set('Authorization', teacher).expect(409);
    expect([...records.keys()].filter(key => key.startsWith('notificationInboxes/instructor:'))).toHaveLength(0);
    await api.post('/auth/verify-email').send({ token: emailToken(verification) }).expect(200);
    await api.post('/auth/verify-email').send({ token: emailToken(verification) }).expect(400);
    const feed = await waitFor(value => value.items.length === 1 && value.unread === 1);
    const notice = feed.items[0];
    expect(notice).toMatchObject({ title: 'New enrollment request', read: false });
    const noticeUrl = '/activity/notifications/' + notice.id;
    await api.patch(noticeUrl).set('Authorization', other).send({ read: true }).expect(404);
    await api.patch(noticeUrl).set('Authorization', teacher).send({ read: true }).expect(200);
    await waitFor(value => value.unread === 0 && value.items[0]?.read === true);
    await api.patch(noticeUrl).set('Authorization', teacher).send({ read: false }).expect(200);
    await waitFor(value => value.unread === 1 && value.items[0]?.read === false);

    await api.put(approval).set('Authorization', other).expect(404);
    await api.put(approval).set('Authorization', teacher).expect(200);
    await api.put(approval).set('Authorization', teacher).expect(409);
    expect([...records.entries()].filter(([key]) => key.startsWith('notificationInboxes/student:'))).toHaveLength(1);

    await api.get('/activity/activity-logs').set('x-user-id', 'admin-root').expect(401);
    await api.get('/activity/activity-logs').set('Authorization', teacher).expect(403);
    const logs = await api.get('/activity/activity-logs').query({ role: 'instructor', search: 'approved' })
      .set('Authorization', admin).expect(200);
    expect(logs.body.logs).toHaveLength(1);
    expect(logs.body.logs[0]).toMatchObject({ userId: 'teacher', userName: 'Captain Sam', status: 'Approved', action: 'Approve enrollment' });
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
