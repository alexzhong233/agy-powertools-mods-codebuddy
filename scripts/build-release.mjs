import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { atomicWriteFile } from '../lib/atomic-fs.mjs';
import { PLUGIN_ID } from '../lib/lifecycle.mjs';

const ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));
const DIST = join(ROOT, 'dist');
const EXCLUDED_DIRS = new Set(['.git', 'dist', 'node_modules', 'tests']);
const REQUIRED_FILES = [
  'package.json',
  'plugin.json',
  'mcp_config.json',
  'LICENSE',
  'assets/logo.svg',
  'lib/atomic-fs.mjs',
  'lib/lifecycle.mjs',
  'lib/settings.mjs',
  'lib/session-store.mjs',
  'lib/codebuddy-bridge.mjs',
  'lib/codebuddy-service.mjs',
  'lib/sidecar-ui.mjs',
  'lib/worker-process.mjs',
  'sidecars/codebuddy/sidecar.json',
  'sidecars/codebuddy/main.mjs',
  'scripts/codebuddy-mcp.mjs',
  'scripts/install.mjs',
  'scripts/uninstall.mjs',
  'scripts/build-release.mjs',
  'install.ps1',
  'uninstall.ps1',
  'install.sh',
  'uninstall.sh',
  'skills/codebuddy-subagent/SKILL.md',
  'README.md',
  'README_EN.md'
];

function octal(value, width) {
  const num = Math.max(0, Math.floor(Number(value) || 0));
  return num.toString(8).padStart(width, '0');
}

function writeField(buf, value, offset, length) {
  const bytes = Buffer.from(String(value ?? ''), 'utf8');
  buf.fill(0, offset, offset + length);
  bytes.copy(buf, offset, 0, Math.min(bytes.length, length));
}

function tarHeader(relName, size, mode, mtimeMs) {
  const header = Buffer.alloc(512);
  writeField(header, relName, 0, 100);
  writeField(header, `${octal(mode & 0o7777, 7)}\0`, 100, 8);
  writeField(header, `${octal(0, 7)}\0`, 108, 8);
  writeField(header, `${octal(0, 7)}\0`, 116, 8);
  writeField(header, `${octal(size, 11)}\0`, 124, 12);
  writeField(header, `${octal(Math.floor(mtimeMs / 1000), 11)}\0`, 136, 12);
  writeField(header, '        ', 148, 8);
  header[156] = 0x30;
  writeField(header, 'ustar\0', 257, 6);
  writeField(header, '00', 263, 2);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeField(header, `${octal(checksum, 6)}\0 `, 148, 8);
  return header;
}

function collectFiles(root) {
  const files = [];
  const stack = [{ dir: root, prefix: '' }];
  while (stack.length > 0) {
    const { dir, prefix } = stack.pop();
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const abs = join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) throw new Error(`Symlink is not allowed in a release: ${rel}`);
      if (st.isDirectory()) {
        stack.push({ dir: abs, prefix: rel });
      } else if (st.isFile()) {
        files.push({ abs, rel, mode: st.mode, mtimeMs: st.mtimeMs });
      }
    }
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function buildTarGz(files) {
  const chunks = [];
  for (const file of files) {
    if (Buffer.byteLength(file.rel, 'utf8') > 100) {
      throw new Error(`Archive name is too long for the tar header: ${file.rel}`);
    }
    const data = readFileSync(file.abs);
    chunks.push(tarHeader(file.rel, data.length, file.mode, file.mtimeMs));
    chunks.push(data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding > 0) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks), { level: 9, mtime: 0 });
}

function findCommand(candidates) {
  for (const cmd of candidates) {
    try {
      const result = spawnSync(cmd, ['--version'], { stdio: 'ignore' });
      if (!result.error && result.status === 0) return cmd;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function psQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function createZip(files, zipPath) {
  const stage = join(DIST, `.stage-${process.pid}`);
  rmSync(stage, { recursive: true, force: true });
  try {
    for (const file of files) {
      const dest = join(stage, file.rel);
      mkdirSync(dirname(dest), { recursive: true });
      atomicWriteFile(dest, readFileSync(file.abs));
    }
    const candidates = process.platform === 'win32'
      ? ['powershell.exe', 'pwsh.exe', 'zip']
      : ['zip', 'powershell.exe', 'pwsh.exe'];
    const tool = findCommand(candidates);
    if (!tool) return { created: false, reason: 'no zip tool available' };
    let result;
    if (/^(powershell|pwsh)/i.test(basename(tool))) {
      const command = `Compress-Archive -Path (Join-Path -Path ${psQuote(stage)} -ChildPath '*') -DestinationPath ${psQuote(zipPath)} -Force`;
      result = spawnSync(tool, ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore' });
    } else {
      result = spawnSync(tool, ['-q', '-r', zipPath, '.'], { cwd: stage, stdio: 'ignore' });
    }
    if (result.error || result.status !== 0) {
      return { created: false, reason: result.error?.message || `exit code ${result.status}` };
    }
    return { created: true, tool: basename(tool) };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function main() {
  const missing = REQUIRED_FILES.filter(rel => {
    try {
      return !lstatSync(join(ROOT, rel)).isFile();
    } catch {
      return true;
    }
  });
  if (missing.length > 0) throw new Error(`Missing required files: ${missing.join(', ')}`);

  const files = collectFiles(ROOT);
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  if (typeof version !== 'string' || !version) throw new Error('package.json must contain a version');

  mkdirSync(DIST, { recursive: true });
  const baseName = `${PLUGIN_ID}-v${version}`;
  const bundleName = `${baseName}.bundle.gz`;
  const checksumName = `${bundleName}.sha256`;
  const bundlePath = join(DIST, bundleName);
  const checksumPath = join(DIST, checksumName);

  const bundle = buildTarGz(files);
  const digest = createHash('sha256').update(bundle).digest('hex');
  atomicWriteFile(bundlePath, bundle);
  atomicWriteFile(checksumPath, `${digest}  ${bundleName}\n`);

  const zip = createZip(files, join(DIST, `${baseName}.zip`));

  process.stdout.write(`${JSON.stringify({
    ok: true,
    pluginId: PLUGIN_ID,
    version,
    distDir: DIST,
    archive: { file: bundleName, bytes: bundle.length, sha256: digest, fileCount: files.length },
    checksum: { file: checksumName },
    zip: { file: zip.created ? `${baseName}.zip` : null, ...zip }
  })}\n`);
}

try {
  main();
} catch (err) {
  process.stderr.write(`${JSON.stringify({ ok: false, error: err?.message || String(err) })}\n`);
  process.exitCode = 1;
}
