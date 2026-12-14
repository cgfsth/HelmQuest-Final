import { randomBytes } from 'node:crypto';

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

const gmailAddress = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z0-9-]+$/i;
const encodeMimeWord = text => `=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`;

function gmailMessage(from, to, { subject, text, html }) {
  const namedSender = from.match(/^([^<>\r\n]+)<([^<>\r\n]+)>$/);
  const sender = (namedSender?.[2] || from).trim();
  if (!gmailAddress.test(sender) || !gmailAddress.test(to)) {
    throw new EmailDeliveryError('Gmail requires valid sender and recipient addresses.');
  }
  const fromHeader = namedSender ? `${encodeMimeWord(namedSender[1].trim())} <${sender}>` : sender;
  const boundary = 'helmquest-' + randomBytes(16).toString('hex');
  const part = (type, value) => [
    '--' + boundary,
    `Content-Type: text/${type}; charset=UTF-8`,
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(value).toString('base64').match(/.{1,76}/g)?.join('\r\n') || '',
    ''
  ];
  const mime = [
    'From: ' + fromHeader,
    'To: ' + to,
    'Subject: ' + encodeMimeWord(subject),
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    ...part('plain', text),
    ...part('html', html),
    '--' + boundary + '--',
    ''
  ].join('\r\n');
  return { sender, raw: Buffer.from(mime).toString('base64url') };
}

async function sendWithGmail(from, to, mail, signal) {
  const { GMAIL_CLIENT_ID: clientId, GMAIL_CLIENT_SECRET: clientSecret, GMAIL_REFRESH_TOKEN: refreshToken } = process.env;
  if (!clientId || !clientSecret || !refreshToken) throw new EmailDeliveryError('Gmail authorization is not configured.');
  const { sender, raw } = gmailMessage(from, to, mail);
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal,
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'
    })
  });
  const token = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !token?.access_token) {
    throw new EmailDeliveryError(token?.error === 'invalid_grant' ? 'Gmail sender authorization expired or was revoked.'
      : `Gmail sender authorization failed (HTTP ${tokenResponse.status}).`);
  }
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(sender)}/messages/send`, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw })
  });
  if (!response.ok) throw new EmailDeliveryError(`Gmail rejected the email (HTTP ${response.status}).`);
}

export async function sendAccountEmail(to, message) {
  const { ACCOUNT_EMAIL_PROVIDER: provider = 'resend', ACCOUNT_EMAIL_FROM: from, HELMQUEST_PUBLIC_URL: publicUrl } = process.env;
  if (!from || (message.link && !publicUrl)) throw new EmailDeliveryError('Account email is not configured.');
  const signal = AbortSignal.timeout(12_000);
  const mail = renderAccountEmail(message);
  try {
    if (provider === 'gmail') return await sendWithGmail(from, to, mail, signal);
    if (provider !== 'resend') throw new EmailDeliveryError('Account email provider must be gmail or resend.');
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new EmailDeliveryError('Account email is not configured.');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], ...mail })
    });
    if (!response.ok) throw new EmailDeliveryError(`Resend rejected the email (HTTP ${response.status}).`);
  } catch (error) {
    if (error instanceof EmailDeliveryError) throw error;
    throw new EmailDeliveryError('Account email service is unreachable.');
  }
}
