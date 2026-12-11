import { Readable } from 'node:stream';

const ANSI_CODES = /\u001b\[[0-9;]*[A-Za-z]/g;
const LOOPBACK = String.raw`(?:127(?:\.\d{1,3}){3}|::1|0:0:0:0:0:0:0:1)`;
const RCON_CLIENT = `Thread RCON Client /${LOOPBACK}`;
const RCON_OPEN = `${RCON_CLIENT} started`;
const RCON_CLOSE = `${RCON_CLIENT} shutting down`;
export const LOCAL_RCON_MESSAGE = `(?:${RCON_OPEN}|${RCON_CLOSE})`;

const RCON_LOG_LINE = new RegExp(String.raw`^(?:\[[^\]\r\n]+\] )?(?:` +
  String.raw`\[RCON Listener(?: #\d+)?/INFO\](?: \[[^\]\r\n]+\])?:? ${RCON_OPEN}|` +
  String.raw`\[RCON Client /${LOOPBACK}(?: #\d+)?/INFO\](?: \[[^\]\r\n]+\])?:? ${RCON_CLOSE}|` +
  String.raw`\[\d{2}:\d{2}:\d{2} INFO\]: ${LOCAL_RCON_MESSAGE})\r?$`);

export function isLocalRconLogLine(line: string): boolean {
  return RCON_LOG_LINE.test(line.replace(ANSI_CODES, ''));
}

export function filterServerLog(text: string): string {
  return text.split('\n').filter((line) => !isLocalRconLogLine(line)).join('\n');
}

/** Apply the same filter to full downloads while keeping the original line endings. */
export function filterServerLogStream(stream: Readable): Readable {
  return Readable.from((async function* () {
    let pending = '';
    for await (const chunk of stream.setEncoding('utf8')) {
      pending += chunk;
      const end = pending.lastIndexOf('\n') + 1;
      if (end === 0) continue;
      yield filterServerLog(pending.slice(0, end));
      pending = pending.slice(end);
    }
    if (pending && !isLocalRconLogLine(pending)) yield pending;
  })());
}
