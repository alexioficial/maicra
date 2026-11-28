import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config.js';
import { ServerManager } from './manager.js';
import { FakeRuntime } from './runtime/fake.js';
import { StateStore } from './state.js';
import { VersionService } from './versions.js';

test('a player poll that overlaps with autopause does not wake Java', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'maicra-poll-test-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({
    ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'maicra-test-password',
    SESSION_SECRET: 'x'.repeat(40), DATA_DIR: dataDir, RUNTIME: 'fake',
  });
  const store = new StateStore(dataDir, { memoryMb: 2048 });
  await store.set({
    eulaAccepted: false, software: { type: 'paper', version: '1.21.1', java: '21' },
    timezone: 'UTC', rconPassword: 'test-password', memoryMb: 2048, initMemoryMb: 2048,
    sleepWhenEmpty: true, sleepAfterMinutes: 5,
  });
  const polled = Promise.withResolvers<string[]>();
  // Model the image boundary: an rcon client wakes frozen Java, a loopback status ping does not.
  class PausingRuntime extends FakeRuntime {
    sleeping = false;
    override async inspect() {
      return {
        exists: true, running: true, restarting: false, startedAt: 1,
        health: 'healthy' as const, specHash: null, sleeping: this.sleeping,
      };
    }
    override async exec(command: string[]) {
      this.sleeping = true; // Java freezes after the manager's last observation.
      try {
        if (command[0] === 'rcon-cli') {
          this.sleeping = false;
          return { exitCode: 0, output: 'There are 0 of a max of 20 players online: ' };
        }
        return { exitCode: 1, output: 'Timed out waiting for the frozen server' };
      } finally {
        polled.resolve(command);
      }
    }
  }
  const runtime = new PausingRuntime(dataDir);
  const manager = new ServerManager(config, runtime, store, new VersionService());
  t.after(() => manager.shutdown());
  t.mock.timers.enable({ apis: ['setInterval'] });
  await manager.init();
  assert.equal(manager.snapshot().sleeping, false);
  t.mock.timers.tick(5000);
  assert.deepEqual(await polled.promise, ['mc-monitor', 'status', '--host', '127.0.0.1', '--port', '25565', '--json', '--timeout', '2s']);
  assert.equal(runtime.sleeping, true, 'background monitoring must leave Java frozen');
});
