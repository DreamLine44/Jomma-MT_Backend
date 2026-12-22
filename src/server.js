const mongoose = require('mongoose');
const http = require('http');
const { loadEnv } = require('./config/env');
const { loadEnvironmentFiles } = require('./config/loadEnvironment');
const { connectDatabase } = require('./config/database');
const { createApp } = require('./app');
const { ensureEnvironmentSuperAdmin } = require('./services/bootstrapAdmin');
const realtimeOptional = require('./services/realtimeOptional');

loadEnvironmentFiles();
async function start() {
  const config = loadEnv();
  await connectDatabase(config.mongoUri);
  await ensureEnvironmentSuperAdmin(config);
  const httpServer = http.createServer(createApp(config));
  const io = realtimeOptional.configureRealtime(httpServer, config);
  const server = httpServer.listen(config.port, () => console.log(`API listening on port ${config.port}`));
  server.on('error', (error) => {
    console.error('HTTP server failed:', error.message);
    process.exit(1);
  });
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received. Shutting down...`);
    const forceTimer = setTimeout(() => process.exit(1), 10000);
    forceTimer.unref();
    const closeHttp = async () => {
      server.close(async (error) => {
        if (error) console.error('HTTP server close failed:', error.message);
        await mongoose.disconnect().catch((dbError) => console.error('MongoDB disconnect failed:', dbError.message));
        process.exit(error ? 1 : 0);
      });
    };
    if (io) io.close(closeHttp);
    else closeHttp();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM')); process.on('SIGINT', () => shutdown('SIGINT'));
}
start().catch((err) => { console.error('Startup failed:', err.message); process.exit(1); });
