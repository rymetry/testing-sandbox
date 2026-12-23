import { afterEach, describe, expect, it, vi } from 'vitest';

describe('e2e.config', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, '0'])('turns off usage telemetry when the launcher sets E2E_TELEMETRY_DISABLED to %s', async (value) => {
    vi.resetModules();
    vi.stubEnv('E2E_TELEMETRY_DISABLED', value);

    await import('../../e2e.config');

    expect(process.env.E2E_TELEMETRY_DISABLED).toBe('1');
  });
});
