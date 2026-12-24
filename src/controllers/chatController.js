'use strict';

const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const User = require('../models/User');
const Transfer = require('../models/Transfer');
const BusinessSettings = require('../models/BusinessSettings');
const Notification = require('../models/Notification');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const realtimeIntegration = require('../services/realtimeIntegration');
const { pagination } = require('../validators/commonValidators');

const pairKeyFor = (a, b) => [String(a), String(b)].sort().join(':');
const isAdmin = user => ['SUPER_ADMIN', 'ADMIN'].includes(user.role);

async function hasTransactionBetween(a, b) {
  const fields = ['assignedAgent', 'sourceAgent', 'createdBy', 'sender'];
  return Boolean(await Transfer.exists({
    $and: [
      { $or: fields.map(field => ({ [field]: a })) },
      { $or: fields.map(field => ({ [field]: b })) }
    ]
  }));
}

async function canChat(requester, target) {
  if (isAdmin(requester) || isAdmin(target)) return true;
  if (requester.role === 'AGENT' && target.role === 'AGENT') {
    const settings = await BusinessSettings.findById('business-profile').lean();
    if (settings?.agentAgentChatEnabled) return true;
    return hasTransactionBetween(requester._id, target._id);
  }
  return true;
}

async function participantConversation(req, conversationId) {
  const conversation = await Conversation.findOne({ _id: conversationId, participants: req.user._id });
  if (!conversation) throw new AppError('Conversation not found.', 404);
  return conversation;
}

module.exports = () => ({
  contacts: asyncHandler(async (req, res) => {
    const users = await User.find({ _id: { $ne: req.user._id }, status: 'ACTIVE' })
      .select('_id name email role status')
      .sort({ role: 1, name: 1 })
      .lean();
    const eligible = [];
    for (const target of users) {
      if (await canChat(req.user, target)) eligible.push(target);
    }
    res.json({ success: true, data: eligible });
  }),

  listConversations: asyncHandler(async (req, res) => {
    const conversations = await Conversation.find({ participants: req.user._id })
      .populate('participants', 'name email role status')
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .lean();
    const ids = conversations.map(conversation => conversation._id);
    const unread = await Message.aggregate([
      { $match: { conversation: { $in: ids }, sender: { $ne: req.user._id }, readBy: { $ne: req.user._id } } },
      { $group: { _id: '$conversation', count: { $sum: 1 } } }
    ]);
    const unreadByConversation = new Map(unread.map(row => [String(row._id), row.count]));
    res.json({
      success: true,
      data: conversations.map(conversation => ({
        ...conversation,
        unreadCount: unreadByConversation.get(String(conversation._id)) || 0
      }))
    });
  }),

  openConversation: asyncHandler(async (req, res) => {
    const target = await User.findOne({ _id: req.params.participantId, status: 'ACTIVE' });
    if (!target) throw new AppError('Chat participant not found.', 404);
    if (!await canChat(req.user, target)) throw new AppError('Chat is not allowed for these accounts.', 403, 'CHAT_NOT_ALLOWED');
    const pairKey = pairKeyFor(req.user._id, target._id);
    let conversation;
    try {
      conversation = await Conversation.findOneAndUpdate(
        { pairKey },
        { $setOnInsert: { participants: [req.user._id, target._id], pairKey } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (error) {
      if (error?.code !== 11000) throw error;
      conversation = await Conversation.findOne({ pairKey });
      if (!conversation) throw error;
    }
    await conversation.populate('participants', 'name email role status');
    res.json({ success: true, data: conversation });
  }),

  messages: asyncHandler(async (req, res) => {
    const conversation = await participantConversation(req, req.params.id);
    const paging = pagination(req.query, 50, 100);
    const [rows, total] = await Promise.all([
      Message.find({ conversation: conversation._id }).populate('sender', 'name role').sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
      Message.countDocuments({ conversation: conversation._id })
    ]);
    res.json({ success: true, data: rows.reverse(), pagination: { page: paging.page, limit: paging.limit, total } });
  }),

  sendMessage: asyncHandler(async (req, res) => {
    const conversation = await participantConversation(req, req.params.id);
    const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
    if (!body || body.length > 4000) throw new AppError('Message must be between 1 and 4000 characters.', 400);
    const recipientId = conversation.participants.find(id => String(id) !== String(req.user._id));
    const recipient = await User.findById(recipientId);
    if (!recipient || !await canChat(req.user, recipient)) throw new AppError('Chat is not allowed for these accounts.', 403, 'CHAT_NOT_ALLOWED');
    const message = await Message.create({ conversation: conversation._id, sender: req.user._id, body, readBy: [req.user._id] });
    conversation.lastMessage = body;
    conversation.lastMessageAt = message.createdAt;
    conversation.lastSender = req.user._id;
    await conversation.save();
    await Notification.create({
      user: recipientId,
      title: 'New chat message',
      message: `${req.user.name}: ${body.slice(0, 160)}`,
      type: 'CHAT'
    });
    realtimeIntegration.emitActivity({
      event: 'chat-message',
      keys: ['chats', 'chatUnreadCount', 'notifications'],
      userIds: [recipientId],
      resourceType: 'Conversation',
      resourceId: conversation.id
    });
    await message.populate('sender', 'name role');
    res.status(201).json({ success: true, data: message });
  }),

  markRead: asyncHandler(async (req, res) => {
    await participantConversation(req, req.params.id);
    const result = await Message.updateMany({ conversation: req.params.id, readBy: { $ne: req.user._id } }, { $addToSet: { readBy: req.user._id } });
    if (result.modifiedCount) realtimeIntegration.emitActivity({ event: 'chat-read', keys: ['chats', 'chatUnreadCount'], userIds: [req.user.id], resourceType: 'Conversation', resourceId: req.params.id });
    res.json({ success: true });
  })
});
