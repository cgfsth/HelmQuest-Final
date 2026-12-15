import { computed, ref, watch } from 'vue';

export function useLeaderboard(currentUser, userRole, getLeaderboard) {
  const leaderboardTab = ref('myclass');
  const leaderboardLoading = ref(false);
  const leaderboardError = ref('');
  const globalLeaderboard = ref([]);
  const instructorName = ref('');
  const currentInstructorName = computed(() => instructorName.value ||
    (userRole.value === 'instructor' && currentUser.value?.name) || 'your instructor');
  const myClassLeaderboard = computed(() => globalLeaderboard.value.filter(row => row.inMyClass));
  const currentUserGlobalRank = computed(() => {
    const index = globalLeaderboard.value.findIndex(row => row.id === currentUser.value?.id);
    return index < 0 ? null : { rank: index + 1, xp: globalLeaderboard.value[index].xp };
  });
  const leaderboardMessage = computed(() => {
    if (leaderboardLoading.value) return 'Loading rankings…';
    if (leaderboardTab.value === 'myclass') {
      return myClassLeaderboard.value.length ? '' : 'No active students in this class yet.';
    }
    return globalLeaderboard.value.length ? '' : 'No active students to rank yet.';
  });

  let request;
  watch([() => currentUser.value?.id, userRole], () => {
    request?.abort();
    globalLeaderboard.value = [];
    instructorName.value = '';
    leaderboardTab.value = 'myclass';
    leaderboardLoading.value = false;
    leaderboardError.value = '';
  }, { flush: 'sync' });

  async function fetchLeaderboardData() {
    if (!currentUser.value?.id) return;
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    leaderboardLoading.value = true;
    leaderboardError.value = '';
    try {
      const data = await getLeaderboard({ signal });
      if (signal.aborted) return;
      if (!Array.isArray(data?.rankings)) throw new Error('Invalid leaderboard response');
      globalLeaderboard.value = data.rankings;
      instructorName.value = data.instructorName;
    } catch (error) {
      if (signal.aborted) return;
      leaderboardError.value = [401, 403].includes(error.status)
        ? 'Please sign in again to view rankings.'
        : 'Could not load rankings. Please try again.';
    } finally {
      if (!signal.aborted) leaderboardLoading.value = false;
    }
  }

  return { leaderboardTab, leaderboardError, leaderboardMessage, myClassLeaderboard,
    globalLeaderboard, currentInstructorName, currentUserGlobalRank, fetchLeaderboardData };
}
