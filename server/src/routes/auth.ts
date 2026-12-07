import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CHALLENGE_COOKIE } from '../auth.js';
import type { AppContext } from '../context.js';
import { ApiError } from '../errors.js';
import type { AuthMe } from '../types.js';

const requestCodeBody = z.strictObject({ email: z.string().trim().max(254).pipe(z.email()) });
const verifyCodeBody = z.strictObject({ code: z.string().regex(/^\d{8}$/) });

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/auth/request-code', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { email } = requestCodeBody.parse(request.body);
    const challenge = ctx.auth.requestCode(email, request.cookies[CHALLENGE_COOKIE]);
    ctx.auth.setChallengeCookie(request, reply, challenge);
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/auth/verify-code', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { code } = verifyCodeBody.parse(request.body);
    const challenge = request.cookies[CHALLENGE_COOKIE];
    if (!ctx.auth.verifyCode(challenge, code)) {
      throw new ApiError(401, 'invalid_code', 'This code is invalid or expired. Check it or request a new code.');
    }
    ctx.auth.clearChallengeCookie(reply, challenge);
    ctx.auth.setCookie(request, reply);
    return { email: ctx.config.adminEmail } satisfies AuthMe;
  });

  app.post('/api/auth/logout', async (request, reply) => {
    ctx.auth.clearChallengeCookie(reply, request.cookies[CHALLENGE_COOKIE]);
    ctx.auth.clearCookie(reply);
    return { ok: true };
  });

  // Protected by the global session check, so a 200 here means the session is valid.
  app.get('/api/auth/me', async () => ({ email: ctx.config.adminEmail }) satisfies AuthMe);
}
