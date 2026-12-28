/**
 * Dynamic, deterministic, cross-platform test runner for DISTROVA (`REM-04` Option A).
 *
 * - Discovers every `tests/*.test.ts` file dynamically so newly added tests are never
 *   silently omitted.
 * - Sorts deterministically by ASCII/UTF-16 code unit order (no locale dependence).
 * - Invokes the local `tsx` CLI directly via `process.execPath` (no shell wrapper).
 * - Automatically chunks invocations if total argument length would risk OS command-line limits.
 * - Fails closed (non-zero exit) if `tests/`, `tsx`, or any test file is missing/fails.
 * - Preserves `package.json` `scripts.test` untouched so `OBS-P3713-02` remains honestly OPEN.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_CHUNK_CHARS = 16_000;

function compareCodeUnit(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildChunks(files) {
  const chunks = [];
  let current = [];
  let currentLen = 0;

  for (const file of files) {
    const added = file.length + 1;
    if (current.length > 0 && currentLen + added > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(file);
    currentLen += added;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function main() {
  const rootDir = process.cwd();
  const testsDir = path.resolve(rootDir, 'tests');
  const tsxCli = path.resolve(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');

  if (!fs.existsSync(testsDir) || !fs.statSync(testsDir).isDirectory()) {
    console.error(`[test:all] Missing tests directory: ${testsDir}`);
    process.exit(1);
  }
  if (!fs.existsSync(tsxCli)) {
    console.error(`[test:all] Missing local tsx CLI: ${tsxCli}`);
    process.exit(1);
  }

  const discovered = fs
    .readdirSync(testsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map((entry) => path.join('tests', entry.name))
    .sort(compareCodeUnit);

  if (discovered.length === 0) {
    console.error('[test:all] Discovered 0 test files in tests/*.test.ts.');
    process.exit(1);
  }

  const serverBundle = path.resolve(rootDir, 'dist', 'server.js');
  const indexHtml = path.resolve(rootDir, 'dist', 'index.html');
  const hasStartupTest = discovered.some((f) => path.basename(f) === 'startup.test.ts');
  if (hasStartupTest && (!fs.existsSync(serverBundle) || !fs.existsSync(indexHtml))) {
    console.error(
      '[test:all] Missing dist/server.js or dist/index.html required by tests/startup.test.ts. Run "npm run build" first.',
    );
    process.exit(1);
  }

  const chunks = buildChunks(discovered);
  let executedFiles = 0;
  let failedBatches = 0;
  let firstExitCode = 0;

  console.log(`[test:all] Discovered ${discovered.length} test files across ${chunks.length} batch(es).`);

  for (let i = 0; i < chunks.length; i += 1) {
    const batch = chunks[i];
    if (chunks.length > 1) {
      console.log(`[test:all] Running batch ${i + 1}/${chunks.length} (${batch.length} files)...`);
    }
    const result = spawnSync(process.execPath, [tsxCli, '--test', ...batch], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    executedFiles += batch.length;
    if (result.error) {
      console.error(`[test:all] Failed to launch tsx test runner: ${result.error.message}`);
      failedBatches += 1;
      if (firstExitCode === 0) firstExitCode = 1;
    } else if (result.status !== 0) {
      failedBatches += 1;
      if (firstExitCode === 0) firstExitCode = result.status ?? 1;
    }
  }

  console.log(
    `[test:all] Reconciliation: discovered=${discovered.length} executed=${executedFiles} failedBatches=${failedBatches}`,
  );

  if (executedFiles !== discovered.length) {
    console.error('[test:all] Reconciliation mismatch: executed file count does not equal discovered count.');
    process.exit(1);
  }
  if (failedBatches > 0) {
    process.exit(firstExitCode || 1);
  }
}

main();
