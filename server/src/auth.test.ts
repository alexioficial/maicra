import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Auth } from './auth.js';
import { loadConfig } from './config.js';

const config = loadConfig({
  ADMIN_EMAIL: 'owner@example.com',
  SESSION_SECRET: 'x'.repeat(40),
  RUNTIME: 'fake',
  LOGIN_EMAIL_MODE: 'console',
});

test('a login code expires after ten minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  let code = '';
  const auth = new Auth(config, async (_recipient, value) => { code = value; });
  const challenge = auth.requestCode(config.adminEmail);
  await setImmediate();
  assert.match(code, /^\d{8}$/);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(auth.verifyCode(challenge, code), false);
});

test('five incorrect guesses invalidate a login code', async () => {
  let code = '';
  const auth = new Auth(config, async (_recipient, value) => { code = value; });
  const challenge = auth.requestCode(config.adminEmail);
  await setImmediate();
  const incorrect = code === '00000000' ? '00000001' : '00000000';
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(auth.verifyCode(challenge, incorrect), false);
  assert.equal(auth.verifyCode(challenge, code), false);
});

test('requests are limited across browsers and a throttled resend preserves the previous code', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const codes: string[] = [];
  const auth = new Auth(config, async (_recipient, code) => { codes.push(code); });
  const first = auth.requestCode(config.adminEmail);
  auth.requestCode(config.adminEmail);
  const resend = auth.requestCode(config.adminEmail, first);
  await setImmediate();
  assert.equal(codes.length, 1);
  assert.notEqual(resend, first);
  assert.equal(auth.verifyCode(first, codes[0]!), false);
  assert.equal(auth.verifyCode(resend, codes[0]!), true);

  for (let request = 0; request < 6; request += 1) {
    t.mock.timers.tick(60_000);
    auth.requestCode(config.adminEmail);
  }
  await setImmediate();
  assert.equal(codes.length, 6);
});

test('a failed email send invalidates its code', async () => {
  let code = '';
  const auth = new Auth(config, async (_recipient, value) => {
    code = value;
    throw new Error('Mail provider unavailable');
  });
  const challenge = auth.requestCode(config.adminEmail);
  await setImmediate();
  assert.match(code, /^\d{8}$/);
  assert.equal(auth.verifyCode(challenge, code), false);
});
