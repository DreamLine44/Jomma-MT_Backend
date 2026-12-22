const express = require('express');
const { authenticate } = require('../middleware/auth');
const authController = require('../controllers/authController');

module.exports = (config) => {
  const router = express.Router();
  const controller = authController(config);

  if (config.nodeEnv !== 'production') {
    router.post('/register', controller.registerCustomer);
  }
  router.post('/login', controller.login);
  router.post('/two-factor/verify', controller.verifyTwoFactor);
  router.post('/two-factor/setup', authenticate(config), controller.setupTwoFactor);
  router.get('/two-factor/status', authenticate(config), controller.twoFactorStatus);
  router.post('/two-factor/enable', authenticate(config), controller.enableTwoFactor);
  router.post('/two-factor/disable', authenticate(config), controller.disableTwoFactor);
  router.post('/refresh', controller.refreshSession);
  router.post('/invitations/accept', controller.acceptInvitation);
  router.post('/password-reset/request', controller.requestPasswordReset);
  router.post('/password-reset/confirm', controller.confirmPasswordReset);
  router.post('/logout', authenticate(config), controller.logout);
  router.post('/sessions/revoke-all', authenticate(config), controller.revokeAllSessions);
  router.get('/sessions', authenticate(config), controller.listSessions);
  router.delete('/sessions/:id', authenticate(config), controller.revokeSession);
  router.post('/change-password', authenticate(config), controller.changePassword);
  router.post('/activate', authenticate(config), controller.activateAccount);
  router.patch('/profile', authenticate(config), controller.updateProfile);
  router.get('/me', authenticate(config), controller.getCurrentUser);

  return router;
};
