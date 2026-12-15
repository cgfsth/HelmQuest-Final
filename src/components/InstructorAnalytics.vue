<script setup>
import { computed, ref, watch } from 'vue';
import { Users, CircleCheck, RotateCcw, Crosshair, ClipboardCheck, ChartPie, RefreshCw,
  ChartBar, LifeBuoy, Trophy, ArrowUpRight, Clock, UserPlus, Ship, BookOpen, ChevronDown } from '@lucide/vue';

const props = defineProps({
  overview: Object, subject: String, loading: Boolean, error: String
});
defineEmits(['refresh', 'subject', 'records', 'students', 'leaderboard']);
const percent = value => value == null ? '—' : value + '%';
const metrics = computed(() => {
  const d = props.overview;
  return [
    [Users, 'Enrolled Students', d.totalStudents, 'Active accounts', 'blue'],
    [CircleCheck, 'Students Passed', d.studentsPassed, 'At least one mission passed', 'green'],
    [RotateCcw, 'Needs Retry', d.studentsNeedingRetry, 'Students with failed missions', 'orange'],
    [Crosshair, 'Avg. Mission Score', percent(d.averageMissionScore), 'Recorded mission results', 'cyan'],
    [ClipboardCheck, 'Avg. Quiz Score', percent(d.averageQuizScore), 'Latest result per quiz', 'purple'],
    [ChartPie, 'Completion Rate', percent(d.completionRate), d.completed + ' / ' + d.totalPossibleCompletions + ' missions passed', 'green']
  ];
});
const groups = [
  { key: 'passed', label: 'Passed, no retries', hint: 'Passed at least one mission and has no failed missions to retry.', color: 'var(--green)' },
  { key: 'retry', label: 'Needs retry', hint: 'Has at least one failed mission, even if others passed.', color: 'var(--orange)' },
  { key: 'notStarted', label: 'Not started', hint: 'Has no recorded mission attempts.', color: 'var(--slate)' }
];
const selectedGroup = ref('');
const selectedMission = ref('');
const expanded = ref(false);
watch(() => props.overview, () => {
  selectedGroup.value = '';
  selectedMission.value = '';
  expanded.value = false;
});
const missions = computed(() => props.overview.missionProgress.slice(0, expanded.value ? undefined : 6));
const breakdown = computed(() => {
  let offset = 0;
  return groups.map(group => {
    const count = props.overview.progress[group.key];
    const size = props.overview.totalStudents ? count / props.overview.totalStudents * 100 : 0;
    const segment = { ...group, count, size, offset };
    offset += size;
    return segment;
  });
});
const selected = computed(() => breakdown.value.find(group => group.key === selectedGroup.value));
function toggleGroup(key) {
  selectedGroup.value = selectedGroup.value === key ? '' : key;
}
function missionLabel(mission) {
  return mission.passed + ' passed · ' + mission.failed + ' failed · ' + mission.notStarted + ' not attempted';
}
const dateFormat = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
});
const eventIcons = { Enrollment: UserPlus, Mission: Ship, Quiz: BookOpen };
</script>

<template>
  <div class="analytics" :aria-busy="loading">
    <div class="toolbar">
      <label>
        <span>Subject</span>
        <select :value="subject" :disabled="loading" @change="$emit('subject', $event.target.value)">
          <option value="">All subjects</option>
          <option v-for="item in overview?.subjects" :key="item.id" :value="item.id">{{ item.title }}</option>
        </select>
      </label>
      <button class="action refresh" type="button" :disabled="loading" @click="$emit('refresh')">
        <RefreshCw :size="15" /> {{ loading ? 'Refreshing…' : 'Refresh' }}
      </button>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <p v-if="loading && !overview" role="status" class="empty">Loading class progress…</p>
    <template v-if="overview && overview.syllabusId === subject">
      <div class="metrics">
        <article v-for="[icon, label, value, detail, tone] in metrics" :key="label" class="dashboard-stat-card panel">
          <span class="icon" :class="tone"><component :is="icon" :size="21" /></span>
          <div><h3>{{ label }}</h3><strong class="dashboard-stat-number">{{ value }}</strong><small>{{ detail }}</small></div>
        </article>
      </div>
      <div class="charts">
        <section class="panel">
          <h2><ChartBar /> Mission Performance</h2>
          <div class="legend">
            <span><i class="green"></i>Passed</span>
            <span><i class="orange"></i>Failed</span>
            <span><i class="slate"></i>Not attempted</span>
          </div>
          <p v-if="!overview.missionProgress.length" class="empty">No missions in this selection.</p>
          <p v-else-if="!overview.totalStudents" class="empty">No enrolled students yet.</p>
          <template v-else>
            <button v-for="mission in missions" :key="mission.id" type="button" class="mission-bar"
              :title="mission.name + ' · ' + missionLabel(mission)" :aria-expanded="selectedMission === mission.id"
              :aria-label="mission.name + ' · ' + missionLabel(mission)"
              @click="selectedMission = selectedMission === mission.id ? '' : mission.id">
              <span class="mission-name">{{ mission.name }}</span>
              <span class="track" aria-hidden="true">
                <span v-if="mission.total" class="green" :style="{ width: mission.passed / mission.total * 100 + '%' }"></span>
                <span v-if="mission.total" class="orange" :style="{ width: mission.failed / mission.total * 100 + '%' }"></span>
                <span v-if="mission.total" class="slate" :style="{ width: mission.notStarted / mission.total * 100 + '%' }"></span>
              </span>
              <strong>{{ mission.total ? mission.percentage + '%' : '—' }}</strong>
              <small v-if="selectedMission === mission.id">{{ missionLabel(mission) }}</small>
            </button>
            <button v-if="overview.missionProgress.length > 6" class="link expand" type="button" :aria-expanded="expanded"
              @click="expanded = !expanded">
              {{ expanded ? 'Show fewer missions' : 'View all ' + overview.missionProgress.length + ' missions' }} <ChevronDown :size="15" />
            </button>
          </template>
        </section>

        <section class="panel">
          <h2><ChartPie /> Student Progress</h2>
          <div class="ring-layout">
            <div class="ring">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="50" stroke="#233950" />
                <circle v-for="group in breakdown" :key="group.key" cx="60" cy="60" r="50" pathLength="100"
                  :stroke="group.color" :stroke-dasharray="group.size + ' 100'" :stroke-dashoffset="-group.offset"
                  :opacity="selected && selected.key !== group.key ? .22 : 1" @click="toggleGroup(group.key)" />
              </svg>
              <div aria-live="polite"><strong>{{ selected ? selected.count : overview.totalStudents }}</strong>
                <small>{{ selected ? selected.label : 'Students' }}</small></div>
            </div>
            <div class="groups">
              <button v-for="group in breakdown" :key="group.key" type="button" :aria-pressed="selectedGroup === group.key"
                @click="toggleGroup(group.key)">
                <i :style="{ background: group.color }"></i>{{ group.label }}
                <strong>{{ group.count }}</strong><small>{{ Math.round(group.size) }}%</small>
              </button>
            </div>
          </div>
          <small class="explain">{{ selected?.hint || 'Each student appears once. A failed mission puts them in Needs retry.' }}</small>
        </section>
      </div>

      <div class="lists">
        <section class="panel">
          <header><h2><LifeBuoy /> Needs Attention</h2>
            <button type="button" class="link" @click="$emit('students')">View students <ArrowUpRight :size="14" /></button>
          </header>
          <p v-if="!overview.attention.length" class="empty">{{ overview.totalStudents ? 'No students need attention right now.' : 'No enrolled students yet.' }}</p>
          <div class="line" v-for="student in overview.attention" :key="student.id">
            <div class="person"><b>{{ student.name }}</b>
              <small :class="{ warning: student.failedMissions }">{{ student.failedMissions ? student.failedMissions + (student.failedMissions === 1 ? ' mission needs retry' : ' missions need retry') : 'No mission attempts yet' }}</small>
            </div>
            <button type="button" class="action" :aria-label="'View records for ' + student.name" @click="$emit('records', student)">View records</button>
          </div>
          <small v-if="overview.attentionTotal > overview.attention.length">Showing {{ overview.attention.length }} of {{ overview.attentionTotal }} students</small>
        </section>
        <section class="panel">
          <header><h2><Trophy /> Top Performing Students</h2></header>
          <small>Ranked by total XP</small>
          <p v-if="!overview.topStudents.length" class="empty">No enrolled students yet.</p>
          <div class="line" v-for="(student, index) in overview.topStudents" :key="student.id">
            <span class="place" :class="'place-' + index">{{ index + 1 }}</span>
            <div class="person"><b>{{ student.name }}</b><small>{{ student.rank }}</small></div>
            <strong class="xp">{{ student.xp.toLocaleString() }} XP</strong>
          </div>
          <button type="button" class="link" @click="$emit('leaderboard')">View full leaderboard <ArrowUpRight :size="15" /></button>
        </section>
      </div>
      <section class="panel activities">
        <h2><Clock /> Recent Activities</h2>
        <p v-if="!overview.recentResults.length" class="empty">No recorded enrollments or results yet.</p>
        <div class="line" v-for="event in overview.recentResults" :key="event.type + event.id">
          <span class="icon" :class="{ blue: event.type === 'Mission', purple: event.type === 'Quiz', green: event.type === 'Enrollment' }">
            <component :is="eventIcons[event.type]" :size="17" />
          </span>
          <div class="person"><b>{{ event.studentName }}</b><small>{{ event.type }} · {{ event.title }}</small></div>
          <span class="outcome" :class="{ warning: event.passed === false }">
            {{ event.type === 'Enrollment' ? 'Enrolled' : (event.score == null ? '' : percent(event.score) + ' · ') + (event.passed == null ? 'Submitted' : event.passed ? 'Passed' : 'Failed') }}
          </span>
          <time :datetime="event.completedAt || undefined">{{ event.completedAt ? dateFormat.format(new Date(event.completedAt)) : 'Date unavailable' }}</time>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.analytics {
  --green:#42d9ac; --orange:#ffad65; --slate:#738ba8; --sky:#6bcfff;
  --muted:#a3b6ce; --edge:#293f58;
  container-type:inline-size; color:#eef6ff; font-size:14px; line-height:1.4; padding-bottom:48px;
}
.analytics * { box-sizing:border-box; }
.toolbar, label, header, h2, .line, .icon, .action, .link, .legend, .legend span { display:flex; align-items:center; gap:9px; }
.toolbar, header { justify-content:space-between; flex-wrap:wrap; }
.toolbar { margin-bottom:16px; }
label { min-width:0; flex:1; color:var(--muted); font-weight:600; }
button, select { font:inherit; color:inherit; border:none; background:none; padding:0; cursor:pointer; }
button:focus-visible, select:focus-visible { outline:2px solid var(--sky); outline-offset:3px; }
button:disabled, select:disabled { opacity:.65; cursor:wait; }
select, .action { border:1px solid #365976; border-radius:8px; padding:8px 12px; background:#102336; color:#edf7ff; }
select { min-width:0; max-width: min(100%, 390px); text-overflow:ellipsis; }
.action, .link { color:var(--sky); font-size:12px; font-weight:600; flex-shrink:0; gap:5px; }
.action { background:#102d45; border-color:#255276; }
.refresh { font-size:13px; padding:9px 14px; gap:8px; }
.action:hover, .groups button:hover, .groups button[aria-pressed=true], .mission-bar:hover { background:#19354e; }
.link:hover { text-decoration:underline; }
.panel { background:#101f32; border:1px solid var(--edge); border-radius:14px; padding:20px; min-width:0; }
.metrics, .charts, .lists { display:grid; gap:14px; margin-bottom:16px; }
.metrics { grid-template-columns:repeat(3,minmax(0,1fr)); }
.charts { grid-template-columns:minmax(0,1.45fr) minmax(0,1fr); }
.lists { grid-template-columns:repeat(2,minmax(0,1fr)); }
.dashboard-stat-card { display:flex; gap:14px; align-items:center; padding:16px 18px; }
.dashboard-stat-number { display:block; margin:3px 0; font-size:26px; letter-spacing:-.6px; line-height:1.15; }
.icon, .place { display:grid; place-items:center; width:42px; height:42px; border-radius:12px; flex-shrink:0; }
.blue { color:#72baff; background:#173658; }
.cyan { color:#5fdef3; background:#103949; }
.purple { color:#b7a0ff; background:#302950; }
.green { color:var(--green); background:#103c3b; }
.orange { color:var(--orange); background:#402e26; }
h2,h3 { margin:0; font-size:16px; font-weight:650; }
h2 svg { color:var(--sky); width:18px; height:18px; flex-shrink:0; }
h3 { font-size:13px; color:#c5d6e9; }
small, time, .legend, .empty { font-size:12px; color:var(--muted); }
small { display:block; }
.legend { margin:16px 0 10px; gap:14px; flex-wrap:wrap; }
.legend span { gap:6px; }
i { display:inline-block; width:9px; height:9px; border-radius:3px; }
.track .green, i.green { background:var(--green); }
.track .orange, i.orange { background:var(--orange); }
.track .slate, i.slate { background:var(--slate); }
.mission-bar { display:grid; width:100%; align-items:center; grid-template-columns:minmax(0,1fr) minmax(0,1.2fr) 40px; gap:8px 12px; border-radius:5px; padding:9px 0; text-align:left; font-size:12px; }
.mission-bar strong { text-align:right; }
.mission-bar small { grid-column:1/-1; color:var(--sky); }
.mission-name { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mission-bar[aria-expanded=true] .mission-name { white-space:normal; overflow-wrap:anywhere; }
.track { background:#26394e; border-radius:4px; height:12px; overflow:hidden; display:flex; }
.expand { margin-top:12px; }
.expand[aria-expanded=true] svg { transform:rotate(180deg); }
.ring-layout { display:grid; gap:12px; margin:12px 0; }
.ring { position:relative; width:146px; margin:auto; }
.ring svg { width:100%; display:block; transform:rotate(-90deg); fill:none; stroke-width:14px; }
.ring circle:not(:first-child) { cursor:pointer; }
.ring div { position:absolute; inset:0; display:grid; align-content:center; justify-items:center; pointer-events:none; }
.ring strong { font-size:26px; }
.groups button { display:grid; grid-template-columns:auto 1fr 24px 44px; width:100%; border-radius:6px; align-items:center; gap:8px; padding:6px; font-size:13px; text-align:left; }
.groups strong,.groups small { text-align:right; }
.explain { font-size:11px; }
.line { min-height:60px; gap:12px; padding:11px 0; border-bottom:1px solid #23374c; }
.line:last-of-type { border-bottom:0; }
.person { min-width:0; flex:1; overflow-wrap:anywhere; font-size:13px; }
.person small { margin-top:3px; }
header, .activities h2 { margin-bottom:8px; }
.place { width:29px; height:29px; border-radius:50%; font-weight:700; }
.place-0 { color:#ffda78; background:#463921; }
.place-1 { color:#d0deef; background:#2a3e56; }
.place-2 { color:#ffb785; background:#422f2c; }
.xp { color:var(--sky); font-size:13px; }
.line + .link { margin-top:11px; }
.activities .icon { width:34px; height:34px; border-radius:10px; }
.outcome { color:var(--green); font-weight:600; font-size:12px; }
.warning { color:var(--orange); }
time { min-width:170px; text-align:right; }
.error { color:#ffb2a8; }
@container (max-width: 830px) {
  .dashboard-stat-card { gap:9px; padding:13px; }
  .dashboard-stat-card .icon { width:32px; height:32px; }
  .charts { grid-template-columns:minmax(0,1.3fr) minmax(0,1fr); }
  .mission-bar { grid-template-columns:1fr auto; gap:5px; }
  .track { grid-column:1/-1; grid-row:2; height:9px; }
}
@container (max-width: 690px) {
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .charts, .lists { grid-template-columns:minmax(0,1fr); }
  .ring-layout { grid-template-columns:auto 1fr; align-items:center; }
  .activities .line { display:grid; grid-template-columns:auto 1fr auto; gap:5px 9px; }
  time { grid-column:2/-1; text-align:left; min-width:0; }
  .activities .icon { grid-row:1/3; }
}
@container (max-width: 460px) {
  .metrics, .charts, .lists { gap:9px; margin-bottom:10px; }
  .panel { padding:14px; }
  .dashboard-stat-card { align-items:start; flex-direction:column; padding:12px; }
  .ring-layout { grid-template-columns:1fr; }
  .toolbar label { display:grid; gap:5px; }
  .toolbar { align-items:end; }
  .refresh { padding:9px; }
  .legend { gap:9px; }
  .activities .line { grid-template-columns:auto minmax(0,1fr); }
  .activities .icon { grid-row:1/4; align-self:start; }
  .outcome { grid-column:2; }
  .action { padding:8px; }
  .line { gap:8px; }
}
</style>
