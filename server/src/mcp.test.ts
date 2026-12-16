import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildApp } from './app.js';
import { Auth } from './auth.js';
import { loadConfig } from './config.js';
import { offlineUuid } from './players.js';
import { VersionService } from './versions.js';

process.env.LOG_LEVEL = 'silent';

describe('MCP access and tools', () => {
  const token = randomBytes(32).toString('hex');
  const authorization = 'Bearer ' + token;
  const env = {
    ADMIN_EMAIL: 'admin@example.com', SESSION_SECRET: 'x'.repeat(32),
    RUNTIME: 'fake', LOGIN_EMAIL_MODE: 'console',
  };
  const alice = offlineUuid('Alice');
  const bob = offlineUuid('Bob');
  const unknown = offlineUuid('Unknown');
  const broken = offlineUuid('Broken');
  const id = 'minecraft:nether/find_fortress';
  const time = '2026-11-20 12:35:23 +0000';
  const client = new Client({ name: 'maicra-test', version: '1.0.0' });
  let dataDir: string;
  let panel: Awaited<ReturnType<typeof buildApp>>;
  let session: string;

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    assert.ok(!result.isError, text);
    return JSON.parse(text);
  }

  before(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'maicra-mcp-'));
    const config = loadConfig({
      ...env, DATA_DIR: dataDir, MCP_TOKEN_SHA256: createHash('sha256').update(token).digest('hex'),
    });
    const versions = new VersionService();
    versions.latestRelease = async () => '1.21.1';
    versions.javaFor = async () => '21' as const;
    panel = await buildApp(config, {
      versions,
      reportFetch: async url => {
        if (String(url).endsWith('/registries/data.min.json')) return Response.json({ entity_type: ['bee', 'cow'] });
        return Response.json({ type: 'root', children: { list: { type: 'literal', executable: true } } });
      },
    });
    session = new Auth(config, async () => {}).createToken();
    const write = (name: string, value: unknown) =>
      fs.writeFile(path.join(dataDir, name), typeof value === 'string' ? value : JSON.stringify(value));
    for (const folder of ['survival/advancements', 'survival/stats', 'logs', 'plugins']) {
      await fs.mkdir(path.join(dataDir, folder), { recursive: true });
    }
    await write('server.properties', 'level-name=survival\ndifficulty=hard\nrcon.password=hidden\nmanagement-server-secret=hidden');
    await write('usercache.json', [{ name: 'Alice', uuid: alice, expiresOn: 'hidden' }]);
    await write('whitelist.json', [{ name: 'Bob', uuid: bob }]);
    await write('survival/advancements/' + alice + '.json', {
      DataVersion: 1, [id]: { done: true, criteria: { fortress: time } },
      'minecraft:recipes/misc/example': { done: true },
    });
    await write('survival/advancements/' + bob + '.json', { [id]: { done: false } });
    await write('survival/advancements/' + unknown + '.json', { [id]: { done: true } });
    await write('survival/advancements/' + broken + '.json', '{malformed');
    await write('survival/advancements/other.json', {});
    await write('survival/stats/' + alice + '.json', { stats: { 'minecraft:custom': { 'minecraft:deaths': 5 } } });
    await write('survival/stats/' + bob + '.json', { stats: {} });
    await write('logs/latest.log', 'A joined 192.0.2.1\nB issued server command: /login hidden\nrcon.password=hidden\nB joined\n');
    await write('plugins/Example.jar', '');
    await write('.rcon-cli.env', 'hidden');
    await panel.manager.init();
    const base = await panel.app.listen({ host: '127.0.0.1', port: 0 });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
      requestInit: { headers: { authorization } },
    }));
  });

  after(async () => {
    await client.close();
    panel.manager.shutdown();
    await panel.app.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  test('is disabled by default and validates the digest', async () => {
    assert.throws(() => loadConfig({ ...env, MCP_TOKEN_SHA256: 'bad' }), /MCP_TOKEN_SHA256/);
    const { app } = await buildApp(loadConfig({ ...env, DATA_DIR: dataDir }));
    try {
      assert.equal((await app.inject({ url: '/mcp', method: 'POST', headers: { authorization } })).statusCode, 404);
      const cookies = { maicra_session: session };
      const response = await app.inject({ method: 'POST', url: '/api/mcp/keys', cookies, payload: { name: 'Local' } });
      assert.equal(response.statusCode, 200);
      const { keys, token } = response.json();
      const request = () => app.inject({ method: 'GET', url: '/mcp', headers: { authorization: 'Bearer ' + token } });
      assert.equal((await request()).statusCode, 405);
      await app.inject({ method: 'DELETE', url: '/api/mcp/keys/' + keys[0].id, cookies });
      assert.equal((await request()).statusCode, 404);
    } finally {
      await app.close();
    }
  });

  test('keeps MCP separate from admin sessions and rejects browsers, batches and unsupported methods', async () => {
    const post = (headers: Record<string, string>, payload: object = {}) =>
      panel.app.inject({ url: '/mcp', method: 'POST', headers, payload });
    assert.equal((await post({})).statusCode, 401);
    assert.equal((await post({ cookie: 'maicra_session=' + session })).statusCode, 401);
    assert.equal((await post({ authorization: 'Bearer incorrect' })).statusCode, 401);
    assert.equal((await post({ authorization, origin: 'https://example.com' })).statusCode, 403);
    assert.equal((await post({ authorization }, [])).statusCode, 400);
    for (const method of ['GET', 'DELETE'] as const) {
      assert.equal((await panel.app.inject({ url: '/mcp', method, headers: { authorization } })).statusCode, 405);
    }
    for (const url of ['/api/server', '/api/files/content?path=server.properties', '/api/console/command']) {
      const method = url.includes('command') ? 'POST' : 'GET';
      assert.equal((await panel.app.inject({ url, method, headers: { authorization } })).statusCode, 401);
    }
  });

  test('the existing environment key keeps its original read access', async () => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 10);
    assert.ok(tools.every(tool => tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint));
    assert.equal((await call('server_status')).status, 'offline');
    assert.deepEqual((await call('server_settings')).properties, { 'level-name': 'survival', difficulty: 'hard' });
    assert.deepEqual((await call('list_players', { list: 'usercache' })).items, [{ uuid: alice, name: 'Alice' }]);
  });

  test('makes versioned command and ID lookups available offline without command privileges', async () => {
    assert.match(client.getInstructions()!, /command_reference/);
    const result = await call('command_reference', { command: '/minecraft:list' });
    assert.equal(result.software.version, '1.21.1');
    assert.equal(result.items[0].syntax, 'list');
    assert.deepEqual((await call('command_registry', { registry: 'entity_type', contains: 'be' })).items, ['bee']);
    assert.ok((await client.callTool({ name: 'live_command_help', arguments: {} })).isError);
    for (const [name, args] of [
      ['command_reference', { command: 'list\nstop' }], ['command_reference', { limit: 51 }],
      ['command_registry', { id: 'cow' }], ['command_registry', { registry: 'https://example.com' }],
    ] as const) {
      assert.ok((await client.callTool({ name, arguments: args })).isError);
    }
    assert.equal(panel.manager.history().filter(line => line.kind === 'cmd').length, 0);
  });

  test('live help follows command permissions, respects sleep and only sends a help topic', async t => {
    const envKey = (await admin('GET')).json().keys[0];
    const access = (enabled: boolean) => admin('PUT', envKey.id, { permission: 'commands', enabled });
    const help = (args: Record<string, unknown>) => client.callTool({ name: 'live_command_help', arguments: args });
    const commands: string[] = [];
    const snapshot = panel.manager.snapshot();
    t.mock.method(panel.manager, 'snapshot', () => snapshot);
    t.mock.method(panel.manager, 'command', async (text: string, key: string) => {
      assert.equal(key, 'Environment key');
      commands.push(text);
      return 'x'.repeat(25_000);
    });
    await access(true);
    try {
      assert.ok((await help({})).isError);
      snapshot.status = 'online';
      snapshot.sleeping = true;
      assert.ok((await help({})).isError);
      snapshot.sleeping = false;
      for (const invalid of [{ topic: 'a\nstop' }, { topic: 'list;stop' }, { topic: '@a' }, { page: 0 }]) {
        assert.ok((await help(invalid)).isError);
      }
      assert.equal(commands.length, 0);
      const result = await call('live_command_help', {});
      assert.equal(result.truncated, true);
      assert.equal(result.output.length, 24_000);
      snapshot.software = { ...snapshot.software, type: 'paper' };
      await call('live_command_help', { topic: '/plugin:home', page: 2 });
      await call('live_command_help', { topic: 'execute if', vanilla: true });
      assert.deepEqual(commands, ['help', 'bukkit:help plugin:home 2', 'minecraft:help execute if']);
    } finally {
      await access(false);
    }
    assert.ok((await help({})).isError);
    assert.equal(commands.length, 3);
  });

  test('uses the active world, checks done, reports malformed files and keeps unknown UUIDs', async () => {
    const result = await call('find_advancement', { id });
    assert.equal(result.world, 'survival');
    assert.equal(result.totalFiles, 4);
    assert.equal(result.checked, 3);
    assert.equal(result.matches.length, 2);
    assert.deepEqual(result.unreadable, [{ uuid: broken, name: null }]);
    assert.ok(result.matches.some((p: any) => p.uuid === alice && p.name === 'Alice' && p.criteria.fortress === time));
    assert.ok(result.matches.some((p: any) => p.uuid === unknown && p.name === null));
    assert.equal((await call('find_advancement', { id, limit: 2 })).nextOffset, 2);
    assert.equal((await call('find_advancement', { id, offset: 2 })).nextOffset, null);
    assert.equal((await call('player_records', { type: 'advancements', player: 'ALICE' })).items.length, 1);
    assert.equal((await call('player_records', { type: 'advancements', player: bob })).items[0].done, false);
  });

  test('resolves offline players and missing counters for comparisons', async () => {
    const result = await call('compare_stat', { category: 'minecraft:custom', id: 'minecraft:deaths' });
    assert.ok(result.matches.some((p: any) => p.name === 'Alice' && p.value === 5));
    assert.ok(result.matches.some((p: any) => p.name === 'Bob' && p.value === 0));
    const stats = await call('player_records', { player: 'Alice', type: 'stats', contains: 'death' });
    assert.equal(stats.items[0].value, 5);
  });

  test('rejects directory aliases to the private panel folder', async () => {
    await fs.symlink(path.join(dataDir, '.maicra'), path.join(dataDir, 'mods'), 'junction');
    const result = await client.callTool({ name: 'list_files', arguments: { folder: 'mods' } });
    assert.ok(result.isError);
    assert.doesNotMatch(JSON.stringify(result), /state\.json/);
  });

  test('restricts paths and removes private fields from filtered logs', async () => {
    assert.equal((await call('list_files', { folder: 'plugins' })).items[0].name, 'Example.jar');
    assert.doesNotMatch(JSON.stringify(await call('list_files', { folder: 'server' })), /rcon|\.maicra/);
    assert.deepEqual((await call('search_log')).items, ['B joined', 'A joined [IP]']);
    for (const folder of ['../', '.maicra', 'server.properties']) {
      assert.ok((await client.callTool({ name: 'list_files', arguments: { folder } })).isError);
    }
    assert.ok((await client.callTool({ name: 'find_advancement', arguments: { id, limit: 9999 } })).isError);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', id = '', payload?: object) =>
    panel.app.inject({ method, url: '/api/mcp/keys' + (id ? '/' + id : ''), cookies: { maicra_session: session }, payload });

  test('requires a panel session for every key action and validates the input', async () => {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE'] as const) {
      const url = '/api/mcp/keys' + (method === 'PUT' || method === 'DELETE' ? '/test' : '');
      assert.equal((await panel.app.inject({ method, url, headers: { authorization } })).statusCode, 401);
    }
    const envKey = (await admin('GET')).json().keys[0];
    assert.equal(envKey.source, 'environment');
    assert.equal((await admin('DELETE', envKey.id)).statusCode, 409);
    assert.equal((await admin('POST', '', { name: '  ' })).statusCode, 400);
    assert.equal((await admin('POST', '', { name: 'Test', commands: true })).statusCode, 400);
    assert.equal((await admin('PUT', envKey.id, { permission: 'commands', enabled: 'false' })).statusCode, 400);
    assert.equal((await admin('PUT', 'missing', { permission: 'commands', enabled: true })).statusCode, 404);
    const crossSite = await panel.app.inject({
      method: 'POST', url: '/api/mcp/keys', cookies: { maicra_session: session },
      headers: { origin: 'https://other.example.com' }, payload: { name: 'Test' },
    });
    assert.equal(crossSite.statusCode, 403);
  });

  test('issues a private key once, applies changes to existing clients and revokes access', async () => {
    const created = await admin('POST', '', { name: 'Assistant' });
    assert.equal(created.statusCode, 200);
    assert.equal(created.headers['cache-control'], 'no-store');
    const { keys, token } = created.json();
    const key = keys.find((k: { name: string }) => k.name === 'Assistant');
    assert.deepEqual(key.permissions, { console: false, logs: false, commands: false });
    assert.equal((await admin('POST', '', { name: 'assistant' })).statusCode, 409);
    const list = await admin('GET');
    assert.ok(!list.body.includes(token) && !list.body.includes('digest'));
    const disk = await fs.readFile(path.join(dataDir, '.maicra', 'mcp.json'), 'utf8');
    assert.ok(!disk.includes(token) && disk.includes(createHash('sha256').update(token).digest('hex')));
    const auth = { authorization: 'Bearer ' + token };
    const agent = new Client({ name: 'test-assistant', version: '1' });
    await agent.connect(new StreamableHTTPClientTransport(new URL('/mcp', panel.app.listeningOrigin), {
      requestInit: { headers: auth },
    }));
    const run = (command: string) => agent.callTool({ name: 'run_command', arguments: { command } });
    const access = (permission: string, enabled: boolean) => admin('PUT', key.id, { permission, enabled });
    try {
      assert.equal((await agent.listTools()).tools.length, 9);
      for (const name of ['read_console', 'search_log', 'run_command', 'live_command_help']) {
        assert.ok((await agent.callTool({ name, arguments: name === 'run_command' ? { command: 'list' } : {} })).isError);
      }
      await Promise.all([access('logs', true), access('console', true)]);
      assert.equal((await agent.listTools()).tools.length, 11);
      assert.ok(!(await agent.callTool({ name: 'search_log', arguments: {} })).isError);
      assert.ok((await run('list')).isError);
      await access('commands', true);
      const commandTool = (await agent.listTools()).tools.find(t => t.name === 'run_command');
      assert.equal(commandTool?.annotations?.readOnlyHint, false);
      assert.equal(commandTool?.annotations?.destructiveHint, true);
      assert.match(JSON.stringify(await run('list')), /must be online/);
      assert.ok((await client.callTool({ name: 'run_command', arguments: { command: 'list' } })).isError);

      await panel.manager.acceptEula();
      await panel.manager.start();
      const deadline = Date.now() + 20_000;
      while (!panel.manager.isOnline() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 150));
      assert.ok(panel.manager.isOnline());
      for (const invalid of [' ', '/', '--help', 'list\nsay hi', 'say\0hi', 'a'.repeat(501)]) {
        assert.ok((await run(invalid)).isError);
      }
      assert.match(JSON.stringify(await run('/list')), /0 of a max of 20/);
      await panel.manager.command('login hidden');
      const consoleResult = await agent.callTool({ name: 'read_console', arguments: {} });
      assert.match(JSON.stringify(consoleResult), /MCP · Assistant/);
      assert.doesNotMatch(JSON.stringify(consoleResult), /hidden/);
      await access('commands', false);
      assert.ok((await run('list')).isError);
      assert.equal(panel.manager.history().filter(line => line.kind === 'cmd' && line.text.includes('MCP')).length, 1);
      await access('logs', false);
      assert.ok((await agent.callTool({ name: 'search_log', arguments: {} })).isError);
      assert.ok(!(await agent.callTool({ name: 'read_console', arguments: {} })).isError);
      assert.equal((await admin('DELETE', key.id)).statusCode, 200);
      assert.equal((await panel.app.inject({ method: 'GET', url: '/mcp', headers: auth })).statusCode, 401);
    } finally {
      await agent.close();
    }
  });

  test('retains permissions after restart but resets them on environment key rotation', async () => {
    const key = (await admin('GET')).json().keys[0];
    await admin('PUT', key.id, { permission: 'commands', enabled: true });
    for (const same of [true, false]) {
      const config = loadConfig({ ...env, DATA_DIR: dataDir,
        MCP_TOKEN_SHA256: same ? createHash('sha256').update(token).digest('hex') : '1'.repeat(64) });
      const { app } = await buildApp(config);
      try {
        const listed = await app.inject({ method: 'GET', url: '/api/mcp/keys', cookies: { maicra_session: session } });
        assert.equal(listed.json().keys[0].permissions.commands, same);
      } finally {
        await app.close();
      }
    }
  });
});
