'use strict';

const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const AppError = require('../utils/AppError');

function authenticate(config) {
  return async (req, res, next) => {
    try {
      const authorization = req.headers.authorization || '';
      const token = authorization.startsWith('Bearer ')
        ? authorization.slice(7).trim()
        : null;

      if (!token) {
        throw new AppError('Authentication required.', 401, 'UNAUTHENTICATED');
      }

      let payload;
      try {
        payload = jwt.verify(token, config.accessSecret, {
          algorithms: ['HS256']
        });
      } catch {
        throw new AppError('Invalid or expired access token.', 401, 'INVALID_TOKEN');
      }
      req.jwtPayload = payload;

      if (!payload || typeof payload !== 'object' || typeof payload.sub !== 'string' || !Number.isSafeInteger(payload.ver)) {
        throw new AppError('Invalid or expired access token.', 401, 'INVALID_TOKEN');
      }

      let user;
      try {
        user = await User.findById(payload.sub);
      } catch (error) {
        if (error.name === 'CastError') {
          throw new AppError('Invalid or expired access token.', 401, 'INVALID_TOKEN');
        }
        throw error;
      }

      if (!user || !['ACTIVE', 'PENDING'].includes(user.status)) {
        throw new AppError(
          'Account is unavailable or this session has been revoked.',
          401,
          'SESSION_REVOKED'
        );
      }
      if (payload.sid) {
        if (!/^[a-fA-F0-9]{24}$/.test(payload.sid) || !Number.isSafeInteger(payload.gen)) {
          throw new AppError('Invalid or expired access token.', 401, 'INVALID_TOKEN');
        }
        if (payload.gen !== user.refreshTokenVersion) {
          throw new AppError('Account is unavailable or this session has been revoked.', 401, 'SESSION_REVOKED');
        }
        const authSession = await AuthSession.findOne({
          _id: payload.sid,
          user: user._id,
          refreshTokenVersion: payload.ver,
          userVersion: payload.gen,
          revokedAt: { $exists: false },
          expiresAt: { $gt: new Date() }
        });
        if (!authSession) {
          throw new AppError('Account is unavailable or this session has been revoked.', 401, 'SESSION_REVOKED');
        }
        await AuthSession.updateOne({ _id: authSession._id }, { $set: { lastUsedAt: new Date() } });
      } else if (payload.ver !== user.refreshTokenVersion) {
        throw new AppError('Account is unavailable or this session has been revoked.', 401, 'SESSION_REVOKED');
      }

      req.user = user;
      return next();
    } catch (error) {
      if (error instanceof AppError) return next(error);
      return next(error);
    }
  };
}

const { requiredPermission } = require('../utils/permissions');

function allowRoles(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return next(new AppError('You do not have permission to perform this action.', 403, 'FORBIDDEN'));
    }

    if (req.user.role === 'ADMIN') {
      const path = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/$/, '');
      if (path.endsWith('/wallets/summary')) return next();
      const permission = requiredPermission(req);
      const permissions = Array.isArray(req.user.permissions) ? req.user.permissions : [];
      if (!permission || !permissions.includes(permission)) {
        return next(new AppError('Your account does not have the required permission.', 403, 'PERMISSION_DENIED'));
      }
    }

    return next();
  };
}

function allowPermission(permission) {
  return (req, res, next) => {
    const permissions = Array.isArray(req.user.permissions) ? req.user.permissions : [];
    if (req.user.role === 'SUPER_ADMIN' || (req.user.role === 'ADMIN' && permissions.includes(permission))) {
      return next();
    }
    return next(new AppError('Your account does not have the required permission.', 403, 'PERMISSION_DENIED'));
  };
}

function requireApprovedAccount(req, res, next) {
  if (req.user.status !== 'ACTIVE') {
    return next(new AppError(
      'Your account is pending activation. Sign in and change the initial password to activate the account before using workspace operations.',
      403,
      'ACCOUNT_PENDING_APPROVAL'
    ));
  }
  return next();
}

module.exports = { authenticate, allowRoles, allowPermission, requireApprovedAccount, requiredPermission };
