// OTP delivery tests. fetch is mocked: no real SMS or email is ever sent.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { deliverOtp, deliverOtpByEmail, maskEmailAddress } from '../server/otp-delivery.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Call = { url: string; init: any };
function mock(handler: (c: Call) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: any, init: any) => { const c = { url: String(url), init }; calls.push(c); return handler(c); }) as any;
  return calls;
}
const atBody = (statusCode: number, status: string) => new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ number: '+260771234567', statusCode, status }] } }), { status: 201 });
const AT = { AT_USERNAME: 'u', AT_API_KEY: 'k' };

test('SMS success: one AT call, no email', async () => {
  const calls = mock(() => atBody(101, 'Success'));
  const r = await deliverOtp({ ...AT, RESEND_API_KEY: 'x' }, '+260771234567', 'a@b.com', '123456');
  assert.equal(r.ok, true); assert.equal(r.channel, 'sms');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.africastalking.com/version1/messaging');
  assert.equal(calls[0].init.headers.apiKey, 'k');
  assert.match(calls[0].init.body, /XVII\+Trading\+Hub\+code%3A\+123456/);
});

test('InsufficientBalance falls back to email', async () => {
  const calls = mock((c) => c.url.includes('africastalking') ? atBody(405, 'InsufficientBalance') : new Response('{}', { status: 200 }));
  const r = await deliverOtp({ ...AT, RESEND_API_KEY: 'x' }, '+260771234567', 'member@gmail.com', '123456');
  assert.equal(r.ok, true); assert.equal(r.channel, 'email'); assert.equal(r.smsFailed, 'InsufficientBalance');
  assert.equal(r.maskedEmail, 'm***@gmail.com');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.includes('resend'));
});

test('SMS not configured goes to the webhook relay', async () => {
  const calls = mock(() => new Response('OK', { status: 200 }));
  const r = await deliverOtp({ NOTIFY_WEBHOOK: 'https://relay.example/x' }, '+260771234567', 'm@gmail.com', '654321');
  assert.equal(r.channel, 'email'); assert.equal(calls.length, 1);
});

test('both channels fail: not ok', async () => {
  mock((c) => c.url.includes('africastalking') ? new Response('boom', { status: 500 }) : new Response('nope', { status: 500 }));
  const r = await deliverOtp({ ...AT, RESEND_API_KEY: 'x' }, '+260771234567', 'm@gmail.com', '123456');
  assert.equal(r.ok, false);
});

test('SMS fails and no email address: not ok', async () => {
  mock(() => atBody(405, 'InsufficientBalance'));
  const r = await deliverOtp({ ...AT, RESEND_API_KEY: 'x' }, '+260771234567', '', '123456');
  assert.equal(r.ok, false);
});

test('network error and relay text verdict are failures', async () => {
  globalThis.fetch = (async () => { throw new Error('down'); }) as any;
  assert.equal((await deliverOtp(AT, '+260771234567', 'm@gmail.com', '1')).ok, false);
  mock(() => new Response('Forbidden', { status: 200 }));
  assert.equal((await deliverOtp({ NOTIFY_WEBHOOK: 'https://relay.example/x' }, '+260771234567', 'm@gmail.com', '1')).ok, false);
});

test('maskEmailAddress', () => { assert.equal(maskEmailAddress('abc@x.com'), 'a***@x.com'); });

test('deliverOtpByEmail: skips SMS, calls Resend once, returns maskedEmail', async () => {
  const calls = mock(() => new Response('{}', { status: 200 }));
  const r = await deliverOtpByEmail({ ...AT, RESEND_API_KEY: 'x' }, 'member@gmail.com', '123456');
  assert.equal(r.ok, true);
  assert.equal(r.channel, 'email');
  assert.equal(r.smsTried, false);
  assert.equal(r.maskedEmail, 'm***@gmail.com');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes('resend'));
});

test('deliverOtpByEmail: skips SMS, calls webhook relay once', async () => {
  const calls = mock(() => new Response('OK', { status: 200 }));
  const r = await deliverOtpByEmail({ ...AT, NOTIFY_WEBHOOK: 'https://relay.example/x' }, 'trader@gmail.com', '654321');
  assert.equal(r.ok, true);
  assert.equal(r.channel, 'email');
  assert.equal(r.smsTried, false);
  assert.equal(r.maskedEmail, 't***@gmail.com');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://relay.example/x');
});

test('deliverOtpByEmail: returns not ok when no email provider is configured or email is empty', async () => {
  const calls = mock(() => new Response('{}', { status: 200 }));
  const noProvider = await deliverOtpByEmail(AT, 'member@gmail.com', '123456');
  assert.equal(noProvider.ok, false);
  assert.equal(noProvider.smsTried, false);
  const emptyEmail = await deliverOtpByEmail({ ...AT, RESEND_API_KEY: 'x' }, '', '123456');
  assert.equal(emptyEmail.ok, false);
  assert.equal(emptyEmail.smsTried, false);
  assert.equal(calls.length, 0);
});

test('deliverOtpByEmail: returns not ok when email provider fails', async () => {
  const calls = mock(() => new Response('nope', { status: 500 }));
  const r = await deliverOtpByEmail({ ...AT, RESEND_API_KEY: 'x' }, 'member@gmail.com', '123456');
  assert.equal(r.ok, false);
  assert.equal(r.smsTried, false);
  assert.equal(calls.length, 1);
});
