<template>
  <div class="class-import" :aria-busy="busy">
    <div class="file-area">
      <div>
        <strong>Choose an Excel, CSV or text-based PDF file</strong>
        <p>Include student ID and full name. DNSC email is optional. Maximum 3 MB and {{ MAX_CLASS_SIZE }} students.</p>
        <a :href="templateUrl" download>Download CSV template</a>
      </div>
      <label class="action">
        <Upload :size="16" /> {{ reading ? 'Reading…' : 'Choose file' }}
        <input type="file" accept=".xlsx,.csv,.pdf" :disabled="busy" @change="previewFile" />
      </label>
    </div>
    <p>Students enroll automatically when their student ID matches and they verify their DNSC email. Include the official email to restrict enrollment to that address.</p>
    <p v-if="error" class="warning" role="alert">{{ error }}</p>
    <p v-if="skipped.length" class="warning" role="alert">
      Skipped {{ skipped.length }}. Check the student details and existing class assignments for {{ skipped.join(', ') }}.
    </p>
    <strong v-if="preview.length">Preview · {{ filename }} ({{ preview.length }})</strong>
    <div v-if="preview.length" class="roster-scroll" tabindex="0">
      <table aria-label="Class list preview">
        <thead><tr><th>Student ID</th><th>Full name</th><th>DNSC email</th></tr></thead>
        <tbody>
          <tr v-for="row in preview" :key="row.studentId">
            <td>{{ row.studentId }}</td><td>{{ row.name }}</td><td>{{ row.email || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <template v-if="preview.length">
      <p>Check the official IDs before importing. This adds or updates listed students and keeps existing enrollments.</p>
      <div class="actions">
        <button type="button" :disabled="busy" @click="discard">Cancel</button>
        <button class="action" type="button" :disabled="busy" @click="save">
          {{ saving ? 'Importing…' : 'Import class list' }}
        </button>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { Upload } from '@lucide/vue';
import { MAX_CLASS_SIZE, validateClassList } from '../../shared/classList.js';
import { uploadClassList } from '../api/firebaseApi.js';

const props = defineProps({ syllabusId: { type: String, required: true } });
const emit = defineEmits(['busy', 'imported']);
const templateUrl = import.meta.env.BASE_URL + 'class-list-template.csv';
const preview = ref([]), skipped = ref([]);
const error = ref(''), filename = ref('');
const saving = ref(false), reading = ref(false);
const busy = computed(() => saving.value || reading.value);
watch(busy, value => emit('busy', value), { flush: 'sync' });

function discard() {
  preview.value = [];
  skipped.value = [];
  filename.value = error.value = '';
}

async function previewFile(event) {
  const file = event.target.files[0];
  if (!file || busy.value) return;
  event.target.value = '';
  discard();
  reading.value = true;
  try {
    const { readClassList } = await import('../helpers/classListFile.js');
    preview.value = validateClassList(await readClassList(file));
    filename.value = file.name;
  } catch (failure) {
    error.value = failure.message || 'Check the file format and try again.';
  } finally { reading.value = false; }
}

async function save() {
  if (busy.value || !preview.value.length) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await uploadClassList(props.syllabusId, preview.value);
    const importedIds = preview.value.map(row => row.studentId).filter(id => !result.skipped.includes(id));
    discard();
    skipped.value = result.skipped;
    emit('imported', { ...result, importedIds });
  } catch (failure) {
    error.value = failure.message || 'Could not import this class list.';
  } finally { saving.value = false; }
}

</script>

<style scoped>
.class-import { display:grid; gap:14px; min-width:0; overflow-wrap:anywhere; }
.file-area, .actions { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.file-area { padding:18px; border:1px dashed #487995; background:#0c1e30; border-radius:10px; }
.file-area div { flex:1 1 20rem; }
p { margin:0; color:#bdd0e0; font-size:13px; }
.file-area p { margin:5px 0 8px; }
a, button { color:#90daff; font-size:13px; }
button, .action { display:inline-flex; gap:7px; align-items:center; font:inherit; cursor:pointer; background:none; border:none; }
.action { background:#1e5b8e; color:white; border:1px solid #4386b5; border-radius:8px; padding:10px 15px; position:relative; }
input { position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:pointer; }
.action:focus-within, button:focus-visible { outline:2px solid #7dd3fc; outline-offset:2px; }
.action:hover { background:#216ba2; }
button:disabled, .action:has(input:disabled) { opacity:.6; cursor:wait; }
.roster-scroll { min-width:0; overflow:auto; max-height:320px; border:1px solid #31506b; border-radius:9px; }
table { border-collapse:collapse; width:100%; min-width:540px; font-size:13px; text-align:left; background:#0c1e30; }
th, td { padding:10px 12px; border-bottom:1px solid #203c54; max-width:230px; }
th { position:sticky; top:0; background:#193751; color:#d1e5f5; }
td:first-child { white-space:nowrap; font-variant-numeric:tabular-nums; }
.actions { justify-content:flex-end; }
.warning { color:#ffc383; }
</style>
