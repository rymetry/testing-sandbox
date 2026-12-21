import { defineConfig } from '@mizchi/mutator';

export default defineConfig({
  // Unit は worker/ の純粋ロジックも守るので、既定の src/** に worker/** を足す。
  include: ['src/**/*.{ts,tsx}', 'worker/**/*.ts'],
  vitestConfig: 'vitest.mutation.config.ts',
  // --since は既定ではソースの変更行にある変異だけを選ぶ。Unit テストだけを変えた差分でも、
  // 変えたテストファイルのテストが届く変異を選んで確かめる。
  includeTestChanges: true,
  // 変異の型検査に渡せる tsconfig は 1 つだけなので、src/ と worker/ の両方を含むものを渡す。
  typecheckTsconfig: 'tsconfig.mutation.json',
});
