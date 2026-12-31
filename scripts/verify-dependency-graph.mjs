/**
 * DISTROVA F2.04 — Zero-Dependency Runtime Dependency Graph Validator.
 *
 * Cascades F2.03 validateDi (which cascades F2.02 validateBootstrap and F2.01
 * validateRuntimeArchitecture) and verifies:
 *   - server/runtime/dependencyGraph.ts exists and stays clean/pure/under 1000 lines.
 *   - bootstrap.ts delegates graph ordering directly to buildRuntimeDependencyGraph()
 *     (no duplicate Kahn topological sort inside bootstrap.ts).
 *   - compositionRoot.ts exposes buildProcessDependencyGraph() cross-checking
 *     ComponentRegistry and DiContainer summaries (no extra Composition Root/container).
 *   - Zero global mutable registries, zero import-time side effects, zero Math.random(),
 *     zero any / as any / as unknown as, zero console.* calls in dependencyGraph.ts.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-dependency-graph.mjs
 *   node scripts/verify-dependency-graph.mjs --json
 *   node scripts/verify-dependency-graph.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDi } from './verify-di.mjs';

const REQUIRED_FILES = [
  'server/runtime/dependencyGraph.ts',
  'server/runtime/bootstrap.ts',
  'server/runtime/compositionRoot.ts',
  'server/runtime/types.ts',
  'server/runtime/index.ts',
];

/**
 * Validates F2.04 dependency graph implementation and predecessor runtime baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateDependencyGraph({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.03 -> F2.02 -> F2.01
  const diResult = validateDi({ root });
  if (!diResult.ok) {
    for (const e of diResult.errors) {
      errors.push(`F2.03: ${e}`);
    }
  }

  // 2. Verify required files exist and stay clean/pure
  let filesChecked = 0;
  for (const rel of REQUIRED_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required F2.04 runtime file: ${rel}`);
      continue;
    }
    filesChecked += 1;
    const src = fs.readFileSync(full, 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`${rel} exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(src)) {
      errors.push(`${rel} introduces forbidden global mutable state.`);
    }
    if (/\bMath\.random\s*\(/.test(src)) {
      errors.push(`${rel} uses non-deterministic Math.random().`);
    }
    if (/\bas\s+any\b|:\s*any\b/.test(src)) {
      errors.push(`${rel} uses forbidden TypeScript "any".`);
    }
    if (/\bas\s+unknown\s+as\b/.test(src)) {
      errors.push(`${rel} introduces forbidden double assertion "as unknown as".`);
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(src)) {
      errors.push(`${rel} uses direct console.* call (preserves F1.28 console baseline).`);
    }
  }

  // 3. Verify dependencyGraph.ts has zero top-level execution side effects
  const graphPath = path.join(root, 'server/runtime/dependencyGraph.ts');
  let graphExportsVerified = false;
  if (fs.existsSync(graphPath)) {
    const graphSrc = fs.readFileSync(graphPath, 'utf8');
    if (/^(?:void\s+)?buildRuntimeDependencyGraph\s*\(/m.test(graphSrc)) {
      errors.push('server/runtime/dependencyGraph.ts contains top-level execution side effect.');
    }
    graphExportsVerified =
      /export\s+function\s+buildRuntimeDependencyGraph\b/.test(graphSrc) &&
      /export\s+function\s+getTransitiveDependents\b/.test(graphSrc) &&
      /export\s+function\s+getDependencyPath\b/.test(graphSrc) &&
      /export\s+function\s+areComponentsIndependent\b/.test(graphSrc);
    if (!graphExportsVerified) {
      errors.push('server/runtime/dependencyGraph.ts missing required canonical exports.');
    }
  }

  // 4. Verify bootstrap.ts delegates to buildRuntimeDependencyGraph (single graph builder)
  const bootPath = path.join(root, 'server/runtime/bootstrap.ts');
  let bootstrapDelegated = false;
  if (fs.existsSync(bootPath)) {
    const bootSrc = fs.readFileSync(bootPath, 'utf8');
    bootstrapDelegated =
      /\bbuildRuntimeDependencyGraph\s*\(/.test(bootSrc) &&
      /\bbuildGraphForRole\s*\(/.test(bootSrc) &&
      !/\bconst\s+inDegree\s*=\s*new\s+Map\b/.test(bootSrc);
    if (!bootstrapDelegated) {
      errors.push(
        'server/runtime/bootstrap.ts must delegate graph sorting to buildRuntimeDependencyGraph() without duplicate inDegree sort.',
      );
    }
  }

  // 5. Verify compositionRoot.ts exposes buildProcessDependencyGraph cross-checking DI + registry
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootGraphWired = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootGraphWired =
      /export\s+function\s+buildProcessDependencyGraph\b/.test(compSrc) &&
      /\bdiSummaries:\s*container\.list\(\)/.test(compSrc);
    if (!compRootGraphWired) {
      errors.push(
        'server/runtime/compositionRoot.ts must expose buildProcessDependencyGraph() cross-checking container.list() summaries.',
      );
    }
  }

  // 6. Verify RT-EX-01 remains preserved
  const eventBusPath = path.join(root, 'server/events/eventBus.ts');
  let rtEx01Preserved = false;
  if (fs.existsSync(eventBusPath)) {
    rtEx01Preserved = /export\s+const\s+domainEventBus\b/.test(fs.readFileSync(eventBusPath, 'utf8'));
    if (!rtEx01Preserved) {
      errors.push('RT-EX-01 violation: expected domainEventBus in server/events/eventBus.ts.');
    }
  } else {
    errors.push('RT-EX-01 violation: server/events/eventBus.ts not found.');
  }

  return {
    ok: errors.length === 0,
    root,
    stats: {
      filesChecked,
      graphExportsVerified,
      bootstrapDelegated,
      compRootGraphWired,
      f203Ok: diResult.ok,
      f202Ok: diResult.stats.f202Ok,
      f201Ok: diResult.stats.f201Ok,
      rtEx01Preserved,
    },
    errors,
    warnings,
  };
}

function parseArgs(argv) {
  let root = process.cwd();
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, json };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateDependencyGraph(args);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const err of result.errors) {
      process.stdout.write(`[FAIL] ${err}\n`);
    }
    for (const warn of result.warnings) {
      process.stdout.write(`[WARN] ${warn}\n`);
    }
    const s = result.stats;
    process.stdout.write(
      `[verify-dependency-graph] ok=${result.ok} files=${s.filesChecked}/5 exports=${s.graphExportsVerified} bootDelegated=${s.bootstrapDelegated} compGraph=${s.compRootGraphWired} f203Ok=${s.f203Ok} f202Ok=${s.f202Ok} f201Ok=${s.f201Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
