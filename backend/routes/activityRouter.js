import express from 'express';
import { activityMatches, logActivity, notificationInbox } from '../services/activity.js';
import { verifySession } from '../services/authSession.js';

const feedLimit = 50;
const pageSize = 100;
const dateValue = value => value?.toDate?.() ?? value;
const record = doc => ({ ...doc.data(), id: doc.id, timestamp: dateValue(doc.data().timestamp) });

export function createActivityRouter({ db, authenticate, authenticateAccount = authenticate, authorizeAdmin }) {
  const router = express.Router();
  const requireInbox = (req, res, next) => ['student', 'instructor'].includes(req.missionUser.role)
    ? next() : res.status(403).json({ message: 'Notifications are available to students and instructors.' });

  router.get('/notifications/stream', authenticate, requireInbox, (req, res) => {
    const session = verifySession(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!session) return res.sendStatus(401);
    const inbox = notificationInbox(db, req.missionUser);
    res.set({
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-cache, no-store, no-transform',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    let latest = null;
    let unread = null;
    const publish = () => {
      if (latest && unread !== null && !res.writableEnded) res.write(JSON.stringify({ items: latest, unread }) + '\n');
    };
    const close = () => res.end();
    const stopLatest = inbox.orderBy('timestamp', 'desc').limit(feedLimit).onSnapshot(snapshot => {
      latest = snapshot.docs.map(record);
      publish();
    }, close);
    const stopUnread = inbox.where('read', '==', false).onSnapshot(snapshot => {
      unread = snapshot.size;
      publish();
    }, close);
    const heartbeat = setInterval(() => res.write('\n'), 20_000);
    const expire = setTimeout(close, Math.min(5 * 60_000, Math.max(0, session.expiresAt - Date.now())));
    const cleanup = () => {
      stopLatest();
      stopUnread();
      clearInterval(heartbeat);
      clearTimeout(expire);
      res.off('close', cleanup);
      req.socket.off('close', cleanup);
    };
    res.once('close', cleanup);
    req.socket.once('close', cleanup);
  });

  router.patch('/notifications/:id', authenticate, requireInbox, async (req, res) => {
    if (typeof req.body?.read !== 'boolean' || !/^[A-Za-z0-9]{20}$/.test(req.params.id)) {
      return res.status(400).json({ message: 'Choose a valid notification and read status.' });
    }
    try {
      await notificationInbox(db, req.missionUser).doc(req.params.id).update({ read: req.body.read });
      res.json({ ok: true });
    } catch (error) {
      if (error.code === 5) return res.status(404).json({ message: 'Notification not found.' });
      res.status(503).json({ message: 'Could not update the notification.' });
    }
  });

  router.get('/activity-logs', authorizeAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { role, module, search, cursor } = req.query;
      if (cursor && (typeof cursor !== 'string' || !/^[A-Za-z0-9]{20}$/.test(cursor))) {
        return res.status(400).json({ message: 'Invalid audit page.' });
      }
      const collection = db.collection('activityLogs');
      let query = collection.orderBy('timestamp', 'desc');
      if (cursor) {
        const previous = await collection.doc(cursor).get();
        if (!previous.exists) return res.status(400).json({ message: 'Audit page no longer exists.' });
        query = query.startAfter(previous);
      }
      const { docs } = await query.limit(pageSize + 1).get();
      const page = docs.slice(0, pageSize);
      res.json({
        logs: page.map(record).filter(log => activityMatches(log, { role, module, search })),
        cursor: docs.length > pageSize ? page.at(-1).id : null
      });
    } catch {
      res.status(503).json({ message: 'Could not load activity logs.' });
    }
  });

  router.post('/session-ended', authenticateAccount, async (req, res) => {
    await logActivity(db, { actor: req.missionUser, module: 'Accounts', action: 'Sign out', description: 'Signed out of HelmQuest.' });
    res.json({ ok: true });
  });
  return router;
}
