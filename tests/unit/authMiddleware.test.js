const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const User = require('../../src/models/User');
const AuthSession = require('../../src/models/AuthSession');
const { authenticate, allowRoles, requireApprovedAccount } = require('../../src/middleware/auth');

const config = { accessSecret: 'test-secret-with-more-than-thirty-two-characters' };
const token = jwt.sign(
  { sub: '507f1f77bcf86cd799439011', ver: 1 },
  config.accessSecret,
  { algorithm: 'HS256', expiresIn: '1m' }
);

function requestWithToken(value) {
  return { headers: { authorization: `Bearer ${value}` } };
}

test('forwards MongoDB errors instead of misreporting them as expired sessions', async (t) => {
  const databaseError = new Error('Database connection unavailable.');
  databaseError.name = 'MongoNetworkError';
  t.mock.method(User, 'findById', async () => {
    throw databaseError;
  });
  let nextError;

  await authenticate(config)(requestWithToken(token), {}, (error) => {
    nextError = error;
  });

  assert.equal(nextError, databaseError);
});

test('maps an invalid JWT to an authentication error', async () => {
  let nextError;

  await authenticate(config)(requestWithToken('not-a-valid-token'), {}, (error) => {
    nextError = error;
  });

  test('session access tokens require both account generation and session version', async t => {
    const user = {
      _id: '507f1f77bcf86cd799439011',
      status: 'ACTIVE',
      refreshTokenVersion: 5
    };
    t.mock.method(User, 'findById', async () => user);
    t.mock.method(AuthSession, 'findOne', async () => ({
      _id: '507f191e810c19729de860ea'
    }));
    t.mock.method(AuthSession, 'updateOne', async () => ({ modifiedCount: 1 }));
    const sessionToken = jwt.sign({
      sub: user._id,
      ver: 2,
      gen: 5,
      sid: '507f191e810c19729de860ea'
    }, config.accessSecret, { algorithm: 'HS256', expiresIn: '1m' });
    let nextCalled = false;

    await authenticate(config)(requestWithToken(sessionToken), {}, (error) => {
      assert.equal(error, undefined);
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
  });

  assert.equal(nextError.statusCode, 401);
  assert.equal(nextError.code, 'INVALID_TOKEN');
});

test('business settings permission is enforced for Admin roles', () => {
  let nextError;
  allowRoles('SUPER_ADMIN', 'ADMIN')({
    baseUrl: '/api/v1',
    path: '/business-settings',
    method: 'PUT',
    user: { role: 'ADMIN', permissions: [] }
  }, {}, (error) => { nextError = error; });
  assert.equal(nextError.statusCode, 403);
  assert.equal(nextError.code, 'PERMISSION_DENIED');
});

test('pending accounts cannot access business settings', () => {
  let nextError;
  requireApprovedAccount({ user: { status: 'PENDING' } }, {}, (error) => { nextError = error; });
  assert.equal(nextError.statusCode, 403);
  assert.equal(nextError.code, 'ACCOUNT_PENDING_APPROVAL');
});
