<template>
  <form class="auth-form" :aria-busy="pending" @submit.prevent="submit">
    <p class="account-instructions">{{ instructions[mode] }}</p>
    <template v-if="!message">
      <p v-if="asksCode && signupNotice" class="account-instructions" role="status">
        {{ signupNotice }} <strong>{{ email }}</strong>
      </p>
      <label v-if="asksEmail || (asksCode && !signupNotice)" class="auth-field">
        <span>Email address</span>
        <input ref="emailField" v-model.trim="email" class="auth-input" type="email" autocomplete="email"
          required maxlength="254" :disabled="pending">
      </label>
      <label v-if="asksCode" class="auth-field">
        <span>6-digit verification code</span>
        <input ref="codeField" v-model.trim="code" class="auth-input verification-input" type="text" inputmode="numeric"
          autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required :disabled="pending">
      </label>
      <template v-if="asksPassword">
        <label class="auth-field">
          <span>New password</span>
          <input v-model="password" class="auth-input" type="password" minlength="8" maxlength="72"
            autocomplete="new-password" required :disabled="pending">
        </label>
        <label class="auth-field">
          <span>Confirm new password</span>
          <input v-model="confirmation" class="auth-input" type="password" minlength="8" maxlength="72"
            autocomplete="new-password" required :disabled="pending">
        </label>
      </template>
      <button class="auth-signin-btn" type="submit" :disabled="pending">{{ pending ? 'Please wait…' : actions[mode] }}</button>
    </template>
    <p v-if="message || resendNotice" class="auth-success" role="status">{{ message || resendNotice }}</p>
    <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
    <button v-if="asksCode && !message" class="auth-mode-link" type="button" :disabled="pending" @click="sendNewCode">
      Resend code
    </button>
    <button v-if="error && (mode === 'verify' || mode === 'reset')" class="auth-mode-link" type="button"
      :disabled="pending" @click="$emit('request-new', mode === 'verify' ? 'verification-code' : 'forgot')">
      {{ mode === 'verify' ? 'Enter verification code' : 'Request a new email' }}
    </button>
    <button class="auth-mode-link" type="button" :disabled="pending" @click="$emit('back')">
      Back to sign in
    </button>
  </form>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { submitAccountEmailAction } from '../api/firebaseApi.js';

const props = defineProps({
  mode: { type: String, required: true },
  role: { type: String, required: true },
  token: { type: String, default: '' },
  initialEmail: { type: String, default: '' },
  signupNotice: { type: String, default: '' }
});
defineEmits(['back', 'request-new']);
const instructions = {
  forgot: props.role === 'instructor'
    ? 'Enter your registered email. If your temporary password has expired, we will send a new invitation.'
    : 'Enter the address you registered with to receive a password reset link.',
  'verification-code': 'Enter the code from your DNSC email. It expires after 10 minutes.',
  verify: 'Confirm your DNSC email to complete registration and access your assigned subject once enrolled.',
  reset: 'Choose a new password with at least 8 characters.',
  'first-password': 'Choose a new password to activate your instructor account. Your temporary password will stop working.'
};
const actions = { forgot: 'Send email', 'verification-code': 'Verify email', verify: 'Verify email',
  reset: 'Reset password', 'first-password': 'Set password' };
const asksEmail = computed(() => props.mode === 'forgot');
const asksCode = computed(() => props.mode === 'verification-code');
const asksPassword = computed(() => props.mode === 'reset' || props.mode === 'first-password');
const email = ref(props.initialEmail);
const code = ref('');
const emailField = ref(null);
const codeField = ref(null);
const password = ref('');
const confirmation = ref('');
const pending = ref(false);
const message = ref('');
const resendNotice = ref('');
const error = ref('');
const controller = new AbortController();

onMounted(() => {
  if (asksCode.value && props.signupNotice) codeField.value?.focus();
});

function reportFailure(failure) {
  if (!controller.signal.aborted) error.value = failure.name === 'TimeoutError' || failure.message === 'Failed to fetch'
    ? 'The account service is unavailable. Please try again.' : failure.message;
}

async function sendNewCode() {
  if (pending.value || emailField.value?.reportValidity() === false) return;
  pending.value = true;
  error.value = resendNotice.value = '';
  try {
    const result = await submitAccountEmailAction('resend', { email: email.value }, controller.signal);
    resendNotice.value = result.message;
  } catch (failure) {
    reportFailure(failure);
  } finally {
    pending.value = false;
  }
}

async function submit() {
  if (pending.value || message.value) return;
  error.value = resendNotice.value = '';
  if (asksPassword.value && password.value !== confirmation.value) {
    error.value = 'The passwords do not match.';
    return;
  }
  pending.value = true;
  try {
    const data = asksCode.value ? { email: email.value, code: code.value }
      : asksEmail.value ? { email: email.value, role: props.role }
        : { token: props.token, ...(asksPassword.value ? { newPassword: password.value } : {}) };
    const result = await submitAccountEmailAction(props.mode, data, controller.signal);
    message.value = result.message;
    code.value = password.value = confirmation.value = '';
  } catch (failure) {
    reportFailure(failure);
  } finally {
    pending.value = false;
  }
}

onBeforeUnmount(() => controller.abort());
</script>

<style scoped>
.account-instructions { margin: 0; color: #b6cce1; font-size: .86rem; line-height: 1.5; }
.auth-field { display: grid; gap: 7px; }
.auth-field span { color: #a9bbd0; font-size: .73rem; font-weight: 700; }
.auth-input {
  width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 8px;
  border: 1px solid #34435a; background: #0c1424; color: #f4f8ff; font: inherit;
}
.verification-input { font-size: 1.2rem; letter-spacing: .18em; }
.auth-signin-btn {
  border: 0; border-radius: 8px; padding: 12px 16px; background: #3b82f6; color: #fff;
  font: inherit; font-weight: 700; cursor: pointer;
}
.auth-mode-link { justify-self: center; border: 0; background: none; color: #9ddcff; font: inherit; cursor: pointer; }
button:disabled { cursor: wait; opacity: .7; }
:is(button, input):focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.auth-error, .auth-success { margin: 0; font-size: .85rem; line-height: 1.45; }
.auth-error { color: #fca5a5; }
.auth-success { padding: 10px; border: 1px solid #256951; border-radius: 8px; color: #abefcd; background: #15352b; }
</style>
