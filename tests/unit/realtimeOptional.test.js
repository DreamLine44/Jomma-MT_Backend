'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const socketIo = require('socket.io');
const User = require('../../src/models/User');
const {
  configureRealtime,
  emitActivity,
  disconnectUserSockets,
  closeRealtime
} = require('../../src/services/realtimeOptional');

test('realtime disabled returns null and activity emission is a no-op', () => {
  assert.equal(configureRealtime(null, { realtimeEnabled: false }), null);
  assert.doesNotThrow(() => emitActivity({
    event: 'transfer-created',
    keys: ['transfers'],
    userIds: ['user-1'],
    roles: ['ADMIN']
  }));
});

test('realtime helper filters unrelated keys', () => {
  const { filterRealtimeKeys } = require('../../src/constants/realtime');
  assert.deepEqual(
    filterRealtimeKeys(['transfers', 'users', 'notifications', 'transfers']),
    ['transfers', 'notifications']
  );
  assert.deepEqual(
    filterRealtimeKeys(['fundings', 'pendingFundingCount', 'wallets', 'summary', 'ledger', 'audit']),
    ['fundings', 'pendingFundingCount', 'wallets', 'summary', 'ledger', 'audit']
  );
});

test('enabled realtime authenticates sockets, refreshes expired-token errors, and emits activity', async (t) => {
  const secret = 'realtime-test-access-secret';
  const userId = '507f1f77bcf86cd799439011';
  const user = { _id: userId, id: userId, status: 'ACTIVE', role: 'ADMIN', refreshTokenVersion: 0 };
  t.mock.method(User, 'findById', async () => user);

  const server = http.createServer();
  const io = configureRealtime(server, {
    realtimeEnabled: true,
    corsOrigins: ['http://localhost:5173'],
    accessSecret: secret
  });
  t.after(async () => {
    await closeRealtime();
    server.closeAllConnections();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const originHeaders = { Origin: 'http://localhost:5173', Connection: 'close' };
  const openSocket = async token => {
    const endpoint = `${origin}/socket.io/?EIO=4&transport=polling&t=${Date.now()}`;
    const handshake = await fetch(endpoint, { headers: originHeaders });
    assert.equal(handshake.status, 200);
    assert.equal(handshake.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const handshakePacket = await handshake.text();
    assert.equal(handshakePacket[0], '0');
    const sessionId = JSON.parse(handshakePacket.slice(1)).sid;
    const pollEndpoint = `${endpoint}&sid=${encodeURIComponent(sessionId)}`;
    const connected = await fetch(pollEndpoint, {
      method: 'POST',
      headers: { ...originHeaders, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: `40${JSON.stringify({ token })}`
    });
    assert.equal(connected.status, 200);
    const close = () => fetch(pollEndpoint, {
      method: 'POST',
      headers: { ...originHeaders, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: '1'
    });
    return { pollEndpoint, close };
  };

  const accessToken = jwt.sign({ sub: userId, ver: 0 }, secret, { expiresIn: '1m' });
  const connection = await openSocket(accessToken);
  const connectPacket = await fetch(connection.pollEndpoint, {
    headers: originHeaders
  });
  assert.match(await connectPacket.text(), /^40/);

  const activityPoll = fetch(connection.pollEndpoint, {
    headers: originHeaders
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  emitActivity({
    event: 'transfer-created',
    keys: ['transfers'],
    userIds: [userId],
    resourceType: 'Transfer',
    resourceId: 'transfer-1'
  });
  const activityPacket = await (await activityPoll).text();
  assert.match(activityPacket, /^42/);
  const [eventName, activity] = JSON.parse(activityPacket.slice(2));
  assert.equal(eventName, 'activity');
  const { occurredAt, ...activityDetails } = activity;
  assert.deepEqual(activityDetails, {
    event: 'transfer-created',
    keys: ['transfers'],
    resourceType: 'Transfer',
    resourceId: 'transfer-1'
  });
  assert.ok(Number.isFinite(Date.parse(occurredAt)));

  const expiredToken = jwt.sign({ sub: userId, ver: 0 }, secret, { expiresIn: -1 });
  const expiredConnection = await openSocket(expiredToken);
  const errorPacket = await (await fetch(expiredConnection.pollEndpoint, {
    headers: originHeaders
  })).text();
  assert.equal(errorPacket.slice(0, 2), '44');
  assert.equal(JSON.parse(errorPacket.slice(2)).data.code, 'TOKEN_EXPIRED');
  await expiredConnection.close();
  assert.equal(await disconnectUserSockets(userId), 1);
  const disconnectedPacket = await fetch(connection.pollEndpoint, {
    headers: originHeaders
  });
  assert.match(await disconnectedPacket.text(), /^41/);
  await connection.close();
  assert.ok(io);
});

test('session revocation disconnects only that session socket', async t => {
  const userId = '507f1f77bcf86cd799439011';
  let onConnection;
  const sockets = [];
  const fakeIo = {
    use() {},
    on(event, handler) {
      if (event === 'connection') onConnection = handler;
    },
    in(room) {
      assert.equal(room, `user:${userId}`);
      return { fetchSockets: async () => sockets.filter(socket => !socket.disconnected) };
    },
    close(callback) {
      callback();
    }
  };
  t.mock.method(socketIo, 'Server', function FakeServer() {
    return fakeIo;
  });
  t.after(closeRealtime);
  configureRealtime({}, { realtimeEnabled: true, corsOrigins: [], accessSecret: 'test-secret' });

  const makeSocket = sessionId => {
    const socket = {
      data: { user: { id: userId, role: 'ADMIN' }, sessionId },
      joined: [],
      disconnected: false,
      join(room) { this.joined.push(room); },
      disconnect(force) {
        assert.equal(force, true);
        this.disconnected = true;
      }
    };
    sockets.push(socket);
    onConnection(socket);
    return socket;
  };
  const revokedSessionSocket = makeSocket('session-a');
  const otherSessionSocket = makeSocket('session-b');

  assert.equal(await disconnectUserSockets(userId, 'session-a'), 1);
  assert.equal(revokedSessionSocket.disconnected, true);
  assert.equal(otherSessionSocket.disconnected, false);
  assert.equal(await disconnectUserSockets(userId), 1);
  assert.equal(otherSessionSocket.disconnected, true);
});
