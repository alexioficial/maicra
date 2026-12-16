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

describe('read-only MCP endpoint', () => {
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
    panel = await buildApp(config, { versions });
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

  test('advertises only read tools and exposes selected settings', async () => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 8);
    assert.ok(tools.every(tool => tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint));
    assert.equal((await call('server_status')).status, 'offline');
    assert.deepEqual((await call('server_settings')).properties, { 'level-name': 'survival', difficulty: 'hard' });
    assert.deepEqual((await call('list_players', { list: 'usercache' })).items, [{ uuid: alice, name: 'Alice' }]);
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
});
