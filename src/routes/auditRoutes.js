const express = require('express');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const auditController = require('../controllers/auditController');

module.exports = (config) => {
  const router = express.Router();
  const controller = auditController(config);

  router.use(authenticate(config), requireApprovedAccount, allowRoles('SUPER_ADMIN', 'ADMIN'));
  router.get('/', controller.listAuditLogs);

  return router;
};
