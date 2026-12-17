<template>
  <section class="enrollment" aria-labelledby="enrollment-title">
    <div class="heading">
      <BookOpen :size="25" aria-hidden="true" />
      <h2 id="enrollment-title">No subjects yet</h2>
    </div>
    <p>No class list has matched your account yet. Share your student ID and registered email with your instructor for manual enrollment.</p>
    <dl>
      <div><dt>Student ID</dt><dd>{{ student.studentId || 'Unavailable' }}</dd></div>
      <div><dt>Registered email</dt><dd>{{ student.email }}</dd></div>
    </dl>
    <button type="button" :disabled="checking" @click="check">
      <RefreshCw :size="16" aria-hidden="true" /> {{ checking ? 'Checking…' : 'Check enrollment' }}
    </button>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="waiting" role="status">Your instructor hasn’t assigned a subject yet. Check again after enrollment.</p>
  </section>
</template>

<script setup>
import { ref } from 'vue';
import { BookOpen, RefreshCw } from '@lucide/vue';
import { checkMyEnrollment } from '../api/firebaseApi.js';

defineProps({ student: { type: Object, required: true } });
const emit = defineEmits(['enrolled']);
const checking = ref(false);
const waiting = ref(false);
const error = ref('');

async function check() {
  if (checking.value) return;
  checking.value = true;
  waiting.value = false;
  error.value = '';
  try {
    const result = await checkMyEnrollment();
    if (result.enrolled) emit('enrolled', result);
    else waiting.value = true;
  } catch (failure) {
    error.value = failure.status ? failure.message : 'Unable to check enrollment. Please try again.';
  } finally {
    checking.value = false;
  }
}
</script>

<style scoped>
.enrollment {
  display: grid;
  justify-items: start;
  gap: 18px;
  max-width: 720px;
  padding: clamp(18px, 3vw, 32px);
  border: 1px solid #2b4962;
  border-radius: 16px;
  background: #102539;
  color: #f1f7ff;
}
.heading, button { display: flex; align-items: center; gap: 10px; }
.heading svg { color: #7dd3fc; }
h2, p, dl, dd { margin: 0; }
h2 { font-size: 1.35rem; }
p { color: #b9cde0; font-size: .95rem; line-height: 1.6; }
dl { width: 100%; display: grid; gap: 16px; grid-template-columns: 1fr 2fr; padding: 18px 0; border-block: 1px solid #29435a; }
dt { font-size: .8rem; color: #a5bed5; }
dd { margin-top: 6px; overflow-wrap: anywhere; font-weight: 600; user-select: all; }
button { justify-content: center; min-height: 44px; padding: 10px 16px; border: 1px solid #397bb1; border-radius: 9px; background: #175787; color: white; font: inherit; font-weight: 600; cursor: pointer; }
button:hover { background: #20699f; }
button:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 4px; }
button:disabled { cursor: wait; opacity: .7; }
[role="alert"] { color: #fca5a5; }
@media (max-width: 600px) {
  dl { grid-template-columns: minmax(0, 1fr); }
  button { width: 100%; }
}
</style>
