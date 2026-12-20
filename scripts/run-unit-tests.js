const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const unitDirectory = path.join('tests', 'unit');
const files = fs.readdirSync(unitDirectory)
  .filter((file) => file.endsWith('.test.js'))
  .map((file) => path.join(unitDirectory, file));

if (files.length === 0) {
  console.error('No unit test files were found.');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
