'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { appendFileSync, existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { run } = require('./bbr.cjs');
const { name, version } = require('../package.json');

assert.throws(() => run('linux', 'x64'), /Requires Windows x64/);
assert.throws(() => run('win32', 'arm64'), /Requires Windows x64/);

const prefix = mkdtempSync(join(tmpdir(), 'bbr npm '));
const installed = join(prefix, 'node_modules', name);
const archive = join(prefix, `${name}-${version}.tgz`);

function npm(...args) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    stdio: 'inherit',
  });
  assert.equal(result.status, 0, `npm ${args[0]} failed`);
}

function bbr(arg, status, pattern) {
  const result = spawnSync('cmd.exe', ['/d', '/c', 'bbr', arg], {
    cwd: prefix,
    encoding: 'utf8',
    env: { ...process.env, BLACKBOX_DATA_DIR: join(prefix, 'data') },
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, status, output);
  assert.match(output, pattern);
  console.log(`bbr ${arg} returned expected exit code ${status}`);
}

try {
  npm('pack', '--pack-destination', prefix);
  npm('install', '--global', '--prefix', prefix, '--offline', '--no-audit', archive);
  assert.equal(require(join(installed, 'package.json')).version, version);
  assert.ok(existsSync(join(prefix, 'bbr.cmd')));
  bbr('--version', 0, /BlackBox Recorder 0\.1\.0/);
  bbr('--help', 0, /Usage: bbr/);
  bbr('--invalid-option', 2, /invalid-option/);

  // Modify only the temporary installation.
  appendFileSync(join(installed, 'target', 'release', 'bbr.exe'), 'tampered');
  bbr('--version', 1, /SHA-256 mismatch/);

  npm('uninstall', '--global', '--prefix', prefix, '--offline', '--no-audit', name);
  for (const path of [installed, ...['bbr', 'bbr.cmd', 'bbr.ps1'].map(file => join(prefix, file))]) {
    assert.ok(!existsSync(path), `Uninstall left behind ${path}`);
  }
  console.log('Global uninstall removed the package and command shims.');
} finally {
  rmSync(prefix, { recursive: true, force: true, maxRetries: 3 });
}
