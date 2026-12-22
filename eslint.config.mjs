import eslint from '@eslint/js';

const runtimeGlobals = {
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  Blob: 'readonly',
  Buffer: 'readonly',
  URLSearchParams: 'readonly',
  FormData: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  TextDecoder: 'readonly',
  URL: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  fetch: 'readonly',
  process: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly'
};

export default [
  {
    ignores: [
      '**/*.ts',
      '**/*.tsx',
      '**/.next/**',
      '**/dist/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/node_modules/**',
      'packages/db/src/generated/**',
      'pnpm-lock.yaml'
    ]
  },
  eslint.configs.recommended,
  {
    languageOptions: { globals: runtimeGlobals }
  },
  {
    languageOptions: { globals: runtimeGlobals },
    // These expressions intentionally remove control bytes from untrusted names before filesystem/archive use.
    files: [
      'apps/web/src/lib/files/file-stream.js',
      'apps/web/src/lib/jobs/archive.js',
      'apps/web/src/lib/upload-stream.js',
      'packages/core/src/adapters/archive/*.js',
      'packages/core/src/adapters/ghostscript/*.js',
      'packages/core/src/adapters/gotenberg/*.js',
      'packages/core/src/adapters/poppler/*.js',
      'packages/core/src/adapters/qpdf/*.js',
      'packages/core/src/adapters/sharp/*.js'
    ],
    rules: { 'no-control-regex': 'off' }
  }
];
