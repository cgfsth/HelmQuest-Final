/**
 * Firebase REST API Client
 * 
 * Provides a comprehensive interface for communicating between the Vue.js 
 * frontend and the Express.js backend with Firestore database integration.
 * 
 * This module handles all HTTP communication for:
 * - Authentication (students and instructors)
 * - Training modules and missions management
 * - Quiz creation, assignment, and grading
 * - Student enrollment and progress tracking
 * - Administrative operations
 * 
 * Error Handling:
 * - All API calls include standardized error handling
 * - Network errors are caught and re-thrown with context
 * - HTTP errors are parsed and provide meaningful messages
 * - Console logging for debugging API issues
 * 
 * Base URL Configuration:
 * - Development: http://localhost:3001/api/v1
 * - Production: VITE_API_BASE_URL set on the frontend host
 */

import { API_BASE_URL, loginTimeoutMs } from './loginConnection.js';
export { API_BASE_URL, warmLoginService } from './loginConnection.js';
let sessionToken = null;
let sessionEpoch = 0;

export function clearSession() {
  sessionToken = null;
  sessionEpoch++;
}

async function loginWithSession(endpoint, email, password, options = {}) {
  clearSession();
  const epoch = sessionEpoch;
  const response = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify({ email, password }), timeoutMs: loginTimeoutMs, ...options });
  if (epoch !== sessionEpoch) throw new DOMException('Session changed.', 'AbortError');
  sessionToken = response.sessionToken || null;
  return response;
}

export async function loginDemo(email, password, options = {}) {
  return loginWithSession('/auth/demo-login', email, password, options);
}

export function loginAdmin(email, password) {
  return loginWithSession('/auth/admin-login', email, password);
}

const emailPaths = {
  verify: '/students/confirm-email',
  'verify-instructor': '/auth/confirm-instructor-email',
  forgot: '/auth/forgot-password',
  reset: '/auth/reset-password'
};

export function submitAccountEmailAction(action, data, signal) {
  return apiFetch(emailPaths[action], {
    method: 'POST', body: JSON.stringify(data), signal, timeoutMs: loginTimeoutMs
  });
}

export function sessionHeaders() {
  return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
}

export function recordLogout() {
  if (sessionToken) void apiFetch('/activity/session-ended', { method: 'POST', keepalive: true }).catch(() => {});
}

export function getActivityLogs(filters, signal) {
  return apiFetch(`/activity/activity-logs?${new URLSearchParams(filters)}`, { signal, timeoutMs: 20_000 });
}

export function setNotificationRead(id, read) {
  return apiFetch(`/activity/notifications/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ read }), timeoutMs: 15_000
  });
}

export async function streamNotifications(signal, onUpdate) {
  const response = await fetch(`${API_BASE_URL}/activity/notifications/stream`, {
    headers: sessionHeaders(), signal, cache: 'no-store'
  });
  if (response.status === 401 || response.status === 403) return false;
  if (!response.ok || !response.body) throw new Error('The notification feed is unavailable.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return true;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) if (line) onUpdate(JSON.parse(line));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function changePassword(currentPassword, newPassword, options = {}) {
  const epoch = sessionEpoch;
  const result = await apiFetch('/auth/change-password', {
    method: 'POST', body: JSON.stringify({ currentPassword, newPassword }), timeoutMs: 20000, ...options,
  });
  if (epoch !== sessionEpoch || options.signal?.aborted) throw new DOMException('Session changed.', 'AbortError');
  if (result.sessionToken) sessionToken = result.sessionToken;
  return { message: result.message };
}

export function claimSimulationTour(alreadySeen = false, options = {}) {
  return apiFetch('/auth/simulation-tour', { method: 'POST', body: JSON.stringify({ alreadySeen }), ...options });
}

// The existing local admin dashboard acquires a server-verified session only
// when opening protected materials. Credentials remain in the login component.
export async function ensureLearningMaterialsSession(email, password, options = {}) {
  if (sessionToken) return;
  if (!email || !password) throw new Error('Please sign in again to access learning materials.');
  const epoch = sessionEpoch;
  const response = await apiFetch('/auth/demo-login', { method: 'POST', body: JSON.stringify({ email, password }), timeoutMs: 30000, ...options });
  if (epoch !== sessionEpoch || options.signal?.aborted) throw new DOMException('Session changed.', 'AbortError');
  if (!response.sessionToken) throw new Error('Please sign in again to access learning materials.');
  sessionToken = response.sessionToken;
}

const materialsPath = '/learning-materials';
const materialId = id => encodeURIComponent(id);
export function listLearningSyllabi(options = {}) {
  const { signal, instructorId = '', search = '' } = options;
  return apiFetch(`${materialsPath}/syllabi?${new URLSearchParams({ instructorId, search })}`, { signal, timeoutMs: 30000 });
}
export const getLearningSyllabus = (id, options = {}) => apiFetch(`${materialsPath}/syllabi/${materialId(id)}`, { timeoutMs: 30000, ...options });
export const getLearningCourse = (id, options = {}) => apiFetch(`${materialsPath}/syllabi/${materialId(id)}/course`, { timeoutMs: 30000, ...options });
export const saveModuleMission = (syllabusId, moduleId, fields, options = {}) => apiFetch(`${materialsPath}/syllabi/${materialId(syllabusId)}/modules/${materialId(moduleId)}/missions`, { method: 'POST', body: JSON.stringify(fields), timeoutMs: 30000, ...options });
export const recordLearningActivity = (id, fields = {}, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/progress`, { method: 'POST', body: JSON.stringify(fields), timeoutMs: 20000, ...options });
export const launchLearningActivity = (id, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/launch`, { method: 'POST', body: '{}', timeoutMs: 30000, ...options });
export const submitLearningQuiz = (id, answers, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/submit-quiz`, { method: 'POST', body: JSON.stringify({ answers }), timeoutMs: 30000, ...options });
export const completeLearningSimulation = (id, fields, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/complete-simulation`, { method: 'POST', body: JSON.stringify(fields), timeoutMs: 30000, ...options });
export const submitLearningLessonTask = (id, fields, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/lesson-task`, { method: 'POST', body: JSON.stringify(fields), timeoutMs: 30000, ...options });
export const getLearningMissionQuiz = (id, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/mission-quiz`, { timeoutMs: 30000, ...options });
export const submitLearningMissionQuiz = (id, fields, options = {}) => apiFetch(`${materialsPath}/activities/${materialId(id)}/mission-quiz`, { method: 'POST', body: JSON.stringify(fields), timeoutMs: 30000, ...options });
export const reorderLearningActivities = (id, fields, options = {}) => apiFetch(`${materialsPath}/syllabi/${materialId(id)}/activity-order`, { method: 'POST', body: JSON.stringify(fields), timeoutMs: 30000, ...options });
const materialEndpoint = kind => kind === 'activity' ? 'activities' : kind === 'module' ? 'modules' : 'syllabi';
export const getMaterialsInstructors = (options = {}) => apiFetch(`${materialsPath}/instructors`, { timeoutMs: 30000, ...options });
export const deleteLearningMaterial = (kind, id, revision, { cascade = false, deleteRecords = false, ...options } = {}) => apiFetch(`${materialsPath}/${materialEndpoint(kind)}/${materialId(id)}`, { method: 'DELETE', body: JSON.stringify({ revision, ...(cascade ? { cascade: true } : {}), ...(deleteRecords ? { deleteRecords: true } : {}) }), timeoutMs: 60000, ...options });
export const reorderLearningModules = (id, ids, revision, options = {}) => apiFetch(`${materialsPath}/syllabi/${materialId(id)}/reorder`, { method: 'POST', body: JSON.stringify({ ids, revision }), timeoutMs: 30000, ...options });
export const retryMaterialsCleanup = (options = {}) => apiFetch(`${materialsPath}/cleanup`, { method: 'POST', body: '{}', timeoutMs: 60000, ...options });

export async function getLearningPdf(kind, id, { signal } = {}) {
  const response = await fetch(`${API_BASE_URL}${materialsPath}/${materialEndpoint(kind)}/${materialId(id)}/pdf`, {
    headers: sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}, signal, cache: 'no-store',
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || 'Unable to open this PDF.');
  return new Uint8Array(await response.arrayBuffer());
}

export function saveLearningMaterial({ kind, id, syllabusId, fields, file, onProgress, signal }) {
  const endpoint = id ? `/${materialEndpoint(kind)}/${materialId(id)}`
    : kind === 'module' || kind === 'activity' ? `/syllabi/${materialId(syllabusId)}/${materialEndpoint(kind)}` : '/syllabi';
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Upload cancelled.', 'AbortError'));
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = (fn, value) => { signal?.removeEventListener('abort', abort); fn(value); };
    xhr.open(id ? 'PUT' : 'POST', `${API_BASE_URL}${materialsPath}${endpoint}`);
    if (sessionToken) xhr.setRequestHeader('Authorization', `Bearer ${sessionToken}`);
    xhr.timeout = 180000;
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress?.(Math.round(event.loaded / event.total * 100)); };
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); } catch { data = {}; }
      xhr.status >= 200 && xhr.status < 300 ? finish(resolve, data) : finish(reject, new Error(data.message || 'The document could not be saved.'));
    };
    xhr.onerror = () => finish(reject, new Error('Connection lost. Refresh the materials before retrying.'));
    xhr.ontimeout = () => finish(reject, new Error('The upload timed out. Refresh the materials before retrying.'));
    xhr.onabort = () => finish(reject, new DOMException('Upload cancelled. Refresh before retrying.', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) if (value !== undefined && value !== null) data.append(key, String(value));
    if (file) data.append('file', file);
    xhr.send(data);
  });
}

export async function getInstructorOverview(instructorId, syllabusId = '') {
  const query = syllabusId ? '?' + new URLSearchParams({ syllabusId }) : '';
  return apiFetch(`/instructors/${encodeURIComponent(instructorId)}/overview${query}`, { timeoutMs: 30000 });
}
export async function getInstructorStudentManagement(instructorId, options = {}) {
  return apiFetch(`/instructors/${encodeURIComponent(instructorId)}/student-management`, { timeoutMs: 20000, ...options });
}
export async function getInstructorStudentRecord(instructorId, studentId, options = {}) {
  return apiFetch(`/instructors/${encodeURIComponent(instructorId)}/students/${encodeURIComponent(studentId)}/training-record`, { timeoutMs: 20000, ...options });
}

/**
 * Generic fetch wrapper with comprehensive error handling
 * 
 * Provides standardized HTTP communication with:
 * - Automatic JSON content-type headers
 * - Consistent error parsing and reporting
 * - Centralized logging for debugging
 * - Promise-based interface
 * 
 * @param {string} endpoint - API endpoint path (e.g., '/auth/instructor-login')
 * @param {Object} options - Fetch options (method, body, headers, etc.)
 * @returns {Promise<Object>} Parsed JSON response
 * @throws {Error} Network errors or HTTP error responses
 */
async function apiFetch(endpoint, options = {}) {
  const { timeoutMs = 0, signal: externalSignal, ...requestOptions } = options;
  const timeoutController = timeoutMs > 0 ? new AbortController() : null;
  let timeoutId = null;
  let timedOut = false;
  let forwardAbort = null;

  if (timeoutController) {
    if (externalSignal?.aborted) timeoutController.abort(externalSignal.reason);
    else if (externalSignal) {
      forwardAbort = () => timeoutController.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
    timeoutId = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, timeoutMs);
  }

  try {
    const url = `${API_BASE_URL}${endpoint}`;
    const response = await fetch(url, {
      ...requestOptions,
      headers: {
        'Content-Type': 'application/json',
        ...sessionHeaders(),
        ...requestOptions.headers,
      },
      signal: timeoutController?.signal ?? externalSignal,
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: response.statusText }));
      throw Object.assign(new Error(error.message || `API Error: ${response.status}`), {
        code: error.code, status: response.status
      });
    }

    return await response.json();
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error(`Request timed out after ${timeoutMs}ms`);
      timeoutError.name = 'TimeoutError';
      console.error(`API Error [${endpoint}]:`, timeoutError);
      throw timeoutError;
    }
    if (error?.name !== 'AbortError') console.error(`API Error [${endpoint}]:`, error);
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (externalSignal && forwardAbort) externalSignal.removeEventListener('abort', forwardAbort);
  }
}

// =============================================================================
// TRAINING MODULES API
// =============================================================================

export async function createModule(moduleData) {
  return apiFetch('/modules', {
    method: 'POST',
    body: JSON.stringify(moduleData),
  });
}

export async function updateModule(moduleId, moduleData) {
  return apiFetch(`/modules/${moduleId}`, {
    method: 'PUT',
    body: JSON.stringify(moduleData),
  });
}

export async function getAllModules() {
  return apiFetch('/modules');
}

export async function getModule(moduleId) {
  return apiFetch(`/modules/${moduleId}`);
}

export async function deleteModule(moduleId) {
  return apiFetch(`/modules/${moduleId}`, {
    method: 'DELETE',
  });
}

// =============================================================================
// QUIZZES API
// =============================================================================

export async function createQuiz(quizData) {
  return apiFetch('/quizzes', {
    method: 'POST',
    body: JSON.stringify(quizData),
  });
}

export async function updateQuiz(quizId, quizData) {
  return apiFetch(`/quizzes/${quizId}`, {
    method: 'PUT',
    body: JSON.stringify(quizData),
  });
}

export async function getAllQuizzes() {
  return apiFetch('/quizzes');
}

export async function getQuiz(quizId) {
  return apiFetch(`/quizzes/${quizId}`);
}

export async function getQuizByModuleId(moduleId) {
  return apiFetch(`/quizzes/by-module/${moduleId}`);
}

export async function deleteQuiz(quizId) {
  return apiFetch(`/quizzes/${quizId}`, {
    method: 'DELETE',
  });
}

export async function deleteQuizSubmissions(quizId) {
  return apiFetch(`/quizzes/${quizId}/submissions`, {
    method: 'DELETE',
  });
}

export async function deleteQuizScores(quizId) {
  return apiFetch(`/quiz-scores/${quizId}/scores`, {
    method: 'DELETE',
  });
}

export async function saveQuizScore(scoreData) {
  return apiFetch('/quiz-scores', {
    method: 'POST',
    body: JSON.stringify(scoreData),
    timeoutMs: 15000,
  });
}

export async function assignQuiz(assignmentData) {
  return apiFetch('/quizzes/assign', {
    method: 'POST',
    body: JSON.stringify(assignmentData),
  });
}

export async function createQuizAssignment(assignmentData) {
  return apiFetch('/quiz-assignments', {
    method: 'POST',
    body: JSON.stringify(assignmentData),
  });
}

export async function submitQuiz(submissionData) {
  const quizId = submissionData.quizId;
  if (!quizId) {
    throw new Error('quizId is required for quiz submission');
  }
  return apiFetch(`/quizzes/${quizId}/submit`, {
    method: 'POST',
    body: JSON.stringify(submissionData),
  });
}

export async function gradeQuiz(submissionId) {
  return apiFetch(`/quizzes/grade/${submissionId}`, {
    method: 'POST',
  });
}

export async function getQuizResults(filters = {}) {
  const params = new URLSearchParams(filters);
  return apiFetch(`/quizzes/results?${params}`);
}

// =============================================================================
// STUDENTS API
// =============================================================================

export async function createStudent(studentData) {
  return apiFetch('/students/signup', {
    method: 'POST',
    body: JSON.stringify(studentData),
    timeoutMs: loginTimeoutMs,
  });
}

export function searchEnrollmentStudents(query, signal) {
  return apiFetch('/students/enrollment-search', {
    method: 'POST', body: JSON.stringify({ query }), signal, timeoutMs: 20000
  });
}

export function getClassList(syllabusId) {
  return apiFetch('/students/class-list?' + new URLSearchParams({ syllabusId }), { timeoutMs: 30000 });
}
export function uploadClassList(syllabusId, rows) {
  return apiFetch('/students/class-list', { method: 'POST', body: JSON.stringify({ syllabusId, rows }), timeoutMs: 60000 });
}
export function removeClassEntry(syllabusId, studentId) {
  return apiFetch('/students/class-list', { method: 'DELETE', body: JSON.stringify({ syllabusId, studentId }) });
}

export function enrollStudent(enrollment) {
  return apiFetch('/students/enroll', { method: 'POST', body: JSON.stringify(enrollment), timeoutMs: 20000 });
}

/**
 * Authenticate student against Firestore
 * @param {string} identifier - Registered email or student ID
 * @param {string} password - Plain text password
 * @returns {Promise} Resolves to student data or rejects with error
 */
export async function loginStudent(identifier, password, options = {}) {
  clearSession();
  const account = identifier.includes('@') ? { email: identifier } : { studentId: identifier.trim().toUpperCase() };
  return apiFetch('/students/login', { method: 'POST', body: JSON.stringify({ ...account, password }), timeoutMs: loginTimeoutMs, ...options });
}

export function sendStudentVerificationEmail(idToken, verificationToken) {
  return apiFetch('/students/send-verification', {
    method: 'POST', headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ verificationToken }), timeoutMs: loginTimeoutMs
  });
}

export async function finishStudentLogin(idToken, verificationToken) {
  const epoch = sessionEpoch;
  const response = await apiFetch('/students/session', {
    method: 'POST', headers: { Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ verificationToken }), timeoutMs: loginTimeoutMs
  });
  if (epoch !== sessionEpoch) throw new DOMException('Session changed.', 'AbortError');
  if (!response.sessionToken || !['pending', 'active'].includes(response.student?.status)) {
    throw new Error('Unable to sign in. Please try again.');
  }
  sessionToken = response.sessionToken;
  return response;
}

export function checkMyEnrollment() {
  return apiFetch('/students/me/enrollment', { cache: 'no-store', timeoutMs: loginTimeoutMs });
}

/**
 * Authenticate instructor against Firestore database
 * 
 * Handles authentication for instructors created through the admin panel.
 * This method communicates with the backend /auth/instructor-login endpoint
 * which validates credentials against the Firestore instructor collection.
 * 
 * Email Pattern Requirements:
 * - Expected: @helmquest.edu.ph (Firestore-managed instructors)
 * - Demo accounts (@helmquest.local) are handled by frontend logic first
 * 
 * Authentication Process:
 * 1. Sends credentials to backend API endpoint
 * 2. Backend queries Firestore by email
 * 3. Backend validates instructor status (must be 'active')
 * 4. Backend compares password using bcrypt
 * 5. Returns instructor profile data on success
 * 
 * Error Scenarios:
 * - Invalid credentials: Promise rejects with 401 error
 * - Inactive account: Promise rejects with 403 error
 * - Network issues: Promise rejects with network error
 * - Server errors: Promise rejects with 500 error
 * 
 * @param {string} email - Instructor email (should end with @helmquest.edu.ph)
 * @param {string} password - Plain text password (will be hashed by backend)
 * @returns {Promise<Object>} Resolves to instructor profile data
 * @throws {Error} Authentication failures, network errors, or server errors
 * 
 * @example
 * try {
 *   const result = await loginInstructor('prof@helmquest.edu.ph', 'password123');
 *   console.log('Login successful:', result.instructor);
 * } catch (error) {
 *   console.error('Login failed:', error.message);
 * }
 */
export async function loginInstructor(email, password, options = {}) {
  return loginWithSession('/auth/instructor-login', email, password, options);
}

export async function getPendingStudents(instructorId = null) {
  const params = instructorId ? `?instructorId=${instructorId}` : '';
  return apiFetch(`/students/pending${params}`);
}

export async function approveStudent(studentId, instructorId) {
  return apiFetch(`/students/${studentId}/approve`, {
    method: 'PUT',
    body: JSON.stringify({ instructorId }),
  });
}

export async function rejectStudent(studentId) {
  return apiFetch(`/students/${studentId}/reject`, {
    method: 'PUT',
  });
}

export async function updateStudent(studentId, studentData) {
  return apiFetch(`/students/${studentId}`, {
    method: 'PUT',
    body: JSON.stringify(studentData),
  });
}

export async function getAllStudents(instructorId = null) {
  const params = instructorId ? `?instructorId=${instructorId}` : '';
  return apiFetch(`/students${params}`);
}

export function getLeaderboard({ signal } = {}) {
  return apiFetch('/students/leaderboard', { signal, timeoutMs: 20000 });
}

export async function getStudent(studentId) {
  return apiFetch(`/students/${studentId}`);
}

export async function deleteStudent(studentId) {
  return apiFetch(`/students/${studentId}`, {
    method: 'DELETE',
  });
}

// =============================================================================
// INSTRUCTORS API
// =============================================================================

export async function getAllInstructors() {
  return apiFetch('/instructors');
}

export async function getInstructor(instructorId) {
  return apiFetch(`/instructors/${instructorId}`);
}

export async function getInstructorStudents(instructorId) {
  return apiFetch(`/instructors/${instructorId}/students`);
}

// =============================================================================
// MISSIONS (Navigation Missions) API
// =============================================================================

export async function createMission(missionData) {
  return apiFetch('/missions', {
    method: 'POST',
    body: JSON.stringify(missionData),
  });
}

export async function updateMission(missionId, missionData) {
  return apiFetch(`/missions/${missionId}`, {
    method: 'PUT',
    body: JSON.stringify(missionData),
  });
}

export async function getAllMissions(moduleId = null) {
  const params = moduleId ? `?moduleId=${moduleId}` : '';
  return apiFetch(`/missions${params}`, { timeoutMs: 20000 });
}

export async function getMission(missionId) {
  return apiFetch(`/missions/${missionId}`);
}

export async function deleteMission(missionId) {
  return apiFetch(`/missions/${missionId}`, {
    method: 'DELETE',
  });
}

export async function deleteMissionScores(missionId) {
  return apiFetch(`/missions/${missionId}/scores`, {
    method: 'DELETE',
  });
}

// =============================================================================
// MISSION ATTEMPTS API
// =============================================================================

export async function recordAttempt(attemptData) {
  return apiFetch('/attempts', {
    method: 'POST',
    body: JSON.stringify(attemptData),
  });
}

export async function getStudentAttempts(studentId) {
  return apiFetch(`/attempts?studentId=${encodeURIComponent(studentId)}`);
}

export async function getMissionAttempts(missionId) {
  return apiFetch(`/attempts?missionId=${encodeURIComponent(missionId)}`);
}

// =============================================================================
// PROGRESS API
// =============================================================================

export async function getStudentProgress(studentId) {
  return apiFetch(`/progress/student/${studentId}`);
}

export async function updateModuleProgress(progressData) {
  return apiFetch('/progress/module', {
    method: 'POST',
    body: JSON.stringify(progressData),
  });
}

export async function getCourseSettings() {
  return apiFetch('/progress/course-settings');
}

export async function updateCourseSettings(settings) {
  return apiFetch('/progress/course-settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  });
}

// =============================================================================
// TRAINING RECORDS API
// =============================================================================

/**
 * Fetch mission scores for a specific student
 * @param {string} studentId - The student's ID
 * @returns {Promise<Object>} Response containing scores array and count
 */
export async function getMissionScores(studentId, options = {}) {
  return apiFetch(`/mission-scores/${studentId}`, { timeoutMs: 20000, ...options });
}

/**
 * Fetch quiz scores for a specific student (from quiz_score collection)
 * @param {string} studentId - The student's ID
 * @returns {Promise<Object>} Response containing scores array and count
 */
export async function getQuizScores(studentId, options = {}) {
  return apiFetch(`/quiz-scores/${encodeURIComponent(studentId)}`, { timeoutMs: 15000, ...options });
}

/**
 * Fetch quiz submissions for a specific student (legacy - from quiz_submissions collection)
 * @param {string} studentId - The student's ID
 * @returns {Promise<Object>} Response containing submissions array and count
 */
export async function getQuizSubmissions(studentId) {
  return apiFetch(`/quiz-submissions/student/${studentId}`);
}
