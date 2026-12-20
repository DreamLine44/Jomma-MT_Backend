'use strict';

const AuditLog = require('../models/AuditLog');

async function writeAuditLog(req, action, resourceType, resourceId, before, after, reason, session) {
  const actor = req.user || req.authUser;
  await AuditLog.create([{
    actor: actor?._id,
    actorRole: actor?.role,
    action,
    resourceType,
    resourceId: String(resourceId || ''),
    before,
    after,
    reason,
    ip: req.ip
  }], session ? { session } : {});
}

module.exports = writeAuditLog;
