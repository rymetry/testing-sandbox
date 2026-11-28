import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';

// デプロイされるものと同じビルド済みの成果物を対象にする（npm run test:e2e が先に vite build する）。
export default {
  tests: 'tests/e2e/**/*.e2e.ts',
  targets: [
    {
      engine: web(),
      app: {
        url: 'http://localhost:3000',
        command: { executable: 'npm', args: ['run', 'preview'], reuseExisting: true },
      },
    },
  ],
} satisfies E2EConfig;
