import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig, loadEnvFileIfDev } from './config/env';
import { createPrismaClient } from './db/prisma';

loadEnvFileIfDev();
const env = loadConfig();
const prisma = createPrismaClient(env.databaseUrl);
const app = createApp({ env, prisma });

const server = serve(
  {
    fetch: app.fetch,
    port: env.port,
  },
  (info) => {
    console.log(
      `[api] ForgeStride API listening on http://localhost:${info.port} (env=${env.nodeEnv})`,
    );
  },
);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(async () => {
    await prisma.$disconnect();
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
