import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { closeDbPools, warmUpDb } from './db/client.js';
import { logger } from './lib/logger.js';

const env = getEnv();
const app = createApp({ env });

const server = serve(
  {
    fetch: app.fetch,
    hostname: env.HOST,
    port: env.PORT,
  },
  (info) => {
    logger.info(
      {
        host: info.address,
        port: info.port,
        env: env.NODE_ENV,
      },
      'Schoster backend server started',
    );
    void warmUpDb();
  },
);

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal }, 'Graceful shutdown initiated');

  server.close(async (closeErr) => {
    if (closeErr) {
      logger.error({ err: closeErr }, 'Error while closing HTTP server');
    }
    await closeDbPools();
    logger.info('Database pools closed. Exiting.');
    process.exit(closeErr ? 1 : 0);
  });

  // Force exit if connections hang beyond 10s
  setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  void shutdown('uncaughtException');
});
