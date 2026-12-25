const { isValidEmail, isValidObjectId, isValidPassword, isValidPhone } = require('../validators/commonValidators');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const { withTransaction } = require('../services/transactionService');
const { createTotpSecret, verifyTotp } = require('../utils/totp');
const { enqueuePasswordReset } = require('../services/deliveryOutbox');
const realtimeIntegration = require('../services/realtimeIntegration');

function passwordResetEmail(token, language) {
  if (language === 'es') {
    return {
      subject: 'Restablece tu contraseña de JT Transfer',
      text: `Has solicitado restablecer la contraseña de tu cuenta de JT Transfer.\n\nTu código de restablecimiento es:\n${token}\n\nEl código vence en 30 minutos y solo se puede usar una vez. Vuelve a JT Transfer, selecciona «¿Olvidaste tu contraseña?» e introduce el código y tu nueva contraseña.\n\nSi no solicitaste este cambio, puedes ignorar este mensaje.`
    };
  }
  return {
    subject: 'Reset your JT Transfer password',
    text: `You requested a password reset for your JT Transfer account.\n\nYour password reset code is:\n${token}\n\nThis code expires in 30 minutes and can only be used once. Return to JT Transfer, choose “Forgot password?”, then enter this code and your new password.\n\nIf you did not request this, you can ignore this email.`
  };
}

module.exports = (config) => ({
  registerCustomer: asyncHandler(async (req, res) => {
    if (typeof req.body.name !== 'string' || typeof req.body.email !== 'string' || (req.body.phone !== undefined && typeof req.body.phone !== 'string')) throw new AppError('Name, email and phone must be text values.');
    const name = req.body.name.trim();
    const email = req.body.email.trim().toLowerCase();
    const phone = (req.body.phone || '').trim();
    const password = req.body.password;
    if (!name || name.length > 100 || !email || email.length > 254 || !isValidEmail(email) || phone.length > 30 || !isValidPassword(password)) {
      throw new AppError('Provide a valid name, email, optional phone, and password (at least 12 characters, maximum 72 UTF-8 bytes).');
    }
    const created = await withTransaction(async (session) => {
      const user = (await User.create([{
        name, email, phone: phone || undefined, passwordHash: await bcrypt.hash(password, config.bcryptRounds), role: 'CUSTOMER'
      }], { session }))[0];
      await audit({ ip: req.ip }, 'CUSTOMER_REGISTERED', 'User', user.id, null, { name: user.name, email: user.email }, null, session);
      return { id: user.id, name: user.name, email: user.email, role: user.role };
    });
    res.status(201).json({ success: true, data: created });
  }),
  login: asyncHandler(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = req.body.password;
    if (!email || email.length > 254 || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) {
      throw new AppError('A valid email and password (maximum 72 UTF-8 bytes) are required.');
    }
    const candidate = await User.findOne({ email }).select('+passwordHash +invitationAccepted +twoFactorEnabled +twoFactorSecret');
    if (candidate?.status === 'PENDING' && candidate.invitationAccepted !== true) {
      throw new AppError('This invitation must be accepted before sign-in.', 401, 'INVITATION_REQUIRED');
    }
    if (!candidate || !(await candidate.verifyPassword(password))) {
      throw new AppError('Email or password is incorrect.', 401, 'INVALID_CREDENTIALS');
    }
    if (candidate.status === 'SUSPENDED') {
      throw new AppError('This account is suspended. Contact your system administrator.', 403, 'ACCOUNT_SUSPENDED');
    }
    if (candidate.status === 'DISABLED') {
      throw new AppError('This account is disabled. Contact your system administrator.', 403, 'ACCOUNT_DISABLED');
    }
    if (candidate.status === 'PENDING' && candidate.invitationAccepted !== true) {
      throw new AppError('This invitation must be accepted before sign-in.', 401, 'INVITATION_REQUIRED');
    }
    if (candidate.status !== 'ACTIVE' && candidate.status !== 'PENDING') {
      throw new AppError('Account is unavailable.', 401, 'ACCOUNT_UNAVAILABLE');
    }
    if (candidate.twoFactorEnabled) {
      const challengeId = crypto.randomUUID();
      const challengeExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
      await withTransaction(async (session) => {
        const user = await User.findById(candidate._id)
          .select('+invitationAccepted +twoFactorEnabled +twoFactorChallengeHash +twoFactorChallengeExpiresAt')
          .session(session);
        if (!user || !['ACTIVE', 'PENDING'].includes(user.status) ||
          user.refreshTokenVersion !== candidate.refreshTokenVersion ||
          (user.status === 'PENDING' && user.invitationAccepted !== true) ||
          !user.twoFactorEnabled) {
          throw new AppError('Account is unavailable.', 401, 'ACCOUNT_UNAVAILABLE');
        }
        user.twoFactorChallengeHash = crypto.createHash('sha256').update(challengeId).digest('hex');
        user.twoFactorChallengeExpiresAt = challengeExpiresAt;
        await user.save({ session });
      });
      const challenge = jwt.sign(
        { sub: candidate.id, ver: candidate.refreshTokenVersion, purpose: 'two-factor', jti: challengeId },
        config.accessSecret,
        { expiresIn: '5m', algorithm: 'HS256' }
      );
      return res.status(202).json({
        success: true,
        data: { twoFactorRequired: true, challenge }
      });
    }

    const tokens = await withTransaction(async (session) => {
      const user = await User.findOne({ _id: candidate._id, status: { $in: ['ACTIVE', 'PENDING'] } })
        .select('+invitationAccepted')
        .session(session);
      if (user?.status === 'PENDING' && user.invitationAccepted !== true) {
        throw new AppError('This invitation must be accepted before sign-in.', 401, 'INVITATION_REQUIRED');
      }
      if (!user) throw new AppError('Account is unavailable.', 401);
      const refreshToken = crypto.randomBytes(48).toString('hex');
      const refreshTokenDigest = crypto.createHmac('sha256', config.refreshSecret).update(refreshToken).digest('hex');
      user.refreshTokenHash = await bcrypt.hash(refreshTokenDigest, config.bcryptRounds);
      user.refreshTokenExpiresAt = new Date(Date.now() + config.refreshDays * 86400000);
      user.lastLoginAt = new Date();
      await user.save({ session });
      let authSession = null;
      if (mongoose.connection.db) {
        authSession = (await AuthSession.create([{
          user: user._id,
          refreshTokenHash: crypto.createHmac('sha256', config.refreshSecret).update(refreshToken).digest('hex'),
          refreshTokenVersion: 0,
          userVersion: user.refreshTokenVersion,
          expiresAt: user.refreshTokenExpiresAt,
          ip: req.ip,
          userAgent: String(req.get('user-agent') || '').slice(0, 300)
        }], { session, ordered: true }))[0];
      }
      await audit({ authUser: user, ip: req.ip }, 'AUTH_LOGIN', 'User', user.id, null, { lastLoginAt: user.lastLoginAt }, null, session);
      return {
        accessToken: jwt.sign({ sub: user.id, ver: authSession ? 0 : user.refreshTokenVersion, ...(authSession ? { sid: authSession.id, gen: user.refreshTokenVersion } : {}) }, config.accessSecret, { expiresIn: `${config.accessMinutes}m`, algorithm: 'HS256' }),
        refreshToken,
        user: { id: user.id, name: user.name, email: user.email, phone: user.phone || '', role: user.role, permissions: user.permissions, status: user.status, chatTextEnabled: user.chatTextEnabled !== false }
      };
    });
    res.json({ success: true, data: tokens });
  }),
  refreshSession: asyncHandler(async (req, res) => {
    const { userId, refreshToken } = req.body;
    if (!isValidObjectId(userId) || typeof refreshToken !== 'string' || !/^[a-f0-9]{96}$/i.test(refreshToken)) {
      throw new AppError('A valid userId and refreshToken are required.');
    }
    const pair = await withTransaction(async (session) => {
      const user = await User.findById(userId).select('+refreshTokenHash +refreshTokenExpiresAt +invitationAccepted').session(session);
      const digest = crypto.createHmac('sha256', config.refreshSecret).update(refreshToken).digest('hex');
      const authSessionRecord = mongoose.connection.db ? await AuthSession.findOne({
        user: userId,
        refreshTokenHash: digest
      }).session(session) : null;
      const authSession = authSessionRecord &&
        authSessionRecord.revokedAt === undefined &&
        authSessionRecord.expiresAt > new Date() &&
        authSessionRecord.userVersion === user?.refreshTokenVersion
        ? authSessionRecord
        : null;
      if (authSessionRecord && !authSession) {
        throw new AppError('Refresh token is invalid, expired or revoked.', 401, 'INVALID_REFRESH_TOKEN');
      }
      if (!user || !['ACTIVE', 'PENDING'].includes(user.status) || (user.status === 'PENDING' && user.invitationAccepted !== true) ||
        (!authSession && (!user.refreshTokenHash || !user.refreshTokenExpiresAt || user.refreshTokenExpiresAt <= new Date() || !(await bcrypt.compare(digest, user.refreshTokenHash))))) {
        throw new AppError('Refresh token is invalid, expired or revoked.', 401, 'INVALID_REFRESH_TOKEN');
      }
      const next = crypto.randomBytes(48).toString('hex');
      const nextDigest = crypto.createHmac('sha256', config.refreshSecret).update(next).digest('hex');
      if (authSession) {
        authSession.refreshTokenHash = nextDigest;
        authSession.refreshTokenVersion++;
        authSession.expiresAt = new Date(Date.now() + config.refreshDays * 86400000);
        authSession.lastUsedAt = new Date();
        await authSession.save({ session });
      } else {
        user.refreshTokenHash = await bcrypt.hash(nextDigest, config.bcryptRounds);
        user.refreshTokenExpiresAt = new Date(Date.now() + config.refreshDays * 86400000);
        user.refreshTokenVersion++;
        await user.save({ session });
      }
      await audit({ authUser: user, ip: req.ip }, 'AUTH_REFRESH', 'User', user.id, null, { refreshTokenRotated: true }, null, session);
      return {
        id: user.id,
        refreshToken: next,
        version: authSession ? authSession.refreshTokenVersion : user.refreshTokenVersion,
        generation: authSession ? user.refreshTokenVersion : null,
        sessionId: authSession?.id
      };
    });
    const accessToken = jwt.sign({ sub: pair.id, ver: pair.version, ...(pair.sessionId ? { sid: pair.sessionId, gen: pair.generation } : {}) }, config.accessSecret, { expiresIn: `${config.accessMinutes}m`, algorithm: 'HS256' });
    res.json({ success: true, data: { accessToken, refreshToken: pair.refreshToken, expiresIn: config.accessMinutes * 60 } });
  }),
  requestPasswordReset: asyncHandler(async (req, res) => {
    const hasResetDelivery = Boolean(config.passwordResetWebhookUrl || (config.resendApiKey && config.passwordResetFromEmail));
    if (config.nodeEnv === 'production' && !hasResetDelivery) {
      throw new AppError('Password recovery is temporarily unavailable. Please contact your administrator.', 503, 'PASSWORD_RESET_UNAVAILABLE');
    }
    const rawEmail = req.body.email;
    const email = typeof rawEmail === 'string' && rawEmail.length <= 254
      ? rawEmail.trim().toLowerCase()
      : '';
    let resetToken = null;
    if (email && isValidEmail(email)) {
      const user = await User.findOne({ email }).select('+passwordResetHash +passwordResetExpiresAt');
      if (user && ['ACTIVE', 'PENDING'].includes(user.status)) {
        const token = crypto.randomBytes(32).toString('hex');
        resetToken = token;
        user.passwordResetHash = crypto.createHash('sha256').update(token).digest('hex');
        user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
        await user.save();
        await audit({ authUser: user, ip: req.ip }, 'AUTH_PASSWORD_RESET_REQUESTED', 'User', user.id, null, { expiresInMinutes: 30 }, null);

        if (config.passwordResetWebhookUrl) {
          let outbox = null;
          const webhookPayload = {
            userId: user.id,
            email: user.email,
            token,
            expiresAt: user.passwordResetExpiresAt,
            language: /^es(?:-|,|;|$)/i.test(String(req.get('accept-language') || '')) ? 'es' : 'en'
          };
          if (config.nodeEnv === 'production' && mongoose.connection.db) {
            try {
              outbox = await enqueuePasswordReset({ config, recipient: user.email, payload: webhookPayload });
            } catch {
              console.warn(`Password reset outbox write failed (request ${req.requestId}).`);
            }
          }
          try {
            const delivery = await fetch(config.passwordResetWebhookUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(webhookPayload),
              signal: AbortSignal.timeout(5000)
            });
            if (!delivery.ok) throw new Error('Webhook returned a non-success status.');
            if (outbox) {
              outbox.status = 'DELIVERED';
              outbox.deliveredAt = new Date();
              await outbox.save();
            }
          } catch {
            console.warn(`Password reset delivery failed (request ${req.requestId}).`);
          }
        } else if (config.resendApiKey && config.passwordResetFromEmail) {
          try {
            const language = /^es(?:-|,|;|$)/i.test(String(req.get('accept-language') || '')) ? 'es' : 'en';
            const email = passwordResetEmail(token, language);
            const resendPayload = {
              from: config.passwordResetFromEmail,
              to: [user.email],
              subject: email.subject,
              text: email.text
            };
            let outbox = null;
            if (config.nodeEnv === 'production' && mongoose.connection.db) {
              try {
                outbox = await enqueuePasswordReset({ config, recipient: user.email, payload: resendPayload });
              } catch {
                console.warn(`Password reset outbox write failed (request ${req.requestId}).`);
              }
            }
            const delivery = await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: {
                authorization: `Bearer ${config.resendApiKey}`,
                'content-type': 'application/json'
              },
              body: JSON.stringify(resendPayload),
              signal: AbortSignal.timeout(8000)
            });
            if (!delivery.ok) throw new Error('Email provider returned a non-success status.');
            if (outbox) {
              outbox.status = 'DELIVERED';
              outbox.deliveredAt = new Date();
              await outbox.save();
            }
          } catch {
            console.warn(`Password reset delivery failed (request ${req.requestId}).`);
          }
        } else if (config.nodeEnv === 'production') {
          console.warn(`Password reset delivery is not configured (request ${req.requestId}).`);
        }
      }
    }
    res.json({
      success: true,
      message: 'If an active or pending account exists for that email, password reset instructions will be sent.',
      ...(config.nodeEnv !== 'production' && resetToken ? { data: { resetToken } } : {})
    });
  }),
  confirmPasswordReset: asyncHandler(async (req, res) => {
    const token = req.body.token;
    const newPassword = req.body.newPassword;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token) ||
      !isValidPassword(newPassword)) {
      throw new AppError('A valid reset token and new password are required.');
    }
    const digest = crypto.createHash('sha256').update(token).digest('hex');

    await withTransaction(async (session) => {
      const current = await User.findOne({
        passwordResetHash: digest,
        passwordResetExpiresAt: { $gt: new Date() },
        status: { $in: ['ACTIVE', 'PENDING'] }
      }).select('+passwordHash +passwordResetHash +passwordResetExpiresAt +invitationAccepted').session(session);
      if (!current) {
        throw new AppError('Password reset token is invalid or expired.', 400, 'INVALID_RESET_TOKEN');
      }
      current.passwordHash = await bcrypt.hash(newPassword, config.bcryptRounds);
      current.passwordResetHash = undefined;
      current.passwordResetExpiresAt = undefined;
      current.refreshTokenHash = undefined;
      current.refreshTokenExpiresAt = undefined;
      current.refreshTokenVersion++;
      const activatedPendingAccount = current.status === 'PENDING' && current.invitationAccepted === true;
      if (activatedPendingAccount) current.status = 'ACTIVE';
      await current.save({ session });
      await audit({ authUser: current, ip: req.ip }, 'AUTH_PASSWORD_RESET_COMPLETED', 'User', current.id, null, {
        allSessionsRevoked: true,
        ...(activatedPendingAccount ? { accountActivated: true, status: 'ACTIVE' } : {})
      }, null, session);
    });
    res.json({ success: true, message: 'Password reset. Please log in again.' });
  }),
  verifyTwoFactor: asyncHandler(async (req, res) => {
    const { challenge, code } = req.body;
    if (typeof challenge !== 'string' || typeof code !== 'string') {
      throw new AppError('A valid two-factor challenge and code are required.');
    }
    let payload;
    try {
      payload = jwt.verify(challenge, config.accessSecret, { algorithms: ['HS256'] });
    } catch {
      throw new AppError('The two-factor challenge is invalid or expired.', 401, 'INVALID_TWO_FACTOR_CHALLENGE');
    }
    if (!payload || payload.purpose !== 'two-factor' || !isValidObjectId(payload.sub) ||
      typeof payload.jti !== 'string' || !/^[a-f0-9-]{36}$/i.test(payload.jti)) {
      throw new AppError('The two-factor challenge is invalid or expired.', 401, 'INVALID_TWO_FACTOR_CHALLENGE');
    }
    const tokens = await withTransaction(async (session) => {
      const user = await User.findById(payload.sub).select('+passwordHash +invitationAccepted +twoFactorEnabled +twoFactorSecret +twoFactorRecoveryHashes +twoFactorChallengeHash +twoFactorChallengeExpiresAt').session(session);
      const challengeHash = crypto.createHash('sha256').update(payload.jti).digest('hex');
      const challengeValid = user?.twoFactorChallengeHash === challengeHash &&
        user.twoFactorChallengeExpiresAt instanceof Date &&
        user.twoFactorChallengeExpiresAt > new Date();
      const recoveryHash = crypto.createHash('sha256').update(String(code).toUpperCase()).digest('hex');
      const recoveryIndex = Array.isArray(user?.twoFactorRecoveryHashes)
        ? user.twoFactorRecoveryHashes.indexOf(recoveryHash)
        : -1;
      const validTotp = user?.twoFactorSecret ? verifyTotp(user.twoFactorSecret, code) : false;
      if (!user || !['ACTIVE', 'PENDING'].includes(user.status) || payload.ver !== user.refreshTokenVersion ||
        (user.status === 'PENDING' && user.invitationAccepted !== true) || !user.twoFactorEnabled ||
        !challengeValid ||
        (!validTotp && recoveryIndex < 0)) {
        throw new AppError('The two-factor code is invalid.', 401, 'INVALID_TWO_FACTOR_CODE');
      }
      if (!validTotp && recoveryIndex >= 0) {
        user.twoFactorRecoveryHashes.splice(recoveryIndex, 1);
      }
      user.twoFactorChallengeHash = undefined;
      user.twoFactorChallengeExpiresAt = undefined;
      const refreshToken = crypto.randomBytes(48).toString('hex');
      const digest = crypto.createHmac('sha256', config.refreshSecret).update(refreshToken).digest('hex');
      user.refreshTokenHash = await bcrypt.hash(digest, config.bcryptRounds);
      user.refreshTokenExpiresAt = new Date(Date.now() + config.refreshDays * 86400000);
      user.lastLoginAt = new Date();
      await user.save({ session });
      let authSession = null;
      if (mongoose.connection.db) {
        authSession = (await AuthSession.create([{
          user: user._id,
          refreshTokenHash: digest,
          refreshTokenVersion: 0,
          userVersion: user.refreshTokenVersion,
          expiresAt: user.refreshTokenExpiresAt,
          ip: req.ip,
          userAgent: String(req.get('user-agent') || '').slice(0, 300)
        }], { session, ordered: true }))[0];
      }
      await audit({ authUser: user, ip: req.ip }, 'AUTH_TWO_FACTOR_LOGIN', 'User', user.id, null, null, null, session);
      return {
        accessToken: jwt.sign({ sub: user.id, ver: authSession ? 0 : user.refreshTokenVersion, ...(authSession ? { sid: authSession.id, gen: user.refreshTokenVersion } : {}) }, config.accessSecret, { expiresIn: `${config.accessMinutes}m`, algorithm: 'HS256' }),
        refreshToken,
        user: { id: user.id, name: user.name, email: user.email, phone: user.phone || '', role: user.role, permissions: user.permissions, status: user.status, chatTextEnabled: user.chatTextEnabled !== false }
      };
    });
    res.json({ success: true, data: tokens });
  }),
  setupTwoFactor: asyncHandler(async (req, res) => {
    const secret = createTotpSecret();
    await withTransaction(async (session) => {
      const user = await User.findById(req.user._id).select('+twoFactorEnabled').session(session);
      if (!user) throw new AppError('Account is unavailable.', 404);
      if (user.twoFactorEnabled) throw new AppError('Two-factor authentication is already enabled.', 409, 'TWO_FACTOR_ALREADY_ENABLED');
      user.twoFactorPendingSecret = secret;
      await user.save({ session });
    });
    res.json({
      success: true,
      data: {
        secret,
        otpauthUri: `otpauth://totp/JT%20Transfer:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=JT%20Transfer`
      }
    });
  }),
  twoFactorStatus: asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id).select('+twoFactorEnabled');
    if (!user) throw new AppError('Account is unavailable.', 404);
    res.json({ success: true, data: { enabled: user.twoFactorEnabled === true } });
  }),
  enableTwoFactor: asyncHandler(async (req, res) => {
    const code = String(req.body.code || '');
    let recoveryCodes = [];
    await withTransaction(async (session) => {
      const user = await User.findById(req.user._id).select('+twoFactorPendingSecret +twoFactorEnabled').session(session);
      if (!user || !user.twoFactorPendingSecret) throw new AppError('Set up two-factor authentication first.', 409, 'TWO_FACTOR_SETUP_REQUIRED');
      if (!verifyTotp(user.twoFactorPendingSecret, code)) throw new AppError('The two-factor code is invalid.', 400, 'INVALID_TWO_FACTOR_CODE');
      user.twoFactorSecret = user.twoFactorPendingSecret;
      user.twoFactorPendingSecret = undefined;
      user.twoFactorEnabled = true;
      recoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').toUpperCase());
      user.twoFactorRecoveryHashes = recoveryCodes.map((recoveryCode) =>
        crypto.createHash('sha256').update(recoveryCode).digest('hex')
      );
      await user.save({ session });
      await audit(req, 'AUTH_TWO_FACTOR_ENABLED', 'User', user.id, null, { enabled: true }, null, session);
    });
    res.json({ success: true, message: 'Two-factor authentication enabled.', data: { recoveryCodes } });
  }),
  disableTwoFactor: asyncHandler(async (req, res) => {
    const code = String(req.body.code || '');
    await withTransaction(async (session) => {
      const user = await User.findById(req.user._id).select('+twoFactorEnabled +twoFactorSecret').session(session);
      if (!user || !user.twoFactorEnabled) throw new AppError('Two-factor authentication is not enabled.', 409, 'TWO_FACTOR_NOT_ENABLED');
      if (!verifyTotp(user.twoFactorSecret, code)) throw new AppError('The two-factor code is invalid.', 400, 'INVALID_TWO_FACTOR_CODE');
      user.twoFactorEnabled = false;
      user.twoFactorSecret = undefined;
      user.twoFactorPendingSecret = undefined;
      user.twoFactorChallengeHash = undefined;
      user.twoFactorChallengeExpiresAt = undefined;
      user.twoFactorRecoveryHashes = [];
      await user.save({ session });
      await audit(req, 'AUTH_TWO_FACTOR_DISABLED', 'User', user.id, { enabled: true }, { enabled: false }, null, session);
    });
    res.json({ success: true, message: 'Two-factor authentication disabled.' });
  }),
  listSessions: asyncHandler(async (req, res) => {
    const rows = await AuthSession.find({
      user: req.user._id,
      userVersion: req.user.refreshTokenVersion,
      revokedAt: { $exists: false },
      expiresAt: { $gt: new Date() }
    }).sort({ lastUsedAt: -1, createdAt: -1 }).select('createdAt lastUsedAt ip userAgent expiresAt');
    res.json({ success: true, data: rows.map(row => ({
      id: row.id,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      ip: row.ip || '',
      userAgent: row.userAgent || '',
      expiresAt: row.expiresAt,
      current: row.id === req.jwtPayload?.sid
    })) });
  }),
  revokeSession: asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw new AppError('Invalid session ID.');
    const result = await withTransaction(async (session) => {
      const row = await AuthSession.findOneAndUpdate(
        { _id: req.params.id, user: req.user._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } },
        { new: true, session }
      );
      if (!row) throw new AppError('Session not found or already revoked.', 404, 'SESSION_NOT_FOUND');
      await audit(req, 'AUTH_SESSION_REVOKED', 'AuthSession', row.id, null, { revoked: true }, null, session);
      return row;
    });
    await realtimeIntegration.disconnectUserSockets(req.user._id, result.id);
    res.json({ success: true, data: { id: result.id, revoked: true } });
  }),
  revokeAllSessions: asyncHandler(async (req, res) => {
    await withTransaction(async (session) => {
      await AuthSession.updateMany(
        { user: req.user._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } },
        { session }
      );
      await User.updateOne(
        { _id: req.user._id },
        { $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 }, $inc: { refreshTokenVersion: 1 } },
        { session }
      );
      await audit(req, 'AUTH_ALL_SESSIONS_REVOKED', 'User', req.user.id, null, { revoked: true }, null, session);
    });
    await realtimeIntegration.disconnectUserSockets(req.user._id);
    res.json({ success: true, message: 'All sessions revoked.' });
  }),
  logout: asyncHandler(async (req, res) => {
    await withTransaction(async (session) => {
      if (req.jwtPayload?.sid && mongoose.connection.db) {
        await AuthSession.updateOne(
          { _id: req.jwtPayload.sid, user: req.user._id, revokedAt: { $exists: false } },
          { $set: { revokedAt: new Date() } },
          { session }
        );
      }
      await User.updateOne(
        { _id: req.user._id },
        req.jwtPayload?.sid
          ? { $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 } }
          : { $unset: { refreshTokenHash: 1, refreshTokenExpiresAt: 1 }, $inc: { refreshTokenVersion: 1 } },
        { session }
      );
      await audit(req, 'AUTH_LOGOUT', 'User', req.user.id, null, { refreshTokenRevoked: true }, null, session);
    });
    await realtimeIntegration.disconnectUserSockets(req.user._id, req.jwtPayload?.sid);
    res.json({ success: true, message: 'Logged out.' });
  }),
  changePassword: asyncHandler(async (req, res) => {
    const currentPassword = req.body.currentPassword;
    const newPassword = req.body.newPassword;
    if (typeof currentPassword !== 'string' || !isValidPassword(newPassword) ||
      Buffer.byteLength(currentPassword, 'utf8') > 72) {
      throw new AppError('A valid current password and a new password of at least 12 characters (maximum 72 UTF-8 bytes) are required.');
    }

    let activatedPendingAccount = false;
    await withTransaction(async (session) => {
      const user = await User.findById(req.user._id).select('+passwordHash').session(session);
      if (!user || !(await user.verifyPassword(currentPassword))) {
        throw new AppError('Current password is incorrect.', 401, 'INVALID_CREDENTIALS');
      }
      if (await bcrypt.compare(newPassword, user.passwordHash)) {
        throw new AppError('New password must be different from your current password.', 400, 'PASSWORD_UNCHANGED');
      }
      user.passwordHash = await bcrypt.hash(newPassword, config.bcryptRounds);
      user.refreshTokenHash = undefined;
      user.refreshTokenExpiresAt = undefined;
      user.refreshTokenVersion++;
      await AuthSession.updateMany(
        { user: user._id, revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date() } },
        { session }
      );
      activatedPendingAccount = user.status === 'PENDING' && user.invitationAccepted === true;
      if (activatedPendingAccount) user.status = 'ACTIVE';
      await user.save({ session });
      await audit(req, 'AUTH_PASSWORD_CHANGED', 'User', user.id, null, {
        allSessionsRevoked: true,
        ...(activatedPendingAccount ? { accountActivated: true, status: 'ACTIVE' } : {})
      }, null, session);
    });

    await realtimeIntegration.disconnectUserSockets(req.user._id);
    res.json({
      success: true,
      message: 'Password changed. All existing sessions were revoked.',
      ...(activatedPendingAccount ? { data: { accountActivated: true, status: 'ACTIVE' } } : {})
    });
  }),
  updateProfile: asyncHandler(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
      Object.keys(req.body).some(key => !['name','phone'].includes(key))) {
      throw new AppError('Only your display name and phone number can be changed here.');
    }
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 100) throw new AppError('Provide a name of 1–100 characters.');
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    if (!isValidPhone(phone)) throw new AppError('Phone number must be 30 characters or fewer and contain only numbers and + ( ) . - characters.');

    const profile = await withTransaction(async session => {
      const user = await User.findById(req.user._id).session(session);
      if (!user || !['ACTIVE', 'PENDING'].includes(user.status)) {
        throw new AppError('Account is unavailable.', 404);
      }
      const before = { name: user.name, phone: user.phone || '' };
      user.name = name;
      if (phone) user.phone = phone;
      else user.phone = undefined;
      await user.save({ session });
      await audit(req, 'USER_PROFILE_UPDATED', 'User', user.id, before, { name: user.name, phone: user.phone || '' }, null, session);
      return {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        role: user.role,
        permissions: user.permissions,
        status: user.status
      };
    });
    res.json({ success: true, data: profile });
  }),
  getCurrentUser: (req, res) => res.json({
    success: true,
    data: { id: req.user.id, name: req.user.name, email: req.user.email, phone: req.user.phone || '', role: req.user.role, permissions: req.user.permissions, status: req.user.status, chatTextEnabled: req.user.chatTextEnabled !== false }
  }),
  activateAccount: asyncHandler(async (req, res) => {
    let activated;
    await withTransaction(async (session) => {
      const user = await User.findById(req.user._id).select('+invitationAccepted').session(session);
      if (!user) throw new AppError('Account is unavailable.', 404);
      if (user.status === 'ACTIVE') {
        activated = user;
        return;
      }
      if (user.status !== 'PENDING' || user.invitationAccepted !== true) {
        throw new AppError('This account cannot be activated here.', 409, 'ACCOUNT_ACTIVATION_NOT_AVAILABLE');
      }
      user.status = 'ACTIVE';
      await user.save({ session });
      await audit(req, 'USER_ACCOUNT_ACTIVATED', 'User', user.id, { status: 'PENDING' }, { status: 'ACTIVE' }, null, session);
      activated = user;
    });
    res.json({
      success: true,
      message: 'Account activated.',
      data: {
        id: activated.id,
        name: activated.name,
        email: activated.email,
        phone: activated.phone || '',
        role: activated.role,
        permissions: activated.permissions,
        status: activated.status
      }
    });
  }),
  acceptInvitation: asyncHandler(async (req, res) => {
    const { token, newPassword } = req.body;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      !isValidPassword(newPassword)) {
      throw new AppError('A valid invitation token and password of at least 12 characters (maximum 72 UTF-8 bytes) are required.');
    }

    const invitationTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(newPassword, config.bcryptRounds);
    const acceptedUser = await withTransaction(async session => {
      const user = await User.findOneAndUpdate(
        {
          status: 'PENDING',
          invitationAccepted: false,
          invitationTokenHash,
          invitationExpiresAt: { $gt: new Date() }
        },
        {
          $set: { passwordHash, invitationAccepted: true },
          $unset: {
            invitationTokenHash: 1,
            invitationExpiresAt: 1,
            refreshTokenHash: 1,
            refreshTokenExpiresAt: 1
          },
          $inc: { refreshTokenVersion: 1 }
        },
        { new: true, session, runValidators: true }
      );
      if (!user) {
        throw new AppError('This invitation is invalid, expired or already used.', 400, 'INVALID_INVITATION');
      }
      await audit({ authUser: user, ip: req.ip }, 'USER_INVITATION_ACCEPTED', 'User', user.id, {
        status: 'PENDING'
      }, {
        status: 'PENDING',
        invitationAccepted: true
      }, null, session);
      return user;
    });

    res.json({
      success: true,
      message: 'Invitation accepted. Sign in with the password you chose, then activate the account from Account Security.',
      data: {
        name: acceptedUser.name,
        email: acceptedUser.email,
        role: acceptedUser.role
      }
    });
  })
});
