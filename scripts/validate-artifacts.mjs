#!/usr/bin/env node
// Artifact integrity + build metadata for the CD pipeline.
//
//   node scripts/validate-artifacts.mjs write          (in the package job)
//     → validates server/dist + client/dist structure, computes a sha256 for
//       every file, and writes deploy/metadata.json.
//
//   node scripts/validate-artifacts.mjs check <root>   (in the readiness job)
//     → re-validates structure and re-computes every checksum against the
//       metadata.json INSIDE the downloaded artifact; any drift fails the job.
//
// Dependency-free: node built-ins only.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');

const REQUIRED = [
  // server production build (index.js boots the app; generated prisma clients ship with it)
  { file: 'server/dist/index.js', minBytes: 1000, probe: 'listen' },
  { file: 'server/dist/app.js', minBytes: 1000, probe: null },
  { file: 'server/dist/generated/client/index.js', minBytes: 100 },
  { file: 'server/dist/generated/client-test/index.js', minBytes: 100 },
  // client production build (SPA entry + hashed assets referenced by it;
  // the favicon is an inline data-URI, so no separate favicon file exists)
  { file: 'client/dist/index.html', minBytes: 200, probe: 'assets' },
];

function fail(msg) {
  console.error(`ARTIFACT VALIDATION FAILED: ${msg}`);
  process.exit(1);
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

function countDeps(lockfile) {
  try {
    const lock = JSON.parse(readFileSync(lockfile, 'utf8'));
    return Object.keys(lock.packages ?? {}).filter((k) => k !== '').length;
  } catch {
    return null;
  }
}

function validateStructure(root) {
  for (const req of REQUIRED) {
    const p = join(root, req.file);
    if (!existsSync(p)) fail(`missing ${req.file}`);
    const size = statSync(p).size;
    if (size < req.minBytes) fail(`${req.file} is only ${size} bytes (expected >= ${req.minBytes})`);
    if (req.probe && !readFileSync(p, 'utf8').includes(req.probe)) {
      fail(`${req.file} does not look like a real build (probe "${req.probe}" not found)`);
    }
  }
  const assets = join(root, 'client/dist/assets');
  if (!existsSync(assets)) fail('client/dist/assets missing');
  const assetFiles = walk(assets);
  if (assetFiles.length === 0) fail('client/dist/assets is empty');
  const html = readFileSync(join(root, 'client/dist/index.html'), 'utf8');
  const htmlAssets = [...html.matchAll(/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)].map((m) => m[0]);
  if (htmlAssets.length === 0) fail('index.html references no hashed assets');
  for (const rel of htmlAssets) {
    if (!existsSync(join(root, 'client/dist', rel))) fail(`index.html references missing asset ${rel}`);
  }
  return { assetCount: assetFiles.length };
}

function checksumTree(root, dirs) {
  const map = {};
  for (const dir of dirs) {
    const abs = join(root, dir);
    if (!existsSync(abs)) fail(`expected directory ${dir} is missing`);
    for (const file of walk(abs)) {
      map[relative(root, file)] = sha256(file);
    }
  }
  return map;
}

const [, , mode, arg] = process.argv;

if (mode === 'write') {
  const root = REPO;
  const { assetCount } = validateStructure(root);
  const checksums = checksumTree(root, ['server/dist', 'client/dist']);
  const serverLock = countDeps(join(root, 'server/package-lock.json'));
  const clientLock = countDeps(join(root, 'client/package-lock.json'));
  const metadata = {
    name: 'sdc-workspace-dist',
    git: { sha: process.env.GITHUB_SHA ?? execCommand('git rev-parse HEAD'), ref: process.env.GITHUB_REF ?? null },
    builtAt: new Date().toISOString(),
    toolchain: { node: process.version, npm: execCommand('npm -v') },
    dependencyCount: { server: serverLock, client: clientLock },
    build: { files: Object.keys(checksums).length, totalBytes: null, clientAssets: assetCount },
    checksums: Object.fromEntries(
      Object.entries(checksums).map(([k, v]) => [k, { sha256: v, bytes: statSync(join(root, k)).size }]),
    ),
  };
  metadata.build.totalBytes = Object.values(metadata.checksums).reduce((a, c) => a + c.bytes, 0);

  const deployDir = join(root, 'deploy');
  mkdirSync(deployDir, { recursive: true });
  const metaPath = join(deployDir, 'metadata.json');
  writeFileSync(metaPath, `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`Artifact metadata written: ${metaPath}`);
  console.log(`  files checksummed: ${metadata.build.files} (${(metadata.build.totalBytes / 1048576).toFixed(2)} MB)`);
  console.log(`  node ${metadata.toolchain.node}, npm ${metadata.toolchain.npm}, deps server=${serverLock} client=${clientLock}`);
  process.exit(0);
}

if (mode === 'check') {
  const root = resolve(arg ?? '.');
  const metaPath = join(root, 'deploy/metadata.json');
  if (!existsSync(metaPath)) fail('deploy/metadata.json is missing from the artifact');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const { assetCount } = validateStructure(root);
  const actual = checksumTree(root, ['server/dist', 'client/dist']);
  const expected = Object.keys(meta.checksums);
  const missing = expected.filter((f) => !actual[f]);
  const added = Object.keys(actual).filter((f) => !meta.checksums[f]);
  const drifted = expected.filter((f) => actual[f] && actual[f] !== meta.checksums[f].sha256);
  if (missing.length || added.length || drifted.length) {
    fail(`checksum mismatch — missing: ${missing.length}, unexpected: ${added.length}, drifted: ${drifted.length}`);
  }
  console.log('Artifact validation PASSED');
  console.log(`  ${expected.length} files verified against metadata.json (sha256, byte-for-byte)`);
  console.log(`  built ${meta.builtAt} from ${String(meta.git.sha).slice(0, 12)} with node ${meta.toolchain.node}`);
  console.log(`  client assets: ${assetCount}; dependency counts (server/client): ${meta.dependencyCount.server}/${meta.dependencyCount.client}`);
  process.exit(0);
}

console.error('usage: node scripts/validate-artifacts.mjs write | check <artifact-root>');
process.exit(2);

function execCommand(cmd) {
  try {
    return execFileSync('sh', ['-c', cmd], { cwd: REPO, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}
