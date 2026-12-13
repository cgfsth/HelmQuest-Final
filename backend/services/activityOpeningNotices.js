import { notificationInbox, writeActivity } from './activity.js';
import { allowedAccountLogin, passwordFingerprint } from './accountSecurity.js';

const minute = 60_000;
const lookback = 24 * 60 * minute;
const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

function visibleActivity(activity, course, lesson, now) {
  if (!activity || activity.status !== 'active' || activity.published === false ||
      !course || course.status !== 'active' || course.published === false || !validId(course.instructorId)) return false;
  if (activity.moduleId && (!lesson || lesson.status !== 'active' || lesson.published === false || lesson.syllabusId !== activity.syllabusId)) return false;
  const open = Date.parse(activity.availableFrom);
  return open <= now && open >= now - lookback && (!activity.availableUntil || Date.parse(activity.availableUntil) >= now);
}

async function notifyOpening(db, item, now) {
  const activity = item.data();
  if (!validId(activity.syllabusId) || (activity.moduleId && !validId(activity.moduleId))) return;
  const eventId = passwordFingerprint(`${item.id}:${activity.availableFrom}`).slice(0, 20);
  const receipt = db.collection('activityOpeningRuns').doc(eventId);
  if ((await receipt.get()).exists) return;
  const courseRef = db.collection('syllabi').doc(activity.syllabusId);
  const lessonRef = activity.moduleId ? db.collection('syllabus_modules').doc(activity.moduleId) : null;
  const [courseSnapshot, lessonSnapshot] = await Promise.all([courseRef.get(), lessonRef?.get()]);
  const course = courseSnapshot.data();
  if (!visibleActivity(activity, course, lessonSnapshot?.data(), now)) return;

  const instructorId = course.instructorId;
  const instructorRef = db.collection('instructor').doc(instructorId);
  const students = db.collection('students');
  const studentLists = await Promise.all(['instructorid', 'instructorId'].map(field => students.where(field, '==', instructorId).get()));
  const studentIds = new Set(studentLists.flatMap(snapshot => snapshot.docs
    .filter(doc => doc.data().status === 'active' && allowedAccountLogin(doc.data()) &&
      (doc.data().instructorid || doc.data().instructorId) === instructorId).map(doc => doc.id)));
  const recipients = [{ role: 'instructor', id: instructorId, profile: instructorRef },
    ...[...studentIds].map(id => ({ role: 'student', id, profile: students.doc(id) }))];
  const event = db.collection('activityLogs').doc(eventId);

  for (let start = 0; start < recipients.length; start += 150) {
    const chunk = recipients.slice(start, start + 150);
    await db.runTransaction(async transaction => {
      const [currentActivity, currentCourse, currentLesson, existingEvent, instructor] = await Promise.all([
        transaction.get(item.ref), transaction.get(courseRef), lessonRef ? transaction.get(lessonRef) : null,
        transaction.get(event), transaction.get(instructorRef)
      ]);
      const current = currentActivity.data();
      if (!visibleActivity(current, currentCourse.data(), currentLesson?.data(), now) ||
          current.availableFrom !== activity.availableFrom || currentCourse.data().instructorId !== instructorId) return;
      const deliveries = await Promise.all(chunk.map(async recipient => {
        const notice = notificationInbox(db, recipient).doc(eventId);
        const [profile, existingNotice] = await Promise.all([transaction.get(recipient.profile), transaction.get(notice)]);
        const data = profile.data();
        return data?.status === 'active' && allowedAccountLogin(data) && !existingNotice.exists &&
          (recipient.role === 'instructor' || (data.instructorid || data.instructorId) === instructorId) ? notice : null;
      }));
      const message = `${current.title || 'A learning activity'} is open in ${currentCourse.data().title || 'Syllabus & Lessons'}.`;
      if (!existingEvent.exists) writeActivity(db, transaction, {
        id: eventId, actor: { id: instructorId, name: instructor.data()?.name, role: 'instructor' },
        action: 'Open scheduled activity', module: 'Syllabus and lessons',
        description: message, targetId: item.id, status: 'Open'
      });
      for (const notice of deliveries) if (notice) transaction.set(notice, {
        title: 'Scheduled activity is open', message, timestamp: new Date(now), read: false
      });
    });
  }
  if ((await event.get()).exists) await receipt.set({ activityId: item.id, processedAt: new Date(now) });
}

export async function runActivityOpeningNotices(db, now = Date.now()) {
  const due = await db.collection('learning_activities')
    .where('availableFrom', '>=', new Date(now - lookback).toISOString())
    .where('availableFrom', '<=', new Date(now).toISOString()).get();
  for (const item of due.docs) {
    try {
      await notifyOpening(db, item, now);
    } catch (error) {
      console.error('Scheduled activity notice failed:', item.id, error.code || error.name);
    }
  }
}

export function startActivityOpeningNotices(db) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await runActivityOpeningNotices(db);
    } catch (error) {
      console.error('Could not check scheduled activities:', error.code || error.name);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, minute);
  timer.unref();
}
