export class EmailDeliveryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

export function accountLink(parameters, base = process.env.HELMQUEST_PUBLIC_URL || 'http://localhost:5174') {
  const url = new URL(base);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new EmailDeliveryError('The HelmQuest URL must use HTTPS.');
  }
  url.hash = new URLSearchParams(parameters).toString();
  return url.href;
}

export function renderAccountEmail({ subject, message, button, link, temporaryPassword, verificationCode }) {
  const credential = temporaryPassword
    ? `<p style="background:#e8f4fb;padding:12px 16px;border-radius:8px">Temporary password<br><strong style="color:#123956;font-family:monospace">${escape(temporaryPassword)}</strong></p>` : '';
  const codeBlock = verificationCode
    ? `<p style="background:#e8f4fb;padding:12px 16px;border-radius:8px">Verification code<br><strong style="color:#123956;font-family:monospace;font-size:26px;letter-spacing:4px">${escape(verificationCode)}</strong></p>` : '';
  const action = link && button
    ? `<p><a href="${escape(link)}" style="display:inline-block;padding:11px 17px;background:#14668f;border-radius:8px;color:white;text-decoration:none;font-weight:bold">${escape(button)}</a></p>` : '';
  const details = [
    temporaryPassword && 'Temporary password: ' + temporaryPassword,
    verificationCode && 'Verification code: ' + verificationCode,
    link && button && button + ': ' + link
  ].filter(Boolean);
  return {
    subject,
    text: ['HelmQuest', message, ...details].join('\n\n'),
    html: `<!doctype html><html><body style="margin:0;background:#eaf2fa;color:#16334c;font:16px/1.5 Arial,sans-serif">
    <div style="max-width:540px;margin:0 auto;padding:24px 12px">
      <div style="padding:20px;background:#0d2238;color:#f1f8ff;border-radius:14px 14px 0 0">
        <span role="img" aria-label="HelmQuest anchor logo" style="color:#7ddcff;font-size:25px">&#9875;</span>
        <strong style="padding-left:8px;font-size:20px">HelmQuest</strong>
      </div>
      <div style="padding:24px 20px;background:#fff;border-radius:0 0 14px 14px">
        <h1 style="margin:0 0 12px;color:#102e46;font-size:24px">${escape(subject)}</h1>
        <p>${escape(message)}</p>
        ${credential}
        ${codeBlock}
        ${action}
        <p style="margin:22px 0 0;color:#526a80;font-size:13px">HelmQuest · Davao del Norte State College</p>
      </div>
    </div></body></html>`
  };
}

export async function sendAccountEmail(to, message) {
  const { RESEND_API_KEY: apiKey, ACCOUNT_EMAIL_FROM: from, HELMQUEST_PUBLIC_URL: publicUrl } = process.env;
  if (!apiKey || !from || (message.link && !publicUrl)) throw new EmailDeliveryError('Account email is not configured.');
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(12_000),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], ...renderAccountEmail(message) })
    });
    if (!response.ok) throw new EmailDeliveryError(`Resend rejected the email (HTTP ${response.status}).`);
  } catch (error) {
    if (error instanceof EmailDeliveryError) throw error;
    throw new EmailDeliveryError('Account email service is unreachable.');
  }
}
