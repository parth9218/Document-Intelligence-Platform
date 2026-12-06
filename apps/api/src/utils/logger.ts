import winston from 'winston';
import { config } from '../config';

// ── Formats ────────────────────────────────────────────────────────────────

/**
 * Production: structured JSON, one line per log record.
 * Includes `timestamp`, `level`, `message`, and any `meta` passed by the caller.
 */
const jsonFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: false }), // stack controlled per-call below
  winston.format.json(),
);

/**
 * Local: human-readable colorized output.
 * Example: 2026-08-23T14:00:00Z [INFO ] API Server is running on port 3000
 */
const devFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.colorize({ all: true }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length ? ` | ${JSON.stringify(meta)}` : '';
    return `[${timestamp}] ${level.padEnd(5)} | ${message}${metaStr}`;
  }),
);

// ── Winston instance ────────────────────────────────────────────────────────

const winstonLogger = winston.createLogger({
  level: config.debugLog ? 'debug' : 'info',
  format: config.nodeEnv === 'local' ? devFormat : jsonFormat,
  transports: [
    new winston.transports.Console(),
  ],
});

// ── PII / Noise Guard ───────────────────────────────────────────────────────
// Strip sensitive keys (raw session cookies, query prompts, chunk content)
// before logs are serialized to console or forwarded via OTLP.
const REDACTED_KEYS = new Set<string>([
  'cookieValue',
  'session_token',
  'sessionToken',
  'sessionId',
  'cookie',
  'authorization',
  'prompt',
  'chunkContent',
  'chunks',
]);

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) {
    return undefined;
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    sanitized[key] = REDACTED_KEYS.has(key) ? '[REDACTED]' : value;
  }
  return sanitized;
}

// ── Public logger facade ────────────────────────────────────────────────────
// Preserves the same call signature used across the entire codebase:
//   logger.debug(message, meta?)
//   logger.info(message, meta?)
//   logger.warn(message, meta?)
//   logger.error(message, error?, meta?)
// No import changes required in any other file.

export const logger = {
  debug(message: string, meta?: Record<string, unknown>): void {
    winstonLogger.debug(message, sanitizeMeta(meta));
  },

  info(message: string, meta?: Record<string, unknown>): void {
    winstonLogger.info(message, sanitizeMeta(meta));
  },

  warn(message: string, meta?: Record<string, unknown>): void {
    winstonLogger.warn(message, sanitizeMeta(meta));
  },

  /**
   * Log an error. When `DEBUG_LOG=true` the full stack trace from `error` is
   * included in the output; otherwise only `error.name` and `error.message`
   * are emitted, keeping production logs concise.
   */
  error(message: string, error?: unknown, meta?: Record<string, unknown>): void {
    const includeStack = config.debugLog;

    const errorMeta: Record<string, unknown> =
      error instanceof Error
        ? {
            errorName: error.name,
            errorMessage: error.message,
            ...(includeStack && error.stack ? { stack: error.stack } : {}),
          }
        : error != null
          ? { error }
          : {};

    winstonLogger.error(message, { ...errorMeta, ...sanitizeMeta(meta) });
  },
};
