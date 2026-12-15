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
        <select v-model="syllabusId" required :disabled="loading || saving"
          :title="subjects.find(subject => subject.id === syllabusId)?.title">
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
  </section>
</template>

<script setup>
import { ref, watch } from 'vue';
import { enrollStudent, listLearningSyllabi } from '../api/firebaseApi.js';

const emit = defineEmits(['enrolled', 'subject-change']);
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
watch([open, syllabusId], () => emit('subject-change', open.value ? syllabusId.value : ''));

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
  } catch (failure) {
    error.value = failure.message || 'Could not enroll the student.';
  } finally {
    saving.value = false;
  }
}

</script>

<style scoped>
.enrollment-panel { container-type: inline-size; min-width: 0; margin: 0 0 1rem; }
.enrollment-form {
  display: grid;
  grid-template-columns: minmax(0, .7fr) minmax(0, 1fr) minmax(0, 1.65fr) auto;
  gap: .75rem;
  align-items: end;
  margin-top: .75rem;
  padding: .875rem;
  border: 1px solid #27465e;
  border-radius: .75rem;
  background: #10283a;
}
.enrollment-form label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .375rem;
  font-size: .875rem;
  color: #c5d7e5;
}
.enrollment-form :is(input, select, .enroll-submit) {
  box-sizing: border-box;
  min-width: 0;
  min-height: 2.75rem;
}
.enrollment-form input,
.enrollment-form select {
  width: 100%;
  padding: .375rem .625rem;
  border: 1px solid #36556d;
  border-radius: .5rem;
  background: #0c1c2c;
  color: #eef7ff;
  font: inherit;
}
.enrollment-form select { text-overflow: ellipsis; }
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
@container (max-width: 52rem) {
  .enrollment-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 30rem) {
  .enrollment-form { grid-template-columns: minmax(0, 1fr); }
}
</style>
