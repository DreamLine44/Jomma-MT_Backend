'use strict';

const realtime = require('./realtimeOptional');

function emitActivity(payload) {
  try {
    realtime.emitActivity(payload);
  } catch {
    // Realtime is optional; REST mutations remain authoritative.
  }
}

async function disconnectUserSockets(userId, sessionId) {
  try {
    return await realtime.disconnectUserSockets(userId, sessionId);
  } catch (error) {
    console.warn(`Realtime session disconnect failed for user ${String(userId)} (${error.code || error.name || 'unknown error'}).`);
    return 0;
  }
}

module.exports = { emitActivity, disconnectUserSockets };
