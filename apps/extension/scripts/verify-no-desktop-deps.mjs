import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultExtDir = path.resolve(__dirname, '..');
const defaultRepoRoot = path.resolve(defaultExtDir, '..', '..');

export const FORBIDDEN_DESKTOP_PACKAGES = [
  'jade',
  'constantinople',
  'uglify-js',
  'express',
  'body-parser',
  'path-to-regexp',
  'qs',
  'electron',
];

const FORBIDDEN_SET = new Set(FORBIDDEN_DESKTOP_PACKAGES);

function extractTopLevelBlock(rawYamlText, sectionName) {
  const yamlText = rawYamlText.replace(/\r\n/g, '\n');
  const marker = `\n${sectionName}:\n`;
  const idx = yamlText.indexOf(marker);
  const startIdx = yamlText.startsWith(`${sectionName}:\n`)
    ? `${sectionName}:\n`.length
    : idx === -1
      ? -1
      : idx + marker.length;
  if (startIdx === -1) {
    return null;
  }
  const rest = yamlText.slice(startIdx);
  const nextTopLevel = rest.search(/\n[a-zA-Z0-9_-]+:\s*(?:\n|$)/);
  return nextTopLevel === -1 ? rest : rest.slice(0, nextTopLevel);
}

function parseIndentedSections(blockText, indentSpaces) {
  const sections = new Map();
  if (!blockText) return sections;
  const prefix = ' '.repeat(indentSpaces);
  const lines = blockText.split(/\r?\n/);
  let currentKey = null;
  let currentLines = [];

  for (const line of lines) {
    if (
      line.startsWith(prefix) &&
      !line.startsWith(prefix + ' ') &&
      line.trimEnd().endsWith(':')
    ) {
      if (currentKey !== null) {
        sections.set(currentKey, currentLines.join('\n'));
      }
      currentKey = line.slice(indentSpaces, -1).replace(/^['"]|['"]$/g, '');
      currentLines = [];
    } else if (currentKey !== null) {
      currentLines.push(line);
    }
  }
  if (currentKey !== null) {
    sections.set(currentKey, currentLines.join('\n'));
  }
  return sections;
}

function parseDepsFromImporter(importerText, includeDevDeps = false) {
  const deps = [];
  const lines = importerText.split(/\r?\n/);
  let inRuntimeDeps = false;
  let currentDep = null;

  for (const line of lines) {
    if (/^    dependencies:\s*$/.test(line)) {
      inRuntimeDeps = true;
      currentDep = null;
      continue;
    }
    if (/^    devDependencies:\s*$/.test(line)) {
      inRuntimeDeps = includeDevDeps;
      currentDep = null;
      continue;
    }
    if (/^    [a-zA-Z0-9_-]+:\s*$/.test(line)) {
      inRuntimeDeps = false;
      currentDep = null;
      continue;
    }
    if (!inRuntimeDeps) continue;

    const depMatch = line.match(/^      ([^:\s][^:]*):\s*$/);
    if (depMatch) {
      currentDep = depMatch[1].replace(/^['"]|['"]$/g, '');
      continue;
    }
    const verMatch = line.match(/^        version:\s*(.+)$/);
    if (verMatch && currentDep) {
      const version = verMatch[1].trim().replace(/^['"]|['"]$/g, '');
      deps.push({ name: currentDep, version });
      currentDep = null;
    }
  }
  return deps;
}

function parseDepsFromSnapshot(snapshotText) {
  const deps = [];
  if (!snapshotText) return deps;
  const lines = snapshotText.split(/\r?\n/);
  let inDeps = false;
  for (const line of lines) {
    if (/^    (?:dependencies|optionalDependencies):\s*$/.test(line)) {
      inDeps = true;
      continue;
    }
    if (/^    [a-zA-Z0-9_-]+:\s*/.test(line)) {
      inDeps = false;
      continue;
    }
    if (!inDeps) continue;
    const m = line.match(/^      ([^:\s][^:]*):\s*(.+)$/);
    if (m) {
      const name = m[1].replace(/^['"]|['"]$/g, '');
      const version = m[2].trim().replace(/^['"]|['"]$/g, '');
      deps.push({ name, version });
    }
  }
  return deps;
}

function snapshotKeyToPkgName(snapshotKey) {
  // Examples: "zod@4.6.7", "@flowtrace/contracts@1.0.0", "express@4.16.4(supports-color@5.5.0)"
  const atIdx = snapshotKey.startsWith('@')
    ? snapshotKey.indexOf('@', 1)
    : snapshotKey.indexOf('@');
  return atIdx === -1 ? snapshotKey : snapshotKey.slice(0, atIdx);
}

function listZipEntries(zipBuffer) {
  // Parse ZIP End of Central Directory (0x06054b50) and Central Directory headers (0x02014b50)
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= Math.max(0, zipBuffer.length - 65557); i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Phase D violation: invalid extension ZIP archive (missing EOCD)');
  }
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let ptr = cdOffset;
  while (ptr < cdOffset + cdSize) {
    if (zipBuffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Phase D violation: corrupt extension ZIP central directory');
    }
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const name = zipBuffer.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    entries.push(name);
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function verifyIsolation({
  extDir = defaultExtDir,
  repoRoot = defaultRepoRoot,
  zipPath = null,
  requireZip = false,
} = {}) {
  // 1. Direct dependencies in apps/extension/package.json
  const extPkgPath = path.join(extDir, 'package.json');
  if (!fs.existsSync(extPkgPath)) {
    throw new Error(`Phase D violation: missing ${extPkgPath}`);
  }
  const extPkg = JSON.parse(fs.readFileSync(extPkgPath, 'utf8'));
  const directDeps = Object.keys({
    ...(extPkg.dependencies || {}),
    ...(extPkg.devDependencies || {}),
  });
  for (const forbidden of FORBIDDEN_DESKTOP_PACKAGES) {
    if (directDeps.includes(forbidden)) {
      throw new Error(`Phase D violation: ${forbidden} found in apps/extension/package.json`);
    }
  }

  // 2. Fail-closed pnpm-lock.yaml recursive transitive runtime dependency traversal
  const lockPath = path.join(repoRoot, 'pnpm-lock.yaml');
  if (!fs.existsSync(lockPath)) {
    throw new Error(`Phase D violation: pnpm-lock.yaml missing at ${lockPath} (fail-closed)`);
  }
  const lockText = fs.readFileSync(lockPath, 'utf8');
  const importersBlock = extractTopLevelBlock(lockText, 'importers');
  if (!importersBlock) {
    throw new Error('Phase D violation: pnpm-lock.yaml importers section missing or unparseable');
  }
  const importers = parseIndentedSections(importersBlock, 2);
  const extImporter = importers.get('apps/extension');
  if (!extImporter) {
    throw new Error('Phase D violation: apps/extension importer missing in pnpm-lock.yaml');
  }

  const snapshotsBlock = extractTopLevelBlock(lockText, 'snapshots');
  if (!snapshotsBlock) {
    throw new Error('Phase D violation: pnpm-lock.yaml snapshots section missing or unparseable');
  }
  const snapshots = parseIndentedSections(snapshotsBlock, 2);

  const visitedImporters = new Set();
  const visitedSnapshots = new Set();
  const queue = [{ type: 'importer', key: 'apps/extension', trail: ['apps/extension'] }];
  let traversedPackages = 0;

  while (queue.length > 0) {
    const node = queue.shift();
    if (node.type === 'importer') {
      if (visitedImporters.has(node.key)) continue;
      visitedImporters.add(node.key);
      const importerText = importers.get(node.key);
      if (!importerText) {
        throw new Error(`Phase D violation: workspace importer "${node.key}" missing in pnpm-lock.yaml`);
      }
      const deps = parseDepsFromImporter(importerText, false);
      for (const dep of deps) {
        if (FORBIDDEN_SET.has(dep.name)) {
          throw new Error(
            `Phase D violation: forbidden package "${dep.name}" reached via ${node.trail.join(' -> ')} -> ${dep.name}`,
          );
        }
        if (dep.version.startsWith('link:')) {
          const targetRel = dep.version.slice('link:'.length);
          const resolvedImporter = path.posix.normalize(path.posix.join(node.key, targetRel));
          if (resolvedImporter.includes('apps/desktop')) {
            throw new Error(
              `Phase D violation: workspace link to desktop package via ${node.trail.join(' -> ')} -> ${resolvedImporter}`,
            );
          }
          queue.push({
            type: 'importer',
            key: resolvedImporter,
            trail: [...node.trail, resolvedImporter],
          });
        } else {
          const snapKey = `${dep.name}@${dep.version}`;
          queue.push({
            type: 'snapshot',
            key: snapKey,
            name: dep.name,
            trail: [...node.trail, snapKey],
          });
        }
      }
    } else {
      if (visitedSnapshots.has(node.key)) continue;
      visitedSnapshots.add(node.key);
      traversedPackages += 1;

      const pkgName = node.name || snapshotKeyToPkgName(node.key);
      if (FORBIDDEN_SET.has(pkgName)) {
        throw new Error(
          `Phase D violation: forbidden transitive package "${pkgName}" reached via ${node.trail.join(' -> ')}`,
        );
      }

      const snapText = snapshots.get(node.key);
      if (snapText) {
        const subDeps = parseDepsFromSnapshot(snapText);
        for (const sub of subDeps) {
          if (FORBIDDEN_SET.has(sub.name)) {
            throw new Error(
              `Phase D violation: forbidden transitive package "${sub.name}" reached via ${node.trail.join(' -> ')} -> ${sub.name}`,
            );
          }
          const subSnapKey = `${sub.name}@${sub.version}`;
          queue.push({
            type: 'snapshot',
            key: subSnapKey,
            name: sub.name,
            trail: [...node.trail, subSnapKey],
          });
        }
      }
    }
  }

  // 3. Built MV3 manifest + esbuild metafile module inventory
  const distDir = path.join(extDir, 'dist');
  const manifestPath = path.join(distDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Phase D violation: apps/extension/dist/manifest.json missing (build before verifying)');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.manifest_version !== 3) {
    throw new Error(`Phase D violation: expected manifest_version 3, got ${manifest.manifest_version}`);
  }
  if (!manifest.key) {
    throw new Error('Phase D violation: dist/manifest.json missing pinned public key');
  }

  const metaPath = path.join(distDir, 'build-meta.json');
  if (!fs.existsSync(metaPath)) {
    throw new Error('Phase D violation: apps/extension/dist/build-meta.json missing (run build.mjs)');
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const bundledInputs = Object.keys(meta.inputs || {});
  if (bundledInputs.length === 0) {
    throw new Error('Phase D violation: dist/build-meta.json contains zero bundled inputs');
  }
  for (const inputPath of bundledInputs) {
    const normalized = inputPath.replace(/\\/g, '/');
    if (normalized.includes('apps/desktop')) {
      throw new Error(`Phase D violation: bundled module references apps/desktop: ${inputPath}`);
    }
    for (const forbidden of FORBIDDEN_DESKTOP_PACKAGES) {
      if (normalized.includes(`/node_modules/${forbidden}/`)) {
        throw new Error(`Phase D violation: bundled module references forbidden package "${forbidden}": ${inputPath}`);
      }
    }
  }

  // 4. Packaged extension ZIP verification
  const resolvedZip =
    zipPath ||
    path.join(extDir, 'release', `flowtrace-recorder-extension-${extPkg.version || '1.0.0'}.zip`);
  if (fs.existsSync(resolvedZip)) {
    const entries = listZipEntries(fs.readFileSync(resolvedZip));
    for (const required of ['manifest.json', 'content.js', 'background.js', 'popup.js', 'selector-engine.js']) {
      if (!entries.includes(required)) {
        throw new Error(`Phase D violation: extension ZIP missing required entry "${required}"`);
      }
    }
    for (const entry of entries) {
      const normalized = entry.replace(/\\/g, '/');
      if (normalized.includes('apps/desktop') || normalized.endsWith('.jade')) {
        throw new Error(`Phase D violation: extension ZIP contains desktop artifact "${entry}"`);
      }
      for (const forbidden of FORBIDDEN_DESKTOP_PACKAGES) {
        if (normalized.includes(`node_modules/${forbidden}/`)) {
          throw new Error(`Phase D violation: extension ZIP contains forbidden package "${entry}"`);
        }
      }
    }
  } else if (requireZip) {
    throw new Error(`Phase D violation: required extension ZIP missing at ${resolvedZip}`);
  }

  return {
    traversedPackages,
    bundledInputs: bundledInputs.length,
    manifestVersion: manifest.manifest_version,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const requireZip = process.argv.includes('--require-zip');
  const result = verifyIsolation({ requireZip });
  console.log(
    `✓ Phase D fail-closed isolation verified (${result.traversedPackages} transitive runtime packages, ${result.bundledInputs} bundled inputs, MV${result.manifestVersion}).`,
  );
}
