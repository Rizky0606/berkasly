import eslint from '@eslint/js';

export default [
  {
    ignores: [
      '**/*.ts',
      '**/*.tsx',
      '**/.next/**',
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'pnpm-lock.yaml'
    ]
  },
  eslint.configs.recommended
];
