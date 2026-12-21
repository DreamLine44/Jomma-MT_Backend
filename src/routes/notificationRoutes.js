const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, requireApprovedAccount } = require('../middleware/auth');
const notificationController = require('../controllers/notificationController');

module.exports = (config) => {
  const router = express.Router();
  const controller = notificationController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.get('/', controller.listNotifications);
  router.patch('/:id/read', validateObjectId('id'), controller.markNotificationRead);

  return router;
};
