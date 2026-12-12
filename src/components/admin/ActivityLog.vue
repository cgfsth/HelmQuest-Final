<template>
  <section class="activity-log" aria-label="Activity log">
    <form class="activity-filters" aria-label="Filter activity logs" @submit.prevent="searchLogs">
      <label class="search-field">
        <span>Search activity</span>
        <span class="input-wrap">
          <Search :size="17" aria-hidden="true" />
          <input v-model.trim="search" type="search" maxlength="120" placeholder="Search by name, ID, or action">
        </span>
      </label>
      <label>
        <span>Role</span>
        <span class="select-wrap">
          <select v-model="role" @change="searchLogs">
            <option value="">All roles</option>
            <option value="student">Student</option>
            <option value="instructor">Instructor</option>
            <option value="admin">Administrator</option>
          </select>
          <ChevronDown :size="15" aria-hidden="true" />
        </span>
      </label>
      <label>
        <span>Module</span>
        <span class="select-wrap">
          <select v-model="module" @change="searchLogs">
            <option value="">All modules</option>
            <option v-for="name in modules" :key="name">{{ name }}</option>
          </select>
          <ChevronDown :size="15" aria-hidden="true" />
        </span>
      </label>
      <div class="filter-actions">
        <button class="button primary" type="submit">Apply filters</button>
        <button class="button secondary" type="button" :disabled="!canReset" @click="resetFilters">Reset</button>
      </div>
    </form>

    <div class="activity-results" :aria-busy="loading">
      <div v-if="loading" class="activity-state" role="status">
        <LoaderCircle class="spinner" :size="23" aria-hidden="true" />
        <p>Loading activity…</p>
      </div>
      <div v-else-if="error" class="activity-state" role="alert">
        <CircleAlert :size="23" aria-hidden="true" />
        <p>{{ error }}</p>
        <button class="button secondary" type="button" @click="load(failedPage)">Try again</button>
      </div>
      <div v-else-if="!rows.length" class="activity-state" role="status">
        <SearchX v-if="hasFilters" :size="23" aria-hidden="true" />
        <ClipboardList v-else :size="23" aria-hidden="true" />
        <p>{{ hasFilters ? 'No matching activity on this page' : 'No activity recorded yet' }}</p>
        <small v-if="cursor">Check older activity for more results.</small>
        <small v-else-if="hasFilters">Try a different search or clear the filters.</small>
      </div>
      <table v-else class="activity-table" role="table" aria-label="Recorded system activity">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">Date &amp; time</th>
            <th scope="col" role="columnheader">User</th>
            <th scope="col" role="columnheader">Action</th>
            <th scope="col" role="columnheader">Details</th>
            <th scope="col" role="columnheader">Status</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          <tr v-for="log in rows" :key="log.id" role="row">
            <td class="date-cell" role="cell">
              <time v-if="log.date" :datetime="log.date.iso">
                <strong>{{ log.date.day }}</strong>
                <small>{{ log.date.time }}</small>
              </time>
              <span v-else>—</span>
            </td>
            <td class="user-cell" role="cell">
              <span class="user-identity">
                <span class="initials" :data-role="log.role" aria-hidden="true">{{ log.initials }}</span>
                <span class="cell-stack">
                  <strong :title="log.userId">{{ log.actor }}</strong>
                  <small>{{ log.roleLabel }}</small>
                </span>
              </span>
            </td>
            <td class="action-cell" role="cell">
              <span class="cell-stack">
                <strong>{{ log.action }}</strong>
                <small v-if="log.module">{{ log.module }}</small>
              </span>
            </td>
            <td class="details-cell" role="cell">
              <span>{{ log.description || '—' }}</span>
              <small v-if="log.targetId" class="target-id" :title="log.targetId">ID {{ log.targetId }}</small>
            </td>
            <td class="status-cell" role="cell">
              <span v-if="log.status" class="status-badge" :data-tone="log.tone">{{ log.status }}</span>
              <span v-else>—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer v-if="!loading && !error && (rows.length || paged || cursor)" class="activity-footer">
      <span aria-live="polite">{{ rows.length }} {{ rows.length === 1 ? 'record' : 'records' }} on this page</span>
      <nav v-if="paged || cursor" aria-label="Activity pages">
        <button v-if="paged" class="button secondary" type="button" @click="load()">
          <ArrowLeft :size="15" aria-hidden="true" /> Newest activity
        </button>
        <button v-if="cursor" class="button secondary" type="button" @click="load(cursor)">
          Older activity <ArrowRight :size="15" aria-hidden="true" />
        </button>
      </nav>
    </footer>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ArrowLeft, ArrowRight, ChevronDown, CircleAlert, ClipboardList, LoaderCircle, Search, SearchX } from '@lucide/vue';
import { getActivityLogs } from '../../api/firebaseApi.js';

const modules = ['Accounts', 'Administration', 'Enrollment', 'Mission results', 'Missions', 'Progress', 'Quiz assignments',
  'Quiz results', 'Quiz submissions', 'Quizzes', 'Syllabus and lessons', 'Training attempts', 'Training modules'];
const roleLabels = { admin: 'Administrator', instructor: 'Instructor', student: 'Student' };
const statusTones = {
  success: 'positive', approved: 'positive', passed: 'positive',
  pending: 'review', 'needs review': 'review',
  failed: 'negative', rejected: 'negative'
};
const dayFormat = new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', second: '2-digit' });

const role = ref('');
const module = ref('');
const search = ref('');
const logs = ref([]);
const appliedFilters = ref({});
const canReset = computed(() => Boolean(role.value || module.value || search.value || appliedFilters.value.search));
const hasFilters = computed(() => Object.values(appliedFilters.value).some(Boolean));
const cursor = ref(null);
const paged = ref(false);
const loading = ref(true);
const error = ref('');
const failedPage = ref('');
let request;

const rows = computed(() => logs.value.map(log => {
  const actor = String(log.userName || log.userId || '').trim() || 'Unknown user';
  const stamp = log.timestamp ? new Date(log.timestamp) : null;
  return {
    ...log,
    actor,
    initials: actor.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase(),
    roleLabel: roleLabels[log.role] || log.role || 'Unknown role',
    date: stamp && Number.isFinite(stamp.getTime())
      ? { iso: stamp.toISOString(), day: dayFormat.format(stamp), time: timeFormat.format(stamp) }
      : null,
    tone: statusTones[String(log.status || '').toLowerCase()] || 'neutral'
  };
}));

function searchLogs() {
  appliedFilters.value = { role: role.value, module: module.value, search: search.value };
  return load();
}

function resetFilters() {
  role.value = '';
  module.value = '';
  search.value = '';
  return searchLogs();
}

async function load(next = '') {
  request?.abort();
  const current = new AbortController();
  request = current;
  loading.value = true;
  error.value = '';
  try {
    const result = await getActivityLogs({ ...appliedFilters.value, cursor: next }, current.signal);
    if (current.signal.aborted) return;
    logs.value = result.logs;
    cursor.value = result.cursor;
    paged.value = Boolean(next);
  } catch (failure) {
    if (current.signal.aborted) return;
    failedPage.value = next;
    error.value = failure.message;
  } finally {
    if (!current.signal.aborted) loading.value = false;
  }
}

onMounted(searchLogs);
onBeforeUnmount(() => request?.abort());
</script>

<style scoped>
.activity-log {
  --line: #243951;
  --muted: #a1b5cc;
  container-type: inline-size;
  min-width: 0;
  color: #e6eff9;
  background: #101f32;
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: 0 12px 36px #030a1630;
  font-size: .88rem;
}
.activity-filters {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) minmax(130px, .42fr) minmax(145px, .52fr) auto;
  align-items: end;
  gap: 12px;
  padding: 18px 20px;
  border-bottom: 1px solid var(--line);
}
.activity-filters label { display: grid; min-width: 0; gap: 6px; color: #b9cce2; font-size: .76rem; font-weight: 650; }
.input-wrap, .select-wrap { position: relative; display: flex; align-items: center; }
.input-wrap svg, .select-wrap svg { position: absolute; color: #8ca8c2; pointer-events: none; }
.input-wrap svg { left: 12px; }
.select-wrap svg { right: 12px; }
.activity-filters input, .activity-filters select {
  min-width: 0;
  width: 100%;
  height: 42px;
  box-sizing: border-box;
  color: #e6eff9;
  background: #0c182a;
  border: 1px solid #304962;
  border-radius: 9px;
  font: inherit;
  font-size: .83rem;
  font-weight: 500;
}
.activity-filters input { padding: 0 11px 0 37px; }
.activity-filters input::placeholder { color: #91a5bc; }
.activity-filters select { appearance: none; color-scheme: dark; padding: 0 32px 0 12px; text-overflow: ellipsis; }
.activity-filters :is(input, select):focus-visible, .button:focus-visible {
  outline: 2px solid #7cdbff;
  outline-offset: 2px;
}
.filter-actions, .activity-footer nav { display: flex; flex-wrap: wrap; gap: 8px; }
.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 42px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 9px;
  font: inherit;
  font-size: .8rem;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.primary { color: #082539; background: #80d9fc; }
.primary:hover { background: #a9e9ff; }
.secondary { color: #c2d4e8; background: #142740; border-color: #30465f; }
.secondary:hover:not(:disabled) { background: #1b3552; }
.button:disabled { opacity: .5; cursor: default; }

.activity-table { width: 100%; border-collapse: collapse; table-layout: fixed; text-align: left; }
.activity-table th {
  padding: 12px 10px;
  color: var(--muted);
  background: #0c192c;
  font-size: .71rem;
  font-weight: 750;
  letter-spacing: .055em;
  text-transform: uppercase;
}
.activity-table th:first-child { width: 15%; }
.activity-table th:nth-child(2) { width: 23%; }
.activity-table th:nth-child(3) { width: 19%; }
.activity-table th:last-child { width: 14%; }
.activity-table td { padding: 14px 10px; border-top: 1px solid var(--line); vertical-align: middle; overflow-wrap: anywhere; }
.activity-table tbody tr:nth-child(even) { background: #132239; }
.activity-table tbody tr:hover { background: #192e46; }
.cell-stack, .date-cell time { display: grid; min-width: 0; gap: 3px; }
.date-cell time { font-variant-numeric: tabular-nums; }
.activity-table strong { color: #eef5fd; font-weight: 700; }
.activity-table small { color: var(--muted); font-size: .76rem; }
.user-identity { display: flex; align-items: center; gap: 10px; }
.initials {
  display: grid;
  flex: none;
  place-items: center;
  width: 32px;
  height: 32px;
  color: #a8e4f9;
  background: #153b53;
  border-radius: 10px;
  font-size: .72rem;
  font-weight: 750;
}
.initials[data-role="admin"] { color: #dfcfff; background: #382855; }
.initials[data-role="instructor"] { color: #b9dcff; background: #223c62; }
.details-cell { color: #c5d4e7; line-height: 1.45; }
.target-id { display: block; margin-top: 3px; }
.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  max-width: 100%;
  box-sizing: border-box;
  padding: 3px 8px;
  color: #c0d3e9;
  background: #1e3450;
  border-radius: 7px;
  font-size: .73rem;
  font-weight: 750;
  line-height: 1.2;
}
.status-badge::before { content: ''; flex: none; width: 6px; height: 6px; background: currentColor; border-radius: 50%; }
.status-badge[data-tone="positive"] { color: #9ceccb; background: #14372f; }
.status-badge[data-tone="review"] { color: #f8d89a; background: #443416; }
.status-badge[data-tone="negative"] { color: #ffc3c8; background: #452732; }

.activity-state { display: grid; justify-items: center; gap: 8px; min-height: 140px; place-content: center; padding: 20px; color: #9ab8d5; text-align: center; }
.activity-state p { margin: 0; color: #e1eefb; font-weight: 650; }
.activity-state .button { margin-top: 4px; }
.spinner { animation: spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
.activity-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  min-height: 55px;
  padding: 9px 20px;
  border-top: 1px solid var(--line);
  box-sizing: border-box;
  color: var(--muted);
  font-size: .78rem;
}
.activity-footer .button { min-height: 34px; }

@container (min-width: 731px) {
  .activity-table :is(th, td):first-child { padding-left: 20px; }
  .activity-table :is(th, td):last-child { padding-right: 20px; }
}
@container (max-width: 730px) {
  .activity-filters { grid-template-columns: repeat(2, minmax(0, 1fr)) auto; }
  .search-field { grid-column: 1 / -1; }
  .user-identity { gap: 7px; }
  .initials { width: 27px; height: 27px; }
}
@container (max-width: 620px) {
  .activity-table, .activity-table tbody { display: block; }
  .activity-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .activity-table tbody tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "user status" "action date" "details details";
    align-items: start;
    gap: 12px 14px;
    padding: 14px;
  }
  .activity-table tbody tr + tr { border-top: 1px solid var(--line); }
  .activity-table td { min-width: 0; border: 0; padding: 0; }
  .date-cell { grid-area: date; text-align: right; }
  .user-cell { grid-area: user; }
  .action-cell { grid-area: action; }
  .activity-table .details-cell { grid-area: details; padding-top: 9px; border-top: 1px solid var(--line); }
  .status-cell { grid-area: status; justify-self: end; }
  .activity-footer { padding-inline: 14px; }
}
@container (max-width: 485px) {
  .activity-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 14px; }
  .filter-actions { grid-column: 1 / -1; }
  .filter-actions .primary { flex: 1; }
}
</style>
