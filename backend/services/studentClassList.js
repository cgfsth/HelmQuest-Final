import { validAccountEmail } from './accountSecurity.js';

export const normalizeStudentId = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
export const validStudentId = value => value.length > 0 && value.length <= 64 && !/[\r\n,]/.test(value);
export const validSchoolEmail = email => validAccountEmail(email) && email.endsWith('@dnsc.edu.ph');
export const isEnrollmentCourse = (course, instructorId) => !!instructorId && course?.status === 'active' &&
  course.published !== false && course.instructorId === instructorId && !!course.storagePath &&
  typeof course.title === 'string' && !!course.title.trim();
