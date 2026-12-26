import babelParser from '@babel/eslint-parser';
import eslint from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';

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
      '**/next-env.d.ts',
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
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: { plugins: ['typescript', 'jsx'] }
        }
      }
    },
    rules: {
      // Core ESLint rules don't model TypeScript's type declarations or JSX references.
      'no-undef': 'off',
      'no-unused-vars': 'off'
    }
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error'
    }
  },
  {
    // These expressions intentionally reject or remove control bytes from untrusted input.
    files: [
      'apps/web/src/lib/files/file-stream.{js,ts}',
      'apps/web/src/lib/jobs/archive.{js,ts}',
      'apps/web/src/lib/upload-stream.{js,ts}',
      'apps/worker/src/processor.ts',
      'apps/worker/src/verify/{image,pdf}.ts',
      'packages/core/src/adapters/{archive,ghostscript,gotenberg,poppler,qpdf,sharp}/*.{js,ts}',
      'packages/core/src/adapters/ocrmypdf/pdf-ocr.ts',
      'packages/core/src/adapters/pdf/{pdf-to-office,pdf-watermark}.ts',
      'packages/core/src/contracts/operations/{pdf-protect,pdf-watermark}.ts'
    ],
    rules: { 'no-control-regex': 'off' }
  }
];
