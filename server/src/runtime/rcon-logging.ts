import tar from 'tar-stream';
import { LOCAL_RCON_MESSAGE } from '../logs.js';
import type { RuntimeSpec } from './types.js';

const FILTER_FILE = 'maicra-rcon-log4j2.xml';
const FILTER_FORMAT = `<Filters>
  <ThresholdFilter level="WARN" onMatch="ACCEPT" onMismatch="NEUTRAL" />
  <RegexFilter regex="${LOCAL_RCON_MESSAGE}" onMatch="DENY" onMismatch="NEUTRAL" />
</Filters>`;

const FILTER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Configuration>
  <Loggers>
    <Logger name="net.minecraft.server.rcon.thread.GenericThread">${FILTER_FORMAT}</Logger>
    <Logger name="net.minecraft.server.rcon.thread.RconClient">${FILTER_FORMAT}</Logger>
  </Loggers>
</Configuration>
`;

export const RCON_LOGGING_JVM_OPTION = `-Dlog4j.configurationFile=classpath:log4j2.xml,/tmp/${FILTER_FILE}`;

export function supportsRconLogFilter(spec: RuntimeSpec): boolean {
  if (spec.type !== 'paper' && spec.type !== 'purpur') return false;
  // These releases have a Mojang-mapped runtime and a bundled Log4j configuration.
  const version = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(spec.version);
  if (!version) return false;
  const [, major, minor, patch = '0'] = version;
  return Number(major) > 1 || (major === '1' && (Number(minor) > 20 || (minor === '20' && Number(patch) >= 5)));
}

/** Keep the overlay in the container so it is available on automatic Docker restarts. */
export function packRconLogFilter() {
  const archive = tar.pack();
  archive.entry({ name: FILTER_FILE, mode: 0o644 }, FILTER_XML);
  archive.finalize();
  return archive;
}
