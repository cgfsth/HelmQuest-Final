<template>
  <section class="auth-form" :aria-busy="busy">
    <p v-if="!verified" class="instructions">
      Open the latest link sent to <strong>{{ email }}</strong>. Select <strong>Continue</strong>,
      then <strong>Confirm email</strong> in HelmQuest. Return here to check your status.
    </p>
    <p v-if="status" class="auth-success" role="status">{{ status }}</p>
    <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
    <button class="auth-signin-btn" type="button" :disabled="busy" @click="check">
      {{ checking ? 'Checking…' : verified ? 'Check enrollment' : 'Check verification status' }}
    </button>
    <button v-if="!verified" class="auth-mode-link" type="button" :disabled="busy || secondsLeft > 0" @click="send">
      {{ secondsLeft ? `Resend Verification Email (${secondsLeft}s)` : 'Resend Verification Email' }}
    </button>
    <button class="auth-mode-link" type="button" :disabled="busy" @click="$emit('back')">Back to sign in</button>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({
  uid: { type: String, required: true },
  email: { type: String, required: true },
  sendOnOpen: { type: Boolean, default: false },
  sendEmail: { type: Function, required: true },
  checkVerification: { type: Function, required: true }
});
defineEmits(['back']);

const resendDelay = 60_000;
const cooldownKey = 'helmquest-verification-email:' + props.uid;
const status = ref('');
const error = ref('');
const sending = ref(false);
const checking = ref(false);
const verified = ref(false);
const busy = computed(() => sending.value || checking.value);
const cooldownEnd = ref(0);
const clock = ref(Date.now());
const secondsLeft = computed(() => Math.max(0, Math.ceil((cooldownEnd.value - clock.value) / 1000)));
let timer;

function refreshCooldown() {
  clock.value = Date.now();
  try {
    cooldownEnd.value = Math.max(cooldownEnd.value, Number(localStorage.getItem(cooldownKey)) || 0);
  } catch {
    // The in-memory countdown also works when browser storage is disabled.
  }
}

async function send() {
  refreshCooldown();
  if (busy.value || secondsLeft.value || verified.value) return;
  sending.value = true;
  status.value = error.value = '';
  try {
    await props.sendEmail();
    cooldownEnd.value = Date.now() + resendDelay;
    try { localStorage.setItem(cooldownKey, String(cooldownEnd.value)); } catch { /* In-memory countdown remains active. */ }
    refreshCooldown();
    status.value = 'Verification email sent. Check your inbox and spam folder.';
  } catch (failure) {
    error.value = failure?.status
      ? failure.message
      : 'Unable to send the verification email. Try again or sign in again if your session expired.';
  } finally {
    sending.value = false;
  }
}

async function check() {
  if (busy.value) return;
  checking.value = true;
  status.value = error.value = '';
  try {
    await props.checkVerification();
  } catch (failure) {
    if (failure?.code === 'ENROLLMENT_PENDING') {
      verified.value = true;
      status.value = failure.message;
    } else {
      if (failure?.code === 'EMAIL_NOT_VERIFIED') verified.value = false;
      error.value = failure?.message || 'Unable to check email verification. Try again.';
    }
  } finally {
    checking.value = false;
  }
}

onMounted(() => {
  refreshCooldown();
  timer = window.setInterval(refreshCooldown, 1000);
  if (props.sendOnOpen) void send();
});
onBeforeUnmount(() => window.clearInterval(timer));
</script>

<style scoped>
.instructions { margin: 0; color: #b6cce1; font-size: .88rem; line-height: 1.5; overflow-wrap: anywhere; }
.auth-signin-btn { border: 0; border-radius: 8px; padding: 12px 16px; background: #3b82f6; color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
.auth-mode-link { justify-self: center; border: 0; background: none; color: #9ddcff; font: inherit; cursor: pointer; }
button:disabled { opacity: .6; cursor: default; }
button:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.auth-error, .auth-success { margin: 0; font-size: .85rem; line-height: 1.45; }
.auth-error { color: #fca5a5; }
.auth-success { padding: 10px; border: 1px solid #256951; border-radius: 8px; color: #abefcd; background: #15352b; }
</style>
