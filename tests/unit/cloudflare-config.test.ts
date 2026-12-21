import { describe, expect, it } from 'vitest';
import config from '../../cloudflare.config';

describe('cloudflare.config', () => {
  it('refuses to configure a Preview build, whose SESSIONS binding would reach the production data', () => {
    expect(() => config({ isPreview: true, mode: 'production' })).toThrow('Preview builds are disabled');
  });

  it('configures a production build', () => {
    expect(config({ isPreview: false, mode: 'production' }).worker.name).toBe('testing-sandbox');
  });
});
