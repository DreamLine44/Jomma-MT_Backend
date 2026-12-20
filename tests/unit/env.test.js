const test = require('node:test');
const assert = require('node:assert/strict');
const { loadEnv, validateProductionConfig } = require('../../src/config/env');

function withEnv(values, callback) {
  const keys = ['MONGODB_URI', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'JWT_ACCESS_EXPIRES_IN', 'NODE_ENV', 'PORT', 'ACCESS_TOKEN_MINUTES', 'REFRESH_TOKEN_DAYS', 'BCRYPT_ROUNDS', 'LOGIN_RATE_LIMIT', 'CORS_ORIGINS', 'PASSWORD_RESET_WEBHOOK_URL', 'RESEND_API_KEY', 'PASSWORD_RESET_FROM_EMAIL'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  try { callback(); }
  finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('loads validated Jomma-MT environment configuration', () => {
  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt?replicaSet=rs0',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    NODE_ENV: 'test'
  }, () => {
    const config = loadEnv();
    assert.equal(config.nodeEnv, 'test');
    assert.equal(config.loginRateLimit, 10);
    assert.equal(config.refreshDays, 30);
  });
});

test('rejects reused JWT secrets and fractional numeric settings', () => {
  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'a'.repeat(40)
  }, () => assert.throws(loadEnv, /must be different/));

  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    PORT: '5000.5'
  }, () => assert.throws(loadEnv, /Invalid numeric/));
});

test('rejects known placeholder JWT secrets', () => {
  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'replace_with_a_random_secret_at_least_32_characters',
    JWT_REFRESH_SECRET: 'replace_with_another_random_secret_at_least_32_characters'
  }, () => assert.throws(loadEnv, /placeholder/i));
});

test('warns when the unsupported JWT access expiry variable is configured', () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    withEnv({
      MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
      JWT_ACCESS_SECRET: 'a'.repeat(40),
      JWT_REFRESH_SECRET: 'b'.repeat(40),
      JWT_ACCESS_EXPIRES_IN: '200h',
      ACCESS_TOKEN_MINUTES: '15'
    }, () => {
      assert.equal(loadEnv().accessMinutes, 15);
    });
  } finally {
    console.warn = originalWarn;
  }
  assert.match(warnings.join('\n'), /JWT_ACCESS_EXPIRES_IN is unsupported/);
  assert.match(warnings.join('\n'), /ACCESS_TOKEN_MINUTES/);
});

test('allows production startup without a password-reset provider but warns that the endpoint will be unavailable', () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    withEnv({
      MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
      JWT_ACCESS_SECRET: 'a'.repeat(40),
      JWT_REFRESH_SECRET: 'b'.repeat(40),
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://app.example.com'
    }, () => {
      assert.doesNotThrow(() => validateProductionConfig(loadEnv()));
    });
  } finally {
    console.warn = originalWarn;
  }
  assert.match(warnings.join('\n'), /password-reset requests will return 503/i);

  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://app.example.com'
  }, () => {
    assert.doesNotThrow(() => validateProductionConfig(loadEnv()));
  });

  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://app.example.com',
    RESEND_API_KEY: 're_test_key',
    PASSWORD_RESET_FROM_EMAIL: 'security@example.com'
  }, () => {
    assert.doesNotThrow(() => validateProductionConfig(loadEnv()));
  });

  withEnv({
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://app.example.com',
    RESEND_API_KEY: 're_test_key',
    PASSWORD_RESET_FROM_EMAIL: 'not-an-email'
  }, () => {
    assert.throws(loadEnv, /PASSWORD_RESET_FROM_EMAIL must be a valid email address/);
  });
});

test('allows production startup with incomplete Resend settings and warns that password reset is unavailable', () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    for (const resendSettings of [
      { RESEND_API_KEY: 're_test_key' },
      { PASSWORD_RESET_FROM_EMAIL: 'not-an-email' }
    ]) {
      withEnv({
        MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
        JWT_ACCESS_SECRET: 'a'.repeat(40),
        JWT_REFRESH_SECRET: 'b'.repeat(40),
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.example.com',
        ...resendSettings
      }, () => {
        assert.doesNotThrow(() => validateProductionConfig(loadEnv()));
      });
    }
  } finally {
    console.warn = originalWarn;
  }
  assert.match(warnings.join('\n'), /needs both RESEND_API_KEY and PASSWORD_RESET_FROM_EMAIL/i);
  assert.match(warnings.join('\n'), /password-reset requests will return 503/i);
});

test('requires exact HTTPS frontend origins in production', () => {
  const required = {
    MONGODB_URI: 'mongodb://localhost:27017/jomma_mt',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    NODE_ENV: 'production'
  };

  withEnv(required, () => {
    assert.throws(loadEnv, /CORS_ORIGINS must include the HTTPS frontend origin/);
  });
  withEnv({ ...required, CORS_ORIGINS: 'http://localhost:5173' }, () => {
    assert.throws(loadEnv, /CORS_ORIGINS must use HTTPS in production/);
  });
  withEnv({ ...required, CORS_ORIGINS: 'https://app.example.com/api' }, () => {
    assert.throws(loadEnv, /exact HTTP\(S\) origins without paths/);
  });
  withEnv({ ...required, CORS_ORIGINS: 'https://app.example.com, https://app.example.com' }, () => {
    assert.deepEqual(loadEnv().corsOrigins, ['https://app.example.com']);
  });
});
