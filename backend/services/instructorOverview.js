import { canonicalMissionId as missionId, hasMissionCompletion } from './missionRewards.js';
import { canViewMission } from '../../shared/missionAccess.js';
import { deriveProgression, studentTotalXp } from '../../shared/progression.js';
import { compareStudentRank, loadClassMembers } from './studentClassList.js';

const time = value => value?.toMillis?.() || new Date(value?.toDate?.() ?? value).getTime() || 0;
const resultTime = row => time(row.completedAt ?? row.submittedAt ?? row.updatedAt ?? row.createdAt);
const percentage = (passed, total) => total ? Math.round(passed / total * 100) : 0;
const score = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
function average(entries) {
  const scores = entries.map(row => row.score).filter(value => value !== null);
  return scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) * 10 / scores.length) / 10 : null;
}

function uniqueResults(results, key, preservePass = false) {
  const records = new Map();
  for (const result of results) {
    const identity = key(result);
    if (!identity) continue;
    const previous = records.get(identity);
    if (previous && preservePass && hasMissionCompletion(previous) !== hasMissionCompletion(result)) {
      if (hasMissionCompletion(result)) records.set(identity, result);
    } else if (!previous || resultTime(result) > resultTime(previous)) records.set(identity, result);
  }
  return [...records.values()];
}

const activeMember = (student, instructorId, syllabusId) =>
  (student.instructorid ?? student.instructorId) === instructorId && student.emailVerifiedAt !== null &&
  (!student.status || student.status === 'active') &&
  (!syllabusId || !student.enrolledSyllabusId || student.enrolledSyllabusId === syllabusId);

export function buildInstructorOverview({ instructorId, students = [], missions = [], missionScores = [], quizScores = [],
  subjects = [], activities = [], syllabusId = '', rankSettings = {} }) {
  const classStudents = students.filter(student => activeMember(student, instructorId, syllabusId));
  const studentsById = new Map(classStudents.map(student => [student.id, student]));
  const subjectNames = new Map(subjects.map(subject => [subject.id, subject.title]));
  const linkedSubjects = new Map();
  const quizSubjects = new Map();
  function link(map, id, subject) {
    if (!id || !subject) return;
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(subject);
  }
  for (const activity of activities) {
    if (!subjectNames.has(activity.syllabusId) || activity.status !== 'active' || activity.published === false) continue;
    if (activity.type === 'simulation') link(linkedSubjects, missionId(activity.targetId), activity.syllabusId);
    link(quizSubjects, activity.type === 'quiz' ? activity.targetId : activity.quizId, activity.syllabusId);
  }
  const missionsById = new Map();
  for (const mission of missions) {
    if (!canViewMission(mission, { id: instructorId, role: 'instructor' }) || mission.status === 'deleted') continue;
    const id = missionId(mission.id);
    link(linkedSubjects, id, mission.syllabusId);
    if (syllabusId && !linkedSubjects.get(id)?.has(syllabusId)) continue;
    missionsById.set(id, mission);
  }

  // A legacy membership covers all of this instructor's subjects. Count only eligible pairs.
  function eligible(student, id) {
    const links = linkedSubjects.get(id);
    return !student.enrolledSyllabusId || !links || links.has(student.enrolledSyllabusId);
  }
  function inScope(row) {
    const student = studentsById.get(row.studentId);
    const owner = row.instructorId || row.instructorid;
    if (!student || (owner && owner !== instructorId)) return false;
    if (row.syllabusId && !subjectNames.has(row.syllabusId)) return false;
    if (row.syllabusId && (syllabusId || student.enrolledSyllabusId)) {
      return row.syllabusId === (syllabusId || student.enrolledSyllabusId);
    }
    return true;
  }
  const results = uniqueResults(missionScores.filter(row => inScope(row) &&
    missionsById.has(missionId(row.missionId)) && eligible(studentsById.get(row.studentId), missionId(row.missionId))),
    row => JSON.stringify([row.studentId, missionId(row.missionId)]), true);
  const quizzes = uniqueResults(quizScores.filter(row => {
    if (!row.quizId || !inScope(row)) return false;
    if (row.missionId && (!missionsById.has(missionId(row.missionId)) ||
      !eligible(studentsById.get(row.studentId), missionId(row.missionId)))) return false;
    if (row.syllabusId || !syllabusId) return true;
    return quizSubjects.get(row.quizId)?.has(syllabusId) || missionsById.has(missionId(row.missionId || row.moduleId));
  }), row => JSON.stringify([row.studentId, row.quizId]));

  const studentsPassed = new Set();
  const retryCounts = new Map();
  const stats = new Map();
  for (const row of results) {
    const id = missionId(row.missionId);
    if (!stats.has(id)) stats.set(id, { passed: 0, failed: 0 });
    if (hasMissionCompletion(row)) {
      studentsPassed.add(row.studentId);
      stats.get(id).passed++;
    } else {
      retryCounts.set(row.studentId, (retryCounts.get(row.studentId) || 0) + 1);
      stats.get(id).failed++;
    }
  }
  const missionProgress = [...missionsById].map(([id, mission]) => {
    const total = classStudents.filter(student => eligible(student, id)).length;
    const { passed = 0, failed = 0 } = stats.get(id) || {};
    return { id: mission.id, name: mission.mission_title || mission.title || 'Untitled Mission',
      passed, failed, notStarted: total - passed - failed, total, percentage: percentage(passed, total) };
  });
  const completed = missionProgress.reduce((sum, item) => sum + item.passed, 0);
  const totalPossibleCompletions = missionProgress.reduce((sum, item) => sum + item.total, 0);
  const progress = { passed: 0, retry: 0, notStarted: 0 };
  const attention = [];
  for (const student of classStudents) {
    const failedMissions = retryCounts.get(student.id) || 0;
    const group = failedMissions ? 'retry' : studentsPassed.has(student.id) ? 'passed' : 'notStarted';
    progress[group]++;
    if (group !== 'passed' && [...missionsById.keys()].some(id => eligible(student, id))) {
      attention.push({ id: student.id, name: student.name || 'Student', failedMissions,
        status: failedMissions ? 'retry' : 'not_started' });
    }
  }
  attention.sort((a, b) => b.failedMissions - a.failedMissions || a.name.localeCompare(b.name));
  const topStudents = classStudents.map(student => {
    const xp = studentTotalXp(student);
    return { id: student.id, name: student.name || 'Student', xp, rank: deriveProgression(xp, rankSettings).rank.name,
      completed: Number(student.completed ?? student.missionsCompleted) || 0 };
  }).sort(compareStudentRank).slice(0, 3).map(({ completed, ...student }) => student);

  function activity(row, type, title, value, passed) {
    const timestamp = resultTime(row);
    return { id: row.id, studentName: studentsById.get(row.studentId).name || 'Student', type, title,
      score: score(value), passed, completedAt: timestamp ? new Date(timestamp).toISOString() : null };
  }
  const missionEvents = results.map(row => {
    const mission = missionsById.get(missionId(row.missionId));
    return activity(row, 'Mission', mission.mission_title || mission.title || 'Mission', row.score, hasMissionCompletion(row));
  });
  const quizEvents = quizzes.map(row => activity(row, 'Quiz', row.quizTitle || 'Quiz',
    row['Quiz-score-percentage'] ?? row.score, typeof row.passed === 'boolean' ? row.passed : null));
  const enrollments = classStudents.filter(student => time(student.approvedAt) &&
    (!syllabusId || student.enrolledSyllabusId === syllabusId)).map(student => ({
    id: student.id, studentName: student.name || 'Student', type: 'Enrollment',
    title: subjectNames.get(student.enrolledSyllabusId) || 'Class enrollment',
    completedAt: new Date(time(student.approvedAt)).toISOString()
  }));
  const recentResults = [...missionEvents, ...quizEvents, ...enrollments]
    .sort((a, b) => time(b.completedAt) - time(a.completedAt)).slice(0, 8);
  return {
    subjects: subjects.map(({ id, title }) => ({ id, title })), syllabusId, topStudents, progress,
    averageMissionScore: average(missionEvents), averageQuizScore: average(quizEvents),
    totalStudents: classStudents.length, studentsPassed: studentsPassed.size,
    studentsNeedingRetry: retryCounts.size, completed, totalPossibleCompletions,
    completionRate: percentage(completed, totalPossibleCompletions),
    missionProgress, attention: attention.slice(0, 5), attentionTotal: attention.length, recentResults
  };
}

const rows = snapshot => snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
async function loadBatches(db, collection, field, ids) {
  const batches = [];
  for (let index = 0; index < ids.length; index += 10) {
    batches.push(db.collection(collection).where(field, 'in', ids.slice(index, index + 10)).get());
  }
  return (await Promise.all(batches)).flatMap(rows);
}

export async function loadInstructorOverview(db, instructorId, syllabusId = '') {
  const instructor = await db.collection('instructor').doc(instructorId).get();
  if (!instructor.exists) return null;
  const [students, missions, courses, settings] = await Promise.all([
    loadClassMembers(db, instructorId), db.collection('missions').get(),
    db.collection('syllabi').where('instructorId', '==', instructorId).get(),
    db.collection('course_settings').doc('global').get()
  ]);
  const subjects = rows(courses).filter(row => row.status === 'active' && row.published !== false && row.title)
    .sort((a, b) => a.title.localeCompare(b.title));
  if (syllabusId && !subjects.some(course => course.id === syllabusId)) return { subjects: [] };
  const ids = students.filter(student => activeMember(student, instructorId, syllabusId)).map(student => student.id);
  const [missionScores, quizScores, activities] = await Promise.all([
    loadBatches(db, 'mission_score', 'studentId', ids),
    loadBatches(db, 'quiz_score', 'studentId', ids),
    loadBatches(db, 'learning_activities', 'syllabusId', subjects.map(subject => subject.id))
  ]);
  return buildInstructorOverview({ instructorId, students, missions: rows(missions), missionScores, quizScores,
    subjects, activities, syllabusId, rankSettings: settings.data() || {} });
}
