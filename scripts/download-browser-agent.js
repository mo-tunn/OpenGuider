#!/usr/bin/env node
/**
 * download-browser-agent.js
 * Post-install script that downloads and sets up the Python runtime
 * for the browser agent into the app's userData directory.
 *
 * This runs on demand (from Settings UI) — NOT bundled into the installer.
 * Usage: node scripts/download-browser-agent.js [--target <dir>]
 *
 * On completion emits JSON progress events on stdout for the Electron IPC bridge:
 *   { event: 'progress', step: string, percent: number }
 *   { event: 'done', path: string }
 *   { event: 'error', message: string }
 */

'use strict';

const https     = require('https');
const crypto    = require('crypto');
const fs        = require('fs');
const path      = require('path');
const os        = require('os');
const { execFileSync, spawn } = require('child_process');

// ── Config ────────────────────────────────────────────────────────────────────
const PYTHON_VERSION = '3.11.9';
const PYTHON_STANDALONE_BASE =
  'https://github.com/indygreg/python-build-standalone/releases/download/20240415';

const PLATFORM_DOWNLOADS = {
  win32: {
    url: `${PYTHON_STANDALONE_BASE}/cpython-${PYTHON_VERSION}+20240415-x86_64-pc-windows-msvc-install_only.tar.gz`,
    pythonExe: path.join('python', 'python.exe'),
    sha256: '368474c69f476e7de4adaf50b61d9fcf6ec8b4db88cc43c5f71c860b3cd29c69',
  },
  darwin: {
    url: `${PYTHON_STANDALONE_BASE}/cpython-${PYTHON_VERSION}+20240415-aarch64-apple-darwin-install_only.tar.gz`,
    pythonExe: path.join('python', 'bin', 'python3'),
    sha256: '7af7058f7c268b4d87ed7e08c2c7844ef8460863b3e679db3afdce8bb1eedfae',
    // Also try x86_64 as fallback for Intel Macs
    urlFallback: `${PYTHON_STANDALONE_BASE}/cpython-${PYTHON_VERSION}+20240415-x86_64-apple-darwin-install_only.tar.gz`,
    urlFallbackSha256: '9afd734f63a23783cf0257bef25c9231ffc80e7747486dc54cf72f325213fd15',
  },
  linux: {
    url: `${PYTHON_STANDALONE_BASE}/cpython-${PYTHON_VERSION}+20240415-x86_64-unknown-linux-gnu-install_only.tar.gz`,
    pythonExe: path.join('python', 'bin', 'python3'),
    sha256: '78b1c16a9fd032997ba92a60f46a64f795cd18ff335659dfdf6096df277b24d5',
  },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function emit(event, data) {
  process.stdout.write(JSON.stringify({ event, ...data }) + '\n');
}

function progress(step, percent) {
  emit('progress', { step, percent });
}

const ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com', // GitHub's current release-asset redirect host
]);
const MAX_REDIRECTS = 5;

function assertTrustedUrl(u) {
  let parsed;
  try { parsed = new URL(u); } catch (_) { throw new Error(`Invalid download URL: ${u}`); }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS download URL: ${u}`);
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing download from untrusted host: ${parsed.hostname}`);
  }
  return parsed.toString();
}

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    const fail = (err) => { file.destroy(); reject(err); };
    const get = (u, depth = 0) => {
      let safeUrl;
      try {
        if (depth > MAX_REDIRECTS) throw new Error('Too many redirects');
        safeUrl = assertTrustedUrl(u);
      } catch (err) { fail(err); return; }
      https.get(safeUrl, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          // Resolve relative redirects, then re-validate protocol and host.
          get(new URL(res.headers.location, safeUrl).toString(), depth + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          fail(new Error(`Download failed: HTTP ${res.statusCode} for ${safeUrl}`));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let   recv  = 0;
        res.on('data', (chunk) => {
          recv += chunk.length;
          if (total > 0) {
            const pct = Math.round((recv / total) * 40); // 0-40%
            progress('Downloading Python runtime…', pct);
          }
        });
        res.pipe(file);
        // Resolve only after the file is fully flushed to disk (needed for hashing).
        file.on('close', resolve);
        res.on('error', fail);
      }).on('error', fail);
    };
    get(url);
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (c) => hash.update(c))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

// Downloads `url` and verifies it against `expectedSha256`. On mismatch the file
// is deleted and an error is thrown, so nothing unverified is ever extracted.
async function downloadVerified(url, destPath, expectedSha256) {
  await downloadFile(url, destPath);
  const actual = await sha256File(destPath);
  if (actual.toLowerCase() !== String(expectedSha256).toLowerCase()) {
    try { fs.unlinkSync(destPath); } catch (_) {}
    throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
  }
}

function runCmd(cmd, args, cwd, logLabel) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => process.stderr.write(`[${logLabel}] ${d}`));
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      process.stderr.write(`[${logLabel}:stderr] ${d}`);
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with code ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
    });
    child.on('error', reject);
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const platform = process.platform;
  const config   = PLATFORM_DOWNLOADS[platform];
  if (!config) {
    throw new Error(`Unsupported platform: ${platform}`);
  }

  // Resolve target directory
  const args       = process.argv.slice(2);
  const targetIdx  = args.indexOf('--target');
  const targetDir  = targetIdx >= 0 ? args[targetIdx + 1] : path.join(os.homedir(), '.openguider', 'python-runtime');

  fs.mkdirSync(targetDir, { recursive: true });

  // ── 1. Download Python ──────────────────────────────────────────────────
  progress('Downloading Python runtime…', 0);
  const archivePath = path.join(targetDir, 'python.tar.gz');
  try {
    await downloadVerified(config.url, archivePath, config.sha256);
  } catch (err) {
    // A hash mismatch is a hard stop; only network-level failures fall back.
    if (config.urlFallback && !/SHA-256 mismatch/.test(err.message)) {
      progress('Trying fallback runtime URL…', 5);
      await downloadVerified(config.urlFallback, archivePath, config.urlFallbackSha256);
    } else {
      throw err;
    }
  }
  progress('Python runtime downloaded and verified', 40);

  // ── 2. Extract ──────────────────────────────────────────────────────────
  progress('Extracting Python runtime…', 42);
  // Argument array, no shell: paths are never interpreted by a shell.
  // tar is available in modern Windows 10+.
  execFileSync('tar', ['-xzf', archivePath, '-C', targetDir], { stdio: 'ignore' });
  fs.unlinkSync(archivePath);
  progress('Python runtime extracted', 55);

  // ── 3. Resolve python binary ─────────────────────────────────────────────
  const pythonBin = path.join(targetDir, config.pythonExe);

  if (!fs.existsSync(pythonBin)) {
    throw new Error(`Python binary not found at expected path: ${pythonBin}`);
  }

  if (platform !== 'win32') {
    fs.chmodSync(pythonBin, 0o755);
  }

  // ── 4. Install pip dependencies ──────────────────────────────────────────
  progress('Installing browser-use and dependencies…', 58);
  const requirementsPath = path.join(__dirname, '..', 'src', 'plugins', 'browser', 'python', 'requirements.txt');
  await runCmd(pythonBin, ['-m', 'ensurepip', '--upgrade'], targetDir, 'ensurepip');
  await runCmd(pythonBin, ['-m', 'pip', 'install', '--upgrade', 'pip'], targetDir, 'pip-upgrade');
  await runCmd(
    pythonBin,
    ['-m', 'pip', 'install', '-r', requirementsPath, '--quiet'],
    targetDir,
    'pip-install'
  );
  progress('Dependencies installed', 80);

  // ── 5. Install Playwright Chromium ───────────────────────────────────────
  progress('Installing Chromium browser…', 82);
  const playwrightBrowsersPath = path.join(targetDir, 'playwright-browsers');
  fs.mkdirSync(playwrightBrowsersPath, { recursive: true });

  await runCmd(
    pythonBin,
    ['-m', 'playwright', 'install', 'chromium'],
    targetDir,
    'playwright-install',
  );
  // Note: PLAYWRIGHT_BROWSERS_PATH must be set when running the sidecar so it
  // finds the installed Chromium. sidecar.js injects this env var automatically.
  progress('Chromium installed', 98);

  // ── 6. Write a manifest file ─────────────────────────────────────────────
  const manifest = {
    version:    PYTHON_VERSION,
    platform,
    targetDir,
    pythonBin,
    playwrightBrowsersPath,
    installedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  progress('Done', 100);
  emit('done', { path: targetDir, pythonBin });
}

main().catch((err) => {
  emit('error', { message: err.message });
  process.exit(1);
});
