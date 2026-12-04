import { shutdownTelemetry } from './telemetry/tracing';
import { config } from './config';
import app from './app';
import { startCleanupJob } from './jobs/cleanup';
import { logger } from './utils/logger';

const PORT = config.port;

// Simple configuration validation
if (config.nodeEnv !== 'local') {
  if (!config.db.databaseUrl && !config.db.iamAuthEnabled) {
    throw new Error('Non-local environment (dev, stg, prod) must define DATABASE_URL or DB_IAM_AUTH_ENABLED to true');
  }
}

if (config.nodeEnv === 'stg' || config.nodeEnv === 'prod') {
  if (config.sessionSecret === 'dev-session-secret-key-change-in-production-12345') {
    logger.warn(`[Warning] Running in ${config.nodeEnv} with default SESSION_SECRET`);
  }
  if (!config.cors.allowedOrigin) {
    logger.warn(`[Warning] Running in ${config.nodeEnv} without CORS_ALLOWED_ORIGIN — all cross-origin requests will be blocked`);
  }
}

// Start database orphan cleanup timer
const cleanupInterval = startCleanupJob();

const server = app.listen(PORT, () => {
  logger.info(`API Server is running on port ${PORT} in [${config.nodeEnv}] mode`);
});

// Handle graceful shutdown on process termination
const handleShutdown = (signal: string): void => {
  logger.info(`${signal} signal received: closing HTTP server...`);
  clearInterval(cleanupInterval);
  server.close(async () => {
    logger.info('HTTP server closed');
    await shutdownTelemetry();
    process.exit(0);
  });
};

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));
