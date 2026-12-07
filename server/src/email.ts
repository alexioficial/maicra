import { z } from 'zod';
import { LOGIN_CODE_MINUTES } from './auth.js';
import type { LoginEmailConfig } from './config.js';

const deliveryResponse = z.object({
  success: z.literal(true),
  result: z.object({
    delivered: z.array(z.string()).default([]),
    queued: z.array(z.string()).default([]),
    permanent_bounces: z.array(z.string()).default([]),
    suppressed_recipients: z.array(z.string()).default([]),
  }),
});

export async function sendLoginCode(
  config: LoginEmailConfig,
  recipient: string,
  code: string,
  request: typeof fetch = fetch,
): Promise<void> {
  if (config.mode === 'console') {
    console.info(`Maicra development sign-in code: ${code}`);
    return;
  }

  const expires = `This code expires in ${LOGIN_CODE_MINUTES} minutes. If you did not request it, you can ignore this email.`;
  let response: Response;
  try {
    response = await request(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/email/sending/send`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${config.apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: { address: config.fromAddress, name: 'Maicra' },
        to: recipient,
        subject: 'Your Maicra sign-in code',
        text: `Your Maicra sign-in code is ${code}.\n\n${expires}`,
        html: `<p>Your Maicra sign-in code is <strong>${code}</strong>.</p><p>${expires}</p>`,
      }),
    });
  } catch {
    throw new Error('Could not reach Cloudflare Email Sending');
  }
  if (!response.ok) throw new Error(`Cloudflare Email Sending returned HTTP ${response.status}`);

  const parsed = deliveryResponse.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error('Cloudflare Email Sending returned an unsuccessful or invalid response');
  const { delivered, queued, permanent_bounces, suppressed_recipients } = parsed.data.result;
  const isRecipient = (address: string) => address.toLowerCase() === recipient.toLowerCase();
  if ([...permanent_bounces, ...suppressed_recipients].some(isRecipient) || ![...delivered, ...queued].some(isRecipient)) {
    throw new Error('Cloudflare Email Sending did not accept the recipient');
  }
}
