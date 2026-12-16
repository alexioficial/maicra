import { z } from 'zod';
import { ApiError } from '../errors.js';
import type { FileService } from '../files.js';
import { parseProperties } from '../properties.js';

const uuidFile = /^([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\.json$/i;
const profile = z.object({ uuid: z.string().toLowerCase(), name: z.string().min(1).max(64) });
const progress = z.object({ done: z.boolean(), criteria: z.record(z.string(), z.string()).default({}) });
const statistics = z.object({ stats: z.record(z.string(), z.record(z.string(), z.number())) });

export interface Page {
  offset: number;
  limit: number;
}

export function page<T>(items: T[], { offset, limit }: Page) {
  const end = offset + limit;
  return { total: items.length, nextOffset: end < items.length ? end : null, items: items.slice(offset, end) };
}

export async function properties(files: FileService) {
  try {
    return parseProperties(await files.readText('/server.properties'));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return {};
    throw error;
  }
}

export async function worldName(files: FileService) {
  const name = (await properties(files))['level-name'] || 'world';
  if (name.split('/').some(part => !part || part.startsWith('.') || /[\\:\0]/.test(part))) {
    throw new ApiError(400, 'invalid_world', 'The configured world path is unavailable.');
  }
  return name;
}

export async function profiles(files: FileService, list: 'usercache' | 'ops' | 'whitelist' | 'banned-players') {
  try {
    const raw = await files.readText('/' + list + '.json');
    return z.array(profile).parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return [];
    throw error;
  }
}

async function playerNames(files: FileService) {
  const names = new Map<string, string>();
  for (const source of ['usercache', 'whitelist', 'ops', 'banned-players'] as const) {
    // The cache can expire and a damaged list should not hide a player's progress.
    const entries = await profiles(files, source).catch(() => []);
    for (const { uuid, name } of entries) {
      if (!names.has(uuid)) names.set(uuid, name);
    }
  }
  return names;
}

type Query =
  | { kind: 'advancement'; id: string }
  | { kind: 'stat'; category: string; id: string };

function readValue(data: unknown, query: Query) {
  if (query.kind === 'stat') {
    const { stats } = statistics.parse(data);
    return { value: stats[query.category]?.[query.id] ?? 0 };
  }
  const entries = z.record(z.string(), z.unknown()).parse(data);
  if (!Object.hasOwn(entries, query.id)) return null;
  const entry = progress.parse(entries[query.id]);
  return entry.done ? { criteria: entry.criteria } : null;
}

async function records(files: FileService, kind: Query['kind']) {
  const world = await worldName(files);
  const folder = world + (kind === 'stat' ? '/stats' : '/advancements');
  const { entries } = await files.list(folder);
  const names = await playerNames(files);
  const players = entries.flatMap(entry => {
    const uuid = uuidFile.exec(entry.name)?.[1]?.toLowerCase();
    if (entry.type !== 'file' || !uuid) return [];
    return [{ uuid, name: names.get(uuid) ?? null, file: folder + '/' + entry.name }];
  });
  return { world, players };
}

/** Page the source files so that a single request cannot scan an unbounded number of players. */
export async function scan(files: FileService, query: Query, pagination: Page) {
  const { world, players } = await records(files, query.kind);
  const { items, total, nextOffset } = page(players, pagination);
  const matches = [];
  const unreadable = [];
  for (const { file, ...player } of items) {
    try {
      const result = readValue(JSON.parse(await files.readText(file)), query);
      if (result) matches.push({ ...player, ...result });
    } catch {
      unreadable.push(player);
    }
  }
  return { world, query, totalFiles: total, nextOffset, checked: items.length - unreadable.length, unreadable, matches };
}

export async function playerRecords(files: FileService, input: Page & {
  player: string;
  type: 'advancements' | 'stats';
  contains?: string;
  includeRecipes: boolean;
}) {
  const { world, players } = await records(files, input.type === 'stats' ? 'stat' : 'advancement');
  const key = input.player.toLowerCase();
  const found = players.filter(p => p.uuid === key || p.name?.toLowerCase() === key);
  const player = found[0];
  if (!player) throw new ApiError(404, 'no_player', 'No saved record for that player. Try a UUID.');
  if (found.length > 1) throw new ApiError(400, 'ambiguous_player', 'Multiple players have this name. Use a UUID.');
  const { file, ...identity } = player;
  const data = JSON.parse(await files.readText(file));
  const filter = input.contains?.toLowerCase() ?? '';
  if (input.type === 'stats') {
    const { stats } = statistics.parse(data);
    const rows = Object.entries(stats).flatMap(([category, values]) =>
      Object.entries(values).map(([id, value]) => ({ category, id, value })));
    return { world, ...identity, ...page(rows.filter(row => (row.category + ' ' + row.id).includes(filter)), input) };
  }
  const entries = z.record(z.string(), z.unknown()).parse(data);
  const rows = Object.entries(entries)
    .filter(([id]) => id.includes(':') && id.includes(filter) && (input.includeRecipes || !id.includes(':recipes/')))
    .map(([id, entry]) => ({ id, ...progress.parse(entry) }));
  return { world, ...identity, ...page(rows, input) };
}
