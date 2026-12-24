const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const { randomUUID } = require('crypto');
const errorHandler = require('./middleware/errorHandler');
const AppError = require('./utils/AppError');
const MongoRateLimitStore = require('./services/mongoRateLimitStore');

function createRateLimiter(config, prefix, options) {
  const store = typeof config.rateLimitStoreFactory === 'function'
    ? config.rateLimitStoreFactory(prefix, options.windowMs)
    : config.nodeEnv === 'test'
      ? undefined
      : new MongoRateLimitStore({ prefix });
  return rateLimit({ ...options, store });
}

function createApp(config) {
  const app = express();
  let healthPing = null;
  app.disable('x-powered-by');
  app.set('trust proxy', Number.isSafeInteger(config.trustProxyHops)
    ? config.trustProxyHops
    : (config.nodeEnv === 'production' ? 1 : false));

  app.use((req, res, next) => {
    const requestedId = String(req.get('X-Request-Id') || '').trim();
    req.requestId = /^[A-Za-z0-9._-]{1,128}$/.test(requestedId) ? requestedId : randomUUID();
    res.set('X-Request-Id', req.requestId);
    next();
  });
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed by CORS.'));
    },
    credentials: false
  }));
  app.use(compression());
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return next(new AppError('Request body must be a JSON object.', 400, 'INVALID_BODY'));
    }
    next();
  });

  if (config.nodeEnv !== 'test') {
    morgan.token('path-only', (req) => req.path);
    morgan.token('request-id', (req) => req.requestId);
    app.use(morgan(':request-id :remote-addr :method :path-only :status :response-time ms'));
  }

  const rateLimitWindowMs = 15 * 60 * 1000;
  app.use('/api', createRateLimiter(config, 'api', { windowMs: rateLimitWindowMs, limit: config.apiRateLimit || 3000, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/register', createRateLimiter(config, 'register', { windowMs: rateLimitWindowMs, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/login', createRateLimiter(config, 'login', { windowMs: rateLimitWindowMs, limit: config.loginRateLimit, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/two-factor/verify', createRateLimiter(config, 'two-factor-verify', { windowMs: rateLimitWindowMs, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/refresh', createRateLimiter(config, 'refresh', { windowMs: rateLimitWindowMs, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/invitations/accept', createRateLimiter(config, 'invitation-accept', { windowMs: rateLimitWindowMs, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/password-reset/request', createRateLimiter(config, 'password-reset-request', { windowMs: rateLimitWindowMs, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use('/api/v1/auth/password-reset/confirm', createRateLimiter(config, 'password-reset-confirm', { windowMs: rateLimitWindowMs, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false }));

  app.get('/health/live', (req, res) => res.json({ success: true, status: 'alive', timestamp: new Date().toISOString() }));
  app.get('/health', async (req, res) => {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return res.status(503).json({
        success: false,
        status: 'not_ready',
        database: 'disconnected',
        timestamp: new Date().toISOString()
      });
    }

    try {
      if (!healthPing) {
        const abortController = new AbortController();
        const timeout = setTimeout(() => abortController.abort(), 2000);
        healthPing = mongoose.connection.db.admin().command({ ping: 1 }, { signal: abortController.signal }).finally(() => {
          clearTimeout(timeout);
          healthPing = null;
        });
      }
      await healthPing;
      return res.json({
        success: true,
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString()
      });
    } catch {
      console.warn(`Database readiness check failed (request ${req.requestId}).`);
      return res.status(503).json({
        success: false,
        status: 'not_ready',
        database: 'unavailable',
        timestamp: new Date().toISOString()
      });
    }
  });

  app.use('/api/v1/auth', require('./routes/authRoutes')(config));
  app.use('/api/v1/users', require('./routes/userRoutes')(config));
  app.use('/api/v1/wallets', require('./routes/walletRoutes')(config));
  app.use('/api/v1/transfers', require('./routes/transferRoutes')(config));
  app.use('/api/v1/rates', require('./routes/rateRoutes')(config));
  app.use('/api/v1/business-settings', require('./routes/businessSettingsRoutes')(config));
  app.use('/api/v1/payments', require('./routes/paymentRoutes')(config));
  app.use('/api/v1/ledger', require('./routes/ledgerRoutes')(config));
  app.use('/api/v1/audit-logs', require('./routes/auditRoutes')(config));
  app.use('/api/v1/notifications', require('./routes/notificationRoutes')(config));
  app.use('/api/v1/chat', require('./routes/chatRoutes')(config));

  app.use((req, res, next) => next(new AppError('Route not found.', 404, 'NOT_FOUND')));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
