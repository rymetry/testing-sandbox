import { describe, expect, it } from 'vitest';
import { SEED_USERS } from '../../worker/seed';
import { client, expectJson } from './client';

async function signIn(api: ReturnType<typeof client>) {
  const response = await api('POST', '/api/login', { username: 'alice', password: SEED_USERS.alice!.password });
  expect(response.status).toBe(200);
}

describe('billing', () => {
  it('answers 401 to a signed-out session and does not upgrade it', async () => {
    const api = client();
    await expectJson(await api('GET', '/api/billing'), 401, { error: 'Not signed in' });
    await expectJson(await api('POST', '/api/billing/upgrade'), 401, { error: 'Not signed in' });

    await signIn(api);
    await expectJson(await api('GET', '/api/billing'), 200, { plan: 'Free' });
  });

  it('starts on Free and stays on Pro after the upgrade', async () => {
    const api = client();
    await signIn(api);
    await expectJson(await api('GET', '/api/billing'), 200, { plan: 'Free' });
    await expectJson(await api('POST', '/api/billing/upgrade'), 200, { plan: 'Pro' });
    await expectJson(await api('GET', '/api/billing'), 200, { plan: 'Pro' });
  });
});
