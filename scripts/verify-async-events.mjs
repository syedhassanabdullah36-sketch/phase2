/**
 * DISTROVA F1.11 — Zero-Dependency Asynchronous Events & Messaging Standards Validator.
 *
 * Validates docs/async-events-standards.json against F1.04 module ownership,
 * F1.06 interaction contracts (EVENT_BASED_INTERACTION coverage), F1.08 schema
 * registry, envelope contract fields, and actual server/ event publisher/subscriber
 * evidence. Rejects fabricated outbox, inbox, DLQ, replay, or exactly-once claims.
 *
 * Usage:
 *   node scripts/verify-async-events.mjs
 *   node scripts/verify-async-events.mjs --json
 *   node scripts/verify-async-events.mjs --root <path> [--events <path>] [--registry <path>] [--contracts <path>] [--contracts-gov <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_CLASSIFICATIONS = new Set([
  'DOMAIN_EVENT',
  'INTEGRATION_EVENT',
  'INTERNAL_ASYNC_COMMAND',
  'NOTIFICATION',
]);

const REQUIRED_ENVELOPE_FIELDS = [
  'eventId',
  'eventType',
  'schemaVersion',
  'sourceDomain',
  'tenantId',
  'actorId',
  'occurredAt',
  'correlationId',
  'idempotencyKey',
  'payload',
];

const PATTERN_KEYS = [
  'inMemoryEventBus',
  'transactionalOutbox',
  'consumerInboxDedupe',
  'deadLetterAndPoisonMessageIsolation',
  'replayAndRecoveryPipeline',
];

const FORBIDDEN_OWNER_HANDLES = [
  /^@?todo\b/i,
  /^@?tbd\b/i,
  /^@?changeme\b/i,
  /^@?placeholder\b/i,
  /^@?your[-_]/i,
  /^@?example\b/i,
  /^@?(ai|ai-bot|bot|copilot|gemini|claude|chatgpt|assistant)\b/i,
  /@example\.(com|org|net)$/i,
];

function parseArgs(argv) {
  let root = process.cwd();
  let eventsPath = null;
  let registryPath = null;
  let contractsPath = null;
  let contractsGovPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--events') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --events');
      eventsPath = path.resolve(next);
      i += 1;
    } else if (arg === '--registry') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --registry');
      registryPath = path.resolve(next);
      i += 1;
    } else if (arg === '--contracts') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --contracts');
      contractsPath = path.resolve(next);
      i += 1;
    } else if (arg === '--contracts-gov') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --contracts-gov');
      contractsGovPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    eventsPath: eventsPath ?? path.join(root, 'docs/async-events-standards.json'),
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    contractsPath: contractsPath ?? path.join(root, 'docs/module-interaction-contracts.json'),
    contractsGovPath: contractsGovPath ?? path.join(root, 'docs/api-contract-governance.json'),
    json,
  };
}

function countRegisterCalls(dir) {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countRegisterCalls(full);
    else if (entry.isFile() && /\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      const matches = text.match(/domainEventBus\.register\s*\(/g);
      if (matches) count += matches.length;
    }
  }
  return count;
}

function emptyFailure(root, checkName, detail) {
  return {
    ok: false,
    root,
    standardsVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      classificationCount: 0,
      verifiedEventCount: 0,
      proposedEventCount: 0,
      coveredEventInteractionCount: 0,
      gapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

export function validateAsyncEvents({
  root,
  eventsPath,
  registryPath,
  contractsPath,
  contractsGovPath,
}) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(eventsPath)) {
    return emptyFailure(root, 'events_policy_exists', `Async events standards file not found: ${eventsPath}`);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(eventsPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'events_policy_json',
      `Invalid JSON in ${eventsPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const classifications = Array.isArray(doc.eventClassifications) ? doc.eventClassifications : [];
  const envelope = doc && typeof doc.envelopeRequirements === 'object' && doc.envelopeRequirements !== null ? doc.envelopeRequirements : null;
  const delivery = doc && typeof doc.deliverySemantics === 'object' && doc.deliverySemantics !== null ? doc.deliverySemantics : null;
  const patterns = doc && typeof doc.patternsAndRuntimeStatus === 'object' && doc.patternsAndRuntimeStatus !== null ? doc.patternsAndRuntimeStatus : null;
  const security = doc && typeof doc.securityAndTenantIsolation === 'object' && doc.securityAndTenantIsolation !== null ? doc.securityAndTenantIsolation : null;
  const verifiedEvents = Array.isArray(doc.verifiedEvents) ? doc.verifiedEvents : [];
  const proposedEvents = Array.isArray(doc.proposedEvents) ? doc.proposedEvents : [];
  const gaps = Array.isArray(doc.unresolvedGaps) ? doc.unresolvedGaps : [];

  // 1. Policy schema completeness & exactly-once prohibition
  const policyIssues = [];
  if (typeof doc.standardsVersion !== 'string' || !doc.standardsVersion.trim()) {
    policyIssues.push('missing or empty standardsVersion');
  }
  const seenCls = new Set();
  for (const c of classifications) {
    if (!c || !VALID_CLASSIFICATIONS.has(c.id)) {
      policyIssues.push(`invalid eventClassification "${String(c?.id)}"`);
    } else if (seenCls.has(c.id)) {
      policyIssues.push(`duplicate eventClassification "${c.id}"`);
    } else {
      seenCls.add(c.id);
    }
  }
  for (const reqCls of VALID_CLASSIFICATIONS) {
    if (!seenCls.has(reqCls)) policyIssues.push(`missing eventClassification "${reqCls}"`);
  }
  if (!envelope || !Array.isArray(envelope.requiredFields)) {
    policyIssues.push('missing envelopeRequirements.requiredFields');
  } else {
    for (const f of REQUIRED_ENVELOPE_FIELDS) {
      if (!envelope.requiredFields.includes(f)) policyIssues.push(`envelopeRequirements missing required field "${f}"`);
    }
  }
  if (!delivery || delivery.exactlyOnceClaimAllowed !== false) {
    policyIssues.push('deliverySemantics.exactlyOnceClaimAllowed must be false');
  }
  if (!security || !Array.isArray(security.mandatoryContextFields) || !security.mandatoryContextFields.includes('tenantId')) {
    policyIssues.push('securityAndTenantIsolation.mandatoryContextFields must include "tenantId"');
  }
  record(
    'event_policy_schema',
    policyIssues.length === 0,
    policyIssues.length === 0
      ? `${classifications.length} event classifications, envelope requirements, tenant security, and exactly-once prohibition valid.`
      : policyIssues.join('; '),
  );

  // 2. Reject fabricated infrastructure claims (outbox, inbox, DLQ, replay)
  const infraIssues = [];
  if (!patterns) {
    infraIssues.push('missing patternsAndRuntimeStatus object');
  } else {
    for (const key of PATTERN_KEYS) {
      const blk = patterns[key];
      if (!blk || typeof blk !== 'object') {
        infraIssues.push(`patternsAndRuntimeStatus missing "${key}"`);
        continue;
      }
      const status = typeof blk.implementationStatus === 'string' ? blk.implementationStatus : '';
      if (status.startsWith('IMPLEMENTED')) {
        if (typeof blk.evidenceFile !== 'string' || !blk.evidenceFile.trim()) {
          infraIssues.push(`patternsAndRuntimeStatus.${key} claims "${status}" without evidenceFile`);
        } else {
          const full = path.join(root, blk.evidenceFile);
          if (!fs.existsSync(full)) {
            infraIssues.push(`patternsAndRuntimeStatus.${key} evidenceFile missing on disk: "${blk.evidenceFile}"`);
          } else if (typeof blk.evidenceToken === 'string' && blk.evidenceToken.trim()) {
            const text = fs.readFileSync(full, 'utf8');
            if (!text.includes(blk.evidenceToken)) {
              infraIssues.push(`patternsAndRuntimeStatus.${key} evidenceToken "${blk.evidenceToken}" not found in ${blk.evidenceFile}`);
            }
          }
        }
      }
    }
  }
  record(
    'no_fabricated_infra_claims',
    infraIssues.length === 0,
    infraIssues.length === 0
      ? 'All IMPLEMENTED* messaging infrastructure claims are backed by verified source evidence.'
      : infraIssues.join('; '),
  );

  // 3. Traceability & evidence of verifiedEvents + F1.06 EVENT_BASED_INTERACTION coverage
  const moduleIds = new Set();
  if (fs.existsSync(registryPath)) {
    try {
      const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      for (const m of Array.isArray(reg.modules) ? reg.modules : []) {
        if (m && typeof m.id === 'string') moduleIds.add(m.id);
      }
    } catch (err) {
      errors.push(`invalid JSON in ${registryPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push(`missing F1.04 ownership registry: ${registryPath}`);
  }

  const eventInteractionIds = new Set();
  const allInteractionIds = new Set();
  if (fs.existsSync(contractsPath)) {
    try {
      const cdoc = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));
      for (const ix of Array.isArray(cdoc.interactions) ? cdoc.interactions : []) {
        if (ix && typeof ix.id === 'string') {
          allInteractionIds.add(ix.id);
          if (ix.classification === 'EVENT_BASED_INTERACTION') {
            eventInteractionIds.add(ix.id);
          }
        }
      }
    } catch (err) {
      errors.push(`invalid JSON in ${contractsPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push(`missing F1.06 interaction contracts: ${contractsPath}`);
  }

  const schemaIds = new Set();
  if (fs.existsSync(contractsGovPath)) {
    try {
      const gdoc = JSON.parse(fs.readFileSync(contractsGovPath, 'utf8'));
      for (const sc of Array.isArray(gdoc.contractRegistry) ? gdoc.contractRegistry : []) {
        if (sc && typeof sc.id === 'string') schemaIds.add(sc.id);
      }
    } catch (err) {
      errors.push(`invalid JSON in ${contractsGovPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push(`missing F1.08 contract governance: ${contractsGovPath}`);
  }

  const actualRegisterCount = countRegisterCalls(path.join(root, 'server'));
  const eventIssues = [];
  const ownerIssues = [];
  const seenIds = new Set();
  const coveredEventInteractions = new Set();
  let pendingHandleCount = 0;

  if (verifiedEvents.length === 0) eventIssues.push('verifiedEvents must not be empty');
  for (const ev of verifiedEvents) {
    if (!ev || typeof ev !== 'object') {
      eventIssues.push('verifiedEvents entry must be an object');
      continue;
    }
    if (typeof ev.id !== 'string' || !ev.id.trim()) {
      eventIssues.push('verifiedEvents entry missing id');
      continue;
    }
    if (seenIds.has(ev.id)) eventIssues.push(`duplicate verifiedEvent id "${ev.id}"`);
    else seenIds.add(ev.id);

    if (!VALID_CLASSIFICATIONS.has(ev.classification)) {
      eventIssues.push(`event "${ev.id}" has invalid classification "${String(ev.classification)}"`);
    }
    if (!moduleIds.has(ev.ownerModuleId)) {
      eventIssues.push(`event "${ev.id}" references unknown F1.04 ownerModuleId "${String(ev.ownerModuleId)}"`);
    }
    if (!schemaIds.has(ev.schemaId)) {
      eventIssues.push(`event "${ev.id}" references unknown F1.08 schemaId "${String(ev.schemaId)}"`);
    }
    for (const ixId of Array.isArray(ev.interactionIds) ? ev.interactionIds : []) {
      if (!allInteractionIds.has(ixId)) {
        eventIssues.push(`event "${ev.id}" references unknown F1.06 interactionId "${String(ixId)}"`);
      } else if (eventInteractionIds.has(ixId)) {
        coveredEventInteractions.add(ixId);
      }
    }
    if (typeof ev.subscriberCount === 'number' && ev.subscriberCount > actualRegisterCount) {
      eventIssues.push(
        `event "${ev.id}" claims subscriberCount=${ev.subscriberCount} but only ${actualRegisterCount} domainEventBus.register() call(s) exist in server/`,
      );
    }
    const evFile = typeof ev.evidenceFile === 'string' ? path.join(root, ev.evidenceFile) : null;
    if (!evFile || !fs.existsSync(evFile)) {
      eventIssues.push(`event "${ev.id}" evidenceFile missing on disk: "${String(ev.evidenceFile)}"`);
    } else if (typeof ev.evidenceToken === 'string' && ev.evidenceToken.trim()) {
      const content = fs.readFileSync(evFile, 'utf8');
      if (!content.includes(ev.evidenceToken)) {
        eventIssues.push(`event "${ev.id}" evidenceToken "${ev.evidenceToken}" not found in ${ev.evidenceFile}`);
      }
    }
    const handle = typeof ev.ownerHandle === 'string' ? ev.ownerHandle.trim() : '';
    if (!handle) ownerIssues.push(`event "${ev.id}" has empty ownerHandle`);
    else if (handle === 'PENDING_OWNER_ASSIGNMENT') pendingHandleCount += 1;
    else if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`event "${ev.id}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }

  for (const ixId of eventInteractionIds) {
    if (!coveredEventInteractions.has(ixId)) {
      eventIssues.push(`F1.06 EVENT_BASED_INTERACTION "${ixId}" is not covered by any verifiedEvents entry`);
    }
  }

  record(
    'verified_events_and_f106_coverage',
    eventIssues.length === 0,
    eventIssues.length === 0
      ? `All ${verifiedEvents.length} verified event emitters evidenced; ${coveredEventInteractions.size}/${eventInteractionIds.size} F1.06 event interactions covered.`
      : eventIssues.join('; '),
  );

  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${verifiedEvents.length} event entries awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  // 4. Core envelope & event bus contract integrity
  const envIssues = [];
  const eventsContractPath = path.join(root, 'src/shared/events.ts');
  if (fs.existsSync(eventsContractPath)) {
    const src = fs.readFileSync(eventsContractPath, 'utf8');
    for (const f of [...REQUIRED_ENVELOPE_FIELDS, 'causationId']) {
      if (!src.includes(f)) envIssues.push(`DomainEventEnvelope field "${f}" missing from src/shared/events.ts`);
    }
  }
  const busPath = path.join(root, 'server/events/eventBus.ts');
  if (fs.existsSync(busPath)) {
    const src = fs.readFileSync(busPath, 'utf8');
    for (const sym of ['DomainEventBus', 'MAX_SEEN_KEYS', 'seenIdempotencyKeys']) {
      if (!src.includes(sym)) envIssues.push(`Event bus token "${sym}" missing from server/events/eventBus.ts`);
    }
  }
  record(
    'envelope_contract_integrity',
    envIssues.length === 0,
    envIssues.length === 0
      ? 'DomainEventEnvelope required/optional fields and DomainEventBus dedupe primitives verified.'
      : envIssues.join('; '),
  );

  return {
    ok: errors.length === 0,
    root,
    standardsVersion: doc.standardsVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      classificationCount: classifications.length,
      verifiedEventCount: verifiedEvents.length,
      proposedEventCount: proposedEvents.length,
      coveredEventInteractionCount: coveredEventInteractions.size,
      gapCount: gaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateAsyncEvents(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const c of result.checks) {
      console.log(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`);
    }
    for (const w of result.warnings) {
      console.log(`[INFO] ${w}`);
    }
    const s = result.stats;
    console.log(
      `[verify-async-events] ok=${result.ok} classes=${s.classificationCount} verifiedEvents=${s.verifiedEventCount} proposed=${s.proposedEventCount} coveredInteractions=${s.coveredEventInteractionCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
