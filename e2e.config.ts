import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';

// デプロイされるものと同じビルド済みの成果物を対象にする（npm run test:e2e が先に vite build する）。
export default {
  tests: 'tests/e2e/**/*.e2e.ts',
  targets: [
    {
      engine: web(),
      // ポート 0 で e2e が実行ごとに空きポートを選び {port} に入れる（別の作業ツリーと同時に走らせても衝突しない）。
      // 開発サーバー（3000 番）とは別で、strictPort なので選ばれたポートを使えなければ失敗する。
      app: {
        url: 'http://127.0.0.1:0',
        command: { executable: 'npm', args: ['run', 'preview', '--', '--host', '127.0.0.1', '--port', '{port}'], env: { DISABLE_WORKER_INSPECTOR: '1' } },
      },
    },
  ],
} satisfies E2EConfig;
