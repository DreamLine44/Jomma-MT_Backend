const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

function loadEnvironmentFiles(root = path.resolve(__dirname, '../..')) {
  const shellKeys = new Set(Object.keys(process.env));

  const applyFile = (file) => {
    const filePath = path.join(root, file);
    if (!fs.existsSync(filePath)) return;
    for (const [key, value] of Object.entries(dotenv.parse(fs.readFileSync(filePath)))) {
      if (!shellKeys.has(key)) process.env[key] = value;
    }
  };

  applyFile('.env');
  applyFile('.env.local');

  const nodeEnv = process.env.NODE_ENV || 'development';
  applyFile(`.env.${nodeEnv}`);
  applyFile(`.env.${nodeEnv}.local`);
}

module.exports = { loadEnvironmentFiles };
