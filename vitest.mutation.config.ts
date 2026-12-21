import { configDefaults, defineConfig } from 'vitest/config';

// Integration は別プロセスの Worker を HTTP 越しに叩くので、Vite の変換で差し替える変異が効かない。
// 変異テストでは、vitest.config.ts の unit と同じ対象だけを実行する。
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    // 意図して外したテストを exclude に書く。書かないと、mutator が「変更されたテストを収集していない」と警告する。
    exclude: [...configDefaults.exclude, 'tests/integration/**', 'scripts/**'],
    environment: 'node',
  },
});
