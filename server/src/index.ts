// Tracing patches http/express/pg as they are first required, so it has to
// run before anything else is imported. Off unless OTEL_ENABLED=true.
import { initializeTracing, shutdownTracing } from './tracing';
initializeTracing();

import { createApp } from './app';
import { config } from './config';
import { logger } from './logger';
import { startWebhookWorker } from './services/webhooks';
import { startExpirySweeper } from './services/expiry';

const app = createApp();

const server = app.listen(config.port, () => {
  logger.info('agentaction server listening', { port: config.port, env: config.env });
});

const stopWebhooks = startWebhookWorker();
const stopExpiry = startExpirySweeper();

function shutdown(signal: string) {
  logger.info('shutting down', { signal });
  stopWebhooks();
  stopExpiry();
  server.close(() => {
    void shutdownTracing().finally(() => process.exit(0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
