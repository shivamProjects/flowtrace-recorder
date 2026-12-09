import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyIsolation } from '../scripts/verify-no-desktop-deps.mjs';

const tempDirs = [];

function createFixture({ withLock = true, transitivePkg = 'zod@4.6.7', metaInput = 'src/core/content/index.js' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-iso-'));
  tempDirs.push(root);
  const extDir = path.join(root, 'apps', 'extension');
  const distDir = path.join(extDir, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  fs.writeFileSync(
    path.join(extDir, 'package.json'),
    JSON.stringify({ name: 'flowtrace-recorder-ext', version: '1.0.0', dependencies: { '@flowtrace/contracts': 'workspace:*' } }),
  );
  fs.writeFileSync(
    path.join(distDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'FlowTrace', version: '1.0.0', key: 'pinned-key' }),
  );
  fs.writeFileSync(
    path.join(distDir, 'build-meta.json'),
    JSON.stringify({ inputs: { [metaInput]: { bytes: 100 } } }),
  );

  if (withLock) {
    fs.writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      [
        "lockfileVersion: '9.0'",
        'importers:',
        '  apps/extension:',
        '    dependencies:',
        '      helper-pkg:',
        '        specifier: ^1.0.0',
        '        version: 1.0.0',
        'packages:',
        '  helper-pkg@1.0.0:',
        '    resolution: {integrity: sha512-x}',
        'snapshots:',
        '  helper-pkg@1.0.0:',
        '    dependencies:',
        `      ${transitivePkg.split('@')[0]}: ${transitivePkg.split('@')[1]}`,
        `  ${transitivePkg}:`,
        '    dependencies: {}',
      ].join('\n'),
    );
  }

  return { root, extDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('FINAL-03: Fail-closed MV3 extension isolation guard', () => {
  it('passes on the real built extension and lockfile', () => {
    const res = verifyIsolation();
    expect(res.traversedPackages).toBeGreaterThan(0);
    expect(res.bundledInputs).toBeGreaterThan(0);
    expect(res.manifestVersion).toBe(3);
  });

  it('fails closed when pnpm-lock.yaml is missing', () => {
    const { root, extDir } = createFixture({ withLock: false });
    expect(() => verifyIsolation({ extDir, repoRoot: root })).toThrow(/pnpm-lock\.yaml missing/);
  });

  it('detects a forbidden transitive dependency (express) in pnpm-lock.yaml', () => {
    const { root, extDir } = createFixture({ transitivePkg: 'express@4.16.4' });
    expect(() => verifyIsolation({ extDir, repoRoot: root })).toThrow(/forbidden transitive package "express"/);
  });

  it('detects an apps/desktop module in dist/build-meta.json', () => {
    const { root, extDir } = createFixture({ metaInput: '../../apps/desktop/electron/main.js' });
    expect(() => verifyIsolation({ extDir, repoRoot: root })).toThrow(/bundled module references apps\/desktop/);
  });
});
