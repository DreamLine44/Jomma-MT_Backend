const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../../src/models/User');
const { ensureEnvironmentSuperAdmin } = require('../../src/services/bootstrapAdmin');

test('does not reapply environment credentials to an existing Super Admin', async t => {
  const keys = ['ADMI_EMAIL', 'ADMI_PASSWORD', 'ADMI_NAME', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  Object.assign(process.env, {
    ADMI_EMAIL: 'bootstrap@example.com',
    ADMI_PASSWORD: 'old-environment-password',
    ADMI_NAME: 'Bootstrap Name'
  });

  const existing = {
    email: 'changed@example.com',
    save: async () => assert.fail('Existing administrator credentials must not be changed.'),
    verifyPassword: async () => assert.fail('Existing administrator passwords must not be checked.')
  };
  t.mock.method(User, 'findOne', () => ({ select: async () => existing }));
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  t.after(() => { console.warn = originalWarn; });

  const result = await ensureEnvironmentSuperAdmin({ bcryptRounds: 12 });

  assert.equal(result, existing);
  assert.match(warnings.join('\n'), /were not reapplied/i);
});
