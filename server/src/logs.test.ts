import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { filterServerLogStream, isLocalRconLogLine } from './logs.js';

test('recognizes local RCON connection messages across supported log formats', () => {
  assert.ok(isLocalRconLogLine('[17:56:42 INFO]: Thread RCON Client /127.0.0.1 started'));
  assert.ok(isLocalRconLogLine('\u001b[32m[17:56:42 INFO]: Thread RCON Client /::1 shutting down\u001b[0m'));
  assert.ok(isLocalRconLogLine('[05May2023 08:54:04.623] [RCON Listener #2/INFO] [minecraft/GenericThread]: Thread RCON Client /127.0.0.1 started'));
  assert.ok(!isLocalRconLogLine('[17:56:42 WARN]: Thread RCON Client /127.0.0.1 started'));
  assert.ok(!isLocalRconLogLine('[17:56:42 INFO]: Thread RCON Listener started'));
  assert.ok(!isLocalRconLogLine('[17:56:42] [Server thread/INFO]: Thread RCON Client /127.0.0.1 started'));
});

test('filters downloaded logs across chunk and character boundaries', async () => {
  const kept = '[17:56:42 INFO]: 🌍\r\n';
  const removed = '[17:56:42 INFO]: Thread RCON Client /127.0.0.1 started';
  const bytes = Buffer.from(`${removed}\n${kept}${removed}`);
  const stream = Readable.from(Array.from(bytes, (byte) => Buffer.from([byte])));
  assert.equal(await text(filterServerLogStream(stream)), kept);
});
