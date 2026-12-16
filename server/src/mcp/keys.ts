import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../config.js';
import { ApiError } from '../errors.js';
import type { FileService } from '../files.js';
import { HIDDEN_DIR } from '../state.js';
import type { McpKey, McpPermissions } from '../types.js';

export const keyName = z.string().trim().min(1).max(48).regex(/^[^\p{Cc}\p{Cf}\[\]\r\n]+$/u, 'Use a single line without brackets');
const permissions = z.strictObject({ console: z.boolean(), logs: z.boolean(), commands: z.boolean() });
const storedKey = z.object({
  id: z.uuid(),
  name: keyName,
  createdAt: z.number(),
  permissions,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const keyFile = z.object({
  keys: z.array(storedKey),
  environment: z.object({ id: z.string(), permissions }).optional(),
});

const digest = (value: string) => createHash('sha256').update(value).digest();
type Entry = McpKey & { digest: string };
const publicKey = ({ digest: _, ...key }: Entry): McpKey => key;

/** Separate from Minecraft settings so changing a key never changes the container spec. */
export class McpKeys {
  private readonly file: string;
  private entries: Entry[] = [];
  private pending = Promise.resolve();

  constructor(private readonly config: Config, private readonly files: FileService) {
    this.file = path.join(config.dataDir, HIDDEN_DIR, 'mcp.json');
  }

  async load(): Promise<void> {
    let data: z.infer<typeof keyFile> = { keys: [] };
    try {
      data = keyFile.parse(JSON.parse(await fs.readFile(this.file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot load saved MCP keys');
    }
    this.entries = data.keys.map(key => ({ ...key, source: 'panel' }));
    const hash = this.config.mcpTokenSha256?.toLowerCase();
    if (hash) {
      // A replacement environment token must never inherit the previous token's command access.
      const id = 'env-' + digest(hash).toString('hex').slice(0, 24);
      this.entries.unshift({
        source: 'environment', name: 'Environment key', id, digest: hash, createdAt: null,
        permissions: data.environment?.id === id ? data.environment.permissions : { console: false, logs: true, commands: false },
      });
    }
  }

  get enabled() {
    return this.entries.length > 0;
  }

  list() {
    return { keys: this.entries.map(publicKey) };
  }

  authenticate(token: string): McpKey | undefined {
    const hash = digest(token);
    const key = this.entries.find(entry => timingSafeEqual(hash, Buffer.from(entry.digest, 'hex')));
    return key && publicKey(key);
  }

  private async save(entries: Entry[]) {
    const env = entries.find(entry => entry.source === 'environment');
    const data = {
      environment: env && { id: env.id, permissions: env.permissions },
      keys: entries.filter(entry => entry.source === 'panel').map(({ source: _, ...key }) => key),
    };
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      await this.files.own(tmp);
      await fs.rename(tmp, this.file);
    } catch (error) {
      await fs.rm(tmp, { force: true });
      throw error;
    }
    this.entries = entries;
  }

  // Serialize read-modify-write operations from different panel tabs.
  private change(update: (entries: Entry[]) => Entry[]) {
    const saved = this.pending.then(() => this.save(update(this.entries)));
    this.pending = saved.catch(() => {});
    return saved.then(() => this.list());
  }

  async create(name: string) {
    const token = 'maicra_' + randomBytes(32).toString('base64url');
    const response = await this.change(entries => {
      if (name.toLowerCase() === 'environment key' || entries.some(key => key.name.toLowerCase() === name.toLowerCase())) {
        throw new ApiError(409, 'duplicate_key', 'Choose a different key name.');
      }
      return [...entries, {
        id: randomUUID(), source: 'panel', createdAt: Date.now(), name,
        digest: digest(token).toString('hex'), permissions: { console: false, logs: false, commands: false },
      }];
    });
    return { ...response, token };
  }

  update(id: string, permission: keyof McpPermissions, enabled: boolean) {
    return this.change(entries => {
      const match = this.find(entries, id);
      return entries.map(key => key === match ? { ...key, permissions: { ...key.permissions, [permission]: enabled } } : key);
    });
  }

  revoke(id: string) {
    return this.change(entries => {
      const match = this.find(entries, id);
      if (match.source === 'environment') {
        throw new ApiError(409, 'environment_key', 'Remove MCP_TOKEN_SHA256 in the deployment environment to revoke this key.');
      }
      return entries.filter(key => key !== match);
    });
  }

  private find(entries: Entry[], id: string) {
    const key = entries.find(entry => entry.id === id);
    if (!key) throw new ApiError(404, 'unknown_key', 'This key no longer exists.');
    return key;
  }
}
