'use strict';
const fs = require('node:fs');
const path = require('node:path');
const roots = ['src', 'scripts', 'tests'];
const files = [];
function collect(dir) {
  if (!fs.existsSync(dir)) return;
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, item.name);
    if (item.isDirectory()) collect(target);
    else if (item.isFile() && target.endsWith('.js')) files.push(target);
  }
}
for (const root of roots) collect(root);
const missing = [];
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const pattern = /require\(['"](\.[^'"]+)['"]\)/g;
  for (const match of source.matchAll(pattern)) {
    const base = path.resolve(path.dirname(file), match[1]);
    const candidates = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')];
    if (!candidates.some(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())) {
      missing.push(`${file}: ${match[1]}`);
    }
  }
}
if (missing.length) {
  console.error('Unresolved local imports:\n' + missing.join('\n'));
  process.exit(1);
}
console.log(`Local import check passed for ${files.length} JavaScript files.`);
