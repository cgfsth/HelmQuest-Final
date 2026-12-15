import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Vue from 'vue';
import { compile } from '@vue/compiler-dom';
import { renderToString } from '@vue/server-renderer';
import { useLeaderboard } from '../src/helpers/useLeaderboard.js';
import { loginInstructor, getLeaderboard, clearSession } from '../src/api/firebaseApi.js';

const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const rankings = [
  { id: 'other', name: 'Other Cadet', instructor: 'Lee', xp: 500, rank: 'Ordinary Seaman', inMyClass: false },
  { id: 'mine', name: 'My Cadet', instructor: 'Theo', xp: 0, rank: 'Deck Cadet', inMyClass: true }
];

test('one authenticated call populates both tabs in the instructor and student portals', async () => {
  const originalFetch = globalThis.fetch;
  const scope = Vue.effectScope();
  try {
    globalThis.fetch = async () => Response.json({ sessionToken: 'test-session' });
    await loginInstructor('instructor@example.test', 'sample');
    let requests = 0;
    globalThis.fetch = async (url, options) => {
      requests++;
      assert.match(url, /\/students\/leaderboard$/);
      assert.equal(options.headers.Authorization, 'Bearer test-session');
      return Response.json({ instructorName: 'Theo', rankings });
    };
    for (const role of ['instructor', 'student']) {
      const currentUser = Vue.ref({ id: role === 'student' ? 'mine' : 'teacher' });
      const view = scope.run(() => useLeaderboard(currentUser, Vue.ref(role), getLeaderboard));
      const start = source.indexOf(role === 'student' ? '<!-- Leaderboards Section -->' : '<!-- Leaderboards Section (Instructor) -->');
      const template = source.slice(start, source.indexOf('</section>', start) + 10);
      const render = new Function('Vue', compile(template, { mode: 'function', prefixIdentifiers: true }).code)(Vue);
      const html = () => renderToString(Vue.createSSRApp({ render, setup: () => ({
        ...view, currentUser, instructorTab: 'leaderboards', hubTab: 'leaderboards'
      }) }));
      await view.fetchLeaderboardData();
      const myClass = await html();
      assert.match(myClass, /Students under Theo/);
      assert.match(myClass, /My Cadet/);
      assert.match(myClass, /0 XP/);
      assert.doesNotMatch(myClass, /Other Cadet/);
      view.leaderboardTab.value = 'global';
      const all = await html();
      assert.ok(all.includes('Other Cadet') && all.indexOf('Other Cadet') < all.indexOf('My Cadet'));
      if (role === 'student') assert.match(all, /#2 of 2/);
      else assert.match(all, /Lee/);
    }
    assert.equal(requests, 2);
  } finally {
    clearSession();
    globalThis.fetch = originalFetch;
    scope.stop();
  }
});

test('failed, empty, and stale leaderboard responses are distinct across account changes', async () => {
  const currentUser = Vue.ref({ id: 'teacher' });
  let respond;
  const view = useLeaderboard(currentUser, Vue.ref('instructor'), () => new Promise((resolve, reject) => {
    respond = { resolve, reject };
  }));
  let pending = view.fetchLeaderboardData();
  assert.match(view.leaderboardMessage.value, /Loading/);
  respond.reject(new Error('offline'));
  await pending;
  assert.match(view.leaderboardError.value, /try again/i);
  pending = view.fetchLeaderboardData();
  respond.resolve({ rankings: [] });
  await pending;
  assert.equal(view.leaderboardError.value, '');
  assert.match(view.leaderboardMessage.value, /No active students/);
  pending = view.fetchLeaderboardData();
  currentUser.value = { id: 'new' };
  respond.resolve({ rankings });
  await pending;
  assert.deepEqual(view.globalLeaderboard.value, []);
});

test('My Class and All Students use the same centered Rank and Total XP columns', () => {
  assert.doesNotMatch(source, /leaderboard-stat-right/);
  const myClassSections = [...source.matchAll(/<!-- My Class Leaderboard -->([\s\S]*?)<!-- Global Leaderboard -->/g)];
  assert.equal(myClassSections.length, 2);
  for (const [, section] of myClassSections) {
    assert.match(section, /class="leaderboard-stat">Rank<\/span>/);
    assert.match(section, /class="leaderboard-stat">Total XP<\/span>/);
    assert.match(section, /class="leaderboard-stat">\{\{ student\.rank \}\}<\/span>/);
    assert.match(section, /class="leaderboard-stat">\{\{ student\.xp \}\} XP<\/span>/);
  }
});
