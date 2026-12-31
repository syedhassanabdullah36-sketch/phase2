/**
 * DISTROVA F1.21 — Zero-Dependency End-to-End & Critical Workflow Testing Validator.
 *
 * Enforces honest separation between genuine built-server HTTP E2E, real
 * Express loopback HTTP workflow tests, SSR/client harnesses, and in-process
 * simulated workflows. Rejects false browser/mobile E2E or screenshot/trace
 * claims when the underlying tooling is not installed, verifies module/contract
 * traceability for every workflow, and enforces isolation & secret-redaction rules.
 *
 * Usage:
 *   node scripts/verify-e2e-testing.mjs
 *   node scripts/verify-e2e-testing.mjs --json
 *   node scripts/verify-e2e-testing.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_CLASSIFICATIONS = [
  'UI_USER_JOURNEY',
  'API_DRIVEN_WORKFLOW',
  'CROSS_MODULE_BUSINESS_WORKFLOW',
  'CRITICAL_FAILURE_RECOVERY_JOURNEY',
];

const REQUIRED_FIDELITY_LEVELS = [
  'REAL_BUILT_SERVER_HTTP_E2E',
  'REAL_EXPRESS_APP_HTTP_WORKFLOW',
  'SSR_AND_CLIENT_HARNESS',
  'IN_PROCESS_SIMULATED_WORKFLOW',
  'BROWSER_E2E_UNAVAILABLE',
];

const REQUIRED_SCENARIOS = [
  'SUCCESS',
  'VALIDATION_ERROR',
  'AUTHORIZATION_FAILURE',
  'EMPTY_STATE',
  'RECOVERY_BEHAVIOR',
];

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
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
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --policy');
      policyPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, policyPath: policyPath ?? path.join(root, 'docs/e2e-testing-policy.json'), json };
}

function hasAnyConfig(root, names) {
  return names.some((n) => fs.existsSync(path.join(root, n)));
}

export function validateE2eTesting({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/e2e-testing-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    classificationCount: 0,
    workflowCount: 0,
    builtServerHttpE2ECount: 0,
    expressHttpWorkflowCount: 0,
    ssrClientHarnessCount: 0,
    simulatedWorkflowCount: 0,
    browserE2ECount: 0,
    mobileE2ECount: 0,
    unimplementedWorkflowCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. e2e_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[e2e_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[e2e_policy_schema] Invalid JSON in e2e-testing-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[e2e_policy_schema] Missing non-empty policyVersion.');
  }

  const classifications = Array.isArray(policy.classifications) ? policy.classifications : [];
  stats.classificationCount = classifications.length;
  const classIds = new Set(classifications.map((c) => c && c.id));
  for (const req of REQUIRED_CLASSIFICATIONS) {
    if (!classIds.has(req)) errors.push(`[e2e_policy_schema] Missing required classification: ${req}`);
  }

  const fidelityIds = new Set((policy.executionFidelityLevels || []).map((f) => f && f.id));
  for (const req of REQUIRED_FIDELITY_LEVELS) {
    if (!fidelityIds.has(req)) errors.push(`[e2e_policy_schema] Missing required executionFidelityLevel: ${req}`);
  }

  const scenarioSet = new Set(Array.isArray(policy.requiredScenarioTypes) ? policy.requiredScenarioTypes : []);
  for (const req of REQUIRED_SCENARIOS) {
    if (!scenarioSet.has(req)) errors.push(`[e2e_policy_schema] Missing required scenario type: ${req}`);
  }

  const unimplemented = Array.isArray(policy.unimplementedOrUntestableWorkflows) ? policy.unimplementedOrUntestableWorkflows : [];
  stats.unimplementedWorkflowCount = unimplemented.length;
  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. legacy_preservation & tooling_honesty
  let allDeps = {};
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    errors.push('[legacy_preservation] Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      allDeps = {
        ...(pkg.dependencies || {}),
        ...(pkg.devDependencies || {}),
        ...(pkg.optionalDependencies || {}),
      };
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      if (typeof scripts.test === 'string') {
        const legacyFiles = scripts.test.split(/\s+/).filter((t) => t.endsWith('.test.ts'));
        if (legacyFiles.length !== 23) {
          errors.push(`[legacy_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== 23, OBS-P3713-02).`);
        }
      } else {
        errors.push('[legacy_preservation] Missing package.json scripts.test.');
      }
    } catch (err) {
      errors.push(`[legacy_preservation] Invalid JSON in package.json: ${err.message}`);
    }
  }

  const hasPlaywright = Boolean(allDeps.playwright || allDeps['@playwright/test']);
  const hasCypress = Boolean(allDeps.cypress);
  const hasPuppeteer = Boolean(allDeps.puppeteer || allDeps['puppeteer-core']);
  const hasSelenium = Boolean(allDeps['selenium-webdriver'] || allDeps.webdriverio);
  const hasMaestro = fs.existsSync(path.join(root, 'maestro')) || Boolean(allDeps.maestro);
  const hasBrowserRunner = hasPlaywright || hasCypress || hasPuppeteer || hasSelenium;
  const hasConfigs = hasAnyConfig(root, [
    'playwright.config.ts',
    'playwright.config.js',
    'playwright.config.mjs',
    'cypress.config.ts',
    'cypress.config.js',
    'cypress.config.mjs',
  ]);

  const tr = policy.toolingReality || {};
  if (tr.playwrightInstalled === true && !hasPlaywright) {
    errors.push('[tooling_honesty] playwrightInstalled is true but Playwright is not installed.');
  }
  if (tr.cypressInstalled === true && !hasCypress) {
    errors.push('[tooling_honesty] cypressInstalled is true but Cypress is not installed.');
  }
  if (tr.puppeteerInstalled === true && !hasPuppeteer) {
    errors.push('[tooling_honesty] puppeteerInstalled is true but Puppeteer is not installed.');
  }
  if (tr.seleniumInstalled === true && !hasSelenium) {
    errors.push('[tooling_honesty] seleniumInstalled is true but Selenium/WebdriverIO is not installed.');
  }
  if (tr.maestroInstalled === true && !hasMaestro) {
    errors.push('[tooling_honesty] maestroInstalled is true but Maestro is not present.');
  }
  if (tr.e2eConfigFilesPresent === true && !hasConfigs) {
    errors.push('[tooling_honesty] e2eConfigFilesPresent is true but no Playwright/Cypress config exists.');
  }
  if (typeof tr.browserE2ECount === 'number' && tr.browserE2ECount > 0 && !hasBrowserRunner) {
    errors.push(`[tooling_honesty] browserE2ECount=${tr.browserE2ECount} cannot be claimed without an installed browser E2E runner.`);
  }
  if (typeof tr.mobileE2ECount === 'number' && tr.mobileE2ECount > 0 && !hasMaestro) {
    errors.push(`[tooling_honesty] mobileE2ECount=${tr.mobileE2ECount} cannot be claimed without Maestro installed.`);
  }

  const diag = policy.diagnosticEvidencePolicy || {};
  if ((diag.screenshotsSupported === true || diag.browserTracesSupported === true || diag.videoCaptureSupported === true) && !hasBrowserRunner) {
    errors.push('[tooling_honesty] screenshots/traces/video capture cannot be marked supported without an installed browser E2E runner.');
  }
  if (diag.secretRedactionRequired !== true) {
    errors.push('[isolation_and_safety] diagnosticEvidencePolicy.secretRedactionRequired must be true.');
  }

  // 3. isolation_and_safety
  const iso = policy.isolationAndSafetyPolicy || {};
  for (const key of [
    'forbidProductionServices',
    'forbidRealCustomerData',
    'syntheticFixturesOnly',
    'ephemeralLocalhostPortsOnly',
    'requireCleanupInFinally',
  ]) {
    if (iso[key] !== true) {
      errors.push(`[isolation_and_safety] isolationAndSafetyPolicy.${key} must be true.`);
    }
  }
  const allowedHosts = new Set(Array.isArray(iso.allowedLocalHosts) ? iso.allowedLocalHosts : ['127.0.0.1', 'localhost']);

  // 4. Authoritative registries for traceability
  const ownershipPath = path.join(root, 'docs/module-ownership-registry.json');
  const f108Path = path.join(root, 'docs/api-contract-governance.json');
  let validModules = null;
  let validContracts = null;
  if (fs.existsSync(ownershipPath)) {
    const o = JSON.parse(fs.readFileSync(ownershipPath, 'utf8'));
    validModules = new Set((o.modules || []).map((m) => m.id));
  } else {
    errors.push('[workflow_traceability] Missing docs/module-ownership-registry.json.');
  }
  if (fs.existsSync(f108Path)) {
    const c = JSON.parse(fs.readFileSync(f108Path, 'utf8'));
    validContracts = new Set((c.contractRegistry || []).map((r) => r.id));
  } else {
    errors.push('[workflow_traceability] Missing docs/api-contract-governance.json.');
  }

  // 5. workflow_traceability & fidelity honesty
  const workflows = Array.isArray(policy.workflowRegistry) ? policy.workflowRegistry : [];
  if (workflows.length === 0) {
    errors.push('[workflow_traceability] workflowRegistry must contain at least one workflow entry.');
  }
  const seenWfIds = new Set();
  const checkedExternalUrls = new Set();

  for (const wf of workflows) {
    if (!wf || typeof wf.id !== 'string' || !wf.id.trim()) {
      errors.push('[workflow_traceability] Workflow entry missing non-empty id.');
      continue;
    }
    if (seenWfIds.has(wf.id)) {
      errors.push(`[workflow_traceability] Duplicate workflow id: ${wf.id}`);
      continue;
    }
    seenWfIds.add(wf.id);
    stats.workflowCount += 1;

    if (!classIds.has(wf.classification)) {
      errors.push(`[workflow_traceability] Workflow ${wf.id} has invalid classification: ${String(wf.classification)}`);
    }
    if (!fidelityIds.has(wf.fidelity)) {
      errors.push(`[workflow_traceability] Workflow ${wf.id} has invalid fidelity: ${String(wf.fidelity)}`);
    }
    if (validModules && !validModules.has(wf.ownerModuleId)) {
      errors.push(`[workflow_traceability] Workflow ${wf.id} references unknown ownerModuleId: ${String(wf.ownerModuleId)}`);
    }
    const cIds = Array.isArray(wf.contractIds) ? wf.contractIds : [];
    if (cIds.length === 0) {
      errors.push(`[workflow_traceability] Workflow ${wf.id} must reference at least one contractId.`);
    }
    if (validContracts) {
      for (const cid of cIds) {
        if (!validContracts.has(cid)) {
          errors.push(`[workflow_traceability] Workflow ${wf.id} references unknown contractId: ${String(cid)}`);
        }
      }
    }

    const scenarios = Array.isArray(wf.scenarios) ? wf.scenarios : [];
    if (scenarios.length === 0) {
      errors.push(`[workflow_traceability] Workflow ${wf.id} must declare at least one scenario.`);
    }
    for (const sc of scenarios) {
      if (!scenarioSet.has(sc)) {
        errors.push(`[workflow_traceability] Workflow ${wf.id} declares unknown scenario: ${String(sc)}`);
      }
    }

    if (wf.isBrowserE2E === true) {
      stats.browserE2ECount += 1;
      if (!hasBrowserRunner) {
        errors.push(`[tooling_honesty] Workflow ${wf.id} claims isBrowserE2E=true without an installed browser E2E runner.`);
      }
    }

    if (wf.fidelity === 'REAL_BUILT_SERVER_HTTP_E2E') stats.builtServerHttpE2ECount += 1;
    else if (wf.fidelity === 'REAL_EXPRESS_APP_HTTP_WORKFLOW') stats.expressHttpWorkflowCount += 1;
    else if (wf.fidelity === 'SSR_AND_CLIENT_HARNESS') {
      stats.ssrClientHarnessCount += 1;
      if (wf.isBrowserE2E === true) {
        errors.push(`[tooling_honesty] SSR_AND_CLIENT_HARNESS workflow ${wf.id} cannot claim isBrowserE2E=true.`);
      }
    } else if (wf.fidelity === 'IN_PROCESS_SIMULATED_WORKFLOW') {
      stats.simulatedWorkflowCount += 1;
      if (wf.isBrowserE2E === true || wf.isRealHttpE2E === true) {
        errors.push(`[tooling_honesty] IN_PROCESS_SIMULATED_WORKFLOW ${wf.id} cannot claim isBrowserE2E or isRealHttpE2E.`);
      }
    }

    const tFiles = Array.isArray(wf.testFiles) ? wf.testFiles : [];
    if (tFiles.length === 0) {
      errors.push(`[workflow_traceability] Workflow ${wf.id} must reference at least one test file.`);
      continue;
    }

    let combinedSource = '';
    for (const tf of tFiles) {
      const fullPath = path.join(root, tf);
      if (!fs.existsSync(fullPath)) {
        errors.push(`[workflow_traceability] Missing test file referenced by ${wf.id}: ${tf}`);
        continue;
      }
      const src = fs.readFileSync(fullPath, 'utf8');
      combinedSource += '\n' + src;

      if (!checkedExternalUrls.has(tf)) {
        checkedExternalUrls.add(tf);
        const urlRe = /https?:\/\/([a-zA-Z0-9.-]+)/g;
        let m;
        while ((m = urlRe.exec(src)) !== null) {
          const host = m[1].toLowerCase();
          if (!allowedHosts.has(host) && !host.endsWith('.example.invalid')) {
            errors.push(`[isolation_and_safety] Disallowed external host "${host}" referenced in ${tf}.`);
          }
        }
      }
    }

    if (wf.fidelity === 'REAL_BUILT_SERVER_HTTP_E2E') {
      if (!combinedSource.includes('server.js') || !combinedSource.includes('fetch(')) {
        errors.push(`[tooling_honesty] REAL_BUILT_SERVER_HTTP_E2E workflow ${wf.id} test files must execute compiled server.js and fetch(.`);
      }
    }
    if (wf.fidelity === 'REAL_EXPRESS_APP_HTTP_WORKFLOW') {
      const hasHttpClient = combinedSource.includes('fetch(') || combinedSource.includes('http.request(');
      if (!combinedSource.includes('createApiApp') || !hasHttpClient) {
        errors.push(`[tooling_honesty] REAL_EXPRESS_APP_HTTP_WORKFLOW workflow ${wf.id} test files must use createApiApp and fetch( or http.request(.`);
      }
    }
  }

  warnings.push(
    `E2E_FIDELITY_SPLIT: builtServerHttp=${stats.builtServerHttpE2ECount}, expressHttp=${stats.expressHttpWorkflowCount}, ssrClientHarness=${stats.ssrClientHarnessCount}, simulated=${stats.simulatedWorkflowCount}, browserE2E=${stats.browserE2ECount}, mobileE2E=${stats.mobileE2ECount}.`,
  );
  if (gaps.length > 0) {
    warnings.push(`E2E_OPEN_GAPS: ${gaps.length} open E2E testing gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
  }

  stats.errorCount = errors.length;
  return {
    ok: errors.length === 0,
    policyVersion: policy.policyVersion ?? null,
    stats,
    errors,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateE2eTesting(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) {
      console.log(`[FAIL] ${err}`);
    }
    for (const w of result.warnings) {
      console.log(`[INFO] ${w}`);
    }
    const s = result.stats;
    console.log(
      `[verify-e2e-testing] ok=${result.ok} workflows=${s.workflowCount} builtServerHttp=${s.builtServerHttpE2ECount} expressHttp=${s.expressHttpWorkflowCount} ssrClientHarness=${s.ssrClientHarnessCount} simulated=${s.simulatedWorkflowCount} browserE2E=${s.browserE2ECount} mobileE2E=${s.mobileE2ECount} unimplemented=${s.unimplementedWorkflowCount} gaps=${s.gapCount} errors=${s.errorCount}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
