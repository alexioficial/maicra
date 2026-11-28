import assert from 'node:assert/strict';
import { test } from 'node:test';
import { monitorCommand, parseMonitorPlayers } from './monitor.js';

test('selects the local status protocol for each supported release generation', () => {
  const base = ['mc-monitor', 'status', '--host', '127.0.0.1', '--port', '25565', '--json', '--timeout', '2s'];
  for (const version of ['1.0', '1.2.5', '1.3.2']) {
    assert.deepEqual(monitorCommand(version), [...base, '--use-old-server-list-ping']);
  }
  for (const version of ['1.4.7', '1.5.2', '1.6.4']) {
    assert.deepEqual(monitorCommand(version), [...base, '--use-server-list-ping']);
  }
  for (const version of ['1.7.10', '1.21.1', '26.1', 'LATEST']) {
    assert.deepEqual(monitorCommand(version), base);
  }
});

test('reads the legacy status text because mc-monitor ignores JSON for legacy pings', () => {
  for (const output of [
    "127.0.0.1:25565 : version=1.6.4 online=2 max=20 motd='A Minecraft Server'\n",
    "127.0.0.1:25565 : online=2 max=20 motd='A Minecraft Server'\n",
  ]) {
    assert.deepEqual(parseMonitorPlayers(output), { online: 2, max: 20, names: [] });
  }
});

test('reads player counts and the name sample from mc-monitor JSON', () => {
  assert.deepEqual(parseMonitorPlayers(JSON.stringify({
    host: '127.0.0.1', port: 25565,
    server_info: {
      version: { name: '1.21.1', protocol: 767 },
      players: { max: 20, online: 1, Sample: [{ name: 'Steve', id: '00000000-0000-0000-0000-000000000000' }] },
      description: { text: 'A Minecraft Server' }, favicon: '',
    },
  })), { online: 1, max: 20, names: ['Steve'] });
});

test('accepts an empty or withheld player sample', () => {
  for (const sample of [null, undefined, []]) {
    assert.deepEqual(parseMonitorPlayers(JSON.stringify({
      server_info: { players: { max: 20, online: 0, Sample: sample } },
    })), { online: 0, max: 20, names: [] });
  }
});

test('ignores failed or invalid monitor responses', () => {
  for (const output of ['timeout', 'null', '{}', '{"server_info":{"players":{"online":-1,"max":20}}}',
    '{"server_info":{"players":{"online":"1","max":20}}}']) {
    assert.equal(parseMonitorPlayers(output), null);
  }
});
