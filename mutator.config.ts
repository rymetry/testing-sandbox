import { defineConfig } from '@mizchi/mutator';

export default defineConfig({
  // Unit は worker/ の純粋ロジックも守るので、既定の src/** に worker/** を足す。
  include: ['src/**/*.{ts,tsx}', 'worker/**/*.ts'],
  vitestConfig: 'vitest.mutation.config.ts',
  // 型検査に使える tsconfig は 1 つだけで、src/（DOM 型）と worker/（Workers 型）を 1 つでは検査できない。
  // 型が通らない変異も、テストで実行して判定する。
  typecheck: false,
});
