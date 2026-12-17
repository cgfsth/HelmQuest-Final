// Students Routes
import express from 'express';
import bcrypt from 'bcrypt';
import * as firebase from '../config/firebase-admin.js';
import { deriveProgression, studentProgressionFields, studentTotalXp } from '../../shared/progression.js';
import { loadRankSettings, synchronizeStudentProgression } from '../services/progression.js';
import { loadStudentTrainingRecord } from '../services/studentTrainingRecords.js';
import { issueSession, verifyStudentVerificationToken } from '../services/authSession.js';
import { requireAccountUser, requireMissionUser, requireStudentTrainingAccess } from '../middleware/missionAccess.js';

import { logActivity, writeActivity } from '../services/activity.js';
import { createNewAccount, limitAccountAttempts, normalizeAccountEmail, validAccountEmail, validAccountPassword } from '../services/accountSecurity.js';
import { compareStudentRank, hasConfirmedRegistration, hasVerifiedEmail, isEnrollmentCourse, loadClassMembers, needsSubjectEnrollment, normalizeStudentId,
  searchStudentDirectory, validStudentId } from '../services/studentClassList.js';
import { checkRegistration, entryRef, importClassList, readClassList, releaseStudentEntry, removeClassEntry, RosterError, studentAccounts } from '../services/classRoster.js';
import { matchesClassEntry } from '../../shared/classList.js';
import { checkPendingClass, confirmStudentEmail, hasStudentConfirmation, readStudentForVerification,
  sendStudentConfirmation, startStudentVerification } from '../services/studentFirebaseAuth.js';

const { db } = firebase;
const router = express.Router();
const signupLimit = limitAccountAttempts({ limit: 40, windowMs: 15 * 60_000 });
const verificationLimit = limitAccountAttempts({ limit: 60, windowMs: 15 * 60_000 });
const loginLimit = limitAccountAttempts({ limit: 150, windowMs: 15 * 60_000 });
const duplicateEmail = 'This email is already registered. Sign in to continue verifying your email or check your enrollment.';
const publicStudent = ({ password, firebaseUid, ...student }) => student;
const enrollmentActor = (id, name) => ({ id, name, role: 'student' });
const awaitingAssignment = student => student.emailVerifiedAt !== undefined && student.status === 'pending' &&
  !student.instructorid && !student.instructorId;

// POST /api/v1/students/signup - Student signup with pending status
router.post('/signup', signupLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { name, password } = req.body || {};
    const studentId = normalizeStudentId(req.body?.studentId);
    const email = normalizeAccountEmail(req.body?.email);

    if (!validStudentId(studentId) || studentId.includes('@') || typeof name !== 'string' || !name.trim() || name.length > 150 || !email || !password) {
      return res.status(400).json({ 
        error: 'Bad Request', 
        message: 'Enter your student ID, full name, email and password.'
      });
    }

    if (!validAccountEmail(email) || !email.endsWith('@dnsc.edu.ph')) {
      return res.status(400).json({ 
        error: 'Bad Request', 
        message: 'Use your DNSC email address (@dnsc.edu.ph).'
      });
    }

    if (!validAccountPassword(password)) {
      return res.status(400).json({ message: 'Choose a password of at least 8 characters and at most 72 UTF-8 bytes.' });
    }

    // Check if email already exists
    const existingStudent = await db.collection('students')
      .where('email', '==', email)
      .get();
    
    if (!existingStudent.empty) {
      return res.status(409).json({ 
        error: 'Conflict', 
        message: duplicateEmail
      });
    }

    // Hash password with bcrypt (10 salt rounds)
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create student document with pending status
    const studentData = {
      studentId,
      name,
      email,
      password: hashedPassword,
      status: 'pending',
      emailVerifiedAt: null,
      xp: 0,
      completed: 0,
      averageScore: 0,
      bestScore: 0,
      certificates: 0,
      boatUsed: 'Commercial Trawler',
      approvedBy: null,
      approvedAt: null,
      createdAt: new Date()
    };

    Object.assign(studentData, studentProgressionFields(studentData, await loadRankSettings()));
    const docRef = await createNewAccount(db, 'student', email, async (transaction, ref) => {
      await checkRegistration(db, transaction, studentData);
      transaction.set(ref, studentData);
      writeActivity(db, transaction, {
        actor: enrollmentActor(ref.id, name), action: 'Register', module: 'Enrollment',
        description: 'Created a student account awaiting email verification.', targetId: ref.id, status: 'Pending'
      });
    });
    if (!docRef) return res.status(409).json({ message: duplicateEmail });

    try {
      const verification = await startStudentVerification(firebase.auth, docRef.id, studentData);
      res.status(201).json({ studentId: docRef.id, ...verification });
    } catch (error) {
      console.error('Firebase verification could not start after registration:', error.code || error.name);
      res.status(201).json({ studentId: docRef.id, message: 'Your account was created. Sign in to verify your email.' });
    }
  } catch (error) {
    if (error instanceof RosterError) return res.status(error.status).json({ message: error.message });
    console.error('Signup error:', error);
    res.status(500).json({ 
      error: 'Server Error', 
      message: error.message 
    });
  }
});

function requireClassInstructor(req, res, next) {
  if (req.missionUser.role !== 'instructor') return res.status(403).json({ message: 'Only instructors can manage a class list.' });
  next();
}
const validSyllabusId = id => typeof id === 'string' && !!id && !id.includes('/') && id.length <= 1500;

router.route('/class-list')
  .all(requireMissionUser, requireClassInstructor)
  .get(classListRequest(async (req, id, subject) => ({ rows: await readClassList(db, id, subject) })))
  .post(classListRequest((req, id, subject) => importClassList(db, id, subject, req.body.rows)))
  .delete(classListRequest(async (req, id, subject) => {
    const studentId = normalizeStudentId(req.body.studentId);
    if (!validStudentId(studentId)) throw new RosterError(400, 'Select a student.');
    await removeClassEntry(db, id, subject, studentId);
    return { removed: true };
  }));

function classListRequest(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const syllabusId = req.method === 'GET' ? req.query.syllabusId : req.body?.syllabusId;
    if (!validSyllabusId(syllabusId)) return res.status(400).json({ message: 'Select a subject.' });
    try {
      res.json(await handler(req, req.missionUser.id, syllabusId));
    } catch (error) {
      if (error instanceof RosterError) return res.status(error.status).json({ message: error.message });
      console.error('Class list request failed:', error.code || error.name);
      res.status(503).json({ message: 'Unable to access the class list. Try again.' });
    }
  };
}

router.get('/enrollments', requireMissionUser, requireClassInstructor, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { syllabusId } = req.query;
  const { id } = req.missionUser;
  if (!validSyllabusId(syllabusId)) return res.status(400).json({ message: 'Select a subject.' });
  try {
    const course = (await db.collection('syllabi').doc(syllabusId).get()).data();
    if (!isEnrollmentCourse(course, id)) return res.status(404).json({ message: 'Choose one of your published subjects.' });
    const roster = (await loadClassMembers(db, id)).filter(student =>
      student.enrolledSyllabusId ? student.enrolledSyllabusId === syllabusId :
        student.emailVerifiedAt !== null && !['pending', 'rejected'].includes(student.status));
    const students = roster.map(student => {
      const { studentId, email, status = 'active', emailVerifiedAt } = student;
      return { studentId: String(studentId || student.studentid || ''), email: email || '', status: status === 'active' ? 'Enrolled'
        : status === 'pending' ? (emailVerifiedAt === null ? 'Awaiting email verification' : 'Pending') : 'Inactive' };
    });
    res.json({ students: students.sort((a, b) => a.studentId.localeCompare(b.studentId)) });
  } catch (error) {
    console.error('Class list lookup failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to load the class list. Please try again.' });
  }
});

const searchLimit = limitAccountAttempts({ limit: 60, windowMs: 60_000 });
router.post('/enrollment-search', requireMissionUser, requireClassInstructor, searchLimit, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  // POST keeps typed identifiers out of URLs. A lookup is not an enrollment transaction.
  req.activityRecorded = true;
  const term = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (term.length < 2 || term.length > 254 || (term.includes('@') && !validAccountEmail(term))) {
    return res.status(400).json({ message: 'Enter at least two characters or a complete email address.' });
  }
  try {
    res.json(await searchStudentDirectory(db, term, req.missionUser.id));
  } catch (error) {
    console.error('Student search failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to search student accounts. Try again.' });
  }
});

router.post('/enroll', requireMissionUser, requireClassInstructor, async (req, res) => {
  const actor = req.missionUser;
  const studentId = normalizeStudentId(req.body?.studentId);
  const email = normalizeAccountEmail(req.body?.email);
  const syllabusId = req.body?.syllabusId;
  if (!validStudentId(studentId) || !validAccountEmail(email) || !validSyllabusId(syllabusId)) {
    return res.status(400).json({ message: 'Enter a student ID, email and subject.' });
  }

  try {
    const students = db.collection('students');
    const courseRef = db.collection('syllabi').doc(syllabusId);
    const result = await db.runTransaction(async transaction => {
      const course = (await transaction.get(courseRef)).data();
      if (!isEnrollmentCourse(course, actor.id)) return 'course-missing';
      const matching = await transaction.get(students.where('email', '==', email).limit(1));
      const account = matching.docs[0];
      if (!account) return 'not-registered';
      const profile = account.data();
      if ((req.body.accountId !== undefined && req.body.accountId !== account.id) ||
          normalizeStudentId(String(profile.studentId || profile.studentid || '')) !== studentId) return 'mismatch';
      if (!hasVerifiedEmail(profile)) return 'unverified';
      const assignedInstructor = profile.instructorid || profile.instructorId;
      if (assignedInstructor && assignedInstructor !== actor.id) return 'conflict';
      if (['inactive', 'rejected'].includes(profile.status)) return 'disabled';
      if (assignedInstructor === actor.id && profile.enrolledSyllabusId === syllabusId && profile.status === 'active') return 'enrolled';
      const ref = entryRef(db, studentId);
      const entry = (await transaction.get(ref)).data();
      if (entry) {
        if (entry.instructorId !== actor.id || (entry.accountId && entry.accountId !== account.id) ||
            !matchesClassEntry(entry, profile) || !hasConfirmedRegistration(profile)) return 'listed';
        if (entry.syllabusId !== syllabusId) {
          if (assignedInstructor !== actor.id || entry.accountId !== account.id) return 'listed';
          transaction.delete(ref);
        } else transaction.update(ref, { accountId: account.id });
      }
      transaction.update(account.ref, { instructorid: actor.id, enrolledSyllabusId: syllabusId,
        status: 'active', approvedBy: actor.id, approvedAt: new Date() });
      writeActivity(db, transaction, {
        actor, action: 'Enroll student', module: 'Enrollment', targetId: account.id,
        description: 'Assigned a student to ' + course.title + '.', status: 'Approved',
        notifications: [
          { recipient: { role: 'student', id: account.id }, title: 'Enrollment approved',
            message: 'You are enrolled in ' + course.title + '.' },
          { recipient: { role: 'instructor', id: actor.id }, title: 'Enrollment completed',
            message: (profile.name || 'A student') + ' is enrolled in ' + course.title + '.' }
        ]
      });
      return 'enrolled';
    });
    if (result === 'course-missing') return res.status(404).json({ message: 'Choose one of your published subjects.' });
    if (result === 'not-registered') return res.status(404).json({ message: 'Ask the student to register in HelmQuest first. Then enter the email they registered with.' });
    if (result === 'mismatch') return res.status(409).json({ message: 'The student ID and email do not match.' });
    if (result === 'unverified') return res.status(409).json({ code: 'EMAIL_NOT_VERIFIED',
      message: 'This student must verify their email in HelmQuest before enrollment.' });
    if (result === 'conflict') return res.status(409).json({ code: 'ALREADY_ASSIGNED', message: 'This student already belongs to another instructor.' });
    if (result === 'listed') return res.status(409).json({ message: 'Check the existing class list entry and verified student details before enrolling.' });
    if (result === 'disabled') return res.status(409).json({ message: 'Ask the administrator to review this student account.' });
    req.activityRecorded = true;
    res.json({ message: 'Student enrolled in the subject.', instructorName: actor.name || actor.fullName || 'Your class' });
  } catch (error) {
    console.error('Student enrollment failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to enroll the student. Please try again.' });
  }
});

// GET /api/v1/students/pending - Get pending students for specific instructor
router.get('/pending', requireMissionUser, async (req, res) => {
  const actor = req.missionUser;
  if (!['instructor', 'admin'].includes(actor.role)) return res.status(403).json({ message: 'Staff access is required.' });
  try {
    const instructorId = actor.role === 'instructor' ? actor.id : req.query.instructorId;
    
    let query = db.collection('students')
      .where('status', '==', 'pending');
    
    // Filter by instructor if provided (instructors should only see students assigned to them)
    if (instructorId) {
      query = query.where('instructorid', '==', instructorId);
    }
    
    const snapshot = await query.get();
    const rankSettings = await loadRankSettings();
    const students = await Promise.all(snapshot.docs.filter(doc => doc.data().emailVerifiedAt !== null && !awaitingAssignment(doc.data()))
      .map(doc => synchronizeStudentProgression(doc.ref, rankSettings)));
    
    console.log(`GET /students/pending - instructorId: ${instructorId}, count: ${students.length}`);
    
    res.json({ students: students.filter(Boolean).map(publicStudent), count: students.filter(Boolean).length });
  } catch (error) {
    console.error('Error fetching pending students:', error);
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

async function decideEnrollment(req, res, approved) {
  const actor = req.missionUser;
  if (!['instructor', 'admin'].includes(actor.role)) {
    return res.status(403).json({ message: 'Only staff can review enrollment.' });
  }
  try {
    const ref = db.collection('students').doc(req.params.id);
    const result = await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return null;
      const student = snapshot.data();
      const instructorId = student.instructorid || student.instructorId;
      if (actor.role === 'instructor' && instructorId !== actor.id) return null;
      if (student.status !== 'pending') return false;
      if (!hasVerifiedEmail(student)) return 'unverified';
      const status = approved ? 'active' : 'rejected';
      const update = approved ? { status, approvedBy: actor.id, approvedAt: new Date() } : { status };
      transaction.update(ref, update);
      writeActivity(db, transaction, {
        actor, action: approved ? 'Approve enrollment' : 'Reject enrollment', module: 'Enrollment',
        description: approved ? 'Approved a student enrollment request.' : 'Rejected a student enrollment request.',
        targetId: ref.id, status: approved ? 'Approved' : 'Rejected',
        notifications: [{ recipient: enrollmentActor(ref.id, student.name),
          title: approved ? 'Enrollment approved' : 'Enrollment declined',
          message: approved ? 'You can now access your HelmQuest training.' : 'Contact your instructor for help with your enrollment.' }]
      });
      return publicStudent({ ...student, ...update, id: ref.id });
    });
    if (result === null) return res.status(404).json({ message: 'Student not found in your class.' });
    if (result === false) return res.status(409).json({ message: 'This enrollment has already been reviewed.' });
    if (result === 'unverified') return res.status(409).json({ message: 'The student must verify their email before enrollment review.' });
    req.activityRecorded = true;
    res.json({ message: approved ? 'Student approved successfully' : 'Student rejected successfully', student: result });
  } catch (error) {
    console.error('Enrollment decision failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to update enrollment. Please try again.' });
  }
}

router.put('/:id/approve', requireMissionUser, (req, res) => decideEnrollment(req, res, true));
router.put('/:id/reject', requireMissionUser, (req, res) => decideEnrollment(req, res, false));

// GET /api/v1/students - Get all students (with optional instructor filter)
router.get('/', requireMissionUser, async (req, res) => {
  const actor = req.missionUser;
  if (!['instructor', 'admin'].includes(actor.role)) return res.status(403).json({ message: 'Staff access is required.' });
  try {
    const instructorId = actor.role === 'instructor' ? actor.id : req.query.instructorId;
    
    let query = db.collection('students');
    
    // Filter by instructor if provided (instructors should only see their own students)
    if (instructorId) {
      query = query.where('instructorid', '==', instructorId);
      // For instructors, only show active students (not pending/rejected/inactive)
      query = query.where('status', '==', 'active');
    }
    
    const snapshot = await query.get();
    const students = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(student => !awaitingAssignment(student));
    const rankSettings = await loadRankSettings();
    const normalizedStudents = students.map(student => publicStudent({ ...student, ...studentProgressionFields(student, rankSettings) }));
    
    console.log(`GET /students - instructorId: ${instructorId}, count: ${students.length}`);
    
    res.json({ students: normalizedStudents, count: students.length, rankSettings });
  } catch (error) {
    console.error('Error fetching students:', error);
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// The cross-class leaderboard exposes only ranking data. Student profiles remain class-scoped.
router.get('/leaderboard', requireMissionUser, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const viewer = req.missionUser;
  const classId = viewer.role === 'instructor' ? viewer.id : viewer.instructorid || viewer.instructorId;
  try {
    const [students, instructors, settings] = await Promise.all([
      db.collection('students').where('status', '==', 'active').get(),
      db.collection('instructor').get(),
      loadRankSettings()
    ]);
    const names = new Map(instructors.docs.map(doc => [doc.id, doc.data().name]));
    const rankings = [];
    for (const doc of students.docs) {
      const student = doc.data();
      const owner = student.instructorid || student.instructorId;
      if (!owner || student.emailVerifiedAt === null) continue;
      const xp = studentTotalXp(student);
      rankings.push({
        id: doc.id, name: student.name || 'Student', xp,
        rank: deriveProgression(xp, settings).rank.name,
        inMyClass: owner === classId, instructor: names.get(owner) || '',
        completed: Number(student.completed ?? student.missionsCompleted) || 0
      });
    }
    rankings.sort(compareStudentRank);
    res.json({
      instructorName: names.get(classId) || '',
      rankings: rankings.map(({ completed, ...row }) => row)
    });
  } catch (error) {
    console.error('Leaderboard lookup failed:', error.code || error.name);
    res.status(503).json({ message: 'Could not load rankings. Please try again.' });
  }
});

// GET /api/v1/students/:id - Get student by ID
router.get('/:id', requireMissionUser, requireStudentTrainingAccess, async (req, res) => {
  try {
    const settings = await loadRankSettings();
    const student = await synchronizeStudentProgression(db.collection('students').doc(req.params.id), settings);
    if (!student || awaitingAssignment(student)) return res.status(404).json({ error: 'Not Found', message: 'Student not found' });
    res.json({ student: publicStudent(student), rankSettings: settings });
  } catch (error) {
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

async function requireStudentManager(req, res, next) {
  const actor = req.missionUser;
  if (!['instructor', 'admin'].includes(actor.role)) return res.status(403).json({ message: 'Staff access is required.' });
  try {
    const snapshot = await db.collection('students').doc(req.params.id).get();
    const student = snapshot.data();
    if (!student || (actor.role === 'instructor' && (student.instructorid || student.instructorId) !== actor.id)) {
      return res.status(404).json({ message: 'Student not found in your class.' });
    }
    req.managedStudent = snapshot;
    next();
  } catch {
    res.status(503).json({ message: 'Unable to verify student access.' });
  }
}

router.put('/:id', requireMissionUser, requireStudentManager, async (req, res) => {
  try {
    const student = req.managedStudent.data();
    const { studentId, name, status, email } = req.body || {};
    if (email && normalizeAccountEmail(email) !== normalizeAccountEmail(student.email)) {
      return res.status(400).json({ message: 'The registered email cannot be changed here.' });
    }
    if (status === 'active' && !hasVerifiedEmail(student)) return res.status(409).json({ message: 'Wait for the student to verify their email.' });
    const update = {};
    if (typeof name === 'string' && name.trim()) update.name = name.trim();
    const nextId = normalizeStudentId(studentId);
    if (nextId && nextId !== normalizeStudentId(student.studentId || student.studentid)) {
      if (!validStudentId(nextId) || nextId.includes('@')) return res.status(400).json({ message: 'Enter a valid student ID.' });
      update.studentId = nextId;
    }
    if (['active', 'inactive', 'pending', 'rejected'].includes(status)) update.status = status;
    if (update.studentId) {
      await db.runTransaction(async transaction => {
        const current = await transaction.get(req.managedStudent.ref);
        if (!current.exists || (req.missionUser.role === 'instructor' &&
            (current.data().instructorid || current.data().instructorId) !== req.missionUser.id)) {
          throw new RosterError(404, 'Student not found in your class.');
        }
        if ((await transaction.get(entryRef(db, nextId))).exists ||
            (await studentAccounts(db, [nextId], transaction)).has(nextId)) {
          throw new RosterError(409, 'This student ID already belongs to an account or class list.');
        }
        await releaseStudentEntry(db, transaction, current);
        transaction.update(current.ref, update);
      });
    } else if (Object.keys(update).length) await req.managedStudent.ref.update(update);
    await synchronizeStudentProgression(req.managedStudent.ref);
    res.json({ message: 'Student updated successfully' });
  } catch (error) {
    if (error instanceof RosterError) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: 'Could not update the student.' });
  }
});

// PUT /api/v1/students/:id/scores - Update student mission scores
router.put('/:id/scores', requireMissionUser, requireStudentTrainingAccess, async (req, res) => {
  try {
    const { averageScore, completed, bestScore } = req.body;
    
    const updateData = {};
    if (averageScore !== undefined) updateData.averageScore = averageScore;
    if (completed !== undefined) updateData.completed = completed;
    if (bestScore !== undefined) updateData.bestScore = bestScore;
    
    await db.collection('students').doc(req.params.id).update(updateData);
    
    console.log(`✅ Updated scores for student ${req.params.id}:`, updateData);
    
    res.json({ 
      message: 'Student scores updated successfully',
      scores: updateData
    });
  } catch (error) {
    console.error('Error updating student scores:', error);
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// DELETE /api/v1/students/:id - Delete student
router.delete('/:id', requireMissionUser, requireStudentManager, async (req, res) => {
  try {
    const removed = await db.runTransaction(async transaction => {
      const account = await transaction.get(req.managedStudent.ref);
      if (!account.exists || (req.missionUser.role === 'instructor' &&
          (account.data().instructorid || account.data().instructorId) !== req.missionUser.id)) return false;
      await releaseStudentEntry(db, transaction, account);
      transaction.delete(account.ref);
      return true;
    });
    if (!removed) return res.status(404).json({ message: 'Student not found in your class.' });
    res.json({ message: 'Student deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// POST /api/v1/students/login - Student login
router.post('/login', loginLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const email = normalizeAccountEmail(req.body?.email);
    const password = req.body?.password;

    const studentId = normalizeStudentId(req.body?.studentId);
    if (!(studentId ? validStudentId(studentId) : validAccountEmail(email)) || typeof password !== 'string' || !password || Buffer.byteLength(password) > 512) {
      return res.status(400).json({ 
        error: 'Bad Request', 
        message: 'Enter your student ID or email and password.'
      });
    }

    const studentDoc = studentId ? (await studentAccounts(db, [studentId])).get(studentId)
      : (await db.collection('students').where('email', '==', email).limit(1).get()).docs[0];
    const studentData = studentDoc?.data();

    // Verify password
    const passwordMatch = typeof studentData?.password === 'string' && await bcrypt.compare(password, studentData.password);
    
    if (!passwordMatch) {
      return res.status(401).json({ 
        error: 'Unauthorized', 
        message: 'Invalid student ID, email or password.'
      });
    }

    if (['inactive', 'rejected'].includes(studentData.status)) {
      return res.status(403).json({ message: 'Account disabled. Contact your instructor.' });
    }
    res.json(await startStudentVerification(firebase.auth, studentDoc.id, studentData));
  } catch (error) {
    console.error('Student sign-in failed:', error.code || error.name);
    res.status(503).json({ message: 'Student sign-in is unavailable. Please try again.' });
  }
});

router.post('/confirm-email', verificationLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (!await confirmStudentEmail(db, firebase.auth, req.body?.token)) {
      return res.status(400).json({ message: 'This link is invalid, expired or already used. Sign in to check your email status or request a new link.' });
    }
    res.json({ message: 'Email confirmed. Return to your registration tab and check your verification status, or sign in again.' });
  } catch (error) {
    console.error('Student confirmation failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to confirm your email. Please try again.' });
  }
});

async function requireStudentVerification(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const proof = verifyStudentVerificationToken(req.body?.verificationToken);
  const idToken = req.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
  const signInAgain = { message: 'Your verification session expired. Sign in again to continue.' };
  if (!proof || !idToken) return res.status(401).json(signInAgain);
  try {
    const decoded = await firebase.auth.verifyIdToken(idToken, true);
    if (decoded.uid !== proof.firebaseUid || decoded.firebase?.sign_in_provider !== 'custom' || !decoded.email) {
      return res.status(401).json(signInAgain);
    }
    const profile = await readStudentForVerification(db, proof, decoded.email);
    if (!profile) return res.status(401).json(signInAgain);
    if (['inactive', 'rejected'].includes(profile.status)) {
      return res.status(403).json({ message: 'Account disabled. Contact your instructor.' });
    }
    req.verification = { proof, decoded, profile, idToken };
    next();
  } catch (error) {
    if (['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired', 'auth/id-token-revoked',
      'auth/user-disabled', 'auth/user-not-found'].includes(error.code)) return res.status(401).json(signInAgain);
    console.error('Firebase student verification failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to check your email. Please try again.' });
  }
}

router.post('/send-verification', verificationLimit, requireStudentVerification, async (req, res) => {
  const { proof, decoded, profile, idToken } = req.verification;
  if (hasStudentConfirmation(profile, decoded.uid) && decoded.email_verified === true) {
    return res.status(409).json({ message: 'Email already confirmed. Check your verification status.' });
  }
  try {
    const sent = await sendStudentConfirmation(db, proof, decoded.email, idToken);
    if (!sent) return res.status(429).json({ message: 'Wait one minute before requesting another email.' });
    res.json({ sent });
  } catch (error) {
    console.error('Student verification email failed:', error.code || error.name, error.status || '');
    if (['INVALID_VERIFICATION_URL', 'UNAUTHORIZED_DOMAIN', 'UNAUTHORIZED_CONTINUE_URI', 'INVALID_CONTINUE_URI'].includes(error.code)) {
      return res.status(503).json({ code: 'VERIFICATION_URL_ERROR',
        message: 'The verification link is not configured correctly. Please contact the HelmQuest administrator.' });
    }
    if (error.status === 429 || ['TOO_MANY_ATTEMPTS_TRY_LATER', 'QUOTA_EXCEEDED'].includes(error.code)) {
      return res.status(429).json({ code: 'VERIFICATION_LIMIT',
        message: 'Firebase has temporarily limited verification emails. Wait before requesting another link.' });
    }
    if (['INVALID_ID_TOKEN', 'TOKEN_EXPIRED', 'USER_NOT_FOUND'].includes(error.code)) {
      return res.status(401).json({ message: 'Your session expired. Sign in again to request a new email.' });
    }
    res.status(503).json({ message: 'Unable to send the verification email. Please try again.' });
  }
});

router.post('/session', verificationLimit, requireStudentVerification, async (req, res) => {
  const { proof, decoded } = req.verification;
  let { profile } = req.verification;
  try {
    if (decoded.email_verified !== true || !hasStudentConfirmation(profile, decoded.uid)) {
      return res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED', message: 'Email not confirmed yet. Open the latest email link, select Continue, then Confirm email in HelmQuest.'
      });
    }
    if (profile.status === 'pending') profile = await checkPendingClass(db, proof, decoded.email);
    if (!profile || !['active', 'pending'].includes(profile.status)) {
      return res.status(403).json({ message: 'Account disabled. Contact your instructor.' });
    }
    const settings = await loadRankSettings();
    await logActivity(db, { actor: enrollmentActor(proof.id, profile.name), module: 'Accounts',
      action: 'Sign in', description: 'Signed in to HelmQuest.' });
    res.json({ sessionToken: issueSession(proof.id, 'student'), rankSettings: settings,
      student: publicStudent({ ...profile, ...studentProgressionFields(profile, settings), id: proof.id,
        enrollmentPending: needsSubjectEnrollment(profile) }) });
  } catch (error) {
    console.error('Firebase student session failed:', error.code || error.name);
    res.status(503).json({ message: 'Unable to verify your email. Please try again.' });
  }
});

// A signed-in student can recheck their own assignment without access to the course catalog.
router.get('/me/enrollment', requireAccountUser, (req, res) => {
  res.set('Cache-Control', 'no-store');
  const profile = req.missionUser;
  if (profile.role !== 'student' || !hasConfirmedRegistration(profile)) {
    return res.status(403).json({ message: 'A verified student account is required.' });
  }
  if (profile.status !== 'active' || needsSubjectEnrollment(profile)) return res.json({ enrolled: false });
  res.json({ enrolled: true, instructorid: profile.instructorid || profile.instructorId,
    enrolledSyllabusId: profile.enrolledSyllabusId });
});

// Compatibility endpoints use the same saved records as instructor Student Management.
router.get('/:id/training-summary', requireMissionUser, requireStudentTrainingAccess, async (req, res) => {
  try {
    const record = await loadStudentTrainingRecord(db, req.params.id);
    if (!record) return res.status(404).json({ error: 'Not Found', message: 'Student not found' });
    res.json({ studentId: record.id,
      missions: { completed: record.missionsCompleted, total: record.missionsTotal, avgScore: record.missionScore },
      quizzes: { completed: record.quizzesCompleted, total: record.quizzesTotal, avgScore: record.quizScore },
      latestActivity: record.latestActivity });
  } catch (error) { res.status(500).json({ error: 'Server Error', message: error.message }); }
});
router.get('/:id/missions-detail', requireMissionUser, requireStudentTrainingAccess, async (req, res) => {
  try {
    const record = await loadStudentTrainingRecord(db, req.params.id);
    if (!record) return res.status(404).json({ error: 'Not Found', message: 'Student not found' });
    res.json({ missions: record.missionsDetail });
  } catch (error) { res.status(500).json({ error: 'Server Error', message: error.message }); }
});
router.get('/:id/quizzes-detail', requireMissionUser, requireStudentTrainingAccess, async (req, res) => {
  try {
    const record = await loadStudentTrainingRecord(db, req.params.id);
    if (!record) return res.status(404).json({ error: 'Not Found', message: 'Student not found' });
    res.json({ quizzes: record.quizzesDetail });
  } catch (error) { res.status(500).json({ error: 'Server Error', message: error.message }); }
});
export default router;
