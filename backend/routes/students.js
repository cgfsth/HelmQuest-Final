// Students Routes
import express from 'express';
import bcrypt from 'bcrypt';
import { db } from '../config/firebase-admin.js';
import { studentProgressionFields } from '../../shared/progression.js';
import { loadRankSettings, synchronizeStudentProgression } from '../services/progression.js';
import { loadStudentTrainingRecord } from '../services/studentTrainingRecords.js';
import { issueSession } from '../services/authSession.js';
import { requireMissionUser, requireStudentTrainingAccess } from '../middleware/missionAccess.js';

import { logActivity, writeActivity } from '../services/activity.js';

const router = express.Router();
const publicStudent = ({ password, ...student }) => student;
const enrollmentActor = (id, name) => ({ id, name, role: 'student' });

// POST /api/v1/students/signup - Student signup with pending status
router.post('/signup', async (req, res) => {
  try {
    const { studentId, name, password, instructorId } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    // Validate required fields
    if (!studentId || !name || !email || !password || !instructorId) {
      return res.status(400).json({ 
        error: 'Bad Request', 
        message: 'All fields are required: studentId, name, email, password, instructorId' 
      });
    }

    // Validate email domain must be @dnsc.edu.ph
    if (!email.endsWith('@dnsc.edu.ph')) {
      return res.status(400).json({ 
        error: 'Bad Request', 
        message: 'Email must be a valid DNSC email address (@dnsc.edu.ph)' 
      });
    }

    // Check if email already exists
    const existingStudent = await db.collection('students')
      .where('email', '==', email)
      .get();
    
    if (!existingStudent.empty) {
      return res.status(409).json({ 
        error: 'Conflict', 
        message: 'Email already registered' 
      });
    }

    const assigned = typeof instructorId === 'string' && !instructorId.includes('/') &&
      await db.collection('instructor').doc(instructorId).get();
    if (!assigned?.exists || assigned.data().status !== 'active') {
      return res.status(400).json({ message: 'Choose an active instructor.' });
    }

    // Hash password with bcrypt (10 salt rounds)
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create student document with pending status
    const studentData = {
      studentId,
      name,
      email,
      password: hashedPassword,
      instructorid: instructorId, // Store the assigned instructor ID
      status: 'pending',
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
    const docRef = db.collection('students').doc();
    const batch = db.batch();
    batch.set(docRef, studentData);
    writeActivity(db, batch, {
      actor: enrollmentActor(docRef.id, name), action: 'Register', module: 'Enrollment',
      description: 'Requested enrollment with an instructor.', targetId: docRef.id, status: 'Pending',
      notifications: [{ recipient: { role: 'instructor', id: instructorId },
        title: 'New enrollment request', message: name + ' is waiting for your review in Students.' }]
    });
    await batch.commit();

    res.status(201).json({ 
      message: 'Account created! Wait for instructor approval.', 
      studentId: docRef.id 
    });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ 
      error: 'Server Error', 
      message: error.message 
    });
  }
});

// GET /api/v1/students/pending - Get pending students for specific instructor
router.get('/pending', async (req, res) => {
  try {
    const { instructorId } = req.query;
    
    let query = db.collection('students')
      .where('status', '==', 'pending');
    
    // Filter by instructor if provided (instructors should only see students assigned to them)
    if (instructorId) {
      query = query.where('instructorid', '==', instructorId);
    }
    
    const snapshot = await query.get();
    const rankSettings = await loadRankSettings();
    const students = await Promise.all(snapshot.docs.map(doc => synchronizeStudentProgression(doc.ref, rankSettings)));
    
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
router.get('/', async (req, res) => {
  try {
    const { instructorId } = req.query;
    
    let query = db.collection('students');
    
    // Filter by instructor if provided (instructors should only see their own students)
    if (instructorId) {
      query = query.where('instructorid', '==', instructorId);
      // For instructors, only show active students (not pending/rejected/inactive)
      query = query.where('status', '==', 'active');
    }
    
    const snapshot = await query.get();
    const students = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const rankSettings = await loadRankSettings();
    const normalizedStudents = students.map(student => publicStudent({ ...student, ...studentProgressionFields(student, rankSettings) }));
    
    console.log(`GET /students - instructorId: ${instructorId}, count: ${students.length}`);
    
    res.json({ students: normalizedStudents, count: students.length, rankSettings });
  } catch (error) {
    console.error('Error fetching students:', error);
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// GET /api/v1/students/:id - Get student by ID
router.get('/:id', async (req, res) => {
  try {
    const settings = await loadRankSettings();
    const student = await synchronizeStudentProgression(db.collection('students').doc(req.params.id), settings);
    if (!student) return res.status(404).json({ error: 'Not Found', message: 'Student not found' });
    res.json({ student: publicStudent(student), rankSettings: settings });
  } catch (error) {
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// POST /api/v1/students - Create new student
router.post('/', async (req, res) => {
  try {
    const studentData = { 
      ...req.body, 
      status: req.body.status || 'active',
      createdAt: new Date()
    };
    Object.assign(studentData, studentProgressionFields(studentData, await loadRankSettings()));
    const docRef = await db.collection('students').add(studentData);
    res.status(201).json({ message: 'Student created', studentId: docRef.id });
  } catch (error) {
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// PUT /api/v1/students/:id - Update student
router.put('/:id', async (req, res) => {
  try {
    await db.collection('students').doc(req.params.id).update({ ...req.body });
    await synchronizeStudentProgression(db.collection('students').doc(req.params.id));
    res.json({ message: 'Student updated successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// PUT /api/v1/students/:id/scores - Update student mission scores
router.put('/:id/scores', async (req, res) => {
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
router.delete('/:id', async (req, res) => {
  try {
    await db.collection('students').doc(req.params.id).delete();
    res.json({ message: 'Student deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// POST /api/v1/students/login - Student login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ 
        error: 'Bad Request', 
        message: 'Email and password are required' 
      });
    }

    // Find student by email
    const snapshot = await db.collection('students')
      .where('email', '==', email.toLowerCase())
      .limit(1)
      .get();
    
    if (snapshot.empty) {
      return res.status(401).json({ 
        error: 'Unauthorized', 
        message: 'Invalid email or password' 
      });
    }

    const studentDoc = snapshot.docs[0];
    const studentData = studentDoc.data();

    // Verify password
    const passwordMatch = await bcrypt.compare(password, studentData.password);
    
    if (!passwordMatch) {
      return res.status(401).json({ 
        error: 'Unauthorized', 
        message: 'Invalid email or password' 
      });
    }

    // Return student data WITHOUT password
    const settings = await loadRankSettings();
    // Login only needs the profile already read for authentication. Progression
    // writes belong to rewards/profile sync, not an extra login transaction.
    const { password: _, ...studentWithoutPassword } = {
      ...studentData, ...studentProgressionFields(studentData, settings)
    };
    
    if (studentData.status === 'active') {
      await logActivity(db, { actor: enrollmentActor(studentDoc.id, studentData.name), module: 'Accounts',
        action: 'Sign in', description: 'Signed in to HelmQuest.' });
    }
    res.json({
      message: 'Login successful', 
      ...(studentData.status === 'active' ? { sessionToken: issueSession(studentDoc.id, 'student') } : {}),
      student: { id: studentDoc.id, ...studentWithoutPassword },
      rankSettings: settings
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ 
      error: 'Server Error', 
      message: error.message 
    });
  }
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
