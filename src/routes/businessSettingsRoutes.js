'use strict';

const express = require('express');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const businessSettingsController = require('../controllers/businessSettingsController');

module.exports = config => {
  const router = express.Router();
  const controller = businessSettingsController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.get('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.getBusinessSettings);
  router.put('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.updateBusinessSettings);

  return router;
};
