import { z } from 'zod';
import type { PlayersInfo } from '../types.js';

export function monitorCommand(version: string): string[] {
  const command = ['mc-monitor', 'status', '--host', '127.0.0.1', '--port', '25565', '--json', '--timeout', '2s'];
  const legacy = /^1\.([0-6])(?:\.|$)/.exec(version);
  if (legacy) command.push(Number(legacy[1]) <= 3 ? '--use-old-server-list-ping' : '--use-server-list-ping');
  return command;
}

const countSchema = z.object({ online: z.number().int().nonnegative(), max: z.number().int().nonnegative() });
// mc-monitor wraps the status protocol response and preserves Go's capitalized Sample field.
const responseSchema = z.object({
  server_info: z.object({
    players: countSchema.extend({
      Sample: z.array(z.object({ name: z.string() })).nullish(),
    }),
  }),
});

export function parseMonitorPlayers(output: string): PlayersInfo | null {
  // Legacy ping modes print text even when --json is selected.
  const legacy = /^\S+:\d+ : (?:version=[^\r\n]*? )?online=(\d+) max=(\d+) motd='/.exec(output);
  if (legacy) {
    const counts = countSchema.safeParse({ online: Number(legacy[1]), max: Number(legacy[2]) });
    return counts.success ? { ...counts.data, names: [] } : null;
  }
  try {
    const response = responseSchema.safeParse(JSON.parse(output));
    if (!response.success) return null;
    const players = response.data.server_info.players;
    return { online: players.online, max: players.max, names: (players.Sample ?? []).map((player) => player.name) };
  } catch {
    return null;
  }
}
