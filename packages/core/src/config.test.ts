import { describe, expect, it } from 'vitest';

import { loadConfig } from './config.js';
import { ErrorCode, isAppError } from './errors.js';

const VALID_ENV = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'debug',
  APP_DOMAIN: 'localhost',
  POSTGRES_USER: 'berkasly',
  POSTGRES_PASSWORD: 'database-password',
  POSTGRES_DB: 'berkasly_test',
  DATABASE_URL: 'postgresql://berkasly:database-password@localhost:5432/berkasly_test',
  REDIS_URL: 'redis://localhost:6379',
  GOTENBERG_URL: 'http://localhost:3000',
  DATA_DIR: '/tmp/berkasly-test/data',
  WORK_DIR: '/tmp/berkasly-test/work',
  MIN_FREE_DISK_MB: '2048',
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD_HASH: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA',
  SESSION_SECRET: '12345678901234567890123456789012',
  SESSION_TTL_DAYS: '7',
  MAX_UPLOAD_MB: '100',
  MAX_BATCH_FILES: '10',
  MAX_PDF_PAGES: '500',
  MAX_IMAGE_MEGAPIXELS: '100',
  ZIP_MAX_ENTRIES: '1000',
  ZIP_MAX_RATIO: '100',
  ZIP_MAX_TOTAL_MB: '1024',
  UPLOAD_TTL_HOURS: '24',
  OUTPUT_TTL_HOURS: '24',
  FAILED_ARTIFACT_TTL_HOURS: '1',
  CLEANUP_INTERVAL_MINUTES: '10',
  HEAVY_SLOTS: '1',
  LIGHT_CONCURRENCY: '2',
  SHARP_CONCURRENCY: '2',
  SHARP_CACHE_MEMORY_MB: '100',
  TIMEOUT_DOC_TO_PDF_S: '120',
  TIMEOUT_PDF_COMPRESS_S: '180',
  TIMEOUT_IMAGE_S: '60',
  TIMEOUT_PDF_TO_IMAGES_S: '120',
  TIMEOUT_PDF_OCR_S: '600',
  TIMEOUT_PDF_TO_OFFICE_S: '600',
  TIMEOUT_TARGET_SIZE_S: '240',
  HEIF_ENABLED: 'false'
} as const;

describe('loadConfig', () => {
  it('validates and coerces the supported environment', () => {
    const config = loadConfig(VALID_ENV);

    expect(config.NODE_ENV).toBe('test');
    expect(config.MAX_UPLOAD_MB).toBe(100);
    expect(config.MAX_IMAGE_MEGAPIXELS).toBe(100);
    expect(config.SESSION_SECRET).toBe(VALID_ENV.SESSION_SECRET);
    expect(config.HEIF_ENABLED).toBe(false);
    expect(config.SHARP_CONCURRENCY).toBe(2);
    expect(config.SHARP_CACHE_MEMORY_MB).toBe(100);
    expect(config.ALERT_WEBHOOK_TOKEN).toBe('');
    expect(config.APP_ADDITIONAL_ORIGINS).toEqual([]);
  });

  it('parses explicitly configured additional origins', () => {
    expect(loadConfig({
      ...VALID_ENV,
      APP_ADDITIONAL_ORIGINS: ' https://files.tailnet.example , https://berkasly.example.com '
    }).APP_ADDITIONAL_ORIGINS).toEqual([
      'https://files.tailnet.example',
      'https://berkasly.example.com'
    ]);
  });

  it.each([
    'https://files.tailnet.example/',
    'https://files.tailnet.example/path',
    'https://user:password@files.tailnet.example',
    'ftp://files.tailnet.example',
    'https://files.tailnet.example?next=/login',
    'https://files.tailnet.example#section',
    'https://files.tailnet.example,https://files.tailnet.example'
  ])('rejects malformed or duplicate additional origins without exposing values: %s', (origins) => {
    try {
      loadConfig({ ...VALID_ENV, APP_ADDITIONAL_ORIGINS: origins });
      expect.fail('loadConfig should reject invalid additional origins');
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) throw error;
      expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(error.message).toContain('APP_ADDITIONAL_ORIGINS');
      expect(error.message).not.toContain(origins);
    }
  });

  it('uses safe defaults for optional runtime settings', () => {
    const environment: Record<string, string | undefined> = { ...VALID_ENV };
    environment.NODE_ENV = undefined;
    environment.LOG_LEVEL = undefined;
    environment.HEIF_ENABLED = undefined;
    environment.SHARP_CONCURRENCY = undefined;
    environment.SHARP_CACHE_MEMORY_MB = undefined;
    environment.TIMEOUT_PDF_OCR_S = undefined;
    environment.TIMEOUT_PDF_TO_OFFICE_S = undefined;

    const config = loadConfig(environment);

    expect(config.NODE_ENV).toBe('development');
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.HEIF_ENABLED).toBe(false);
    expect(config.SHARP_CONCURRENCY).toBe(2);
    expect(config.SHARP_CACHE_MEMORY_MB).toBe(100);
    expect(config.TIMEOUT_PDF_OCR_S).toBe(600);
    expect(config.TIMEOUT_PDF_TO_OFFICE_S).toBe(600);
  });

  it('enables HEIF only when explicitly configured', () => {
    const config = loadConfig({ ...VALID_ENV, HEIF_ENABLED: 'true' });

    expect(config.HEIF_ENABLED).toBe(true);
  });

  it('keeps AVIF disabled unless explicitly enabled', () => {
    expect(loadConfig(VALID_ENV).AVIF_ENABLED).toBe(false);
    expect(loadConfig({ ...VALID_ENV, AVIF_ENABLED: 'true' }).AVIF_ENABLED).toBe(true);
  });

  it('accepts shell-style quotes around the password hash', () => {
    const config = loadConfig({ ...VALID_ENV, OWNER_PASSWORD_HASH: `'${VALID_ENV.OWNER_PASSWORD_HASH}'` });

    expect(config.OWNER_PASSWORD_HASH).toBe(VALID_ENV.OWNER_PASSWORD_HASH);
  });

  it('accepts a URL-safe relay bearer token of at least 32 characters', () => {
    const token = 'ab'.repeat(20);
    expect(loadConfig({ ...VALID_ENV, ALERT_WEBHOOK_TOKEN: token }).ALERT_WEBHOOK_TOKEN).toBe(token);
  });

  it('rejects a weak relay token without exposing its value', () => {
    const weakToken = 'relay-secret';
    try {
      loadConfig({ ...VALID_ENV, ALERT_WEBHOOK_TOKEN: weakToken });
      expect.fail('loadConfig should reject a weak relay token');
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) throw error;
      expect(error.message).toContain('ALERT_WEBHOOK_TOKEN');
      expect(error.message).not.toContain(weakToken);
    }
  });

  it('fails with field names and no secret values when env is invalid', () => {
    const environment = { ...VALID_ENV, SESSION_SECRET: 'short', MAX_UPLOAD_MB: '0' };

    try {
      loadConfig(environment);
      expect.fail('loadConfig should reject invalid environment');
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      if (!isAppError(error)) {
        throw error;
      }
      expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(error.message).toContain('SESSION_SECRET');
      expect(error.message).toContain('MAX_UPLOAD_MB');
      expect(error.message).not.toContain('short');
    }
  });
});
