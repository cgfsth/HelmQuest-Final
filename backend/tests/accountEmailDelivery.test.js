import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { sendAccountEmail } from '../services/accountEmailDelivery.js';

const mailVariables = [
  'ACCOUNT_EMAIL_PROVIDER', 'ACCOUNT_EMAIL_FROM', 'HELMQUEST_PUBLIC_URL', 'RESEND_API_KEY',
  'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'
];
const originalValues = Object.fromEntries(mailVariables.map(name => [name, process.env[name]]));
const resetMessage = { subject: 'Reset your HelmQuest password', message: 'Use this link to reset your password.',
  button: 'Reset password', link: 'https://helmquest.example/#account=reset' };

beforeEach(() => {
  for (const name of mailVariables) delete process.env[name];
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const [name, value] of Object.entries(originalValues)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function configureGmail() {
  Object.assign(process.env, {
    ACCOUNT_EMAIL_PROVIDER: 'gmail',
    ACCOUNT_EMAIL_FROM: 'HelmQuest <helmquest-sender@gmail.com>',
    HELMQUEST_PUBLIC_URL: 'https://helmquest.example/',
    GMAIL_CLIENT_ID: 'test-client-id',
    GMAIL_CLIENT_SECRET: 'test-client-secret',
    GMAIL_REFRESH_TOKEN: 'test-refresh-token'
  });
}

test.each(['student@gmail.com', 'student@dnsc.edu.ph'])('Gmail delivers password reset mail to %s', async recipient => {
  configureGmail();
  const fetchMock = jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ access_token: 'test-access-token' }))
    .mockResolvedValueOnce(Response.json({ id: 'test-message-id' }));

  await sendAccountEmail(recipient, resetMessage);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [tokenUrl, tokenOptions] = fetchMock.mock.calls[0];
  expect(tokenUrl).toBe('https://oauth2.googleapis.com/token');
  expect(Object.fromEntries(tokenOptions.body)).toMatchObject({
    client_id: 'test-client-id',
    client_secret: 'test-client-secret',
    refresh_token: 'test-refresh-token',
    grant_type: 'refresh_token'
  });

  const [sendUrl, sendOptions] = fetchMock.mock.calls[1];
  expect(sendUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/helmquest-sender%40gmail.com/messages/send');
  expect(sendOptions.headers.Authorization).toBe('Bearer test-access-token');
  const raw = Buffer.from(JSON.parse(sendOptions.body).raw, 'base64url').toString('utf8');
  expect(raw).toContain('To: ' + recipient + '\r\n');
  expect(raw).toContain('<helmquest-sender@gmail.com>');
  expect(raw).not.toContain('test-refresh-token');
  const parts = [...raw.matchAll(/Content-Type: text\/(plain|html); charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n\r\n--/g)];
  expect(parts.map(part => part[1])).toEqual(['plain', 'html']);
  for (const part of parts) expect(Buffer.from(part[2], 'base64').toString('utf8')).toContain(resetMessage.link);
});

test('Gmail reports revoked sender authorization without making a send request', async () => {
  configureGmail();
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(
    { error: 'invalid_grant', error_description: 'provider response details' }, { status: 400 }
  ));
  await expect(sendAccountEmail('student@gmail.com', resetMessage)).rejects.toThrow('Gmail sender authorization expired or was revoked.');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('Resend remains the default provider for existing deployments', async () => {
  process.env.ACCOUNT_EMAIL_FROM = 'HelmQuest <no-reply@example.com>';
  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.HELMQUEST_PUBLIC_URL = 'https://helmquest.example/';
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ id: 'test-message-id' }));

  await sendAccountEmail('student@dnsc.edu.ph', resetMessage);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('https://api.resend.com/emails');
  expect(JSON.parse(options.body)).toMatchObject({
    from: process.env.ACCOUNT_EMAIL_FROM, to: ['student@dnsc.edu.ph'], subject: resetMessage.subject
  });
});
