'use strict';

const BusinessSettings = require('../models/BusinessSettings');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const { withTransaction } = require('../services/transactionService');

function publicSettings(settings, config) {
  return {
    businessName: settings?.businessName ?? config.businessName ?? 'JT Transfer',
    businessAddress: settings?.businessAddress ?? config.businessAddress ?? '',
    businessPhone: settings?.businessPhone ?? config.businessPhone ?? '',
    chatEnabled: settings?.chatEnabled ?? true,
    updatedAt: settings?.updatedAt || null
  };
}

function validateSettings(body, fallbackChatEnabled = true) {
  const allowed = ['businessName', 'businessAddress', 'businessPhone', 'chatEnabled'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).some(key => !allowed.includes(key)) ||
    ['businessName', 'businessAddress', 'businessPhone'].some(key => typeof body[key] !== 'string') ||
    (Object.hasOwn(body, 'chatEnabled') && typeof body.chatEnabled !== 'boolean')) {
    throw new AppError('Provide a business name, address and phone as text values and workspace chat control as a boolean.');
  }

  const settings = {
    businessName: body.businessName.trim(),
    businessAddress: body.businessAddress.trim(),
    businessPhone: body.businessPhone.trim(),
    chatEnabled: Object.hasOwn(body, 'chatEnabled')
      ? body.chatEnabled === true
      : fallbackChatEnabled !== false
  };
  if (!settings.businessName || settings.businessName.length > 120 ||
    settings.businessAddress.length > 300 ||
    settings.businessPhone.length > 30 ||
    (settings.businessPhone && !/^[+0-9() .-]+$/.test(settings.businessPhone))) {
    throw new AppError('Business name is required (maximum 120 characters); address must be at most 300 characters and phone must be a valid number of at most 30 characters.');
  }
  return settings;
}

const createBusinessSettingsController = config => ({
  getBusinessSettings: asyncHandler(async (_req, res) => {
    const settings = await BusinessSettings.findById('business-profile').lean();
    res.json({ success: true, data: publicSettings(settings, config) });
  }),

  updateBusinessSettings: asyncHandler(async (req, res) => {
    const updated = await withTransaction(async session => {
      const current = await BusinessSettings.findById('business-profile').session(session);
      const settings = validateSettings(
        req.body,
        current ? current.chatEnabled !== false : true
      );
      const before = current
        ? {
          businessName: current.businessName,
          businessAddress: current.businessAddress,
          businessPhone: current.businessPhone,
          chatEnabled: current.chatEnabled
        }
        : {
          businessName: config.businessName || 'JT Transfer',
          businessAddress: config.businessAddress || '',
          businessPhone: config.businessPhone || '',
          chatEnabled: true
        };
      const result = await BusinessSettings.findOneAndUpdate(
        { _id: 'business-profile' },
        { $set: { ...settings, updatedBy: req.user._id } },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true, session }
      );
      await audit(
        req,
        'BUSINESS_PROFILE_UPDATED',
        'BusinessSettings',
        'business-profile',
        before,
        settings,
        null,
        session
      );
      return result;
    });

    res.json({ success: true, data: publicSettings(updated, config) });
  })
});

createBusinessSettingsController.validateSettings = validateSettings;
createBusinessSettingsController.publicSettings = publicSettings;

module.exports = createBusinessSettingsController;
