import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    cloudflare({
      viteEnvironment: { name: 'worker' },
      // inspector は既定で 9229 番から空きを探して開くため、同時に起動した別のサーバーと取り合って落ちる。E2E（e2e.config.ts）では開かない。
      inspectorPort: process.env.DISABLE_WORKER_INSPECTOR === '1' ? false : undefined,
    }),
  ],
  server: { port: 3000, strictPort: true },
  preview: { port: 3000, strictPort: true },
});
