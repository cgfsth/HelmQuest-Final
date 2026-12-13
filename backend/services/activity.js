const mutationActions = { POST: 'Create or submit', PUT: 'Update', PATCH: 'Update', DELETE: 'Delete' };
const moduleNames = {
  admin: 'Administration', students: 'Enrollment', missions: 'Missions', modules: 'Training modules',
  attempts: 'Training attempts', quizzes: 'Quizzes', 'quiz-assignments': 'Quiz assignments',
  'quiz-submissions': 'Quiz submissions', progress: 'Progress', 'mission-scores': 'Mission results',
  'quiz-scores': 'Quiz results', 'learning-materials': 'Syllabus and lessons'
};

export function notificationInbox(db, user) {
  return db.collection('notificationInboxes').doc(`${user.role}:${user.id}`).collection('items');
}

// The caller can supply the same transaction or batch as the action being recorded.
export function writeActivity(db, writer, { id, actor, action, module, description, targetId = '', status = 'Success', notifications = [] }) {
  const collection = db.collection('activityLogs');
  const ref = id ? collection.doc(id) : collection.doc();
  const timestamp = new Date();
  writer.set(ref, {
    userId: actor.id, userName: actor.name || '', role: actor.role,
    action, module, description, targetId, status, timestamp
  });
  for (const { recipient, title, message } of notifications) {
    if (!recipient?.id || /[\/]/.test(recipient.id)) continue;
    writer.set(notificationInbox(db, recipient).doc(ref.id), { title, message, timestamp, read: false });
  }
  return ref.id;
}

export async function recordActivity(db, event) {
  const batch = db.batch();
  writeActivity(db, batch, event);
  await batch.commit();
}

export async function logActivity(db, event) {
  try {
    await recordActivity(db, event);
  } catch (error) {
    console.error('Activity write failed:', event.module, event.action, error.code || error.name);
  }
}

// Route-specific integrations can record the business action in its own transaction.
// This fallback records other authenticated writes without keeping request bodies.
export function auditMutations(db, verifySession) {
  return (req, res, next) => {
    const resource = req.path.split('/')[1];
    const module = moduleNames[resource];
    const action = mutationActions[req.method];
    if (!module || !action) return next();
    const session = verifySession(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!session) return next();
    res.once('finish', () => {
      if (req.activityRecorded || res.statusCode >= 400 || !req.route) return;
      const actor = req.adminUser || req.materialsUser || req.missionUser || session;
      const path = req.route.path === '/' ? resource : resource + req.route.path;
      void logActivity(db, {
        actor, action, module, description: `${req.method} ${path}`,
        targetId: req.params?.id || req.params?.missionId || req.params?.quizId || ''
      });
    });
    next();
  };
}

export function activityMatches(log, { role, module, search }) {
  if (role && log.role !== role) return false;
  if (module && log.module !== module) return false;
  const term = String(search || '').trim().toLowerCase();
  return !term || [log.userId, log.userName, log.action, log.module, log.description, log.targetId, log.status]
    .some(value => String(value || '').toLowerCase().includes(term));
}
