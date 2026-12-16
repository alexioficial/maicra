import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { commandReference, commandRegistry } from './commands.js';
import { CommandReports } from './reports.js';

const software = { type: 'paper', version: '1.21.1', java: '21' } as const;
const first = { offset: 0, limit: 25 };
const player = { type: 'argument', parser: 'minecraft:entity', properties: { type: 'players', amount: 'multiple' } };
const tree = {
  type: 'root',
  children: {
    experience: {
      type: 'literal', permissions: { level: 2 },
      children: {
        add: { type: 'literal', children: {
          targets: { ...player, children: {
            amount: { type: 'argument', executable: true, parser: 'brigadier:integer', properties: { min: -100, max: 100 },
              children: { levels: { type: 'literal', executable: true } } },
          } },
        } },
      },
    },
    xp: { type: 'literal', redirect: ['experience'] },
    execute: { type: 'literal', children: {
      run: { type: 'literal' },
      as: { type: 'literal', children: { targets: { ...player, redirect: ['execute'] } } },
      if: { type: 'literal', children: { entity: { type: 'literal', children: {
        targets: { ...player, executable: true, redirect: ['execute'] },
      } } } },
    } },
  },
};

describe('Java command reference', () => {
  test('pages and searches names and preserves arguments, optional endings, aliases and permissions', async () => {
    const reports = new CommandReports(async () => Response.json(tree));
    const query = (command?: string, contains?: string, offset = 0) =>
      commandReference(reports, software, { command, contains, offset, limit: 1 });
    const list = await query(undefined, 'POINTS');
    assert.ok('items' in list);
    assert.equal(list.total, 2);
    assert.equal(list.nextOffset, 1);
    const alias = await query('/minecraft:XP');
    assert.ok('aliasOf' in alias);
    assert.equal(alias.aliasOf, 'experience');
    assert.deepEqual(alias.permissions, { level: 2 });
    assert.equal(alias.total, 2);
    assert.equal(alias.items[0]?.syntax, 'xp add <targets> <amount>');
    assert.deepEqual(alias.items[0]?.arguments?.[0]?.properties, player.properties);
    assert.deepEqual(alias.items[0]?.arguments?.[1]?.properties, { min: -100, max: 100 });
    assert.match(alias.argumentTips['minecraft:entity']!, /@s/);
    const second = await query('experience', 'levels');
    assert.ok('aliases' in second);
    assert.deepEqual(second.aliases, ['xp']);
    assert.equal(second.items[0]?.syntax, 'experience add <targets> <amount> levels');
    assert.equal(second.nextOffset, null);
    const unknown = await query('home');
    assert.ok('found' in unknown && !unknown.found);
  });

  test('represents nested commands and distinguishes terminal and nonterminal execute branches', async () => {
    const reports = new CommandReports(async () => Response.json(tree));
    const result = await commandReference(reports, software, { command: 'execute', ...first });
    assert.ok('argumentTips' in result);
    assert.deepEqual(result.items.map(i => [i.syntax, i.continueWith, i.canEndHere]), [
      ['execute run <command>', undefined, undefined],
      ['execute as <targets>', 'execute subcommands', false],
      ['execute if entity <targets>', 'execute subcommands', true],
    ]);
  });

  test('shares concurrent requests, uses the configured version and never forwards search text', async () => {
    const urls: string[] = [];
    const reports = new CommandReports(async (url, options) => {
      urls.push(String(url));
      assert.equal(options?.redirect, 'error');
      return Response.json(String(url).includes('1.21.1-') ? tree
        : { type: 'root', children: { list: { type: 'literal', executable: true } } });
    });
    const input = { ...first, contains: 'private text' };
    await Promise.all([commandReference(reports, software, input), commandReference(reports, software, input)]);
    const changed = await commandReference(reports, { ...software, version: '26.1' }, { ...first, command: 'xp' });
    assert.ok('found' in changed && !changed.found);
    await commandReference(reports, { ...software, type: 'snapshot', version: '24w14a' }, first);
    assert.deepEqual(urls, ['1.21.1', '26.1', '24w14a'].map(v =>
      'https://raw.githubusercontent.com/misode/mcmeta/' + v + '-summary/commands/data.min.json'));
    for (const version of ['LATEST', '../other', '1.2?data=test', 'https://example.com']) {
      await assert.rejects(commandReference(reports, { ...software, version }, first), /concrete Java version/);
    }
    assert.equal(urls.length, 3);
  });

  test('uses historical reports or usage strings without treating arbitrary language text as commands', async () => {
    const reports = new CommandReports(async url => {
      if (String(url).endsWith('/1.13.1/generated/reports/commands.json')) return Response.json(tree);
      assert.match(String(url), /1\.12\.2\/assets\/minecraft\/lang\/en_us\.lang$/);
      return new Response('commands.generic.usage=Usage: %s\r\ncommands.give.usage=/give <player> <item> [data]\r\nother=/bad');
    });
    const report = await commandReference(reports, { ...software, version: '1.13.1' }, first);
    assert.ok('items' in report && report.total === 3);
    const old = await commandReference(reports, { ...software, version: '1.12.2' }, { ...first, command: 'give' });
    assert.ok('argumentTips' in old);
    assert.equal(old.items[0]?.syntax, 'give <player> <item> [data]');
    assert.match(old.scope, /Legacy/);
  });

  test('rejects bad responses, bounds downloads and briefly caches failures without changing versions', async () => {
    for (const response of [
      new Response('private error text', { status: 404 }), new Response('invalid JSON'), Response.json({}),
      Response.json({ type: 'root', children: { tp: { type: 'literal', redirect: ['missing'] } } }),
      new Response('x'.repeat(4 * 1024 * 1024 + 1)), Response.json(tree, { headers: { 'content-length': '99999999' } }),
    ]) {
      let calls = 0;
      const reports = new CommandReports(async () => { calls++; return response; });
      for (let i = 0; i < 2; i++) {
        await assert.rejects(commandReference(reports, software, first), /No usable commands report for Java 1\.21\.1/);
      }
      assert.equal(calls, 1);
    }
  });

  test('pages registries, resolves namespaced IDs and reports block states and default item components', async () => {
    const reports = new CommandReports(async url => {
      if (String(url).includes('/blocks/')) return Response.json({ oak_log: [{ axis: ['x', 'y', 'z'] }, { axis: 'y' }] });
      if (String(url).includes('/item_components/')) return Response.json({ bucket: { 'minecraft:max_stack_size': 16 } });
      return Response.json({ block: ['oak_log', 'birch_log'], item: ['bucket'], data_component_type: ['max_stack_size'] });
    });
    const query = (registry?: string, id?: string, contains?: string) =>
      commandRegistry(reports, software, { ...first, limit: 1, registry, id, contains });
    const list = await query();
    assert.ok('nextOffset' in list && list.nextOffset === 1 && list.total === 3);
    const names = await query('block', undefined, 'minecraft:birch');
    assert.ok('items' in names);
    assert.deepEqual(names.items, ['birch_log']);
    const block = await query('minecraft:block', 'minecraft:oak_log');
    assert.ok('states' in block);
    assert.deepEqual(block.states.axis, ['x', 'y', 'z']);
    assert.deepEqual(block.defaults, { axis: 'y' });
    const item = await query('item', 'bucket');
    assert.ok('defaultComponents' in item);
    assert.deepEqual(item.defaultComponents, { 'minecraft:max_stack_size': 16 });
    const unknown = await query('item', 'missing');
    assert.ok('found' in unknown && !unknown.found);
    await assert.rejects(query('constructor'), /Unknown registry/);
  });

  test('preserves a verified ID when its optional details are unavailable', async () => {
    const reports = new CommandReports(async url => String(url).includes('/registries/')
      ? Response.json({ block: ['glass'] }) : new Response('', { status: 404 }));
    const block = await commandRegistry(reports, software, { ...first, registry: 'block', id: 'glass' });
    assert.ok('detailUnavailable' in block && block.found);
  });

  test('normalizes early list-based item components', async () => {
    const reports = new CommandReports(async url => String(url).includes('/registries/')
      ? Response.json({ item: ['bucket'], data_component_type: ['max_stack_size'] })
      : Response.json({ bucket: [{ type: 'minecraft:max_stack_size', value: 16 }] }));
    const item = await commandRegistry(reports, { ...software, version: '1.20.5' }, { ...first, registry: 'item', id: 'bucket' });
    assert.ok('defaultComponents' in item);
    assert.deepEqual(item.defaultComponents, { 'minecraft:max_stack_size': 16 });
  });
});
