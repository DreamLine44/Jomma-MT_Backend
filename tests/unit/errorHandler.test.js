const test = require('node:test');
const assert = require('node:assert/strict');
const errorHandler = require('../../src/middleware/errorHandler');

test('logs a production request ID without exposing internal error details', () => {
  const previousEnvironment = process.env.NODE_ENV;
  const previousConsoleError = console.error;
  const logEntries = [];
  const internalError = new Error('sensitive database connection detail');
  internalError.code = 'ECONNRESET';
  let responseStatus;
  let responseBody;
  process.env.NODE_ENV = 'production';
  console.error = (entry) => logEntries.push(entry);

  try {
    errorHandler(
      internalError,
      { requestId: 'request-123', method: 'POST', path: '/api/v1/auth/login' },
      {
        headersSent: false,
        status(status) { responseStatus = status; return this; },
        json(body) { responseBody = body; return this; }
      },
      () => assert.fail('Unexpected error forwarding')
    );
  } finally {
    console.error = previousConsoleError;
    if (previousEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnvironment;
  }

  assert.equal(responseStatus, 500);
  assert.equal(responseBody.error.requestId, 'request-123');
  assert.equal(responseBody.error.message, 'An unexpected server error occurred.');
  assert.equal(responseBody.error.code, 'INTERNAL_ERROR');
  assert.equal(logEntries.length, 1);
  assert.equal(JSON.parse(logEntries[0]).requestId, 'request-123');
  assert.equal(logEntries[0].includes('sensitive database connection detail'), false);
});
