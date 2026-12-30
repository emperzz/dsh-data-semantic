// Preloaded only by the copied evaluation launcher. Stall real synchronous
// filesystem calls in whichever thread owns the batch, never the test runner.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';

const root = process.cwd();
const seen = new Set();
function stall(phase) {
  if (seen.has(phase)) return;
  seen.add(phase);
  if (fs.existsSync(join(root, phase + '.release'))) return;
  fs.writeFileSync(join(root, phase), String(Date.now()));
  const clock = new Int32Array(new SharedArrayBuffer(4));
  const start = Date.now();
  while (Date.now() - start < 20000 &&
      (Date.now() - start < 3200 || !fs.existsSync(join(root, phase + '.release')))) {
    Atomics.wait(clock, 0, 0, 25);
  }
}

const { linkSync, rmdirSync, readdirSync } = fs;
fs.linkSync = function (file, target) {
  const directory = basename(dirname(target));
  if (directory === '.proposal-batches') stall('accepting');
  const result = linkSync(file, target);
  if (directory === 'changes') stall('reviewing');
  return result;
};
let verifying = false;
fs.rmdirSync = function (path, ...args) {
  const result = rmdirSync(path, ...args);
  if (seen.has('reviewing') && basename(path) === '.write-lock') verifying = true;
  return result;
};
fs.readdirSync = function (path, ...args) {
  if (verifying) stall('verifying');
  return readdirSync(path, ...args);
};
syncBuiltinESMExports();
