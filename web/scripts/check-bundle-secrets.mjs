#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve('dist');
if (!fs.existsSync(dist)) {
  console.error('dist/ does not exist; run npm run build first.');
  process.exit(1);
}

const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(js|css|html|json|map)$/.test(entry.name)) files.push(full);
  }
}
walk(dist);

// Labels are safe to print. The configured secret itself is never echoed.
const patterns = [
  { label: 'client_secret literal', needle: 'client_secret' },
  { label: 'refresh_token literal', needle: 'refresh_token' },
  { label: 'access_token literal', needle: 'access_token' },
  { label: 'private key marker', needle: 'BEGIN PRIVATE KEY' },
  { label: 'bearer token literal', needle: 'Bearer ' },
];
if (process.env.HOMELAB_WEB_CLIENT_SECRET) {
  patterns.push({
    label: 'configured HOMELAB_WEB_CLIENT_SECRET value',
    needle: process.env.HOMELAB_WEB_CLIENT_SECRET,
  });
}

const findings = [];
for (const file of files) {
  const content = fs.readFileSync(file, 'utf8');
  for (const pattern of patterns) {
    if (pattern.needle && content.includes(pattern.needle)) {
      findings.push({ file: path.relative(dist, file), label: pattern.label });
    }
  }
}

if (findings.length > 0) {
  console.error('Potential secret material found in the production bundle:');
  for (const finding of findings) console.error(`  ${finding.file}: ${finding.label}`);
  process.exit(1);
}
console.log(`Bundle secret scan passed (${files.length} files, ${patterns.length} patterns).`);
