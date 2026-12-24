'use strict';

const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const { filterRealtimeKeys } = require('../constants/realtime');

let io = null;

function configureRealtime(httpServer, config) {
  io = null;
  if (!config.realtimeEnabled) return null;
  const { Server } = require('socket.io');
  io = new Server(httpServer, {
    cors: {
      origin: config.corsOrigins,
      credentials: false
    }
  });
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !token) throw new Error('Authentication required.');
      const payload = jwt.verify(token, config.accessSecret, { algorithms: ['HS256'] });
      if (!payload || typeof payload.sub !== 'string' || !Number.isSafeInteger(payload.ver)) {
        throw new Error('Invalid access token.');
      }
      const user = await User.findById(payload.sub);
      if (!user || !['ACTIVE', 'PENDING'].includes(user.status)) throw new Error('Account unavailable.');
      if (payload.sid) {
        if (!/^[a-fA-F0-9]{24}$/.test(payload.sid) || payload.gen !== user.refreshTokenVersion) {
          throw new Error('Session revoked.');
        }
        const session = await AuthSession.findOne({
          _id: payload.sid,
          user: user._id,
          refreshTokenVersion: payload.ver,
          userVersion: payload.gen,
          revokedAt: { $exists: false },
          expiresAt: { $gt: new Date() }
        });
        if (!session) throw new Error('Session revoked.');
      } else if (payload.ver !== user.refreshTokenVersion) {
        throw new Error('Session revoked.');
      }
      socket.data.user = user;
      socket.data.sessionId = payload.sid || null;
      next();
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        error.data = { code: 'TOKEN_EXPIRED' };
      }
      next(error);
    }
  });
  io.on('connection', socket => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    socket.join(`role:${user.role}`);
  });
  return io;
}

function emitActivity({ event, keys, userIds = [], roles = [], resourceType, resourceId }) {
  if (!io) return;
  const allowedKeys = filterRealtimeKeys(keys);
  if (!event || typeof event !== 'string' || allowedKeys.length === 0) return;
  const rooms = [...new Set([
    ...userIds.filter(Boolean).map(id => `user:${String(id)}`),
    ...roles.filter(Boolean).map(role => `role:${String(role)}`)
  ])];
  if (!rooms.length) return;
  const target = rooms.reduce((channel, room) => channel.to(room), io);
  target.emit('activity', {
    event,
    keys: allowedKeys,
    resourceType: typeof resourceType === 'string' ? resourceType : undefined,
    resourceId: resourceId ? String(resourceId) : undefined,
    occurredAt: new Date().toISOString()
  });
}

async function disconnectUserSockets(userId, sessionId = null) {
  if (!io || !userId) return 0;
  const sockets = await io.in(`user:${String(userId)}`).fetchSockets();
  const targets = sessionId
    ? sockets.filter(socket => socket.data.sessionId === String(sessionId))
    : sockets;
  for (const socket of targets) socket.disconnect(true);
  return targets.length;
}

function closeRealtime() {
  if (!io) return Promise.resolve();
  const current = io;
  io = null;
  return new Promise(resolve => current.close(resolve));
}

module.exports = { configureRealtime, emitActivity, disconnectUserSockets, closeRealtime };
