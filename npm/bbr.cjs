#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const executable = join(__dirname, '..', 'target', 'release', 'bbr.exe');
const expected = 'e3c949ecd03c3619ab073280c87e8b90ca29a2fe6ee4d5f3f75121493a741418';

function verifyBinary() {
  const actual = createHash('sha256').update(readFileSync(executable)).digest('hex');
  if (actual !== expected) {
    throw new Error('SHA-256 mismatch for bbr.exe. Refusing to run or package it.');
  }
}

function run(platform, arch) {
  if (platform !== 'win32' || arch !== 'x64') {
    throw new Error(`Requires Windows x64 with x64 Node.js. Detected ${platform}/${arch}.`);
  }
  verifyBinary();
  const result = spawnSync(executable, process.argv.slice(2), { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

module.exports = { verifyBinary, run };

if (require.main === module) {
  try {
    process.exitCode = run(process.platform, process.arch);
  } catch (error) {
    console.error(`bbr: ${error.message}`);
    process.exitCode = 1;
  }
}
