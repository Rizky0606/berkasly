import { z } from 'zod';

import { AppError, ErrorCode } from './errors.js';

const POSITIVE_INTEGER = z.coerce.number().int().positive();
const POSITIVE_NUMBER = z.coerce.number().positive();

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  APP_DOMAIN: z.string().trim().min(1),
  APP_ADDITIONAL_ORIGINS: z
    .string()
    .trim()
    .default('')
    .transform((value, context) => {
      if (value === '') {
        return [];
      }
      const origins: string[] = [];
      const seen = new Set<string>();
      for (const configuredOrigin of value.split(',').map((part) => part.trim())) {
        let parsed: URL;
        try {
          parsed = new URL(configuredOrigin);
        } catch {
          context.addIssue({ code: 'custom', message: 'APP_ADDITIONAL_ORIGINS harus berisi origin valid' });
          continue;
        }
        if (
          (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
          parsed.username !== '' ||
          parsed.password !== '' ||
          configuredOrigin !== parsed.origin ||
          configuredOrigin.includes('?') ||
          configuredOrigin.includes('#')
        ) {
          context.addIssue({ code: 'custom', message: 'APP_ADDITIONAL_ORIGINS harus berisi origin valid' });
          continue;
        }
        if (seen.has(parsed.origin)) {
          context.addIssue({ code: 'custom', message: 'APP_ADDITIONAL_ORIGINS tidak boleh berisi duplikat' });
          continue;
        }
        seen.add(parsed.origin);
        origins.push(parsed.origin);
      }
      return origins;
    }),
  POSTGRES_USER: z.string().trim().min(1),
  POSTGRES_PASSWORD: z.string().min(1),
  POSTGRES_DB: z.string().trim().min(1),
  DATABASE_URL: z.url().refine(
    (value) => value.startsWith('postgres://') || value.startsWith('postgresql://'),
    'DATABASE_URL harus memakai skema postgres:// atau postgresql://'
  ),
  REDIS_URL: z.url().refine(
    (value) => value.startsWith('redis://') || value.startsWith('rediss://'),
    'REDIS_URL harus memakai skema redis:// atau rediss://'
  ),
  GOTENBERG_URL: z.url().refine(
    (value) => value.startsWith('http://') || value.startsWith('https://'),
    'GOTENBERG_URL harus memakai skema http:// atau https://'
  ),
  HEIF_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  AVIF_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  DATA_DIR: z.string().trim().min(1),
  WORK_DIR: z.string().trim().min(1),
  MIN_FREE_DISK_MB: POSITIVE_INTEGER,
  OWNER_EMAIL: z.email(),
  OWNER_PASSWORD_HASH: z.string().regex(/^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[^$]+\$[^$]+$/, 'OWNER_PASSWORD_HASH harus berupa hash argon2id valid'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET minimal 32 karakter'),
  SESSION_TTL_DAYS: POSITIVE_INTEGER,
  MAX_UPLOAD_MB: POSITIVE_INTEGER,
  MAX_BATCH_FILES: POSITIVE_INTEGER,
  MAX_PDF_PAGES: POSITIVE_INTEGER,
  MAX_IMAGE_MEGAPIXELS: POSITIVE_NUMBER,
  ZIP_MAX_ENTRIES: POSITIVE_INTEGER,
  ZIP_MAX_RATIO: POSITIVE_NUMBER,
  ZIP_MAX_TOTAL_MB: POSITIVE_INTEGER,
  UPLOAD_TTL_HOURS: POSITIVE_INTEGER,
  OUTPUT_TTL_HOURS: POSITIVE_INTEGER,
  FAILED_ARTIFACT_TTL_HOURS: POSITIVE_INTEGER,
  CLEANUP_INTERVAL_MINUTES: POSITIVE_INTEGER,
  METRICS_INTERVAL_MINUTES: POSITIVE_INTEGER.default(5),
  ALERT_WEBHOOK_URL: z
    .string()
    .trim()
    .default('')
    .refine((value) => value === '' || z.url().safeParse(value).success, 'ALERT_WEBHOOK_URL harus URL valid atau kosong'),
  ALERT_WEBHOOK_TOKEN: z.string().trim().default('').refine(
    (value) => value === '' || /^[A-Za-z0-9_-]{32,}$/.test(value),
    'ALERT_WEBHOOK_TOKEN harus kosong atau token aman minimal 32 karakter'
  ),
  DISK_ALERT_PCT: z.coerce.number().int().min(1).max(99).default(80),
  ALERT_CONSECUTIVE_FAILURES: POSITIVE_INTEGER.default(3),
  HEAVY_SLOTS: POSITIVE_INTEGER,
  LIGHT_CONCURRENCY: POSITIVE_INTEGER,
  SHARP_CONCURRENCY: POSITIVE_INTEGER.default(2),
  SHARP_CACHE_MEMORY_MB: POSITIVE_INTEGER.default(100),
  TIMEOUT_DOC_TO_PDF_S: POSITIVE_INTEGER,
  TIMEOUT_PDF_COMPRESS_S: POSITIVE_INTEGER,
  TIMEOUT_IMAGE_S: POSITIVE_INTEGER,
  TIMEOUT_PDF_TO_IMAGES_S: POSITIVE_INTEGER.default(120),
  TIMEOUT_PDF_OCR_S: POSITIVE_INTEGER.default(600),
  TIMEOUT_PDF_TO_OFFICE_S: POSITIVE_INTEGER.default(600),
  TIMEOUT_TARGET_SIZE_S: POSITIVE_INTEGER
});

export type Environment = Record<string, string | undefined>;
export type BerkaslyConfig = z.infer<typeof configSchema>;

function normalizeOwnerPasswordHash(value: string | undefined): string | undefined {
  if (value === undefined || value.length < 2) {
    return value;
  }
  const first = value[0];
  const last = value.at(-1);
  return (first === last && (first === "'" || first === '"')) ? value.slice(1, -1) : value;
}

function issueFields(error: z.ZodError): string[] {
  const fields = error.issues.map((issue) => issue.path.join('.') || 'environment');
  return [...new Set(fields)];
}

export function loadConfig(environment: Environment = process.env): BerkaslyConfig {
  const result = configSchema.safeParse({
    ...environment,
    OWNER_PASSWORD_HASH: normalizeOwnerPasswordHash(environment.OWNER_PASSWORD_HASH)
  });

  if (!result.success) {
    const fields = issueFields(result.error);
    throw new AppError(
      ErrorCode.VALIDATION_FAILED,
      `Konfigurasi environment tidak valid: ${fields.join(', ')}`,
      { cause: result.error, details: { fields } }
    );
  }

  return result.data;
}
