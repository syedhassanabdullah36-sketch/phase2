import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  CANONICAL_DOMAIN_AUTHORITIES,
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  DependencyGraphFindingCode,
  GraphDomainId,
  HISTORICAL_OBSERVATIONS,
  buildCanonicalDistrovaDependencyGraph,
  serializeDependencyGraphDeterministically,
  validateAndAnalyzeDependencyGraph,
  type RawDomainDependencyGraph,
} from '../src/shared/domainDependencyGraph.ts';

function hasFinding(
  findings: readonly { code: DependencyGraphFindingCode }[],
  code: DependencyGraphFindingCode,
): boolean {
  return findings.some((f) => f.code === code);
}

function cloneCanonical(): RawDomainDependencyGraph {
  return JSON.parse(JSON.stringify(buildCanonicalDistrovaDependencyGraph())) as RawDomainDependencyGraph;
}

test('P3.10.3-1: Canonical graph is runtime-acyclic, preserves single authorities, deep-freezes, and serializes deterministically', () => {
  const first = validateAndAnalyzeDependencyGraph(buildCanonicalDistrovaDependencyGraph());
  const second = validateAndAnalyzeDependencyGraph(buildCanonicalDistrovaDependencyGraph());

  assert.equal(first.ok, true);
  assert.ok(first.graph !== null);
  assert.equal(first.graph.graphVersion, DOMAIN_DEPENDENCY_GRAPH_VERSION);
  assert.equal(first.runtimeCycles.length, 0);
  assert.equal(first.typeOnlyCycles.length, 1);
  assert.ok(first.topologicalOrder !== null);
  assert.equal(first.topologicalOrder.length, first.graph.nodes.length);

  // All 8 canonical domain authorities verified
  assert.equal(CANONICAL_DOMAIN_AUTHORITIES.length, 8);
  assert.equal(
    first.authorityOwnersByKey.stock_ledger_posting_and_reversal,
    GraphDomainId.P33StockLedger,
  );
  assert.equal(
    first.authorityOwnersByKey.batch_identity_and_physical_fefo,
    GraphDomainId.P34BatchFefo,
  );
  assert.equal(
    first.authorityOwnersByKey.reservation_lifecycle_and_allocation,
    GraphDomainId.P35Reservation,
  );
  assert.equal(
    first.authorityOwnersByKey.warehouse_identity_and_availability,
    GraphDomainId.P36Warehouse,
  );
  assert.equal(
    first.authorityOwnersByKey.distribution_transfer_and_custody,
    GraphDomainId.P37Distribution,
  );
  assert.equal(
    first.authorityOwnersByKey.read_only_inventory_intelligence,
    GraphDomainId.P38Intelligence,
  );
  assert.equal(
    first.authorityOwnersByKey.non_persistent_cost_and_valuation_intelligence,
    GraphDomainId.P39CostIntelligence,
  );
  assert.equal(
    first.authorityOwnersByKey.cross_domain_integration_contract_envelope,
    GraphDomainId.P3102IntegrationContract,
  );

  // Deep-freeze & non-claims
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.graph), true);
  assert.equal(Object.isFrozen(first.findings), true);
  assert.equal(first.nonClaims.isPersisted, false);
  assert.equal(first.nonClaims.replacesUpstreamAuthority, false);
  assert.equal(first.nonClaims.fixesTestScriptCoverageObsP371302, false);
  assert.equal(first.nonClaims.mountsP3712HttpRoutesObsP371303, false);
  assert.equal(first.nonClaims.resolvesTypeOnlyCycleObsP371301, false);
  assert.equal(first.nonClaims.verifiesOriginalRoadmapAuthority, false);

  // Deterministic repeated evaluation (including reversed input order)
  const reversed = cloneCanonical();
  const resReversed = validateAndAnalyzeDependencyGraph({
    ...reversed,
    nodes: [...reversed.nodes].reverse(),
    edges: [...reversed.edges].reverse(),
    authorityAssignments: [...reversed.authorityAssignments].reverse(),
  });
  assert.equal(
    serializeDependencyGraphDeterministically(first),
    serializeDependencyGraphDeterministically(second),
  );
  assert.equal(
    serializeDependencyGraphDeterministically(first),
    serializeDependencyGraphDeterministically(resReversed),
  );
});

test('P3.10.3-2: Detects direct (2-node) and indirect (3-node) runtime value cycles and self-dependencies', () => {
  // Direct 2-node runtime cycle inside same domain
  const direct = cloneCanonical();
  const directRes = validateAndAnalyzeDependencyGraph({
    ...direct,
    nodes: [
      ...direct.nodes,
      {
        nodeId: 'p3.9.cyc-a',
        domain: GraphDomainId.P39CostIntelligence,
        role: 'ADVISORY_PROVIDER',
        modulePath: 'src/shared/cycA.ts',
        contractVersion: 'p3.9.2.v1',
        isReadOnly: true,
      },
      {
        nodeId: 'p3.9.cyc-b',
        domain: GraphDomainId.P39CostIntelligence,
        role: 'ADVISORY_PROVIDER',
        modulePath: 'src/shared/cycB.ts',
        contractVersion: 'p3.9.2.v1',
        isReadOnly: true,
      },
    ],
    edges: [
      ...direct.edges,
      {
        edgeId: 'e.direct.ab',
        fromNodeId: 'p3.9.cyc-a',
        toNodeId: 'p3.9.cyc-b',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'cycA.ts:1',
        targetRef: 'cycB.ts',
        verified: true,
      },
      {
        edgeId: 'e.direct.ba',
        fromNodeId: 'p3.9.cyc-b',
        toNodeId: 'p3.9.cyc-a',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'cycB.ts:1',
        targetRef: 'cycA.ts',
        verified: true,
      },
    ],
  });
  assert.equal(directRes.ok, false);
  assert.equal(directRes.runtimeCycles.length, 1);
  assert.equal(directRes.topologicalOrder, null);
  assert.equal(hasFinding(directRes.findings, DependencyGraphFindingCode.CircularDependency), true);

  // Indirect 3-node runtime cycle
  const indirect = cloneCanonical();
  const indirectRes = validateAndAnalyzeDependencyGraph({
    ...indirect,
    nodes: [
      ...indirect.nodes,
      {
        nodeId: 'p3.9.i-a',
        domain: GraphDomainId.P39CostIntelligence,
        role: 'ADVISORY_PROVIDER',
        modulePath: 'src/shared/iA.ts',
        isReadOnly: true,
      },
      {
        nodeId: 'p3.9.i-b',
        domain: GraphDomainId.P39CostIntelligence,
        role: 'ADVISORY_PROVIDER',
        modulePath: 'src/shared/iB.ts',
        isReadOnly: true,
      },
      {
        nodeId: 'p3.9.i-c',
        domain: GraphDomainId.P39CostIntelligence,
        role: 'ADVISORY_PROVIDER',
        modulePath: 'src/shared/iC.ts',
        isReadOnly: true,
      },
    ],
    edges: [
      ...indirect.edges,
      {
        edgeId: 'e.ind.ab',
        fromNodeId: 'p3.9.i-a',
        toNodeId: 'p3.9.i-b',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'iA.ts:1',
        targetRef: 'iB.ts',
        verified: true,
      },
      {
        edgeId: 'e.ind.bc',
        fromNodeId: 'p3.9.i-b',
        toNodeId: 'p3.9.i-c',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'iB.ts:1',
        targetRef: 'iC.ts',
        verified: true,
      },
      {
        edgeId: 'e.ind.ca',
        fromNodeId: 'p3.9.i-c',
        toNodeId: 'p3.9.i-a',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'iC.ts:1',
        targetRef: 'iA.ts',
        verified: true,
      },
    ],
  });
  assert.equal(indirectRes.ok, false);
  assert.equal(indirectRes.runtimeCycles.length, 1);
  assert.equal(indirectRes.runtimeCycles[0].nodeIds.length, 4);
  assert.equal(indirectRes.topologicalOrder, null);

  // Self-dependency
  const self = cloneCanonical();
  const selfRes = validateAndAnalyzeDependencyGraph({
    ...self,
    edges: [
      ...self.edges,
      {
        edgeId: 'e.self.loop',
        fromNodeId: 'p3.9.inventory-valuation',
        toNodeId: 'p3.9.inventory-valuation',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'inventoryValuationEngine.ts:1',
        targetRef: 'inventoryValuationEngine.ts',
        verified: true,
      },
    ],
  });
  assert.equal(selfRes.ok, false);
  assert.equal(hasFinding(selfRes.findings, DependencyGraphFindingCode.SelfDependency), true);
});

test('P3.10.3-3: Detects missing source/target nodes, duplicate nodes/edges, and optional/unverified/unsupported edges', () => {
  const g = cloneCanonical();
  const res = validateAndAnalyzeDependencyGraph({
    ...g,
    nodes: [...g.nodes, g.nodes[0]],
    edges: [
      ...g.edges,
      g.edges[0],
      {
        edgeId: 'e.missing-both',
        fromNodeId: 'ghost.source',
        toNodeId: 'ghost.target',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'ghost.ts:1',
        targetRef: 'ghost2.ts',
        verified: true,
      },
      {
        edgeId: 'e.optional-unverified',
        fromNodeId: 'p3.9.cost-evidence',
        toNodeId: 'p3.8.inventory-evidence',
        classification: 'UNVERIFIED_LINK',
        requirement: 'OPTIONAL',
        sourceRef: 'costEvidence.ts',
        targetRef: 'inventoryEvidence.ts',
        verified: false,
      },
      {
        edgeId: 'e.unsupported',
        fromNodeId: 'p3.10.2.integration-contract',
        toNodeId: 'p3.5.reservation-lifecycle',
        classification: 'UNSUPPORTED_LINK',
        requirement: 'OPTIONAL',
        sourceRef: 'unbacked.ts',
        targetRef: 'reservationLifecycleService.ts',
        verified: false,
      },
    ],
  });

  assert.equal(res.ok, false);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.DuplicateNodeId), true);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.DuplicateEdgeId), true);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.MissingSourceNode), true);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.MissingTargetNode), true);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.UnverifiedEdge), true);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.UnsupportedEdge), true);
});

test('P3.10.3-4: Detects duplicate authority assignments, conflicting ownership, and unauthorized replacement', () => {
  const g = cloneCanonical();
  const res = validateAndAnalyzeDependencyGraph({
    ...g,
    nodes: [
      ...g.nodes,
      {
        nodeId: 'p3.10.2.rogue-owner',
        domain: GraphDomainId.P3102IntegrationContract,
        role: 'AUTHORITATIVE_OWNER',
        modulePath: 'src/shared/rogueContract.ts',
        contractVersion: 'p3.10.2.v1',
        isReadOnly: true,
      },
    ],
    authorityAssignments: [
      ...g.authorityAssignments,
      {
        authorityKey: 'stock_ledger_posting_and_reversal',
        ownerDomain: GraphDomainId.P3102IntegrationContract,
        ownerNodeId: 'p3.10.2.rogue-owner',
        authorityStatus: 'AUTHORITATIVE',
        replacesAuthority: true,
        replacesDomain: GraphDomainId.P33StockLedger,
        evidenceRef: 'unauthorized-override',
      },
    ],
  });

  assert.equal(res.ok, false);
  assert.equal(hasFinding(res.findings, DependencyGraphFindingCode.DuplicateAuthorityKey), true);
  assert.equal(
    hasFinding(res.findings, DependencyGraphFindingCode.AuthorityOwnershipConflict),
    true,
  );
  assert.equal(
    hasFinding(res.findings, DependencyGraphFindingCode.UnauthorizedAuthorityReplacement),
    true,
  );
});

test('P3.10.3-5: Rejects unsupported contract versions and invalid cross-domain dependency directions', () => {
  const g = cloneCanonical();
  const badGraphVer = validateAndAnalyzeDependencyGraph({
    ...g,
    graphVersion: 'p3.10.99.v9',
  });
  assert.equal(badGraphVer.ok, false);
  assert.equal(
    hasFinding(badGraphVer.findings, DependencyGraphFindingCode.UnsupportedGraphVersion),
    true,
  );

  const badVersionsAndDir = validateAndAnalyzeDependencyGraph({
    ...g,
    nodes: g.nodes.map((n) =>
      n.nodeId === 'p3.9.inventory-valuation'
        ? { ...n, contractVersion: 'p3.9.999.v1' }
        : n,
    ),
    edges: [
      ...g.edges,
      {
        edgeId: 'e.bad-edge-ver',
        fromNodeId: 'p3.10.2.integration-contract',
        toNodeId: 'p3.8.inventory-evidence',
        classification: 'CONTRACT_REFERENCE',
        requirement: 'REQUIRED',
        sourceRef: 'crossDomainIntegrationContracts.ts',
        targetRef: 'inventoryEvidenceContracts.ts',
        contractVersion: 'p9.9.v9',
        verified: true,
      },
      {
        edgeId: 'e.invalid-upward-p33-to-p39',
        fromNodeId: 'p3.3.inventory-contracts',
        toNodeId: 'p3.9.inventory-valuation',
        classification: 'VALUE_IMPORT',
        requirement: 'REQUIRED',
        sourceRef: 'inventory.ts:999',
        targetRef: 'inventoryValuationEngine.ts',
        verified: true,
      },
    ],
  });
  assert.equal(badVersionsAndDir.ok, false);
  assert.equal(
    hasFinding(badVersionsAndDir.findings, DependencyGraphFindingCode.UnsupportedContractVersion),
    true,
  );
  assert.equal(
    hasFinding(badVersionsAndDir.findings, DependencyGraphFindingCode.InvalidDependencyDirection),
    true,
  );
});

test('P3.10.3-6: Fails closed on malformed, prototype-polluted, accessor, circular JS, and frozen inputs', () => {
  assert.equal(validateAndAnalyzeDependencyGraph(null).ok, false);
  assert.equal(validateAndAnalyzeDependencyGraph('bad').ok, false);

  const polluted = JSON.parse(
    JSON.stringify(buildCanonicalDistrovaDependencyGraph()).replace(
      '{',
      '{"__proto__":{"pwned":true},',
    ),
  );
  const pollutedRes = validateAndAnalyzeDependencyGraph(polluted);
  assert.equal(pollutedRes.ok, false);
  assert.equal(
    hasFinding(pollutedRes.findings, DependencyGraphFindingCode.PrototypePollutionKey),
    true,
  );

  const withAccessor: Record<string, unknown> = { ...cloneCanonical() };
  Object.defineProperty(withAccessor, 'graphVersion', {
    enumerable: true,
    get() {
      return DOMAIN_DEPENDENCY_GRAPH_VERSION;
    },
  });
  const accessorRes = validateAndAnalyzeDependencyGraph(withAccessor);
  assert.equal(accessorRes.ok, false);
  assert.equal(
    hasFinding(accessorRes.findings, DependencyGraphFindingCode.UnsafeObjectStructure),
    true,
  );

  const circular: Record<string, unknown> = { ...cloneCanonical() };
  circular.self = circular;
  const circularRes = validateAndAnalyzeDependencyGraph(circular);
  assert.equal(circularRes.ok, false);
  assert.equal(
    hasFinding(circularRes.findings, DependencyGraphFindingCode.UnsafeObjectStructure),
    true,
  );

  // Frozen canonical input must succeed without mutating caller input
  const frozen = Object.freeze(cloneCanonical());
  const frozenRes = validateAndAnalyzeDependencyGraph(frozen);
  assert.equal(frozenRes.ok, true);
});

test('P3.10.3-7: Runtime purity scan on domainDependencyGraph.ts reports zero forbidden APIs', () => {
  const src = fs.readFileSync(path.resolve('src/shared/domainDependencyGraph.ts'), 'utf8');
  const lines = src.split('\n');
  let inBlock = false;
  const codeLines: string[] = [];
  for (const rawLine of lines) {
    let l = rawLine;
    if (inBlock) {
      const end = l.indexOf('*/');
      if (end === -1) continue;
      l = l.slice(end + 2);
      inBlock = false;
    }
    while (true) {
      const bs = l.indexOf('/*');
      const ls = l.indexOf('//');
      if (bs !== -1 && (ls === -1 || bs < ls)) {
        const be = l.indexOf('*/', bs + 2);
        if (be === -1) {
          inBlock = true;
          l = l.slice(0, bs);
          break;
        }
        l = l.slice(0, bs) + l.slice(be + 2);
      } else if (ls !== -1) {
        l = l.slice(0, ls);
        break;
      } else break;
    }
    codeLines.push(l);
  }
  const executable = codeLines.join('\n');
  for (const banned of [
    'Date.now(',
    'new Date(',
    'Math.random(',
    '.localeCompare(',
    'process.env',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'node:fs',
    'node:http',
    'express',
    'fetch(',
    'parseFloat(',
    'Math.round(',
    'Math.floor(',
  ]) {
    assert.equal(executable.includes(banned), false, `Forbidden runtime token found: ${banned}`);
  }
});

test('P3.10.3-8: Regression checks for OBS-P3713-01, OBS-P3713-02, and OBS-P3713-03 (honestly classified OPEN)', () => {
  const obsById = new Map(HISTORICAL_OBSERVATIONS.map((o) => [o.id, o]));

  // OBS-P3713-01: Type-only static cycle erased at runtime
  const obs01 = obsById.get('OBS-P3713-01');
  assert.ok(obs01);
  assert.equal(obs01.classification, 'TYPE_ONLY_DEPENDENCY_CYCLE');
  assert.equal(obs01.status, 'OPEN_UNRESOLVED_NON_RUNTIME');
  assert.equal(obs01.runtimeImpact, 'ERASED_AT_RUNTIME');
  assert.equal(obs01.fixedByP3103, false);

  const inventorySrc = fs.readFileSync(path.resolve('src/shared/inventory.ts'), 'utf8');
  const batchSrc = fs.readFileSync(path.resolve('src/shared/batchInventory.ts'), 'utf8');
  const warehouseSrc = fs.readFileSync(path.resolve('src/shared/warehouse.ts'), 'utf8');
  assert.match(inventorySrc, /import type\s*\{[^}]*WarehouseAttributionRef[^}]*\}\s*from '\.\/warehouse\.ts'/);
  assert.match(batchSrc, /from '\.\/inventory\.ts'/);
  assert.match(warehouseSrc, /from '\.\/batchInventory\.ts'/);

  const canonicalRes = validateAndAnalyzeDependencyGraph(buildCanonicalDistrovaDependencyGraph());
  assert.equal(canonicalRes.runtimeCycles.length, 0);
  assert.equal(canonicalRes.typeOnlyCycles.length, 1);
  assert.equal(canonicalRes.typeOnlyCycles[0].kind, 'TYPE_ONLY_CYCLE');
  assert.equal(
    hasFinding(canonicalRes.findings, DependencyGraphFindingCode.TypeOnlyDependencyCycle),
    true,
  );
  assert.equal(
    hasFinding(canonicalRes.findings, DependencyGraphFindingCode.CircularDependency),
    false,
  );

  // OBS-P3713-02: Incomplete package.json scripts.test coverage (NOT fixed by P3.10.3)
  const obs02 = obsById.get('OBS-P3713-02');
  assert.ok(obs02);
  assert.equal(obs02.classification, 'INCOMPLETE_TEST_SCRIPT_COVERAGE');
  assert.equal(obs02.status, 'OPEN_UNRESOLVED');
  assert.equal(obs02.fixedByP3103, false);
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    scripts?: { test?: string };
  };
  const testScript = pkg.scripts?.test ?? '';
  const allTestFiles = fs.readdirSync(path.resolve('tests')).filter((f) => f.endsWith('.test.ts'));
  const coveredFiles = allTestFiles.filter((f) => testScript.includes(f));
  assert.ok(coveredFiles.length < allTestFiles.length);
  assert.equal(coveredFiles.length, 23);

  // OBS-P3713-03: P3.7.12 HTTP mounting absence (NOT fixed by P3.10.3)
  const obs03 = obsById.get('OBS-P3713-03');
  assert.ok(obs03);
  assert.equal(obs03.classification, 'UNMOUNTED_HTTP_CAPABILITY');
  assert.equal(obs03.status, 'OPEN_UNRESOLVED');
  assert.equal(obs03.fixedByP3103, false);
  const distRouter = fs.readFileSync(
    path.resolve('server/modules/core-distribution/inventory/distributionSecurityRouter.ts'),
    'utf8',
  );
  const serverApp = fs.readFileSync(path.resolve('server/app.ts'), 'utf8');
  assert.equal(distRouter.includes('distributionReconciliationRecoveryKpi'), false);
  assert.equal(serverApp.includes('distributionReconciliationRecoveryKpi'), false);
});
