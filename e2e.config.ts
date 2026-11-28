import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';

// デプロイされるものと同じビルド済みの成果物を対象にする（npm run test:e2e が先に vite build する）。
export default {
  tests: 'tests/e2e/**/*.e2e.ts',
  targets: [
    {
      engine: web(),
      // 開発サーバー（3000 番）と分けた E2E 専用のポートで起動する。既に何かが応答していれば、それを使わずに失敗する（reuseExisting なし）。
      app: {
        url: 'http://localhost:4173',
        command: { executable: 'npm', args: ['run', 'preview', '--', '--port', '4173'] },
      },
    },
  ],
} satisfies E2EConfig;
