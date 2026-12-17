<template>
  <form class="auth-form" :aria-busy="pending" @submit.prevent="submit">
    <p v-if="!message" class="account-instructions">{{ instructions[mode] }}</p>
    <template v-if="!message">
      <label v-if="asksEmail" class="auth-field">
        <span>Email address</span>
        <input v-model.trim="email" class="auth-input" type="email" autocomplete="email"
          required maxlength="254" :disabled="pending">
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
    <p v-if="message" class="auth-success" role="status">{{ message }}</p>
    <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
    <button v-if="error && mode === 'reset'" class="auth-mode-link" type="button"
      :disabled="pending" @click="$emit('request-new', 'forgot')">
      Request a new email
    </button>
    <button class="auth-mode-link" type="button" :disabled="pending" @click="$emit('back')">
      {{ message && role === 'instructor' ? 'Go to instructor sign in' : 'Back to sign in' }}
    </button>
  </form>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import { submitAccountEmailAction } from '../api/firebaseApi.js';

const props = defineProps({
  mode: { type: String, required: true },
  role: { type: String, required: true },
  token: { type: String, default: '' },
  initialEmail: { type: String, default: '' }
});
defineEmits(['back', 'request-new']);
const instructions = {
  verify: props.role === 'instructor'
    ? 'Confirm your email to accept the instructor invitation. You will need the temporary password from the same email to sign in.'
    : 'Confirm this email address only if you requested a HelmQuest student account.',
  forgot: props.role === 'instructor'
    ? 'Enter your email to reset your personal password. If you still need a temporary password, ask your administrator to resend the invitation.'
    : 'Enter the address you registered with to receive a password reset link.',
  reset: 'Choose a new password with at least 8 characters.',
  'first-password': 'Choose a new password to activate your instructor account. Your temporary password will stop working.'
};
const actions = { verify: 'Confirm email', forgot: 'Send email', reset: 'Reset password', 'first-password': 'Set password' };
const asksEmail = computed(() => props.mode === 'forgot');
const asksPassword = computed(() => props.mode === 'reset' || props.mode === 'first-password');
const email = ref(props.initialEmail);
const password = ref('');
const confirmation = ref('');
const pending = ref(false);
const message = ref('');
const error = ref('');
const controller = new AbortController();

function reportFailure(failure) {
  if (!controller.signal.aborted) error.value = failure.name === 'TimeoutError' || failure.message === 'Failed to fetch'
    ? 'The account service is unavailable. Please try again.' : failure.message;
}

async function submit() {
  if (pending.value || message.value) return;
  error.value = '';
  if (asksPassword.value && password.value !== confirmation.value) {
    error.value = 'The passwords do not match.';
    return;
  }
  pending.value = true;
  try {
    const data = asksEmail.value ? { email: email.value, role: props.role }
      : { token: props.token, ...(asksPassword.value && { newPassword: password.value }) };
    const action = props.mode === 'verify' && props.role === 'instructor' ? 'verify-instructor' : props.mode;
    const result = await submitAccountEmailAction(action, data, controller.signal);
    message.value = result.message;
    password.value = confirmation.value = '';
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
