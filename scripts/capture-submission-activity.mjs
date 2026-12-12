import { resolve } from 'node:path';
import { createServer } from 'vite';
import express from '../backend/node_modules/express/index.js';
import { createActivityRouter } from '../backend/routes/activityRouter.js';
import { issueSession, verifySession } from '../backend/services/authSession.js';
import { requireAdmin } from '../backend/middleware/requireAdmin.js';
import { recordActivity } from '../backend/services/activity.js';
import { createActivityStore } from '../backend/tests/helpers/activityStore.js';
import { headlessBrowser } from './lib/headless-browser.mjs';

const output = resolve(process.argv[2] || '../HelmQuest-Final-Submission/screenshots');
const { db } = createActivityStore();
const app = express();
app.use(express.json());
app.post('/auth/demo-login', (req, res) => {
  const role = req.body.email.startsWith('admin') ? 'admin' : 'instructor';
  const user = role === 'admin' ? { id: 'demo-admin', name: 'System Administrator', role }
    : { id: 'demo-instructor', name: 'Capt. Elena Cruz', role };
  res.json({ user, sessionToken: issueSession(user.id, role) });
});
app.get('/instructors/demo-instructor/overview', (_req, res) => res.json({
  totalStudents: 0, studentsPassed: 0, studentsNeedingRetry: 0, completionRate: 0,
  completed: 0, totalPossibleCompletions: 0, missionProgress: [], attention: [], recentResults: []
}));
app.use('/activity', createActivityRouter({
  db, authorizeAdmin: requireAdmin,
  authenticate(req, res, next) {
    req.missionUser = verifySession(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!req.missionUser) return res.sendStatus(401);
    next();
  }
}));
app.use((_req, res) => res.json({ students: [], missions: [], instructors: [], quizzes: [] }));

const vite = await createServer({
  server: { host: '127.0.0.1', port: 5313, strictPort: true, hmr: false },
  plugins: [{ name: 'submission-capture-store', configureServer(server) {
    server.middlewares.use('/api/v1', app);
  } }]
});
let browser;
try {
  await vite.listen();
  browser = await headlessBrowser({ directory: output, port: 9283, webgl: true });
  await browser.viewport(1365, 900);
  await browser.send('Network.enable');
  await browser.send('Network.setBlockedURLs', { urls: ['*firestore.googleapis.com*', '*identitytoolkit.googleapis.com*'] });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const originalFetch = fetch.bind(window);
    window.fetch = (input, init) => {
      const url = String(input?.url || input);
      return originalFetch(url.startsWith('http://localhost:3001/api/v1') ? new URL(url).pathname + new URL(url).search : input, init);
    };
  ` });
  await browser.navigate('http://127.0.0.1:5313');
  await browser.waitFor("!!document.querySelector('#app')?.__vue_app__?._instance?.setupState", 120_000);
  const role = name => browser.evaluate(`(async () => {
    const state = document.querySelector('#app').__vue_app__._instance.setupState;
    state.isAuthenticated = false;
    await new Promise(resolve => setTimeout(resolve, 0));
    const { user } = await window.firebaseApi.loginDemo('${name}@example.test', 'sample');
    state.currentUser = user;
    state.userRole = user.role;
    state.activeScreen = 'dashboard';
    state.instructorTab = 'overview';
    state.isAuthenticated = true;
  })()`);
  await role('instructor');
  await browser.waitFor("!!document.querySelector('.dashboard-stat-number')");
  await browser.waitFor("document.querySelector('.notification-trigger')?.innerText.includes('Notifications')");
  await browser.clickExpression("document.querySelector('.notification-trigger')");
  await browser.waitFor("document.querySelector('#notification-panel')?.innerText.includes('caught up')");
  await recordActivity(db, {
    actor: { role: 'student', id: 'example-cadet', name: 'Sample Cadet' },
    action: 'Register', module: 'Enrollment', description: 'Requested enrollment with an instructor.',
    status: 'Pending', targetId: 'example-cadet',
    notifications: [{ recipient: { role: 'instructor', id: 'demo-instructor' },
      title: 'New enrollment request', message: 'Sample Cadet is waiting for your review in Students.' }]
  });
  await browser.waitFor("document.querySelector('#notification-panel')?.innerText.includes('New enrollment request') && document.querySelector('.badge')?.innerText === '1'");
  await browser.screenshot('01-live-notification');
  await browser.click('Mark as read');
  await browser.waitFor("document.querySelector('#notification-panel')?.innerText.includes('Mark as unread') && !document.querySelector('.badge')");
  await browser.screenshot('02-notification-read');
  await role('admin');
  await browser.clickExpression("[...document.querySelectorAll('.admin-sidebar-tab')].find(button => button.innerText.includes('Activity Logs'))");
  await browser.waitFor("document.querySelector('.activity-log table')?.innerText.includes('Sample Cadet')");
  await browser.fill('.activity-log input', 'Sample Cadet');
  await browser.click('Apply filters');
  await browser.waitFor("document.querySelector('.activity-log table')?.innerText.includes('Requested enrollment')");
  await browser.screenshot('03-activity-log');
  console.log('Captured live delivery, read-state update and activity search in the actual HelmQuest interface.');
} catch (error) {
  await browser?.screenshot('capture-error');
  throw error;
} finally {
  browser?.close();
  await vite.close();
}
