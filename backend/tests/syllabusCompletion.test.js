import { beforeEach, expect, test } from '@jest/globals';
import request from 'supertest';
import { materialsFixture, samplePdf } from './helpers/materialsFixture.js';
import { issueSession } from '../services/authSession.js';
import { OFFICIAL_SYLLABUS, OFFICIAL_SYLLABUS_KEY } from '../../shared/officialSyllabus.js';
import { attachModulePdf, viewModulePdf } from './helpers/coursePdf.js';
const owner = { id: 'a', role: 'instructor' }, student = { id: 'sa', role: 'student', instructorid: 'a' };
const headers = (id = 'sa', role = 'student') => ({ Authorization: `Bearer ${issueSession(id, role)}` });
const upload = { originalname: 'syllabus.pdf', mimetype: 'application/pdf', buffer: samplePdf() };
const completed = { objectivesComplete: true, completedSteps: 3, totalSteps: 3, anchored: true, engineStopped: true, inPort: true, speedKnots: 0 };
const scores = { steering: 90, course: 80, docking: 70, time: 100, safety: 90 };
let f, syllabusId, moduleId, activityId, quizOptions;
beforeEach(async () => {
  f = materialsFixture({
    saveMissionResult: async data => {
      f.records.mission_score ||= {}; const previous = f.records.mission_score.saved;
      if (previous?.passed) return { data: previous, skipped: true, xpAwarded: 0 };
      f.records.mission_score.saved = data; return { data, scoreId: 'saved', xpAwarded: data.passed ? 100 : 0, totalXp: 100 };
    },
    saveQuizResult: async (data, options) => { quizOptions = options; f.records.quiz_score ||= {}; const previous = f.records.quiz_score.saved; if (previous) return { data: previous, skipped: true, scoreId: 'saved' }; f.records.quiz_score.saved = data; return { data, scoreId: 'saved' }; }
  });
  ({ id: syllabusId } = await f.service.save(owner, 'syllabi', null, { title: OFFICIAL_SYLLABUS.title, officialSyllabusKey: OFFICIAL_SYLLABUS_KEY }, upload));
  moduleId = `${syllabusId}--lesson-3`;
  await attachModulePdf(f, owner, moduleId);
  await viewModulePdf(f, student, moduleId);
  f.records.missions = { navigation: { title: 'Route practice', instructorId: 'a', pass_score: 70 } };
  f.records.quiz = { q: { title: 'Navigation quiz', moduleId: 'navigation', instructorId: 'a', published: true, questions: [{ id: 'one', type: 'true-false', correctAnswer: 'True' }, { id: 'two', type: 'multiple-choice', options: [{ text: 'Starboard', isCorrect: true }, { text: 'Port', isCorrect: false }] }] } };
  ({ id: activityId } = await f.course.save(owner, syllabusId, moduleId, null, { title: 'Practical navigation', type: 'simulation', targetId: 'navigation', published: true }, null));
});
const complete = (patch = {}) => request(f.app).post(`/learning-materials/activities/${activityId}/complete-simulation`).set(headers()).send({ scores, completion: completed, ...patch });

test('new scoring-version results can resume their saved simulation and assigned quiz', async () => {
  await complete().expect(200);
  const launched = await request(f.app).post(`/learning-materials/activities/${activityId}/launch`).set(headers()).expect(200);
  expect(launched.body.simulationResult.scoringVersion).toBe('simulation-v3');
  const quiz = await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200);
  expect(quiz.body.quiz.id).toBe('q');
});

test('a failed simulation starts a fresh retake, saves an improved score, and resumes only the passed result', async () => {
  const failed = await complete({ scores: { accuracy: 50, safety: 0 }, completion: { ...completed, completedSteps: 1 } }).expect(200);
  expect(failed.body.data.passed).toBe(false);
  const retry = await request(f.app).post(`/learning-materials/activities/${activityId}/launch`).set(headers()).expect(200);
  expect(retry.body.simulationResult).toBeNull();
  expect((await f.course.course(student, syllabusId)).progress[activityId].simulation).toMatchObject({ score: failed.body.data.score, passed: false, canRetry: true });
  const passed = await complete().expect(200);
  expect(passed.body.data.passed).toBe(true);
  f.records.learning_activities[activityId].allowRetakes = false;
  const resume = await request(f.app).post(`/learning-materials/activities/${activityId}/launch`).set(headers()).expect(200);
  expect(resume.body.simulationResult.score).toBe(passed.body.data.score);
  expect((await f.course.course(student, syllabusId)).progress[activityId].simulation).toMatchObject({ score: passed.body.data.score, passed: true, canRetry: false });
});
test('official course creation uses existing collections and the exact syllabus section order', async () => {
  const course = await f.course.course(student, syllabusId);
  expect(course.modules.map(m => m.title)).toEqual(OFFICIAL_SYLLABUS.sections.map(s => s.title)); expect(course.modules).toHaveLength(8);
  expect(course.official.outcomes).toEqual(OFFICIAL_SYLLABUS.outcomes); expect(course.official.grading).toMatchObject({ summativeAssessments: 60, performanceTasksWrittenOutputs: 40 });
  expect(f.records.training_modules.untouched).toEqual({ title: 'Simulation' });
});
test('instructors can edit their notes but cannot overwrite official titles, ordering or schedule', async () => {
  const record = f.records.syllabus_modules[moduleId];
  await expect(f.service.save(owner, 'syllabus_modules', moduleId, { title: 'Invented lesson', moduleNumber: 3, revision: record.revision }, null)).rejects.toMatchObject({ status: 400 });
  await f.service.save(owner, 'syllabus_modules', moduleId, { title: record.title, moduleNumber: record.moduleNumber, revision: record.revision, description: 'Instructor note' }, null);
  expect(f.records.syllabus_modules[moduleId].description).toBe('Instructor note');
  await expect(f.service.reorder(owner, syllabusId, { ids: [], revision: f.records.syllabi[syllabusId].revision })).rejects.toMatchObject({ status: 400 });
});
test('mission quiz endpoint requires saved docking and rejects unsafe docking or invalid step counts', async () => {
  await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(409);
  for (const patch of [{ completedSteps: -1 }, { completedSteps: 4 }, { completedSteps: 1.5 }, { totalSteps: 0 }, { inPort: false }, { anchored: false }, { engineStopped: false }, { speedKnots: 3 }]) await complete({ completion: { ...completed, ...patch } }).expect(409);
  expect(f.records.mission_score).toBeUndefined();
});

test.each([0, 1, 2])('docking after %i of 3 objectives unlocks the quiz and keeps the actual completion score', async completedSteps => {
  const completion = { ...completed, objectivesComplete: false, completedSteps };
  const saved = await complete({ completion }).expect(200);
  expect(saved.body.data.completion).toMatchObject({ ...completion, verified: true });
  expect(saved.body.data.performanceMetrics.objectiveCompletion).toBeCloseTo(completedSteps / 3 * 100);
  expect(saved.body.data.score).toBe(Math.round(completedSteps / 3 * 40 + 80 * .4 + 90 * .2));
  const quiz = await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200);
  expect(quiz.body.quiz.id).toBe('q');
  await request(f.app).post(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers())
    .send({ quizId: 'q', answers: { one: 'True', two: 'Starboard' } }).expect(200);
  expect(f.records.mission_score.saved.performanceMetrics.objectiveCompletion).toBeCloseTo(completedSteps / 3 * 100);
});
test('completion binds the current student and exact mission while preserving simulation and quiz scores separately', async () => {
  const saved = await complete({ studentId: 'sb', score: 100 }).expect(200);
  expect(saved.body.data).toMatchObject({ studentId: 'sa', missionId: 'navigation', lessonId: moduleId, score: 90, scoringVersion: 'simulation-v3', performanceMetrics: { objectiveCompletion: 100, taskAccuracy: 80, safetyCompliance: 90 } });
  const quiz = await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200); expect(quiz.body.quiz.id).toBe('q');
  expect(quiz.body.quiz.questions[0]).not.toHaveProperty('correctAnswer');
  expect(quiz.body.quiz.questions[1].options[0]).not.toHaveProperty('isCorrect');
  const submitted = await request(f.app).post(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).send({ quizId: 'q', answers: { one: 'False', two: 'Starboard' }, studentId: 'sb', score: 100 }).expect(200);
  expect(submitted.body.data).toMatchObject({ studentId: 'sa', missionId: 'navigation', syllabusId, lessonId: moduleId, activityId, score: 50, 'raw-score': 1 });
  expect(quizOptions).toMatchObject({ allowAfterSimulation: true, actor: { id: 'sa', role: 'student' } });
  expect(f.records.mission_score.saved.score).toBe(90);
});
test('published lessons never expose standalone quiz activities', async () => {
  await f.course.save(owner, syllabusId, moduleId, null, { type: 'quiz', title: 'Legacy quiz', targetId: 'q', published: true }, null);
  const course = await f.course.course(student, syllabusId); expect(course.activities.map(a => a.type)).toEqual(['simulation']);
  const legacy = (await f.course.course(owner, syllabusId)).activities.find(a => a.type === 'quiz');
  await request(f.app).post(`/learning-materials/activities/${legacy.id}/launch`).set(headers()).expect(409);
});
test('no assignment and unpublished quizzes skip the quiz without writing a zero score', async () => {
  await complete().expect(200); f.records.quiz.q.published = false;
  let result = await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200);
  expect(result.body.quiz).toBeNull(); expect(f.records.quiz_score).toBeUndefined(); expect(result.body.simulation.score).toBe(90);
  delete f.records.quiz.q;
  result = await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200); expect(result.body.quiz).toBeNull();
});
test('quiz query failure is an error and never discards the persisted simulation', async () => {
  await complete().expect(200); const original = f.db.collection;
  f.db.collection = name => { if (name === 'quiz') throw new Error('Quiz database offline'); return original(name); };
  await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(503); expect(f.records.mission_score.saved.score).toBe(90);
  f.db.collection = original; await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200);
});
test('repeated completion and quiz submission preserve the first saved pass/quiz and avoid new rewards', async () => {
  await complete().expect(200); const again = await complete({ scores: { ...scores, steering: 0 } }).expect(200); expect(again.body.skipped).toBe(true); expect(again.body.xpAwarded).toBe(0);
  const path = `/learning-materials/activities/${activityId}/mission-quiz`;
  await request(f.app).post(path).set(headers()).send({ quizId: 'q', answers: { one: 'True', two: 'Starboard' } }).expect(200);
  const repeat = await request(f.app).post(path).set(headers()).send({ quizId: 'q', answers: { one: 'False', two: 'Port' } }).expect(200); expect(repeat.body.skipped).toBe(true); expect(repeat.body.data.score).toBe(100);
});
test('foreign classes and instructors cannot complete or submit a student practical', async () => {
  const path = `/learning-materials/activities/${activityId}`;
  await request(f.app).post(path + '/complete-simulation').set(headers('sb')).send({ scores, completion: completed }).expect(404);
  await request(f.app).post(path + '/complete-simulation').set(headers('a', 'instructor')).send({ scores, completion: completed }).expect(403);
});

test('assigned vessel exercise data must match the mission; missing or unfinished exercises save zero safety and allow the quiz', async () => {
  f.records.missions.navigation.encounter = { type: 'crossing-red', clearance: 100, warningDistance: 600 };
  const result = { type: 'crossing-red', resolved: true, successful: true, collision: false, minimumClearance: 140, accuracy: 100 };
  for (const patch of [{ resolved: false }, { type: 'anchored' }, { minimumClearance: 50 }, { collision: true }]) {
    await complete({ encounter: { ...result, ...patch } }).expect(409);
  }
  expect(f.records.mission_score).toBeUndefined();
  const incomplete = await complete().expect(200);
  expect(incomplete.body.data.encounter).toMatchObject({ type: 'crossing-red', resolved: false, successful: false });
  expect(incomplete.body.data.performanceMetrics).toMatchObject({ objectiveCompletion: 100, taskAccuracy: 80, safetyCompliance: 0 });
  const quiz = await request(f.app).get(`/learning-materials/activities/${activityId}/mission-quiz`).set(headers()).expect(200);
  expect(quiz.body.quiz.id).toBe('q');
  f.records.mission_score = {};
  const saved = await complete({ scores: { completion: 1, accuracy: 80, safety: 90 }, encounter: result }).expect(200);
  expect(saved.body.data.performanceMetrics.objectiveCompletion).toBe(100);
  expect(saved.body.data.encounter).toMatchObject(result);
  expect(saved.body.data.score).toBe(90);
});

test('a collision remains critical; failed clearance reduces the weighted safety score without blocking reporting', async () => {
  f.records.missions.navigation.encounter = { type: 'anchored', clearance: 100, warningDistance: 600 };
  const result = { type: 'anchored', resolved: true, successful: false, collision: true, minimumClearance: 0, accuracy: 0 };
  let saved = await complete({ scores: { completion: 100, accuracy: 100, safety: 100 }, encounter: result }).expect(200);
  expect(saved.body.data.passed).toBe(false); expect(saved.body.xpAwarded).toBe(0);
  expect(saved.body.data.performanceMetrics.safetyCompliance).toBe(0);
  expect(saved.body.data.criticalSafetyFailure).toBe(true);
  saved = await complete({ scores: { accuracy: 100, safety: 100 }, encounter: { ...result, collision: false, minimumClearance: 70 } }).expect(200);
  expect(saved.body.data.passed).toBe(true); expect(saved.body.data.requiredExerciseFailed).toBe(true);
  expect(saved.body.data.performanceMetrics.safetyCompliance).toBe(0);
});

test('finishing without accuracy evidence records zero task accuracy instead of blocking or assuming perfect marks', async () => {
  const saved = await complete({ scores: { accuracy: null, completion: 100, safety: 100 } }).expect(200);
  expect(saved.body.data.performanceMetrics.taskAccuracy).toBe(0);
  expect(saved.body.data.score).toBe(60);
  expect(saved.body.data.passed).toBe(false);
});

test('a wrong give-way response reduces Safety Compliance without changing completion or task accuracy', async () => {
  f.records.missions.navigation.encounter = { type: 'crossing-red', clearance: 100, warningDistance: 600 };
  const encounter = { type: 'crossing-red', resolved: true, successful: true, collision: false, minimumClearance: 180, accuracy: 50 };
  const saved = await complete({ scores: { accuracy: 100, safety: 100 }, encounter }).expect(200);
  expect(saved.body.data.requiredExerciseFailed).toBe(true);
  expect(saved.body.data.score).toBe(90);
  expect(saved.body.data.performanceMetrics).toMatchObject({ objectiveCompletion: 100, taskAccuracy: 100, safetyCompliance: 50 });
});
