import { ApiError } from '../errors.js';

type Report = 'commands' | 'registries' | 'blocks' | 'item_components' | 'usage';
const maxBytes = 4 * 1024 * 1024;

// Never interpolate a search term, player name or command into an upstream request.
function reportUrl(version: string, report: Report) {
  const raw = 'https://raw.githubusercontent.com/';
  if (!/^[0-9][a-zA-Z0-9_.+-]{0,63}$/.test(version)) {
    throw new ApiError(409, 'unknown_version', 'No concrete Java version is configured. Check live command help if authorized.');
  }
  if (report === 'usage') {
    const locale = Number(version.split('.')[1]) < 11 ? 'en_US' : 'en_us';
    return `${raw}InventivetalentDev/minecraft-assets/${version}/assets/minecraft/lang/${locale}.lang`;
  }
  if (report === 'commands' && /^1\.13(?:\.|$)/.test(version)) {
    return `${raw}Arcensoth/mcdata/${version}/generated/reports/commands.json`;
  }
  return `${raw}misode/mcmeta/${version}-summary/${report}/data.min.json`;
}

async function download(url: string, request: typeof fetch) {
  const response = await request(url, {
    redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'maicra-panel/0.1' },
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('Report unavailable');
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('Report too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Each HTTP request creates a new MCP server. Share only the public, versioned reports
// across those requests, including concurrent lookups and a brief cooldown on errors.
export class CommandReports {
  private readonly cache = new Map<Report, { version: string; expires: number; data: Promise<unknown> }>();

  constructor(private readonly request: typeof fetch = fetch) {}

  async get<T>(version: string, report: Report, parse: (data: unknown) => T) {
    const source = reportUrl(version, report);
    let entry = this.cache.get(report);
    if (!entry || entry.version !== version || entry.expires < Date.now()) {
      const data = download(source, this.request).then(text => parse(report === 'usage' ? text : JSON.parse(text)));
      entry = { version, expires: Date.now() + 24 * 3600_000, data };
      this.cache.set(report, entry);
    }
    try {
      return { source, data: await entry.data as T };
    } catch {
      entry.expires = Math.min(entry.expires, Date.now() + 60_000);
      throw new ApiError(502, 'report_unavailable',
        `No usable ${report} report for Java ${version}. Do not assume another version matches. Check live command help if authorized.`);
    }
  }
}
