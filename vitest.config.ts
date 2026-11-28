import { defineConfig } from 'vitest/config';

// vite.config.ts（cloudflare plugin 入り）は読ませず、Unit を Node 上の素の Vite 変換で動かす。
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'], environment: 'node' } },
      { test: { name: 'integration', include: ['tests/integration/**/*.test.ts'], globalSetup: ['tests/integration/global-setup.ts'] } },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}', 'worker/**/*.ts'],
      exclude: ['**/*.d.ts'],
      // coverage.txt は CI がジョブのサマリーに貼る。maxCols: 0 でファイル名を切り詰めない。
      reporter: ['text', ['text', { file: 'coverage.txt', maxCols: 0 }]],
    },
  },
});
