'use strict';

// Build and test a separate archive. Never edit the public npm manifest.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { verifyBinary } = require('./bbr.cjs');
const base = require('../package.json');

const root = join(__dirname, '..');
const name = '@perfee123/blackboxrecorder-cli';
const registry = 'https://npm.pkg.github.com';
const manifest = {
  ...base,
  name,
  repository: { type: 'git', url: 'https://github.com/Perfee123/BlackBoxRecorder.git' },
  scripts: { prepack: base.scripts.prepack },
  publishConfig: { registry, tag: 'beta' },
};
assert.equal(manifest.version, '0.1.0-beta');
verifyBinary();

const work = fs.mkdtempSync(join(tmpdir(), 'bbr github '));
const source = join(work, 'source');
const archive = `perfee123-blackboxrecorder-cli-${manifest.version}.tgz`;
const output = join(root, 'target', archive);

function check(cwd, command, expected = 0, pattern) {
  const result = spawnSync('cmd.exe', ['/d', '/c', command], {
    cwd, encoding: 'utf8',
    env: { ...process.env, BLACKBOX_DATA_DIR: join(work, 'data') },
  });
  if (result.error) throw result.error;
  const log = result.stdout + result.stderr;
  assert.equal(result.status, expected, log);
  if (pattern) assert.match(log, pattern);
  console.log(`Passed: ${command}`);
  return result.stdout;
}

try {
  const files = [...base.files, 'README.md', 'LICENSE'];
  for (const file of files) {
    fs.cpSync(join(root, file), join(source, file));
  }
  fs.writeFileSync(join(source, 'package.json'), JSON.stringify(manifest, null, 2));
  const report = check(source, 'npm.cmd pack --json --offline --pack-destination ..');
  const [packed] = JSON.parse(report);
  assert.equal(packed.filename, archive);
  assert.deepEqual(packed.files.map(file => file.path).sort(), [...files, 'package.json'].sort());

  const flags = '--global --offline --no-audit --prefix .';
  check(work, `npm.cmd install ${flags} .\\${archive}`);
  const installed = join(work, 'node_modules', name);
  const metadata = require(join(installed, 'package.json'));
  for (const key of ['name', 'version', 'repository', 'publishConfig', 'bin', 'os', 'cpu']) {
    assert.deepEqual(metadata[key], manifest[key]);
  }
  check(work, '.\\bbr.cmd --help', 0, /Usage: bbr/);
  check(work, '.\\bbr.cmd --version', 0, /BlackBox Recorder 0\.1\.0/);
  check(work, '.\\bbr.cmd init');
  check(work, '.\\bbr.cmd doctor');
  fs.appendFileSync(join(installed, 'target/release/bbr.exe'), 'modified');
  check(work, '.\\bbr.cmd --help', 1, /SHA-256 mismatch/);
  check(work, `npm.cmd uninstall ${flags} ${name}`);
  for (const path of [installed, 'bbr', 'bbr.cmd', 'bbr.ps1']) {
    assert.ok(!fs.existsSync(resolve(work, path)), path);
  }
  fs.copyFileSync(join(work, archive), output);
  console.log(output, packed.integrity);
} finally {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
