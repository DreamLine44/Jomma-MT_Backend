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

  assert.equal(responseStatus, 503);
  assert.equal(responseBody.error.requestId, 'request-123');
  assert.equal(responseBody.error.message, 'The database is temporarily unavailable. Please retry in a moment.');
  assert.equal(responseBody.error.code, 'DATABASE_UNAVAILABLE');
  assert.equal(logEntries.length, 1);
  assert.equal(JSON.parse(logEntries[0]).requestId, 'request-123');
  assert.equal(logEntries[0].includes('sensitive database connection detail'), false);
});

function createResponse() {
  let statusCode;
  let body;
  return {
    headersSent: false,
    status(value) { statusCode = value; return this; },
    json(value) { body = value; return this; },
    get statusCode() { return statusCode; },
    get body() { return body; }
  };
}

test('reports only safe field names for request validation errors', () => {
  const validationError = new Error('validation details contain submitted values');
  validationError.name = 'ValidationError';
  validationError.errors = {
    assignedAgent: { path: 'assignedAgent', kind: 'ObjectId' },
    payoutAmountMinor: { path: 'payoutAmountMinor', kind: 'Number' }
  };
  let responseBody;

  errorHandler(
    validationError,
    { requestId: 'validation-request', method: 'POST', path: '/api/v1/transfers/assign' },
    {
      headersSent: false,
      status(status) { assert.equal(status, 400); return this; },
      json(body) { responseBody = body; }
    },
    () => assert.fail('Unexpected error forwarding')
  );

  assert.equal(responseBody.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(responseBody.error.fields, ['assignedAgent', 'payoutAmountMinor']);
  assert.equal(JSON.stringify(responseBody).includes('submitted values'), false);
});

test('maps transient database network failures to a retryable service response', () => {
  const networkError = new Error('read ECONNRESET');
  networkError.name = 'MongoNetworkError';
  networkError.code = 'ECONNRESET';
  const response = createResponse();

  errorHandler(networkError, { requestId: 'db-network-test', method: 'GET', path: '/api/v1/transfers' }, response, () => {});

  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, {
    success: false,
    error: {
      code: 'DATABASE_UNAVAILABLE',
      message: 'The database is temporarily unavailable. Please retry in a moment.',
      requestId: 'db-network-test'
    }
  });
});
