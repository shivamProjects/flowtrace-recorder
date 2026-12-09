import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(extDir, '..', '..');

const FORBIDDEN_DESKTOP_PACKAGES = [
  'jade',
  'constantinople',
  'uglify-js',
  'express',
  'body-parser',
  'path-to-regexp',
  'qs',
  'electron',
];

const extPkg = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));
const directDeps = Object.keys({ ...(extPkg.dependencies || {}), ...(extPkg.devDependencies || {}) });
for (const forbidden of FORBIDDEN_DESKTOP_PACKAGES) {
  if (directDeps.includes(forbidden)) {
    throw new Error(`Phase D violation: ${forbidden} found in apps/extension/package.json`);
  }
}

const lockPath = path.join(repoRoot, 'pnpm-lock.yaml');
if (fs.existsSync(lockPath)) {
  const lockText = fs.readFileSync(lockPath, 'utf8');
  const extSectionMatch = lockText.match(/\n  apps\/extension:\n([\s\S]*?)(?:\n  [a-zA-Z0-9_/.-]+:|\npackages:|\nsnapshots:)/);
  if (extSectionMatch) {
    for (const forbidden of FORBIDDEN_DESKTOP_PACKAGES) {
      if (new RegExp(`\\b${forbidden}\\b`).test(extSectionMatch[1])) {
        throw new Error(`Phase D violation: ${forbidden} resolved in apps/extension lockfile section`);
      }
    }
  }
}

const distDir = path.join(extDir, 'dist');
if (!fs.existsSync(path.join(distDir, 'manifest.json'))) {
  throw new Error('Phase D violation: apps/extension/dist/manifest.json missing (build before verifying)');
}

console.log('✓ Phase D verification passed: Chrome MV3 extension (apps/extension) excludes all legacy desktop packages.');
