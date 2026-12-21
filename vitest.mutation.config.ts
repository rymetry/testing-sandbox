import { defineConfig } from 'vitest/config';

// Integration は別プロセスの Worker を HTTP 越しに叩くので、変異が届かない。
// 変異テストでは、vitest.config.ts の unit と同じ対象だけを実行する。
export default defineConfig({
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
