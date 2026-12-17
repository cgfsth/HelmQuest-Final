<template>
  <aside class="notification-inbox" :class="{ 'notification-compact': compact }"
    aria-label="Application notifications" @keydown.esc.stop="close">
    <section v-if="open" id="notification-panel" class="notification-panel">
      <header><h2>Notifications</h2><button type="button" @click="close">Close</button></header>
      <p v-if="connection" role="status">{{ connection }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="!items.length && !connection && !passwordDue">You're all caught up.</p>
      <ul v-if="items.length || passwordDue">
        <li v-if="passwordDue" class="unread">
          <strong>Change your temporary password</strong>
          <p>Your password expires on {{ passwordDue }}.</p>
          <button type="button" @click="close(); $emit('change-password')">Open Settings</button>
        </li>
        <li v-for="item in items" :key="item.id" :class="{ unread: !item.read }">
          <div><strong>{{ item.title }}</strong><small>{{ dateLabel(item.timestamp) }}</small></div>
          <p>{{ item.message }}</p>
          <button type="button" :disabled="updating.has(item.id)" @click="toggleRead(item)">
            {{ item.read ? 'Mark as unread' : 'Mark as read' }}
          </button>
        </li>
      </ul>
    </section>
    <button ref="trigger" type="button" class="notification-trigger" aria-label="Notifications"
      aria-controls="notification-panel" :aria-expanded="open" @click="open = !open">
      <Bell :size="18" aria-hidden="true" />
      <span v-if="!compact">Notifications</span>
      <span v-if="totalUnread" class="badge" aria-hidden="true">{{ totalUnread > 99 ? '99+' : totalUnread }}</span>
      <span class="visually-hidden" aria-live="polite">{{ totalUnread }} unread</span>
    </button>
    <div v-if="announcement && !open" class="notification-arrival" role="status">{{ announcement }}</div>
  </aside>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Bell } from '@lucide/vue';
import { setNotificationRead, streamNotifications } from '../api/firebaseApi.js';

const props = defineProps({ compact: Boolean, passwordDue: String });
defineEmits(['change-password']);
const items = ref([]);
const unread = ref(0);
const totalUnread = computed(() => unread.value + (props.passwordDue ? 1 : 0));
const open = ref(false);
const trigger = ref(null);
const updating = ref(new Set());
const connection = ref('Connecting to notifications…');
const error = ref('');
const announcement = ref('');
let previousIds = null;
let reconnect;
let announcementTimer;
let retries = 0;
const controller = new AbortController();
const dateLabel = value => value ? new Date(value).toLocaleString() : '';

function close() {
  open.value = false;
  trigger.value?.focus();
}

function update(feed) {
  if (controller.signal.aborted) return;
  const delivered = previousIds && feed.items.find(item => !item.read && !previousIds.has(item.id));
  if (delivered) {
    announcement.value = delivered.title;
    clearTimeout(announcementTimer);
    announcementTimer = setTimeout(() => { announcement.value = ''; }, 4500);
  }
  previousIds = new Set(feed.items.map(item => item.id));
  items.value = feed.items;
  unread.value = feed.unread;
  connection.value = '';
  retries = 0;
}

async function connect() {
  try {
    if (!await streamNotifications(controller.signal, update)) {
      connection.value = 'Sign in again to reconnect notifications.';
      return;
    }
  } catch {
    if (controller.signal.aborted) return;
  }
  if (controller.signal.aborted) return;
  connection.value = 'Reconnecting to notifications…';
  reconnect = setTimeout(connect, Math.min(1000 * 2 ** retries++, 30_000));
}

async function toggleRead(item) {
  error.value = '';
  updating.value.add(item.id);
  try {
    await setNotificationRead(item.id, !item.read);
  } catch (failure) {
    error.value = failure.message;
  } finally {
    updating.value.delete(item.id);
  }
}

onMounted(connect);
onBeforeUnmount(() => {
  controller.abort();
  clearTimeout(reconnect);
  clearTimeout(announcementTimer);
});
</script>

<style scoped>
.notification-inbox { position: fixed; bottom: 20px; right: 20px; z-index: 86000; color: #eef8ff; font: 14px/1.4 system-ui, sans-serif; }
button { color: inherit; background: #15364f; border: 1px solid #376785; border-radius: 8px; padding: 7px 10px; cursor: pointer; }
button:focus-visible { outline: 2px solid #a8ecff; outline-offset: 3px; }
button:disabled { opacity: .6; cursor: wait; }
.notification-trigger { display: flex; align-items: center; gap: 8px; margin-left: auto; box-shadow: 0 6px 20px #0005; }
.badge { background: #91ddf3; color: #062139; border-radius: 20px; min-width: 23px; padding: 0 5px; font-weight: 700; }
.notification-panel, .notification-arrival { background: #081f33; border: 1px solid #376785; border-radius: 12px; padding: 14px; width: min(350px, calc(100vw - 40px)); }
.notification-panel { margin-bottom: 10px; max-height: min(65vh, 480px); overflow-y: auto; }
.notification-arrival { position: absolute; bottom: calc(100% + 8px); right: 0; }
.notification-compact { top: max(62px, env(safe-area-inset-top)); bottom: auto; display: flex; flex-direction: column; }
.notification-compact .notification-trigger { order: -1; margin-bottom: 8px; }
.notification-compact .notification-panel { max-height: min(48vh, 360px); }
.notification-compact .notification-arrival { top: calc(100% + 2px); bottom: auto; }
header, li > div { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
h2 { margin: 0; font-size: 1.05rem; }
ul { list-style: none; padding: 0; margin-bottom: 0; }
li { padding: 9px 8px; border-top: 1px solid #376785; }
li.unread { background: #102f49; }
li p { margin: 4px 0 8px; }
small { color: #b2cfe0; text-align: right; flex-shrink: 0; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
