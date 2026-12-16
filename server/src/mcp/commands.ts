import { z } from 'zod';
import { ApiError } from '../errors.js';
import type { SoftwareInfo } from '../types.js';
import { argumentTips, purposes } from './commandNotes.js';
import type { CommandReports } from './reports.js';
import { page, type Page } from './world.js';

const name = z.string().min(1).max(160).regex(/^[^\x00-\x1f\x7f]+$/);
const constraints = z.record(name, z.union([z.string(), z.number(), z.boolean()]));
const node = z.object({
  type: z.enum(['root', 'literal', 'argument']),
  parser: name.optional(),
  properties: constraints.optional(),
  executable: z.boolean().optional(),
  redirect: z.array(name).max(32).optional(),
  permissions: z.record(name, z.unknown()).optional(),
  get children(): z.ZodOptional<z.ZodRecord<typeof name, typeof node>> {
    return z.record(name, node).optional();
  },
});
type Node = z.infer<typeof node>;
type Argument = { name: string; parser: string; properties?: Node['properties'] };
type Form = { syntax: string; arguments?: Argument[]; continueWith?: string; canEndHere?: boolean };
type Command = { aliasOf?: string; permissions?: Node['permissions']; forms: Form[] };
type Search = Page & { contains?: string };

function commandTree(raw: unknown) {
  const root = node.parse(raw);
  if (root.type !== 'root' || !root.children || !Object.keys(root.children).length) throw new Error('Missing command tree');
  const commands = new Map<string, Command>();
  for (const [label, child] of Object.entries(root.children)) {
    // Resolve aliases only at the root. Expanding redirects below it would recurse forever
    // through execute, which can chain any number of modifiers before a nested command.
    const aliasOf = child.redirect?.[0];
    const target = aliasOf ? root.children[aliasOf] : child;
    if (!target || target.type !== 'literal') throw new Error('Invalid command');
    const forms: Form[] = [];
    function visit(current: Node, syntax: string, args: Argument[], depth: number) {
      if (depth > 48) throw new Error('Invalid command depth');
      const form: Form = { syntax, arguments: args.length ? args : undefined };
      if (current.redirect?.length) {
        form.continueWith = current.redirect.join(' ') + ' subcommands';
        form.canEndHere = current.executable ?? false;
      } else if (!current.executable && !current.children && syntax.endsWith(' run')) {
        // The reports omit the empty redirect to the root for execute run and return run.
        form.syntax += ' <command>';
      } else if (!current.executable && !current.children) {
        throw new Error('Missing continuation');
      }
      if (current.executable || form.continueWith || !current.children) forms.push(form);
      for (const [part, next] of Object.entries(current.children ?? {})) {
        if (next.type === 'argument') {
          if (!next.parser) throw new Error('Missing argument parser');
          const argument = { name: part, parser: next.parser, properties: next.properties };
          visit(next, syntax + ' <' + part + '>', [...args, argument], depth + 1);
        } else {
          visit(next, syntax + ' ' + part, args, depth + 1);
        }
      }
    }
    visit(target, label, [], 0);
    commands.set(label, { aliasOf, forms, permissions: child.permissions ?? target.permissions });
  }
  return commands;
}

function legacyUsage(raw: unknown) {
  const commands = new Map<string, Command>();
  for (const line of z.string().parse(raw).split(/\r?\n/)) {
    const match = /^commands\.[\w.-]+\.usage=\/([\w-]+)(.*)$/.exec(line);
    if (!match) continue;
    const label = match[1]!;
    const entry = commands.get(label) ?? { forms: [] as Form[] };
    entry.forms.push({ syntax: label + match[2] });
    commands.set(label, entry);
  }
  if (!commands.size) throw new Error('No usage strings');
  return commands;
}

export async function commandReference(reports: CommandReports, software: SoftwareInfo, input: Search & { command?: string }) {
  const legacy = /^1\.(?:[0-9]|1[0-2])(?:\.|$)/.test(software.version);
  const { source, data } = legacy
    ? await reports.get(software.version, 'usage', legacyUsage)
    : await reports.get(software.version, 'commands', commandTree);
  const info = {
    software, source,
    scope: legacy ? 'Legacy Java usage strings only. Check live help for missing commands or aliases.'
      : 'Vanilla Java command report. Integrated-only or feature-gated commands may be unavailable. Plugins and mods can change the live command set.',
  };
  const search = input.contains?.toLowerCase() ?? '';
  const names = Array.from(data, ([command, entry]) => ({
    command, aliasOf: entry.aliasOf, purpose: purposes.get(entry.aliasOf ?? command), variants: entry.forms.length,
  })).sort((a, b) => a.command.localeCompare(b.command));
  if (!input.command) {
    return { ...info, ...page(names.filter(c => [c.command, c.aliasOf, c.purpose].join(' ').toLowerCase().includes(search)), input) };
  }
  const label = input.command.toLowerCase().replace(/^\/?(?:minecraft:)?/, '');
  const entry = data.get(label);
  if (!entry) {
    return {
      ...info, found: false, command: label,
      suggestions: names.filter(c => c.command.includes(label)).slice(0, 10).map(c => c.command),
      hint: 'Absent from this report. For plugins, mods or aliases check live command help if authorized.',
    };
  }
  const matches = page(entry.forms.filter(form => form.syntax.toLowerCase().includes(search)), input);
  const parsers = new Set(matches.items.flatMap(form => form.arguments?.map(a => a.parser) ?? []));
  return {
    ...info, found: true, command: label, purpose: purposes.get(entry.aliasOf ?? label),
    aliasOf: entry.aliasOf, aliases: names.filter(c => c.aliasOf === (entry.aliasOf ?? label)).map(c => c.command),
    permissions: entry.permissions,
    argumentTips: Object.fromEntries([...parsers].filter(p => argumentTips.has(p)).map(p => [p, argumentTips.get(p)])),
    ...matches,
  };
}

const registries = z.record(name, z.array(z.string().min(1).max(512)));
const blocks = z.record(name, z.tuple([z.record(name, z.array(z.string())), z.record(name, z.string())]));
// Early component reports (including 1.20.5 and 1.20.6) use a list per item.
const componentList = z.array(z.object({ type: name, value: z.unknown() }))
  .transform(rows => Object.fromEntries(rows.map(row => [row.type, row.value])));
const components = z.record(name, z.union([z.record(name, z.unknown()), componentList]));

export async function commandRegistry(reports: CommandReports, software: SoftwareInfo, input: Search & { registry?: string; id?: string }) {
  const registry = input.registry?.replace(/^minecraft:/, '');
  const id = input.id?.replace(/^minecraft:/, '');
  if (id && !registry) throw new ApiError(400, 'missing_registry', 'Specify a registry to look up an ID.');
  const { source, data } = await reports.get(software.version, 'registries', registries.parse);
  const info = { software, source, scope: 'Vanilla IDs only. Custom packs, mods and enabled features may change availability.' };
  const search = input.contains?.toLowerCase().replace(/^minecraft:/, '') ?? '';
  if (!registry) {
    const names = Object.entries(data).filter(([key]) => key.includes(search)).map(([registry, ids]) => ({ registry, count: ids.length }));
    return { ...info, ...page(names, input) };
  }
  if (!Object.hasOwn(data, registry)) throw new ApiError(404, 'unknown_registry', 'Unknown registry. Omit registry to list available names.');
  const ids = data[registry]!;
  if (!id) return { ...info, registry, ...page(ids.filter(value => value.includes(search)), input) };
  const found = ids.includes(id);
  const match = { ...info, registry, id, found };
  if (!found || (registry !== 'block' && registry !== 'item')) return match;
  if (registry === 'item' && !Object.hasOwn(data, 'data_component_type')) return match;
  try {
    if (registry === 'block') {
      const report = await reports.get(software.version, 'blocks', blocks.parse);
      const [states, defaults] = report.data[id] ?? [{}, {}];
      return { ...match, detailSource: report.source, states, defaults };
    }
    const report = await reports.get(software.version, 'item_components', components.parse);
    return { ...match, detailSource: report.source, defaultComponents: report.data[id] };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { ...match, detailUnavailable: error.message };
  }
}
