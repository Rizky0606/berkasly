import { defineConfig } from 'vitest/config';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    // Tests import compiled specifiers ('./pdf-merge.js') per NodeNext; map them back to TS sources so CI
    // never executes stale compiled artifacts committed by mistake.
    extensionAlias: {
      '.js': ['.ts', '.tsx', '.js']
    }
  },
  test: {
    include: ['**/*.test.ts', '**/*.test.mjs'],
    exclude: ['**/node_modules/**', '**/.next/**', '**/dist/**']
  }
});
