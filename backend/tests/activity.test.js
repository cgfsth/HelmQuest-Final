import { expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { once } from 'node:events';
import { issueSession } from '../services/authSession.js';
import { createActivityRouter } from '../routes/activityRouter.js';
import { requireAdmin } from '../middleware/requireAdmin.js';

import { createActivityStore } from './helpers/activityStore.js';

const { db, records, listeners, whenIdle } = createActivityStore({
  'instructor/teacher': { role: 'instructor', name: 'Captain Sam', status: 'active' },
  'instructor/other': { role: 'instructor', name: 'Captain Lee', status: 'active' }
});
jest.unstable_mockModule('../config/firebase-admin.js', () => ({ db }));
jest.unstable_mockModule('../services/progression.js', () => ({
  loadRankSettings: async () => ({}), synchronizeStudentProgression: async () => null
}));
const { default: studentRoutes } = await import('../routes/students.js');
const { requireMissionUser } = await import('../middleware/missionAccess.js');
const app = express();
app.use(express.json());
app.use('/students', studentRoutes);
app.use('/activity', createActivityRouter({ db, authenticate: requireMissionUser, authorizeAdmin: requireAdmin }));
const token = (id, role) => 'Bearer ' + issueSession(id, role);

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
    const feed = await waitFor(value => value.items.length === 1 && value.unread === 1);
    const notice = feed.items[0];
    expect(notice).toMatchObject({ title: 'New enrollment request', read: false });
    const noticeUrl = '/activity/notifications/' + notice.id;
    await api.patch(noticeUrl).set('Authorization', other).send({ read: true }).expect(404);
    await api.patch(noticeUrl).set('Authorization', teacher).send({ read: true }).expect(200);
    await waitFor(value => value.unread === 0 && value.items[0]?.read === true);
    await api.patch(noticeUrl).set('Authorization', teacher).send({ read: false }).expect(200);
    await waitFor(value => value.unread === 1 && value.items[0]?.read === false);

    const approval = '/students/' + signup.body.studentId + '/approve';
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
