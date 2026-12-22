'use strict';

const realtime = require('./realtimeOptional');

function emitActivity(payload) {
  try {
    realtime.emitActivity(payload);
  } catch {
    // Realtime is optional; REST mutations remain authoritative.
  }
}

module.exports = { emitActivity };
