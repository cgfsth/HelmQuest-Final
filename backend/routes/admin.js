// Admin Routes - System Administration
import express from 'express';
import bcrypt from 'bcrypt';
import { db, auth } from '../config/firebase-admin.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { createAccountEmailFlows, emailFailure } from '../services/accountEmailFlows.js';
import { createNewAccount, findAccountByEmail, normalizeAccountEmail, validAccountEmail, validAccountPassword } from '../services/accountSecurity.js';
import { writeActivity } from '../services/activity.js';
import { hasVerifiedEmail, needsRegistrationLink } from '../services/studentClassList.js';
import { releaseStudentEntry } from '../services/classRoster.js';
import {
  loadAdminInstructors,
  loadAdminStats,
  loadAdminStudentRecord,
  loadAdminStudents,
  publicInstructor
} from '../services/adminPortal.js';

const router = express.Router();
const emailFlows = createAccountEmailFlows({ db, auth });

function invitationError(error) {
  if (error.code === 'TEMPORARY_PASSWORD_REUSED') return { status: 400, message: 'Choose a different temporary password.' };
  if (['INVALID_VERIFICATION_URL', 'UNAUTHORIZED_DOMAIN', 'UNAUTHORIZED_CONTINUE_URI', 'INVALID_CONTINUE_URI'].includes(error.code)) {
    return { status: 503, message: 'Check HELMQUEST_PUBLIC_URL and Firebase Authentication authorized domains.' };
  }
  if (error.status === 429 || ['QUOTA_EXCEEDED', 'TOO_MANY_ATTEMPTS_TRY_LATER'].includes(error.code)) {
    return { status: 429, message: 'Firebase has temporarily limited verification emails. Try again later.' };
  }
  if (error.code === 'USER_DISABLED') return { status: 409, message: 'This email is disabled in Firebase Authentication.' };
  if (['INVALID_CUSTOM_TOKEN', 'CREDENTIAL_MISMATCH', 'INVALID_ID_TOKEN', 'auth/insufficient-permission'].includes(error.code)) {
    return { status: 503, message: 'Check the Firebase project and backend service account permissions.' };
  }
  return { status: 503, message: 'Could not send verification. Check the backend invitation log and retry.' };
}

// Apply admin middleware to all routes
router.use(requireAdmin);

// ============================================================================
// SYSTEM STATISTICS
// ============================================================================

router.get('/stats', async (req, res) => {
  try {
    res.json(await loadAdminStats(db));
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// ============================================================================
// INSTRUCTOR MANAGEMENT
// ============================================================================

// GET all instructors with student counts
router.get('/instructors', async (req, res) => {
  try {
    const instructors = await loadAdminInstructors(db);
    res.json({ instructors, count: instructors.length });
    
  } catch (error) {
    console.error('Get instructors error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

function requireTemporaryPassword(req, res, next) {
  const password = req.body?.temporaryPassword;
  if (!validAccountPassword(password) || password !== password.trim() || /[\r\n]/.test(password)) {
    return res.status(400).json({ message: 'Set a temporary password of at least 8 characters, up to 72 UTF-8 bytes, without leading or trailing spaces.' });
  }
  next();
}

router.post('/instructors', requireTemporaryPassword, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = normalizeAccountEmail(req.body?.email);
    const temporaryPassword = req.body?.temporaryPassword;
    if (!name || !validAccountEmail(email) || !email.endsWith('@dnsc.edu.ph')) {
      return res.status(400).json({ message: 'Enter the instructor name and a valid DNSC email (@dnsc.edu.ph).' });
    }
    if (await findAccountByEmail(db, 'instructor', email)) return res.status(409).json({ message: 'Email already registered.' });
    const profile = {
      name, email, role: 'instructor', status: 'active',
      password: null, emailVerifiedAt: null, firstLoginRequired: true, temporaryPasswordExpiresAt: null,
      StudentCount: 0, totalsessions: 0, userid: '', createdAt: new Date(), updatedAt: new Date()
    };
    const ref = await createNewAccount(db, 'instructor', email, (transaction, account) => {
      transaction.set(account, { ...profile, instructorid: account.id });
      writeActivity(db, transaction, {
        actor: req.adminUser, module: 'Administration', action: 'Create instructor account',
        description: 'Created an instructor account awaiting activation.', targetId: account.id, status: 'Pending'
      });
    });
    if (!ref) return res.status(409).json({ message: 'Email already registered.' });
    req.activityRecorded = true;
    let emailSent = false;
    let failure;
    try {
      emailSent = await emailFlows.sendInstructorInvitation(ref.id, { temporaryPassword });
    } catch (error) {
      console.error('Instructor invitation email failed:', emailFailure(error));
      failure = invitationError(error);
    }
    res.status(201).json({ emailSent,
      message: emailSent ? 'Verification email sent. Share the temporary password privately with the instructor.'
        : 'Instructor created. ' + (failure?.message || 'Check the invitation status and retry.'),
      instructor: publicInstructor({ ...(await ref.get()).data(), id: ref.id })
    });
  } catch (error) {
    console.error('Create instructor failed:', error.code || error.name);
    res.status(503).json({ message: 'Could not create the instructor.' });
  }
});

router.post('/instructors/:id/resend-invitation', requireTemporaryPassword, async (req, res) => {
  try {
    const { temporaryPassword } = req.body;
    if (!await emailFlows.sendInstructorInvitation(req.params.id, { temporaryPassword })) {
      return res.status(409).json({ message: 'This account is not awaiting an invitation, or one was just sent. Wait a minute before retrying.' });
    }
    res.json({ emailSent: true, message: 'Verification email sent. Share the new temporary password privately with the instructor.' });
  } catch (error) {
    console.error('Resend instructor invitation failed:', emailFailure(error));
    const failure = invitationError(error);
    res.status(failure.status).json({ message: failure.message });
  }
});

router.put('/instructors/:id', async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) return res.status(400).json({ message: 'Enter the instructor name.' });
    const ref = db.collection('instructor').doc(req.params.id);
    const existing = await ref.get();
    if (!existing.exists) return res.status(404).json({ message: 'Instructor not found.' });
    const updatedAt = new Date();
    await ref.update({ name, updatedAt });
    res.json({ message: 'Instructor updated successfully',
      instructor: publicInstructor({ ...existing.data(), id: ref.id, name, updatedAt })
    });
  } catch (error) {
    console.error('Update instructor failed:', error.code || error.name);
    res.status(503).json({ message: 'Could not update the instructor.' });
  }
});

// PATCH toggle instructor status
router.patch('/instructors/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    
    if (!['active', 'inactive'].includes(status)) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Status must be either "active" or "inactive"'
      });
    }
    
    const instructorRef = db.collection('instructor').doc(req.params.id);
    const instructorDoc = await instructorRef.get();
    
    if (!instructorDoc.exists) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Instructor not found'
      });
    }
    
    await instructorRef.update({
      status,
      updatedAt: new Date()
    });
    
    res.json({
      message: `Instructor account ${status === 'active' ? 'enabled' : 'disabled'}.`
    });
    
  } catch (error) {
    console.error('Toggle instructor status error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// DELETE instructor
router.delete('/instructors/:id', async (req, res) => {
  try {
    const { force } = req.query;
    
    // Support both the current and legacy assignment keys so removing an
    // instructor cannot silently orphan an older student document.
    const [currentStudents, legacyStudents] = await Promise.all([
      db.collection('students').where('instructorid', '==', req.params.id).get(),
      db.collection('students').where('instructorId', '==', req.params.id).get()
    ]);
    const assignedStudentCount = new Set([
      ...currentStudents.docs.map(doc => doc.id),
      ...legacyStudents.docs.map(doc => doc.id)
    ]).size;

    if (assignedStudentCount > 0 && force !== 'true') {
      return res.status(400).json({
        error: 'Bad Request',
        message: `Instructor has ${assignedStudentCount} assigned students. Transfer them before removing the instructor.`,
        studentCount: assignedStudentCount
      });
    }
    
    await db.collection('instructor').doc(req.params.id).delete();
    
    res.json({
      message: 'Instructor deleted successfully',
      deletedId: req.params.id
    });
    
  } catch (error) {
    console.error('Delete instructor error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// ============================================================================
// GLOBAL STUDENT MANAGEMENT
// ============================================================================

// GET all students with filters
router.get('/students', async (req, res) => {
  try {
    const { status, instructorId, search, limit = 25, offset = 0 } = req.query;
    res.json(await loadAdminStudents(db, { status, instructorId, search, limit, offset }));
  } catch (error) {
    console.error('Get students error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// Fresh, read-only training record using the same XP/rank/result rules as the student and instructor portals.
router.get('/students/:id/training-record', async (req, res) => {
  try {
    const student = await loadAdminStudentRecord(db, req.params.id);
    if (!student) return res.status(404).json({ error: 'Not Found', message: 'Student not found' });
    res.json({ student });
  } catch (error) {
    console.error('Get student training record error:', error);
    res.status(500).json({ error: 'Server Error', message: error.message });
  }
});

// PUT update student
router.put('/students/:id', async (req, res) => {
  try {
    const { name, studentId, status, password } = req.body;
    
    const studentRef = db.collection('students').doc(req.params.id);
    const studentDoc = await studentRef.get();
    
    if (!studentDoc.exists) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Student not found'
      });
    }
    
    if (status === 'active' && (studentDoc.data().emailVerifiedAt === null || needsRegistrationLink(studentDoc.data()))) {
      return res.status(409).json({ message: 'Wait for the student to verify their email before activating the account.' });
    }
    const updateData = {};
    if (name) updateData.name = name;
    if (studentId !== undefined) updateData.studentId = studentId; // Allow empty string
    if (status) updateData.status = status;
    
    // Hash password if provided
    if (password && password.trim() !== '') {
      const hashedPassword = await bcrypt.hash(password, 10);
      updateData.password = hashedPassword;
    }
    
    updateData.updatedAt = new Date();
    
    await studentRef.update(updateData);
    const student = await loadAdminStudentRecord(db, req.params.id);
    res.json({
      message: 'Student updated successfully',
      student
    });
    
  } catch (error) {
    console.error('Update student error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// PUT transfer student to new instructor
router.put('/students/:id/transfer', async (req, res) => {
  try {
    const { newInstructorId } = req.body;
    
    if (!newInstructorId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'newInstructorId is required'
      });
    }
    
    // Verify new instructor exists and is active
    const instructorDoc = await db.collection('instructor').doc(newInstructorId).get();
    
    if (!instructorDoc.exists) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Instructor not found'
      });
    }
    
    const instructorData = instructorDoc.data();
    if (instructorData.status === 'inactive') {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Cannot transfer to inactive instructor'
      });
    }
    
    // Update student
    const studentRef = db.collection('students').doc(req.params.id);
    const studentDoc = await studentRef.get();
    
    if (!studentDoc.exists) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Student not found'
      });
    }
    
    if (!hasVerifiedEmail(studentDoc.data())) {
      return res.status(409).json({ message: 'The student must verify their email before instructor assignment.' });
    }
    const oldInstructorId = studentDoc.data().instructorid ?? studentDoc.data().instructorId ?? null;
    
    await db.runTransaction(async transaction => {
      const current = await transaction.get(studentRef);
      if (!current.exists || !hasVerifiedEmail(current.data())) throw new Error('Student account has changed.');
      const changed = (current.data().instructorid || current.data().instructorId) !== newInstructorId;
      if (changed) await releaseStudentEntry(db, transaction, current);
      transaction.update(studentRef, { instructorid: newInstructorId, updatedAt: new Date(),
        ...(changed && current.data().enrolledSyllabusId && { enrolledSyllabusId: null }) });
    });
    
    // Log transfer (would add to audit log collection)
    await db.collection('admin_audit_log').add({
      action: 'student_transfer',
      adminId: req.adminUser.id,
      studentId: req.params.id,
      oldInstructorId,
      newInstructorId,
      timestamp: new Date()
    });
    
    const student = await loadAdminStudentRecord(db, req.params.id);
    res.json({
      message: 'Student transferred successfully',
      student
    });
    
  } catch (error) {
    console.error('Transfer student error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// PATCH bulk update student status
router.patch('/students/bulk-status', async (req, res) => {
  try {
    const { studentIds, status } = req.body;
    
    if (!studentIds || !Array.isArray(studentIds) || studentIds.length === 0) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'studentIds array is required'
      });
    }
    
    if (!['active', 'inactive', 'pending'].includes(status)) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Invalid status'
      });
    }

    if (status === 'active') {
      const targets = await Promise.all(studentIds.map(id => db.collection('students').doc(id).get()));
      if (targets.some(target => target.exists && (target.data().emailVerifiedAt === null || needsRegistrationLink(target.data())))) {
        return res.status(409).json({ message: 'All selected students must verify their email before activation.' });
      }
    }
    
    // Update each student
    const batch = db.batch();
    
    for (const studentId of studentIds) {
      const studentRef = db.collection('students').doc(studentId);
      batch.update(studentRef, {
        status,
        updatedAt: new Date()
      });
    }
    
    await batch.commit();
    
    // Log bulk operation
    await db.collection('admin_audit_log').add({
      action: 'bulk_status_update',
      adminId: req.adminUser.id,
      studentIds,
      newStatus: status,
      count: studentIds.length,
      timestamp: new Date()
    });
    
    res.json({
      message: `Successfully updated ${studentIds.length} students to ${status}`,
      count: studentIds.length
    });
    
  } catch (error) {
    console.error('Bulk status update error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

// GET audit logs
router.get('/audit-logs', async (req, res) => {
  try {
    const { limit = 50, offset = 0 } = req.query;
    
    const snapshot = await db.collection('admin_audit_log')
      .orderBy('timestamp', 'desc')
      .limit(parseInt(limit))
      .offset(parseInt(offset))
      .get();
    
    const logs = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    
    res.json({ logs, count: logs.length });
    
  } catch (error) {
    console.error('Get audit logs error:', error);
    res.status(500).json({
      error: 'Server Error',
      message: error.message
    });
  }
});

export default router;
