const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const userController = require('../controllers/userController');

module.exports = (config) => {
  const router = express.Router();
  const controller = userController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.post('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.createUser);
  router.post('/:id/invitation', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.resendInvitation);
  router.get('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.listUsers);
  router.patch('/:id', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.updatePendingUser);
  router.patch('/:id/status', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.updateUserStatus);
  router.patch('/:id/permissions', validateObjectId('id'), allowRoles('SUPER_ADMIN'), controller.updateAdminPermissions);

  return router;
};
