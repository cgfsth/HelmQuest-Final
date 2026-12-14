<template>
  <section class="enrollment-panel">
    <button class="enroll-button" type="button" :aria-expanded="open" @click="toggle">
      {{ open ? 'Close enrollment form' : 'Enroll a student' }}
    </button>
    <form v-if="open" class="enrollment-form" :aria-busy="saving || loading" @submit.prevent="submit">
      <p>Use the student ID and email from their HelmQuest registration.</p>
      <label>
        <span>Student ID</span>
        <input v-model.trim="studentId" type="text" maxlength="64" autocomplete="off" required :disabled="saving" />
      </label>
      <label>
        <span>Email address</span>
        <input v-model.trim="email" type="email" maxlength="254" placeholder="student@example.com" required :disabled="saving" />
      </label>
      <label>
        <span>Subject</span>
        <select v-model="syllabusId" required :disabled="loading || saving">
          <option value="" disabled>{{ loading ? 'Loading subjects…' : 'Select a subject' }}</option>
          <option v-for="subject in subjects" :key="subject.id" :value="subject.id">{{ subject.title }}</option>
        </select>
      </label>
      <button class="enroll-button enroll-submit" type="submit" :disabled="loading || saving || !subjects.length">
        {{ saving ? 'Enrolling…' : 'Enroll student' }}
      </button>
      <p v-if="loadingError" class="enroll-error" role="alert">
        {{ loadingError }}
        <button class="enroll-retry" type="button" @click="loadSubjects">Try again</button>
      </p>
      <p v-else-if="!loading && !subjects.length" role="status">Publish a subject in Syllabus Management to enroll students.</p>
      <p v-if="error" class="enroll-error" role="alert">{{ error }}</p>
      <p v-if="message" class="enroll-success" role="status">{{ message }}</p>
    </form>
    <div v-if="open && syllabusId" class="class-list">
      <div class="class-list-heading">
        <h3>Class list</h3>
        <button class="enroll-retry" type="button" :disabled="rosterLoading" @click="loadRoster">Refresh</button>
      </div>
      <p v-if="rosterLoading" role="status">Loading class list…</p>
      <p v-else-if="rosterError" class="enroll-error" role="alert">{{ rosterError }}</p>
      <p v-else-if="!roster.length">No students added to this subject yet.</p>
      <div v-else class="class-list-table">
        <table>
          <thead><tr><th>Student ID</th><th>Email address</th><th>Status</th></tr></thead>
          <tbody>
            <tr v-for="student in roster" :key="student.email + student.studentId">
              <td>{{ student.studentId }}</td><td>{{ student.email }}</td><td>{{ student.status }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<script setup>
import { ref, watch } from 'vue';
import { enrollStudent, getCourseClassList, listLearningSyllabi } from '../api/firebaseApi.js';

const emit = defineEmits(['enrolled']);
const open = ref(false);
const loading = ref(false);
const saving = ref(false);
const subjects = ref([]);
const studentId = ref('');
const email = ref('');
const syllabusId = ref('');
const loadingError = ref('');
const error = ref('');
const message = ref('');
const roster = ref([]);
const rosterError = ref('');
const rosterLoading = ref(false);
let rosterRequest = 0;

watch([open, syllabusId], () => void loadRoster());

function toggle() {
  open.value = !open.value;
  if (open.value) void loadSubjects();
}

async function loadSubjects() {
  if (loading.value) return;
  loading.value = true;
  loadingError.value = '';
  try {
    const response = await listLearningSyllabi();
    subjects.value = response.syllabi.filter(subject => subject.published !== false);
    if (!subjects.value.some(subject => subject.id === syllabusId.value)) syllabusId.value = '';
    if (subjects.value.length === 1) syllabusId.value = subjects.value[0].id;
  } catch {
    loadingError.value = 'Could not load your subjects.';
    subjects.value = [];
  } finally {
    loading.value = false;
  }
}

async function submit() {
  if (saving.value || loading.value || !syllabusId.value) return;
  saving.value = true;
  error.value = '';
  message.value = '';
  try {
    const result = await enrollStudent({ studentId: studentId.value, email: email.value, syllabusId: syllabusId.value });
    message.value = result.message;
    studentId.value = email.value = '';
    emit('enrolled');
    void loadRoster();
  } catch (failure) {
    error.value = failure.message || 'Could not enroll the student.';
  } finally {
    saving.value = false;
  }
}

async function loadRoster() {
  const request = ++rosterRequest;
  const subject = syllabusId.value;
  rosterError.value = '';
  rosterLoading.value = open.value && !!subject;
  if (!rosterLoading.value) return;
  try {
    const result = await getCourseClassList(subject);
    if (request === rosterRequest) roster.value = result.students;
  } catch (failure) {
    if (request === rosterRequest) rosterError.value = failure.message || 'Could not load the class list.';
  } finally {
    if (request === rosterRequest) rosterLoading.value = false;
  }
}
</script>

<style scoped>
.enrollment-panel { margin: 0 0 1rem; }
.enrollment-form {
  display: grid;
  grid-template-columns: minmax(115px, .75fr) minmax(170px, 1fr) minmax(190px, 1.25fr) auto;
  gap: .75rem;
  align-items: end;
  margin-top: .75rem;
  padding: .875rem;
  border: 1px solid #27465e;
  border-radius: .75rem;
  background: #10283a;
}
.enrollment-form label { display: grid; gap: .375rem; font-size: .875rem; color: #c5d7e5; }
.enrollment-form input,
.enrollment-form select {
  width: 100%;
  min-height: 2.375rem;
  padding: .375rem .625rem;
  border: 1px solid #36556d;
  border-radius: .5rem;
  background: #0c1c2c;
  color: #eef7ff;
  font: inherit;
}
.enroll-button {
  min-height: 2.375rem;
  padding: .375rem .75rem;
  border: 1px solid #386589;
  border-radius: .5rem;
  background: #173750;
  color: #dff3ff;
  font: inherit;
  cursor: pointer;
}
.enroll-submit { background: #1e5b8e; }
.enroll-button:disabled { opacity: .55; cursor: default; }
.enroll-retry { color: inherit; text-decoration: underline; background: none; border: 0; cursor: pointer; }
.enrollment-form p { grid-column: 1 / -1; margin: 0; font-size: .875rem; }
.enroll-error { color: #fca5a5; }
.enroll-success { color: #a7ebcd; }
.class-list { margin-top: .75rem; color: #c5d7e5; font-size: .875rem; }
.class-list-heading { display: flex; align-items: center; justify-content: space-between; gap: .75rem; }
.class-list h3 { margin: 0 0 .5rem; color: #eef7ff; font-size: 1rem; }
.class-list p { margin: .375rem 0; }
.class-list-table { overflow-x: auto; }
.class-list table { width: 100%; border-collapse: collapse; text-align: left; }
.class-list :is(th, td) { padding: .5rem .625rem; border-bottom: 1px solid #27465e; }
@media (max-width: 900px) {
  .enrollment-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 520px) {
  .enrollment-form { grid-template-columns: minmax(0, 1fr); }
}
</style>
