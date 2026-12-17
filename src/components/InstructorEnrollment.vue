<template>
  <section class="enrollment-panel">
    <div class="enrollment-actions">
      <button class="enroll-button primary" type="button" :aria-expanded="open && bulk" :disabled="saving" @click="toggle(true)">
        <Upload :size="16" /> {{ open && bulk ? 'Close class list' : 'Upload class list' }}
      </button>
      <button class="enroll-button" type="button" :aria-expanded="open && !bulk" :disabled="saving" @click="toggle(false)">
        <UserPlus :size="16" /> {{ open && !bulk ? 'Close enrollment form' : 'Enroll a student' }}
      </button>
    </div>
    <p v-if="importSummary" class="import-summary success" role="status">{{ importSummary }}</p>
    <div v-if="open && bulk" class="enrollment-form">
      <label>
        <span>Subject</span>
        <select v-model="syllabusId" :disabled="loading || saving || !subjects.length">
          <option value="" disabled>{{ loading ? 'Loading subjects…' : 'Select a published subject' }}</option>
          <option v-for="item in subjects" :key="item.id" :value="item.id">{{ item.title }}</option>
        </select>
      </label>
      <p v-if="loadingError" class="warning" role="alert">
        {{ loadingError }} <button class="retry" type="button" @click="loadSubjects">Try again</button>
      </p>
      <p v-else-if="!loading && !subjects.length">Publish a subject in Syllabus Management to upload a class list.</p>
      <ClassListUpload v-else-if="subject && !loading" :key="syllabusId" :syllabus-id="syllabusId"
        @busy="saving = $event" @imported="finishImport" />
    </div>
    <div v-else-if="open" class="enrollment-form">
      <form class="lookup" role="search" aria-label="Registered student accounts" @submit.prevent="search()">
        <label>
          <span>Find a student</span>
          <input v-model="query" type="search" minlength="2" maxlength="254" autocomplete="off"
            placeholder="Name, student ID or registered email" required :disabled="saving" />
        </label>
        <button class="enroll-button primary" :disabled="saving || searching || query.trim().length < 2">
          <Search :size="16" /> {{ searching ? 'Searching…' : 'Search' }}
        </button>
      </form>
      <p v-if="!searched && !searching && !error" class="hint">Search across all instructors. Students must verify their email before enrollment.</p>
      <p v-if="searched && !matches.length" role="status">No student found. Check the spelling or ask the student to register first.</p>
      <ul v-if="matches.length" aria-label="Search results">
        <li v-for="student in matches" :key="student.id" :class="{ selected: selected?.id === student.id }">
          <div class="identity">
            <strong>{{ student.name }}</strong>
            <small>Student ID · {{ student.studentId || 'Unavailable' }}</small>
            <small v-if="student.email" class="student-email">{{ student.email }}</small>
          </div>
          <div class="badges">
            <span :class="student.verified ? 'verified' : 'warning'">{{ student.verified ? 'Verified' : 'Email not verified' }}</span>
            <span :class="{ enrolled: student.enrolled }">{{ student.enrolled ? 'Enrolled' : 'Not enrolled' }}</span>
          </div>
          <div class="owner"><small>Instructor</small><strong>{{ student.instructorName || 'Unassigned' }}</strong>
            <small v-if="student.subjectTitle">{{ student.subjectTitle }}</small>
          </div>
          <button v-if="student.canEnroll" type="button" class="enroll-button" :disabled="saving || selected?.id === student.id"
            @click="select(student)">{{ selected?.id === student.id ? 'Selected' : 'Select' }}</button>
          <small v-else-if="student.disabled" class="warning">Account disabled</small>
          <small v-else-if="!student.verified" class="warning">Verification required</small>
          <small v-else>{{ student.instructorName ? 'Assigned to another instructor' : 'Student ID required' }}</small>
        </li>
      </ul>
      <p v-if="more" class="hint">Showing the first 10 matches. Search by student ID or full email to narrow the results.</p>
      <form class="confirmation" @submit.prevent="submit">
        <label>
          <span>Subject</span>
          <select v-model="syllabusId" required :disabled="loading || saving" :title="subject?.title">
            <option value="" disabled>{{ loading ? 'Loading subjects…' : 'Select a subject' }}</option>
            <option v-for="item in subjects" :key="item.id" :value="item.id">{{ item.title }}</option>
          </select>
        </label>
        <template v-if="selected && !alreadyEnrolled">
          <label>
            <span>Confirm registered email</span>
            <input v-model.trim="email" type="email" maxlength="254" autocomplete="off"
              placeholder="student@dnsc.edu.ph" required :disabled="saving" />
          </label>
          <button class="enroll-button primary" type="submit" :disabled="loading || saving || !subject || !email">
            {{ saving ? 'Saving…' : selected.currentSubjectId ? 'Change subject' : 'Enroll student' }}
          </button>
        </template>
      </form>
      <p v-if="loadingError" class="warning" role="alert">
        {{ loadingError }} <button class="retry" type="button" @click="loadSubjects">Try again</button>
      </p>
      <p v-else-if="!loading && !subjects.length" role="status">Publish a subject in Syllabus Management to enroll students.</p>
      <p v-else-if="alreadyEnrolled && !message" class="hint">{{ selected.name }} is already enrolled in this subject.</p>
      <p v-else-if="selected?.currentSubjectId && subject && !alreadyEnrolled" class="warning">Changing subjects will replace {{ selected.name }}’s current subject assignment.</p>
      <p v-if="error" class="warning" role="alert">{{ error }}</p>
      <p v-if="message" class="success" role="status">{{ message }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Search, Upload, UserPlus } from '@lucide/vue';
import ClassListUpload from './ClassListUpload.vue';
import { enrollStudent, listLearningSyllabi, searchEnrollmentStudents } from '../api/firebaseApi.js';

const emit = defineEmits(['enrolled', 'subject-change', 'imported']);
const importSummary = ref('');
const open = ref(false);
const bulk = ref(false);
const loading = ref(false);
const saving = ref(false);
const subjects = ref([]);
const query = ref('');
const searching = ref(false);
const searched = ref(false);
const matches = ref([]);
const more = ref(false);
const selected = ref(null);
const email = ref('');
const syllabusId = ref('');
const loadingError = ref('');
const error = ref('');
const message = ref('');
const subject = computed(() => subjects.value.find(item => item.id === syllabusId.value));
const alreadyEnrolled = computed(() => selected.value?.enrolled && syllabusId.value &&
  selected.value.currentSubjectId === syllabusId.value);
let request;
watch([open, syllabusId], () => emit('subject-change', open.value ? syllabusId.value : ''));
watch(syllabusId, () => { message.value = importSummary.value = ''; });
watch(query, resetSearch, { flush: 'sync' });
onBeforeUnmount(() => request?.abort());

function resetSearch() {
  request?.abort();
  searching.value = searched.value = more.value = false;
  selected.value = null;
  matches.value = [];
  email.value = message.value = error.value = '';
}

function finishImport({ saved, enrolled, skipped, importedIds }) {
  importSummary.value = saved + ' saved to ' + subject.value.title + ' · ' + enrolled + ' newly enrolled';
  if (!skipped.length) open.value = false;
  if (saved) emit('imported', importedIds);
}

function toggle(upload) {
  importSummary.value = '';
  open.value = !open.value || bulk.value !== upload;
  bulk.value = upload;
  if (open.value) void loadSubjects();
  else {
    query.value = '';
    resetSearch();
  }
}

function select(student) {
  selected.value = student;
  email.value = query.value.includes('@') ? query.value.trim() : '';
  error.value = message.value = '';
}

async function search() {
  const term = query.value.trim();
  if (term.length < 2 || saving.value) return;
  resetSearch();
  request = new AbortController();
  const { signal } = request;
  searching.value = true;
  try {
    const result = await searchEnrollmentStudents(term, signal);
    if (signal.aborted) return;
    matches.value = result.students;
    more.value = result.more;
    searched.value = true;
    if (result.students.length === 1 && result.students[0].canEnroll) select(result.students[0]);
  } catch (failure) {
    if (!signal.aborted) error.value = failure.message || 'Search failed. Please try again.';
  } finally {
    if (!signal.aborted) searching.value = false;
  }
}

async function loadSubjects() {
  if (loading.value) return;
  loading.value = true;
  loadingError.value = '';
  try {
    const response = await listLearningSyllabi();
    subjects.value = response.syllabi.filter(item => item.published !== false);
    if (!subject.value) syllabusId.value = '';
    if (subjects.value.length === 1) syllabusId.value = subjects.value[0].id;
  } catch {
    loadingError.value = 'Could not load your subjects.';
    subjects.value = [];
    syllabusId.value = '';
  } finally {
    loading.value = false;
  }
}

async function submit() {
  const student = selected.value;
  if (!student?.canEnroll || alreadyEnrolled.value || saving.value || loading.value || !subject.value || !email.value) return;
  saving.value = true;
  error.value = message.value = '';
  try {
    const result = await enrollStudent({ accountId: student.id, studentId: student.studentId, email: email.value, syllabusId: syllabusId.value });
    Object.assign(student, { enrolled: true, instructorName: result.instructorName, currentSubjectId: syllabusId.value,
      subjectTitle: subject.value.title });
    message.value = student.name + ' is enrolled in ' + subject.value.title + '.';
    email.value = '';
    emit('enrolled');
  } catch (failure) {
    if (['ALREADY_ASSIGNED', 'EMAIL_NOT_VERIFIED'].includes(failure.code)) {
      saving.value = false;
      await search();
      return;
    }
    error.value = failure.message || 'Could not enroll the student.';
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.enrollment-panel { container-type:inline-size; min-width:0; margin:0 0 1rem; }
.enrollment-actions { display:flex; flex-wrap:wrap; gap:10px; }
.import-summary { margin-top:12px; font-size:14px; overflow-wrap:anywhere; }
.enrollment-form { display:grid; gap:14px; margin-top:12px; padding:16px; border:1px solid #27465e; border-radius:12px; background:#10283a; color:#eef7ff; font-size:14px; line-height:1.45; }
.enrollment-form * { box-sizing:border-box; min-width:0; }
form { display:grid; gap:12px; align-items:end; grid-template-columns:minmax(0,1fr) auto; }
.confirmation { grid-template-columns:minmax(0,1.35fr) minmax(0,1fr) auto; border-top:1px solid #29465e; padding-top:14px; }
.confirmation label:only-child { grid-column:1/-1; }
label, .identity, .owner { display:grid; gap:5px; }
label { color:#c5d7e5; }
input, select, .enroll-button { border:1px solid #36556d; border-radius:8px; color:#eef7ff; font:inherit; }
input, select { width:100%; min-height:44px; padding:6px 10px; background:#0c1c2c; text-overflow:ellipsis; }
.enroll-button { display:inline-flex; justify-content:center; align-items:center; gap:7px; min-height:38px; padding:6px 13px; background:#173750; color:#dff3ff; cursor:pointer; }
.primary { min-height:44px; background:#1e5b8e; }
.enroll-button:enabled:hover { background:#216ba2; }
.enroll-button:disabled { opacity:.6; cursor:default; }
:is(button, input, select):focus-visible { outline:2px solid #7dd3fc; outline-offset:2px; }
.retry { color:inherit; font:inherit; cursor:pointer; border:0; background:none; text-decoration:underline; }
p, ul { margin:0; padding:0; }
ul { display:grid; gap:8px; list-style:none; }
li { display:grid; grid-template-columns:1.55fr 1fr 1.35fr .8fr; gap:12px; align-items:center; padding:14px; border:1px solid #31506b; border-radius:10px; background:#0c1e30; }
li.selected { border-color:#429dd2; }
li > :last-child { justify-self:end; }
strong, small, p { overflow-wrap:anywhere; }
small, .hint { color:#aec3d9; font-size:13px; }
.student-email { color:#94d9ff; user-select:all; }
.badges { display:flex; flex-wrap:wrap; align-items:start; gap:6px; }
.badges span { padding:3px 8px; border-radius:6px; font-size:12px; background:#233850; color:#c4d4e5; }
.badges .enrolled { color:#94d9ff; background:#153953; }
.badges .verified, .success { color:#72efc0; }
.badges .verified { background:#103d36; }
.badges .warning, .warning { color:#ffc383; }
.badges .warning { background:#422e20; }
@container (max-width: 47rem) {
  li, .confirmation { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .confirmation button { grid-column:1/-1; }
}
@container (max-width: 32rem) {
  .enrollment-actions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
  .enrollment-actions .enroll-button { padding:6px; font-size:13px; }
  .lookup, li, .confirmation { grid-template-columns:minmax(0,1fr); }
  li > :last-child { justify-self:stretch; }
  .enrollment-form { padding:12px; }
}
</style>
