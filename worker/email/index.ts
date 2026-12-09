export interface VerificationEmailPayload {
  to: string;
  subject: string;
  code: string;
  text: string;
}

export type EmailDeliveryOutcome = 'sent' | 'unconfigured' | 'failed';

export function isEmailDeliveryConfigured(env: Env): boolean {
  return Boolean(env.EMAIL_API_URL?.trim());
}

export async function deliverVerificationEmail(
  env: Env,
  email: string,
  code: string,
  signal?: AbortSignal,
): Promise<EmailDeliveryOutcome> {
  const endpoint = env.EMAIL_API_URL?.trim();
  if (!endpoint) return 'unconfigured';

  const payload: VerificationEmailPayload = {
    to: email,
    subject: 'Your verification code',
    code,
    text: `Code: ${code}`,
  };

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal,
    });
    const ok = response.status >= 200 && response.status < 300;
    await response.body?.cancel();
    return ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}
