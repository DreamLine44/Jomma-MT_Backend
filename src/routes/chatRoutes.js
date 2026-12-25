'use strict';

const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, requireApprovedAccount } = require('../middleware/auth');
const chatController = require('../controllers/chatController');

module.exports = config => {
  const router = express.Router();
  const controller = chatController(config);
  router.use(authenticate(config), requireApprovedAccount);
  router.get('/contacts', controller.contacts);
  router.get('/conversations', controller.listConversations);
  router.post('/conversations/:participantId', validateObjectId('participantId'), controller.openConversation);
  router.get('/conversations/:id/messages', validateObjectId('id'), controller.messages);
  router.post('/conversations/:id/messages', validateObjectId('id'), controller.sendMessage);
  router.post('/conversations/:id/voice', validateObjectId('id'), controller.sendVoice);
  router.patch('/conversations/:id/read', validateObjectId('id'), controller.markRead);
  return router;
};
