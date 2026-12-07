import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.js';

export const SESSION_COOKIE = 'maicra_session';
export const CHALLENGE_COOKIE = 'maicra_login_challenge';
export const LOGIN_CODE_MINUTES = 10;
const CODE_SECONDS = LOGIN_CODE_MINUTES * 60;
const RESEND_DELAY_MS = 60_000;
const SEND_WINDOW_MS = 60 * 60_000;
const SENDS_PER_WINDOW = 6;
const CODE_ATTEMPTS = 5;
const SESSION_SECONDS = 60 * 60 * 24 * 30;
const CHALLENGE_PATH = '/api/auth';

const digest = (value: string) => createHash('sha256').update(value).digest();

interface LoginChallenge {
  id: string;
  hash: Buffer;
  expiresAt: number;
  attemptsLeft: number;
}

/** The session is signed. Pending email challenges and their send limits live in memory. */
export class Auth {
  private readonly key: Buffer;
  private readonly adminEmailHash: Buffer;
  private readonly challenges = new Map<string, LoginChallenge>();
  private sendTimes: number[] = [];

  constructor(
    private readonly config: Config,
    private readonly sendLoginCode: (recipient: string, code: string) => Promise<void>,
    private readonly onDeliveryError?: (error: unknown) => void,
  ) {
    const email = config.adminEmail.toLowerCase();
    this.adminEmailHash = digest(email);
    this.key = digest(`maicra-email-session-v1\0${config.sessionSecret}\0${email}`);
  }

  requestCode(email: string, previous?: string): string {
    const id = randomBytes(32).toString('base64url');
    // Return an opaque challenge for any address so the response does not reveal the admin.
    if (!timingSafeEqual(digest(email.toLowerCase()), this.adminEmailHash)) {
      if (previous) this.challenges.delete(previous);
      return id;
    }

    const now = Date.now();
    for (const [key, challenge] of this.challenges) {
      if (challenge.expiresAt <= now) this.challenges.delete(key);
    }
    this.sendTimes = this.sendTimes.filter((time) => time > now - SEND_WINDOW_MS);
    const pending = previous ? this.challenges.get(previous) : undefined;
    if (previous) this.challenges.delete(previous);
    if (this.sendTimes.length >= SENDS_PER_WINDOW || now - (this.sendTimes.at(-1) ?? -Infinity) < RESEND_DELAY_MS) {
      if (pending) {
        pending.id = id;
        this.challenges.set(id, pending);
      }
      return id;
    }

    this.sendTimes.push(now);
    const code = randomInt(100_000_000).toString().padStart(8, '0');
    const challenge: LoginChallenge = {
      id,
      hash: this.hashCode(code),
      expiresAt: now + CODE_SECONDS * 1000,
      attemptsLeft: CODE_ATTEMPTS,
    };
    this.challenges.set(id, challenge);
    // Provider latency and failures stay out of the public response.
    setImmediate(async () => {
      try {
        await this.sendLoginCode(this.config.adminEmail, code);
      } catch (error) {
        this.challenges.delete(challenge.id);
        this.onDeliveryError?.(error);
      }
    });
    return id;
  }

  verifyCode(id: string | undefined, code: string): boolean {
    if (!id) return false;
    const challenge = this.challenges.get(id);
    if (!challenge) return false;
    const expired = challenge.expiresAt <= Date.now();
    const matches = !expired && timingSafeEqual(challenge.hash, this.hashCode(code));
    challenge.attemptsLeft -= 1;
    if (matches || expired || challenge.attemptsLeft === 0) this.challenges.delete(id);
    return matches;
  }

  private hashCode(code: string): Buffer {
    return createHmac('sha256', this.key).update(`login-code\0${code}`).digest();
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }

  createToken(): string {
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })).toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  verifyToken(token: string | undefined): boolean {
    if (!token) return false;
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return false;
    const expected = Buffer.from(this.sign(payload));
    const received = Buffer.from(signature);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return false;
    try {
      const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number };
      return typeof exp === 'number' && exp > Date.now() / 1000;
    } catch {
      return false;
    }
  }

  private isSecure(request: FastifyRequest): boolean {
    if (this.config.cookieSecure === 'true') return true;
    if (this.config.cookieSecure === 'false') return false;
    return request.protocol === 'https';
  }

  setCookie(request: FastifyRequest, reply: FastifyReply): void {
    reply.setCookie(SESSION_COOKIE, this.createToken(), {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_SECONDS,
      secure: this.isSecure(request),
    });
  }

  clearCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  setChallengeCookie(request: FastifyRequest, reply: FastifyReply, id: string): void {
    reply.setCookie(CHALLENGE_COOKIE, id, {
      httpOnly: true,
      sameSite: 'strict',
      path: CHALLENGE_PATH,
      maxAge: CODE_SECONDS,
      secure: this.isSecure(request),
    });
  }

  clearChallengeCookie(reply: FastifyReply, id: string | undefined): void {
    if (id) this.challenges.delete(id);
    reply.clearCookie(CHALLENGE_COOKIE, { path: CHALLENGE_PATH });
  }
}
