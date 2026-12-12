<template>
  <section class="activity-log" aria-label="Activity log">
    <form @submit.prevent="searchLogs">
      <label>Search <input v-model.trim="search" maxlength="120" placeholder="Name, ID, or action"></label>
      <label>Role
        <select v-model="role">
          <option value="">All roles</option><option value="student">Student</option>
          <option value="instructor">Instructor</option><option value="admin">Administrator</option>
        </select>
      </label>
      <label>Module
        <select v-model="module">
          <option value="">All modules</option><option v-for="name in modules" :key="name">{{ name }}</option>
        </select>
      </label>
      <button type="submit">Apply filters</button>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="loading" role="status">Loading activity…</p>
    <p v-else-if="!logs.length">{{ cursor ? 'No matches on this page. More activity is available.' : 'No activity matches these filters.' }}</p>
    <div v-if="logs.length" class="table-wrap">
      <table>
        <thead><tr><th scope="col">Date and time</th><th scope="col">User</th><th scope="col">Role</th><th scope="col">Action</th><th scope="col">Module</th><th scope="col">Details</th><th scope="col">Status</th></tr></thead>
        <tbody>
          <tr v-for="log in logs" :key="log.id">
            <td>{{ new Date(log.timestamp).toLocaleString() }}</td>
            <td>{{ log.userName || log.userId }}</td><td>{{ log.role }}</td><td>{{ log.action }}</td>
            <td>{{ log.module }}</td><td>{{ log.description }}<small v-if="log.targetId">{{ log.targetId }}</small></td>
            <td>{{ log.status }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <button v-if="cursor" type="button" :disabled="loading" @click="load(cursor)">Older activity</button>
    <button v-if="paged" type="button" :disabled="loading" @click="load()">Newest activity</button>
  </section>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { getActivityLogs } from '../../api/firebaseApi.js';

const modules = ['Accounts', 'Administration', 'Enrollment', 'Mission results', 'Missions', 'Progress', 'Quiz assignments',
  'Quiz results', 'Quiz submissions', 'Quizzes', 'Syllabus and lessons', 'Training attempts', 'Training modules'];
const role = ref('');
const module = ref('');
const search = ref('');
const logs = ref([]);
const cursor = ref(null);
const paged = ref(false);
const loading = ref(false);
const error = ref('');
let filters = {};
let request;

function searchLogs() {
  filters = { role: role.value, module: module.value, search: search.value };
  return load();
}

async function load(next = '') {
  request?.abort();
  const current = new AbortController();
  request = current;
  loading.value = true;
  error.value = '';
  try {
    const result = await getActivityLogs({ ...filters, cursor: next }, current.signal);
    if (current.signal.aborted) return;
    logs.value = result.logs;
    cursor.value = result.cursor;
    paged.value = Boolean(next);
  } catch (failure) {
    if (!current.signal.aborted) error.value = failure.message;
  } finally {
    if (!current.signal.aborted) loading.value = false;
  }
}

onMounted(searchLogs);
onBeforeUnmount(() => request?.abort());
</script>

<style scoped>
.activity-log { color: #e6f3ff; padding: 16px; background: #0f2940; border-radius: 12px; }
form { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; margin-bottom: 15px; }
label { display: grid; gap: 4px; }
input, select, button { background: #122e46; color: inherit; border: 1px solid #46718e; border-radius: 7px; padding: 8px; }
button { cursor: pointer; }
.table-wrap { overflow: auto; margin-bottom: 10px; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 8px; border-bottom: 1px solid #30506b; vertical-align: top; }
th { color: #b6e5f5; }
small { display: block; color: #a5bed1; }
</style>
