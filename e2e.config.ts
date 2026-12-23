import { web } from '@e2e-dev/web';
import { defineConfig } from 'e2e';
import { email } from './tests/e2e/services/email';
import { SEED_USERS } from './worker/seed';

const alice = SEED_USERS.alice;
if (!alice) {
  throw new Error('SEED_USERS.alice is required for E2E credentials.');
}

// e2e の CLI は、終わるときに利用状況を外部へ送る。この設定を評価したプロセスには、起動のしかたに関係なく送らせない。
process.env.E2E_TELEMETRY_DISABLED = '1';

// デプロイされるものと同じビルド済みの成果物を対象にする（npm run test:e2e が先に vite build する）。
export default defineConfig({
  tests: 'tests/e2e/**/*.e2e.ts',
  services: { email },
  credentials: {
    alice: {
      username: 'alice',
      password: alice.password,
    },
  },
  targets: [
    {
      engine: web(),
      // ポート 0 で e2e が実行ごとに空きポートを選び {port} に入れる（別の作業ツリーと同時に走らせても衝突しない）。
      // 開発サーバー（3000 番）とは別で、strictPort なので選ばれたポートを使えなければ失敗する。
      app: {
        url: 'http://127.0.0.1:0',
        command: {
          executable: 'npm',
          args: ['run', 'preview', '--', '--host', '127.0.0.1', '--port', '{port}'],
          env: ({ services }) => ({
            DISABLE_WORKER_INSPECTOR: '1',
            EMAIL_API_URL: services.email.url,
          }),
        },
      },
    },
  ],
});
