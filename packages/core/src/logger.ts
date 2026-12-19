import pino, { type DestinationStream, type Logger } from 'pino';

import type { BerkaslyConfig } from './config.js';

const REDACT_PATHS = [
  'password',
  'passwordHash',
  'ownerPasswordHash',
  'cookie',
  'cookies',
  'set-cookie',
  'authorization',
  'token',
  'tokenHash',
  'sessionSecret',
  'SESSION_SECRET',
  'OWNER_PASSWORD_HASH',
  'apiKey',
  'AI_API_KEY',
  '*.password',
  '*.passwordHash',
  '*.cookie',
  '*.cookies',
  '*.authorization',
  '*.token',
  '*.tokenHash',
  '*.sessionSecret',
  '*.apiKey',
  'req.headers.cookie',
  'req.headers.authorization',
  'request.headers.cookie',
  'request.headers.authorization',
  'headers.cookie',
  'headers.authorization'
];

export function createLogger(
  config: Pick<BerkaslyConfig, 'LOG_LEVEL'>,
  destination?: DestinationStream
): Logger {
  return pino(
    {
      level: config.LOG_LEVEL,
      redact: {
        paths: REDACT_PATHS,
        censor: '[REDACTED]'
      }
    },
    destination
  );
}
