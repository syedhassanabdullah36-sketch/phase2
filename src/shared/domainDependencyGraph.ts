/**
 * DISTROVA — P3.10.3 Pure, Deterministic, Non-Persistent Dependency & Authority Graph.
 *
 * Builds on P3.10.2 (`p3.10.2.v1`) without modifying any P3.3–P3.9 domain engine
 * or `src/shared/crossDomainIntegrationContracts.ts`.
 *
 * STRICT BOUNDARIES:
 * - Pure, deterministic, read-only, non-persistent graph representation and validator.
 * - Distinguishes authoritative owners, consumers, advisory providers,
 *   integration-only contracts, and unverified/unsupported dependencies.
 * - Separates runtime value-edge cycles from erased TypeScript `import type` cycles
 *   (specifically preserving historical observation `OBS-P3713-01` honestly).
 * - Preserves `OBS-P3713-01`, `OBS-P3713-02`, and `OBS-P3713-03` as OPEN/UNRESOLVED
 *   without claiming this graph fixes test-runner or HTTP-mounting defects.
 * - Zero `Date.now()`, zero `new Date()`, zero `Math.random()`, zero `.localeCompare()`,
 *   zero floating-point financial math, zero `process.env`, zero fs/network/DB access.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  INTEGRATED_DOMAIN_AUTHORITIES,
  PRESERVED_OPEN_BLOCKERS,
  UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
  IntegrationSourceDomain,
  type CrossDomainIntegrationNonClaims,
} from './crossDomainIntegrationContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';

// ---------------------------------------------------------------------------
// 1. Version, Bounds & Non-Claims
// ---------------------------------------------------------------------------

export const DOMAIN_DEPENDENCY_GRAPH_VERSION = 'p3.10.3.v1' as const;
export const MAX_GRAPH_NODES = 200 as const;
export const MAX_GRAPH_EDGES = 500 as const;
export const MAX_GRAPH_AUTHORITY_ASSIGNMENTS = 100 as const;
export const MAX_GRAPH_FINDINGS = 200 as const;
export const MAX_GRAPH_NESTING_DEPTH = 10 as const;
export const MAX_GRAPH_TOTAL_NODES = 5_000 as const;
export const MAX_GRAPH_TEXT_LENGTH = 512 as const;
export const MAX_GRAPH_DETECTED_CYCLES = 50 as const;

export interface DomainDependencyGraphNonClaims extends CrossDomainIntegrationNonClaims {
  readonly fixesTestScriptCoverageObsP371302: false;
  readonly mountsP3712HttpRoutesObsP371303: false;
  readonly resolvesTypeOnlyCycleObsP371301: false;
  readonly verifiesOriginalRoadmapAuthority: false;
}

export const DOMAIN_DEPENDENCY_GRAPH_NON_CLAIMS: DomainDependencyGraphNonClaims = Object.freeze({
  ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  fixesTestScriptCoverageObsP371302: false,
  mountsP3712HttpRoutesObsP371303: false,
  resolvesTypeOnlyCycleObsP371301: false,
  verifiesOriginalRoadmapAuthority: false,
});

// ---------------------------------------------------------------------------
// 2. Domain Model, Roles & Authority Registry
// ---------------------------------------------------------------------------

export enum GraphDomainId {
  P33StockLedger = 'P3_3_STOCK_LEDGER',
  P34BatchFefo = 'P3_4_BATCH_FEFO',
  P35Reservation = 'P3_5_RESERVATION',
  P36Warehouse = 'P3_6_WAREHOUSE',
  P37Distribution = 'P3_7_DISTRIBUTION',
  P38Intelligence = 'P3_8_INTELLIGENCE',
  P39CostIntelligence = 'P3_9_COST_INTELLIGENCE',
  P3102IntegrationContract = 'P3_10_2_INTEGRATION_CONTRACT',
}

export type DomainNodeRole =
  | 'AUTHORITATIVE_OWNER'
  | 'CONSUMER'
  | 'ADVISORY_PROVIDER'
  | 'INTEGRATION_ONLY_CONTRACT'
  | 'UNVERIFIED_DEPENDENCY'
  | 'UNSUPPORTED_DEPENDENCY';

export type DependencyEdgeClassification =
  | 'VALUE_IMPORT'
  | 'TYPE_ONLY_IMPORT'
  | 'CONTRACT_REFERENCE'
  | 'ADVISORY_CONSUMPTION'
  | 'SECURITY_BOUNDARY_REUSE'
  | 'UNVERIFIED_LINK'
  | 'UNSUPPORTED_LINK';

export type DependencyRequirement = 'REQUIRED' | 'OPTIONAL' | 'UNVERIFIED';

export type AuthorityStatus = 'AUTHORITATIVE' | 'READ_ONLY_NON_POSTING' | 'CONTRACT_ONLY';

/**
 * Acyclic architectural layer ranking for cross-domain dependency direction checks.
 * Lower layers must not runtime value-import higher layers.
 */
export const DOMAIN_LAYER_RANK: Readonly<Record<GraphDomainId, number>> = Object.freeze({
  [GraphDomainId.P33StockLedger]: 1,
  [GraphDomainId.P34BatchFefo]: 2,
  [GraphDomainId.P35Reservation]: 3,
  [GraphDomainId.P36Warehouse]: 4,
  [GraphDomainId.P37Distribution]: 5,
  [GraphDomainId.P38Intelligence]: 6,
  [GraphDomainId.P39CostIntelligence]: 7,
  [GraphDomainId.P3102IntegrationContract]: 8,
});

export const SUPPORTED_DOMAIN_CONTRACT_VERSIONS: Readonly<Record<GraphDomainId, readonly string[]>> =
  Object.freeze({
    [GraphDomainId.P33StockLedger]: Object.freeze(['p3.3.v1']),
    [GraphDomainId.P34BatchFefo]: Object.freeze(['p3.4.v1']),
    [GraphDomainId.P35Reservation]: Object.freeze(['p3.5.v1']),
    [GraphDomainId.P36Warehouse]: Object.freeze(['p3.6.v1']),
    [GraphDomainId.P37Distribution]: Object.freeze(['p3.7.v1', 'p3.7.12.v1']),
    [GraphDomainId.P38Intelligence]: Object.freeze([
      'p3.8.2.v1',
      'p3.8.4.v1',
      'p3.8.5.v1',
      'p3.8.6.v1',
      'p3.8.7.v1',
      'p3.8.8.v1',
      'p3.8.9.v1',
    ]),
    [GraphDomainId.P39CostIntelligence]: Object.freeze([
      'p3.9.2.v1',
      'p3.9.3.v1',
      'p3.9.4.v1',
      'p3.9.5.v1',
      'p3.9.6.v1',
      'p3.9.7.v1',
      'p3.9.8.v1',
      'p3.9.9.v1',
      'p3.9.10.v1',
    ]),
    [GraphDomainId.P3102IntegrationContract]: Object.freeze([
      CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
    ]),
  });

export interface CanonicalAuthorityDefinition {
  readonly authorityKey: string;
  readonly ownerDomain: GraphDomainId;
  readonly authoritativeModule: string;
  readonly scopeSummary: string;
  readonly authorityStatus: AuthorityStatus;
}

export const CANONICAL_DOMAIN_AUTHORITIES: readonly CanonicalAuthorityDefinition[] = Object.freeze([
  Object.freeze({
    authorityKey: 'stock_ledger_posting_and_reversal',
    ownerDomain: GraphDomainId.P33StockLedger,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P33StockLedger],
    scopeSummary: 'StockLedgerService and inventory posting/reversal.',
    authorityStatus: 'AUTHORITATIVE',
  }),
  Object.freeze({
    authorityKey: 'batch_identity_and_physical_fefo',
    ownerDomain: GraphDomainId.P34BatchFefo,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P34BatchFefo],
    scopeSummary: 'Batch identity, physical FEFO ordering, and expiry intelligence.',
    authorityStatus: 'AUTHORITATIVE',
  }),
  Object.freeze({
    authorityKey: 'reservation_lifecycle_and_allocation',
    ownerDomain: GraphDomainId.P35Reservation,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P35Reservation],
    scopeSummary: 'Reservation allocation, lifecycle service, and commitment records.',
    authorityStatus: 'AUTHORITATIVE',
  }),
  Object.freeze({
    authorityKey: 'warehouse_identity_and_availability',
    ownerDomain: GraphDomainId.P36Warehouse,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P36Warehouse],
    scopeSummary: 'Warehouse identity, projections, and availability planning.',
    authorityStatus: 'AUTHORITATIVE',
  }),
  Object.freeze({
    authorityKey: 'distribution_transfer_and_custody',
    ownerDomain: GraphDomainId.P37Distribution,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P37Distribution],
    scopeSummary: 'Distribution, transfer execution, receiving inspection, custody, and recovery KPIs.',
    authorityStatus: 'READ_ONLY_NON_POSTING',
  }),
  Object.freeze({
    authorityKey: 'read_only_inventory_intelligence',
    ownerDomain: GraphDomainId.P38Intelligence,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P38Intelligence],
    scopeSummary: 'Read-only, caller-supplied advisory inventory intelligence.',
    authorityStatus: 'READ_ONLY_NON_POSTING',
  }),
  Object.freeze({
    authorityKey: 'non_persistent_cost_and_valuation_intelligence',
    ownerDomain: GraphDomainId.P39CostIntelligence,
    authoritativeModule: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P39CostIntelligence],
    scopeSummary: 'Non-persistent read-only valuation, COGS, margin, and returns cost intelligence.',
    authorityStatus: 'READ_ONLY_NON_POSTING',
  }),
  Object.freeze({
    authorityKey: 'cross_domain_integration_contract_envelope',
    ownerDomain: GraphDomainId.P3102IntegrationContract,
    authoritativeModule: 'src/shared/crossDomainIntegrationContracts.ts',
    scopeSummary: 'Cross-domain integration contract envelope only (`p3.10.2.v1`); zero domain engine replacement.',
    authorityStatus: 'CONTRACT_ONLY',
  }),
]);

// ---------------------------------------------------------------------------
// 3. Historical Observations (Explicitly Preserved, Never Auto-Resolved)
// ---------------------------------------------------------------------------

export type HistoricalObservationId = 'OBS-P3713-01' | 'OBS-P3713-02' | 'OBS-P3713-03';

export interface HistoricalObservationRecord {
  readonly id: HistoricalObservationId;
  readonly classification:
    | 'TYPE_ONLY_DEPENDENCY_CYCLE'
    | 'INCOMPLETE_TEST_SCRIPT_COVERAGE'
    | 'UNMOUNTED_HTTP_CAPABILITY';
  readonly status: 'OPEN_UNRESOLVED_NON_RUNTIME' | 'OPEN_UNRESOLVED';
  readonly runtimeImpact: 'ERASED_AT_RUNTIME' | 'CI_COVERAGE_GAP' | 'HTTP_EXPOSURE_GAP';
  readonly fixedByP3103: false;
  readonly affectedPaths: readonly string[];
  readonly evidenceNote: string;
}

export const HISTORICAL_OBSERVATIONS: readonly HistoricalObservationRecord[] = Object.freeze([
  Object.freeze({
    id: 'OBS-P3713-01',
    classification: 'TYPE_ONLY_DEPENDENCY_CYCLE',
    status: 'OPEN_UNRESOLVED_NON_RUNTIME',
    runtimeImpact: 'ERASED_AT_RUNTIME',
    fixedByP3103: false,
    affectedPaths: Object.freeze([
      'src/shared/batchInventory.ts',
      'src/shared/inventory.ts',
      'src/shared/warehouse.ts',
    ]),
    evidenceNote:
      'Verified static import cycle batchInventory.ts -> inventory.ts -> warehouse.ts -> batchInventory.ts; inventory.ts:50 uses `import type` so the edge is erased at runtime.',
  }),
  Object.freeze({
    id: 'OBS-P3713-02',
    classification: 'INCOMPLETE_TEST_SCRIPT_COVERAGE',
    status: 'OPEN_UNRESOLVED',
    runtimeImpact: 'CI_COVERAGE_GAP',
    fixedByP3103: false,
    affectedPaths: Object.freeze(['package.json', 'tests/']),
    evidenceNote:
      'package.json scripts.test covers only 23 test files while 88+ *.test.ts files exist on disk. P3.10.3 does not modify package.json.',
  }),
  Object.freeze({
    id: 'OBS-P3713-03',
    classification: 'UNMOUNTED_HTTP_CAPABILITY',
    status: 'OPEN_UNRESOLVED',
    runtimeImpact: 'HTTP_EXPOSURE_GAP',
    fixedByP3103: false,
    affectedPaths: Object.freeze([
      'server/modules/core-distribution/inventory/distributionReconciliationRecoveryKpi.ts',
      'server/modules/core-distribution/inventory/distributionSecurityRouter.ts',
      'server/app.ts',
    ]),
    evidenceNote:
      'distributionReconciliationRecoveryKpi.ts is not imported by distributionSecurityRouter.ts or server/app.ts. P3.10.3 does not mount HTTP routes.',
  }),
]);

// ---------------------------------------------------------------------------
// 4. Finding Codes & Graph Types
// ---------------------------------------------------------------------------

export enum DependencyGraphFindingCode {
  MalformedInput = 'DDG_MALFORMED_INPUT',
  UnsafeObjectStructure = 'DDG_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'DDG_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'DDG_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'DDG_COLLECTION_LIMIT_EXCEEDED',
  UnsupportedGraphVersion = 'DDG_UNSUPPORTED_GRAPH_VERSION',
  InvalidIdentifier = 'DDG_INVALID_IDENTIFIER',
  InvalidDomainId = 'DDG_INVALID_DOMAIN_ID',
  InvalidNodeRole = 'DDG_INVALID_NODE_ROLE',
  InvalidEdgeClassification = 'DDG_INVALID_EDGE_CLASSIFICATION',
  InvalidRequirement = 'DDG_INVALID_REQUIREMENT',
  DuplicateNodeId = 'DDG_DUPLICATE_NODE_ID',
  DuplicateEdgeId = 'DDG_DUPLICATE_EDGE_ID',
  DuplicateAuthorityKey = 'DDG_DUPLICATE_AUTHORITY_KEY',
  MissingSourceNode = 'DDG_MISSING_SOURCE_NODE',
  MissingTargetNode = 'DDG_MISSING_TARGET_NODE',
  SelfDependency = 'DDG_SELF_DEPENDENCY',
  CircularDependency = 'DDG_CIRCULAR_DEPENDENCY',
  TypeOnlyDependencyCycle = 'DDG_TYPE_ONLY_DEPENDENCY_CYCLE',
  UnsupportedContractVersion = 'DDG_UNSUPPORTED_CONTRACT_VERSION',
  UnsupportedEdge = 'DDG_UNSUPPORTED_EDGE',
  UnverifiedEdge = 'DDG_UNVERIFIED_EDGE',
  AuthorityOwnershipConflict = 'DDG_AUTHORITY_OWNERSHIP_CONFLICT',
  UnauthorizedAuthorityReplacement = 'DDG_UNAUTHORIZED_AUTHORITY_REPLACEMENT',
  InvalidDependencyDirection = 'DDG_INVALID_DEPENDENCY_DIRECTION',
  MissingSourceReference = 'DDG_MISSING_SOURCE_REFERENCE',
}

export type DependencyGraphFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface DependencyGraphFinding {
  readonly code: DependencyGraphFindingCode;
  readonly severity: DependencyGraphFindingSeverity;
  readonly target: string;
  readonly explanation: string;
  readonly relatedIds: readonly string[];
}

export interface RawGraphNode {
  readonly nodeId: string;
  readonly domain: GraphDomainId | string;
  readonly role: DomainNodeRole | string;
  readonly modulePath: string;
  readonly contractVersion?: string | null;
  readonly isReadOnly: boolean;
  readonly description?: string | null;
  readonly verifiedOnDisk?: boolean;
}

export interface NormalizedGraphNode {
  readonly nodeId: string;
  readonly domain: GraphDomainId;
  readonly role: DomainNodeRole;
  readonly modulePath: string;
  readonly contractVersion: string | null;
  readonly isReadOnly: boolean;
  readonly description: string | null;
  readonly verifiedOnDisk: boolean;
}

export interface RawGraphEdge {
  readonly edgeId: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly classification: DependencyEdgeClassification | string;
  readonly requirement: DependencyRequirement | string;
  readonly sourceRef: string;
  readonly targetRef: string;
  readonly contractVersion?: string | null;
  readonly verified: boolean;
  readonly notes?: string | null;
}

export interface NormalizedGraphEdge {
  readonly edgeId: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly classification: DependencyEdgeClassification;
  readonly requirement: DependencyRequirement;
  readonly sourceRef: string;
  readonly targetRef: string;
  readonly contractVersion: string | null;
  readonly verified: boolean;
  readonly notes: string | null;
}

export interface RawAuthorityAssignment {
  readonly authorityKey: string;
  readonly ownerDomain: GraphDomainId | string;
  readonly ownerNodeId: string;
  readonly authorityStatus: AuthorityStatus | string;
  readonly replacesAuthority?: boolean;
  readonly replacesDomain?: GraphDomainId | string | null;
  readonly evidenceRef: string;
}

export interface NormalizedAuthorityAssignment {
  readonly authorityKey: string;
  readonly ownerDomain: GraphDomainId;
  readonly ownerNodeId: string;
  readonly authorityStatus: AuthorityStatus;
  readonly replacesAuthority: boolean;
  readonly replacesDomain: GraphDomainId | null;
  readonly evidenceRef: string;
}

export interface RawDomainDependencyGraph {
  readonly graphVersion: string;
  readonly nodes: readonly RawGraphNode[];
  readonly edges: readonly RawGraphEdge[];
  readonly authorityAssignments: readonly RawAuthorityAssignment[];
}

export interface NormalizedDomainDependencyGraph {
  readonly graphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly nodes: readonly NormalizedGraphNode[];
  readonly edges: readonly NormalizedGraphEdge[];
  readonly authorityAssignments: readonly NormalizedAuthorityAssignment[];
}

export interface DetectedCycle {
  readonly kind: 'RUNTIME_VALUE_CYCLE' | 'TYPE_ONLY_CYCLE';
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
}

export interface DomainDependencyGraphAnalysis {
  readonly ok: boolean;
  readonly graph: NormalizedDomainDependencyGraph | null;
  readonly findings: readonly DependencyGraphFinding[];
  readonly truncatedFindingCount: number;
  readonly runtimeCycles: readonly DetectedCycle[];
  readonly typeOnlyCycles: readonly DetectedCycle[];
  readonly topologicalOrder: readonly string[] | null;
  readonly authorityOwnersByKey: Readonly<Record<string, GraphDomainId>>;
  readonly observations: readonly HistoricalObservationRecord[];
  readonly unsupportedSourceGaps: readonly string[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: DomainDependencyGraphNonClaims;
}

// ---------------------------------------------------------------------------
// 5. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const SAFE_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

const VALID_DOMAINS = new Set<string>(Object.values(GraphDomainId));
const VALID_ROLES = new Set<string>([
  'AUTHORITATIVE_OWNER',
  'CONSUMER',
  'ADVISORY_PROVIDER',
  'INTEGRATION_ONLY_CONTRACT',
  'UNVERIFIED_DEPENDENCY',
  'UNSUPPORTED_DEPENDENCY',
]);
const VALID_EDGE_CLASSIFICATIONS = new Set<string>([
  'VALUE_IMPORT',
  'TYPE_ONLY_IMPORT',
  'CONTRACT_REFERENCE',
  'ADVISORY_CONSUMPTION',
  'SECURITY_BOUNDARY_REUSE',
  'UNVERIFIED_LINK',
  'UNSUPPORTED_LINK',
]);
const VALID_REQUIREMENTS = new Set<string>(['REQUIRED', 'OPTIONAL', 'UNVERIFIED']);
const VALID_AUTHORITY_STATUSES = new Set<string>([
  'AUTHORITATIVE',
  'READ_ONLY_NON_POSTING',
  'CONTRACT_ONLY',
]);

const CANONICAL_AUTHORITY_BY_KEY = new Map<string, CanonicalAuthorityDefinition>(
  CANONICAL_DOMAIN_AUTHORITIES.map((d) => [d.authorityKey, d]),
);

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const seen = new WeakSet<object>();
  const walk = (target: object): void => {
    if (seen.has(target)) return;
    seen.add(target);
    if (!Object.isFrozen(target)) Object.freeze(target);
    const keys = Object.keys(target);
    for (let i = 0; i < keys.length; i += 1) {
      const child = (target as Record<string, unknown>)[keys[i]];
      if (child !== null && typeof child === 'object') walk(child);
    }
  };
  walk(value as unknown as object);
  return value;
}

function validateSafeText(raw: unknown, maxLen = MAX_GRAPH_TEXT_LENGTH): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > maxLen) return null;
  if (raw !== raw.trim()) return null;
  if (CONTROL_CHAR_RE.test(raw)) return null;
  return raw;
}

function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!SAFE_ID_RE.test(raw)) return null;
  return raw;
}

function validateSafePath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!SAFE_PATH_RE.test(raw) || raw.includes('..')) return null;
  return raw;
}

interface FindingCollector {
  readonly list: DependencyGraphFinding[];
  truncated: number;
  add: (
    code: DependencyGraphFindingCode,
    severity: DependencyGraphFindingSeverity,
    target: string,
    explanation: string,
    relatedIds?: readonly string[],
  ) => void;
}

function createFindingCollector(): FindingCollector {
  const list: DependencyGraphFinding[] = [];
  const collector: FindingCollector = {
    list,
    truncated: 0,
    add(code, severity, target, explanation, relatedIds = []) {
      if (list.length >= MAX_GRAPH_FINDINGS) {
        collector.truncated += 1;
        return;
      }
      list.push(
        Object.freeze({
          code,
          severity,
          target,
          explanation,
          relatedIds: Object.freeze([...relatedIds]),
        }),
      );
    },
  };
  return collector;
}

function inspectObjectSafety(root: unknown, collector: FindingCollector): boolean {
  let ok = true;
  let totalNodes = 0;
  const activeStack = new WeakSet<object>();

  const visit = (value: unknown, path: string, depth: number): void => {
    totalNodes += 1;
    if (totalNodes > MAX_GRAPH_TOTAL_NODES) {
      collector.add(
        DependencyGraphFindingCode.StructureLimitExceeded,
        'critical',
        path,
        `Graph input exceeds MAX_GRAPH_TOTAL_NODES (${MAX_GRAPH_TOTAL_NODES}).`,
      );
      ok = false;
      return;
    }
    if (depth > MAX_GRAPH_NESTING_DEPTH) {
      collector.add(
        DependencyGraphFindingCode.StructureLimitExceeded,
        'critical',
        path,
        `Graph input exceeds MAX_GRAPH_NESTING_DEPTH (${MAX_GRAPH_NESTING_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(
          DependencyGraphFindingCode.UnsafeObjectStructure,
          'critical',
          path,
          `Disallowed primitive type (${typeof value}) encountered in graph input.`,
        );
        ok = false;
      }
      return;
    }
    const obj = value as object;
    if (activeStack.has(obj)) {
      collector.add(
        DependencyGraphFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        'Circular JavaScript object reference detected in graph input.',
      );
      ok = false;
      return;
    }
    if (Array.isArray(obj)) {
      activeStack.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(
            DependencyGraphFindingCode.UnsafeObjectStructure,
            'critical',
            `${path}[${i}]`,
            'Accessor property disallowed in graph input array.',
          );
          ok = false;
          continue;
        }
        visit(obj[i], `${path}[${i}]`, depth + 1);
      }
      activeStack.delete(obj);
      return;
    }
    if (!isPlainObject(obj)) {
      collector.add(
        DependencyGraphFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        'Only plain objects and arrays are permitted in graph input.',
      );
      ok = false;
      return;
    }
    activeStack.add(obj);
    const keys = Object.getOwnPropertyNames(obj).sort(compareAscii);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
        collector.add(
          DependencyGraphFindingCode.PrototypePollutionKey,
          'critical',
          `${path}.${k}`,
          `Forbidden prototype-pollution key "${k}" rejected.`,
        );
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        collector.add(
          DependencyGraphFindingCode.UnsafeObjectStructure,
          'critical',
          `${path}.${k}`,
          `Accessor property "${k}" disallowed in graph input.`,
        );
        ok = false;
        continue;
      }
      visit(obj[k], `${path}.${k}`, depth + 1);
    }
    activeStack.delete(obj);
  };

  visit(root, '$', 0);
  return ok;
}

// ---------------------------------------------------------------------------
// 6. Deterministic Iterative Cycle Detection & Topological Sort
// ---------------------------------------------------------------------------

function canonicalizeCycleKey(nodeIds: readonly string[]): string {
  // Cycle array does NOT repeat closing node when rotating
  let best = 0;
  for (let i = 1; i < nodeIds.length; i += 1) {
    if (compareAscii(nodeIds[i], nodeIds[best]) < 0) best = i;
  }
  const rotated: string[] = [];
  for (let i = 0; i < nodeIds.length; i += 1) {
    rotated.push(nodeIds[(best + i) % nodeIds.length]);
  }
  return rotated.join('->');
}

function detectDirectedCycles(
  nodeIds: readonly string[],
  edges: readonly NormalizedGraphEdge[],
  includeTypeOnly: boolean,
): readonly DetectedCycle[] {
  const adj = new Map<string, NormalizedGraphEdge[]>();
  const sortedNodes = [...nodeIds].sort(compareAscii);
  for (let i = 0; i < sortedNodes.length; i += 1) {
    adj.set(sortedNodes[i], []);
  }
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (!includeTypeOnly && e.classification === 'TYPE_ONLY_IMPORT') continue;
    if (e.fromNodeId === e.toNodeId) continue; // Handled explicitly as SelfDependency
    const bucket = adj.get(e.fromNodeId);
    if (bucket && adj.has(e.toNodeId)) {
      bucket.push(e);
    }
  }
  for (const bucket of adj.values()) {
    bucket.sort((a, b) => compareAscii(a.toNodeId, b.toNodeId) || compareAscii(a.edgeId, b.edgeId));
  }

  const edgeById = new Map<string, NormalizedGraphEdge>();
  for (let i = 0; i < edges.length; i += 1) edgeById.set(edges[i].edgeId, edges[i]);

  // 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map<string, 0 | 1 | 2>();
  for (let i = 0; i < sortedNodes.length; i += 1) color.set(sortedNodes[i], 0);

  const seenCycleKeys = new Set<string>();
  const cycles: DetectedCycle[] = [];

  for (let s = 0; s < sortedNodes.length; s += 1) {
    const start = sortedNodes[s];
    if (color.get(start) !== 0) continue;

    const stack: { node: string; nextIdx: number; viaEdgeId: string | null }[] = [
      { node: start, nextIdx: 0, viaEdgeId: null },
    ];
    color.set(start, 1);

    while (stack.length > 0 && cycles.length < MAX_GRAPH_DETECTED_CYCLES) {
      const top = stack[stack.length - 1];
      const outgoing = adj.get(top.node) ?? [];
      if (top.nextIdx >= outgoing.length) {
        color.set(top.node, 2);
        stack.pop();
        continue;
      }
      const edge = outgoing[top.nextIdx];
      top.nextIdx += 1;
      const targetColor = color.get(edge.toNodeId) ?? 2;

      if (targetColor === 0) {
        color.set(edge.toNodeId, 1);
        stack.push({ node: edge.toNodeId, nextIdx: 0, viaEdgeId: edge.edgeId });
      } else if (targetColor === 1) {
        const idx = stack.findIndex((frame) => frame.node === edge.toNodeId);
        if (idx !== -1) {
          const cycleNodesNoClose: string[] = [];
          const cycleEdges: string[] = [];
          for (let k = idx; k < stack.length; k += 1) {
            cycleNodesNoClose.push(stack[k].node);
            if (k > idx && stack[k].viaEdgeId !== null) {
              cycleEdges.push(stack[k].viaEdgeId as string);
            }
          }
          cycleEdges.push(edge.edgeId);

          const key = canonicalizeCycleKey(cycleNodesNoClose);
          if (!seenCycleKeys.has(key)) {
            seenCycleKeys.add(key);
            const hasTypeOnlyEdge = cycleEdges.some(
              (id) => edgeById.get(id)?.classification === 'TYPE_ONLY_IMPORT',
            );
            cycles.push(
              Object.freeze({
                kind: hasTypeOnlyEdge ? 'TYPE_ONLY_CYCLE' : 'RUNTIME_VALUE_CYCLE',
                nodeIds: Object.freeze([...cycleNodesNoClose, edge.toNodeId]),
                edgeIds: Object.freeze(cycleEdges),
              }),
            );
          }
        }
      }
    }
  }

  cycles.sort((a, b) => compareAscii(a.nodeIds.join('->'), b.nodeIds.join('->')));
  return Object.freeze(cycles);
}

function computeTopologicalOrder(
  nodeIds: readonly string[],
  edges: readonly NormalizedGraphEdge[],
): readonly string[] | null {
  const sortedNodes = [...nodeIds].sort(compareAscii);
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (let i = 0; i < sortedNodes.length; i += 1) {
    inDegree.set(sortedNodes[i], 0);
    outgoing.set(sortedNodes[i], []);
  }
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e.classification === 'TYPE_ONLY_IMPORT') continue;
    if (e.fromNodeId === e.toNodeId) return null;
    if (!inDegree.has(e.fromNodeId) || !inDegree.has(e.toNodeId)) continue;
    outgoing.get(e.fromNodeId)?.push(e.toNodeId);
    inDegree.set(e.toNodeId, (inDegree.get(e.toNodeId) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (let i = 0; i < sortedNodes.length; i += 1) {
    if (inDegree.get(sortedNodes[i]) === 0) queue.push(sortedNodes[i]);
  }
  const order: string[] = [];
  while (queue.length > 0) {
    queue.sort(compareAscii);
    const current = queue.shift() as string;
    order.push(current);
    const targets = outgoing.get(current) ?? [];
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i];
      const next = (inDegree.get(t) ?? 0) - 1;
      inDegree.set(t, next);
      if (next === 0) queue.push(t);
    }
  }
  return order.length === sortedNodes.length ? Object.freeze(order) : null;
}

// ---------------------------------------------------------------------------
// 7. Fail-Closed Validator & Analyzer
// ---------------------------------------------------------------------------

function failResult(
  collector: FindingCollector,
  authorityOwnersByKey: Record<string, GraphDomainId> = {},
): DomainDependencyGraphAnalysis {
  return deepFreeze({
    ok: false,
    graph: null,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    runtimeCycles: [],
    typeOnlyCycles: [],
    topologicalOrder: null,
    authorityOwnersByKey,
    observations: HISTORICAL_OBSERVATIONS,
    unsupportedSourceGaps: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: DOMAIN_DEPENDENCY_GRAPH_NON_CLAIMS,
  });
}

export function validateAndAnalyzeDependencyGraph(raw: unknown): DomainDependencyGraphAnalysis {
  const collector = createFindingCollector();

  if (!isPlainObject(raw)) {
    collector.add(
      DependencyGraphFindingCode.MalformedInput,
      'critical',
      '$',
      'Dependency graph input must be a plain object.',
    );
    return failResult(collector);
  }

  if (!inspectObjectSafety(raw, collector)) {
    return failResult(collector);
  }

  // 1. Version
  if (raw.graphVersion !== DOMAIN_DEPENDENCY_GRAPH_VERSION) {
    collector.add(
      DependencyGraphFindingCode.UnsupportedGraphVersion,
      'critical',
      'graphVersion',
      `Unsupported graphVersion; expected "${DOMAIN_DEPENDENCY_GRAPH_VERSION}".`,
    );
  }

  // 2. Collection presence & limits
  if (!Array.isArray(raw.nodes)) {
    collector.add(
      DependencyGraphFindingCode.MalformedInput,
      'critical',
      'nodes',
      'nodes must be an array.',
    );
    return failResult(collector);
  }
  if (!Array.isArray(raw.edges)) {
    collector.add(
      DependencyGraphFindingCode.MalformedInput,
      'critical',
      'edges',
      'edges must be an array.',
    );
    return failResult(collector);
  }
  if (!Array.isArray(raw.authorityAssignments)) {
    collector.add(
      DependencyGraphFindingCode.MalformedInput,
      'critical',
      'authorityAssignments',
      'authorityAssignments must be an array.',
    );
    return failResult(collector);
  }

  if (raw.nodes.length > MAX_GRAPH_NODES) {
    collector.add(
      DependencyGraphFindingCode.CollectionLimitExceeded,
      'critical',
      'nodes',
      `nodes count exceeds MAX_GRAPH_NODES (${MAX_GRAPH_NODES}).`,
    );
    return failResult(collector);
  }
  if (raw.edges.length > MAX_GRAPH_EDGES) {
    collector.add(
      DependencyGraphFindingCode.CollectionLimitExceeded,
      'critical',
      'edges',
      `edges count exceeds MAX_GRAPH_EDGES (${MAX_GRAPH_EDGES}).`,
    );
    return failResult(collector);
  }
  if (raw.authorityAssignments.length > MAX_GRAPH_AUTHORITY_ASSIGNMENTS) {
    collector.add(
      DependencyGraphFindingCode.CollectionLimitExceeded,
      'critical',
      'authorityAssignments',
      `authorityAssignments count exceeds MAX_GRAPH_AUTHORITY_ASSIGNMENTS (${MAX_GRAPH_AUTHORITY_ASSIGNMENTS}).`,
    );
    return failResult(collector);
  }

  // 3. Validate nodes
  const nodesById = new Map<string, NormalizedGraphNode>();
  const normalizedNodes: NormalizedGraphNode[] = [];
  for (let i = 0; i < raw.nodes.length; i += 1) {
    const entry = raw.nodes[i];
    const target = `nodes[${i}]`;
    if (!isPlainObject(entry)) {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        target,
        'Node entry must be a plain object.',
      );
      continue;
    }
    const nodeId = validateSafeId(entry.nodeId);
    if (!nodeId) {
      collector.add(
        DependencyGraphFindingCode.InvalidIdentifier,
        'error',
        `${target}.nodeId`,
        'Invalid nodeId format.',
      );
      continue;
    }
    if (nodesById.has(nodeId)) {
      collector.add(
        DependencyGraphFindingCode.DuplicateNodeId,
        'error',
        `${target}.nodeId`,
        `Duplicate nodeId "${nodeId}".`,
        [nodeId],
      );
      continue;
    }
    if (typeof entry.domain !== 'string' || !VALID_DOMAINS.has(entry.domain)) {
      collector.add(
        DependencyGraphFindingCode.InvalidDomainId,
        'error',
        `${target}.domain`,
        `Invalid domain "${String(entry.domain)}" on node "${nodeId}".`,
        [nodeId],
      );
      continue;
    }
    const domain = entry.domain as GraphDomainId;
    if (typeof entry.role !== 'string' || !VALID_ROLES.has(entry.role)) {
      collector.add(
        DependencyGraphFindingCode.InvalidNodeRole,
        'error',
        `${target}.role`,
        `Invalid role "${String(entry.role)}" on node "${nodeId}".`,
        [nodeId],
      );
      continue;
    }
    const role = entry.role as DomainNodeRole;
    const modulePath = validateSafePath(entry.modulePath);
    if (!modulePath) {
      collector.add(
        DependencyGraphFindingCode.InvalidIdentifier,
        'error',
        `${target}.modulePath`,
        `Invalid modulePath on node "${nodeId}".`,
        [nodeId],
      );
      continue;
    }
    if (typeof entry.isReadOnly !== 'boolean') {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        `${target}.isReadOnly`,
        `isReadOnly must be a boolean on node "${nodeId}".`,
        [nodeId],
      );
      continue;
    }

    let contractVersion: string | null = null;
    if (entry.contractVersion !== undefined && entry.contractVersion !== null) {
      const cv = validateSafeId(entry.contractVersion);
      if (!cv) {
        collector.add(
          DependencyGraphFindingCode.UnsupportedContractVersion,
          'error',
          `${target}.contractVersion`,
          `Malformed contractVersion on node "${nodeId}".`,
          [nodeId],
        );
      } else if (!SUPPORTED_DOMAIN_CONTRACT_VERSIONS[domain].includes(cv)) {
        collector.add(
          DependencyGraphFindingCode.UnsupportedContractVersion,
          'error',
          `${target}.contractVersion`,
          `Unsupported contractVersion "${cv}" for domain "${domain}" on node "${nodeId}".`,
          [nodeId],
        );
      } else {
        contractVersion = cv;
      }
    }

    if (domain === GraphDomainId.P3102IntegrationContract && role === 'AUTHORITATIVE_OWNER') {
      collector.add(
        DependencyGraphFindingCode.UnauthorizedAuthorityReplacement,
        'critical',
        `${target}.role`,
        `P3.10.2 integration-only contract node "${nodeId}" cannot claim AUTHORITATIVE_OWNER role.`,
        [nodeId],
      );
    }

    const description =
      entry.description === undefined || entry.description === null
        ? null
        : validateSafeText(entry.description);
    if (entry.description !== undefined && entry.description !== null && description === null) {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        `${target}.description`,
        `Invalid description text on node "${nodeId}".`,
        [nodeId],
      );
    }

    const verifiedOnDisk = entry.verifiedOnDisk === true;
    const node: NormalizedGraphNode = {
      nodeId,
      domain,
      role,
      modulePath,
      contractVersion,
      isReadOnly: entry.isReadOnly,
      description,
      verifiedOnDisk,
    };
    nodesById.set(nodeId, node);
    normalizedNodes.push(node);
  }
  normalizedNodes.sort((a, b) => compareAscii(a.nodeId, b.nodeId));

  // 4. Validate edges
  const seenEdgeIds = new Set<string>();
  const normalizedEdges: NormalizedGraphEdge[] = [];
  for (let i = 0; i < raw.edges.length; i += 1) {
    const entry = raw.edges[i];
    const target = `edges[${i}]`;
    if (!isPlainObject(entry)) {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        target,
        'Edge entry must be a plain object.',
      );
      continue;
    }
    const edgeId = validateSafeId(entry.edgeId);
    if (!edgeId) {
      collector.add(
        DependencyGraphFindingCode.InvalidIdentifier,
        'error',
        `${target}.edgeId`,
        'Invalid edgeId format.',
      );
      continue;
    }
    if (seenEdgeIds.has(edgeId)) {
      collector.add(
        DependencyGraphFindingCode.DuplicateEdgeId,
        'error',
        `${target}.edgeId`,
        `Duplicate edgeId "${edgeId}".`,
        [edgeId],
      );
      continue;
    }
    seenEdgeIds.add(edgeId);

    const fromNodeId = validateSafeId(entry.fromNodeId);
    const toNodeId = validateSafeId(entry.toNodeId);
    if (!fromNodeId || !toNodeId) {
      collector.add(
        DependencyGraphFindingCode.InvalidIdentifier,
        'error',
        target,
        `Edge "${edgeId}" has invalid fromNodeId or toNodeId.`,
        [edgeId],
      );
      continue;
    }

    const fromNode = nodesById.get(fromNodeId);
    const toNode = nodesById.get(toNodeId);
    if (!fromNode) {
      collector.add(
        DependencyGraphFindingCode.MissingSourceNode,
        'error',
        `${target}.fromNodeId`,
        `Edge "${edgeId}" references missing source node "${fromNodeId}".`,
        [edgeId, fromNodeId],
      );
    }
    if (!toNode) {
      collector.add(
        DependencyGraphFindingCode.MissingTargetNode,
        'error',
        `${target}.toNodeId`,
        `Edge "${edgeId}" references missing target node "${toNodeId}".`,
        [edgeId, toNodeId],
      );
    }

    if (fromNodeId === toNodeId) {
      collector.add(
        DependencyGraphFindingCode.SelfDependency,
        'critical',
        target,
        `Edge "${edgeId}" creates a self-dependency on node "${fromNodeId}".`,
        [edgeId, fromNodeId],
      );
    }

    if (
      typeof entry.classification !== 'string' ||
      !VALID_EDGE_CLASSIFICATIONS.has(entry.classification)
    ) {
      collector.add(
        DependencyGraphFindingCode.InvalidEdgeClassification,
        'error',
        `${target}.classification`,
        `Invalid classification "${String(entry.classification)}" on edge "${edgeId}".`,
        [edgeId],
      );
      continue;
    }
    const classification = entry.classification as DependencyEdgeClassification;

    if (typeof entry.requirement !== 'string' || !VALID_REQUIREMENTS.has(entry.requirement)) {
      collector.add(
        DependencyGraphFindingCode.InvalidRequirement,
        'error',
        `${target}.requirement`,
        `Invalid requirement "${String(entry.requirement)}" on edge "${edgeId}".`,
        [edgeId],
      );
      continue;
    }
    const requirement = entry.requirement as DependencyRequirement;

    const sourceRef = validateSafeText(entry.sourceRef);
    const targetRef = validateSafeText(entry.targetRef);
    if (!sourceRef || !targetRef) {
      collector.add(
        DependencyGraphFindingCode.MissingSourceReference,
        'error',
        target,
        `Edge "${edgeId}" requires non-empty sourceRef and targetRef.`,
        [edgeId],
      );
      continue;
    }

    if (typeof entry.verified !== 'boolean') {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        `${target}.verified`,
        `verified must be a boolean on edge "${edgeId}".`,
        [edgeId],
      );
      continue;
    }

    let contractVersion: string | null = null;
    if (entry.contractVersion !== undefined && entry.contractVersion !== null) {
      const cv = validateSafeId(entry.contractVersion);
      if (!cv) {
        collector.add(
          DependencyGraphFindingCode.UnsupportedContractVersion,
          'error',
          `${target}.contractVersion`,
          `Malformed contractVersion on edge "${edgeId}".`,
          [edgeId],
        );
      } else if (toNode && !SUPPORTED_DOMAIN_CONTRACT_VERSIONS[toNode.domain].includes(cv)) {
        collector.add(
          DependencyGraphFindingCode.UnsupportedContractVersion,
          'error',
          `${target}.contractVersion`,
          `Edge "${edgeId}" references unsupported contractVersion "${cv}" for target domain "${toNode.domain}".`,
          [edgeId, toNode.nodeId],
        );
      } else {
        contractVersion = cv;
      }
    }

    if (classification === 'UNSUPPORTED_LINK') {
      collector.add(
        DependencyGraphFindingCode.UnsupportedEdge,
        'error',
        target,
        `Edge "${edgeId}" (${fromNodeId} -> ${toNodeId}) is classified as UNSUPPORTED_LINK.`,
        [edgeId, fromNodeId, toNodeId],
      );
    } else if (classification === 'UNVERIFIED_LINK' || !entry.verified) {
      collector.add(
        DependencyGraphFindingCode.UnverifiedEdge,
        'warning',
        target,
        `Edge "${edgeId}" (${fromNodeId} -> ${toNodeId}) is unverified.`,
        [edgeId, fromNodeId, toNodeId],
      );
    }

    // Cross-domain dependency direction check (runtime edges must not flow upward)
    if (
      fromNode &&
      toNode &&
      fromNode.domain !== toNode.domain &&
      classification !== 'TYPE_ONLY_IMPORT' &&
      classification !== 'UNVERIFIED_LINK' &&
      classification !== 'UNSUPPORTED_LINK'
    ) {
      const fromRank = DOMAIN_LAYER_RANK[fromNode.domain];
      const toRank = DOMAIN_LAYER_RANK[toNode.domain];
      if (fromRank < toRank) {
        collector.add(
          DependencyGraphFindingCode.InvalidDependencyDirection,
          'critical',
          target,
          `Invalid dependency direction on edge "${edgeId}": lower domain "${fromNode.domain}" (rank ${fromRank}) cannot depend on higher domain "${toNode.domain}" (rank ${toRank}) via ${classification}.`,
          [edgeId, fromNodeId, toNodeId],
        );
      }
    }

    const notes =
      entry.notes === undefined || entry.notes === null ? null : validateSafeText(entry.notes);

    normalizedEdges.push({
      edgeId,
      fromNodeId,
      toNodeId,
      classification,
      requirement,
      sourceRef,
      targetRef,
      contractVersion,
      verified: entry.verified,
      notes,
    });
  }
  normalizedEdges.sort((a, b) => compareAscii(a.edgeId, b.edgeId));

  // 5. Validate authority assignments & ownership conflicts
  const seenAuthorityKeys = new Set<string>();
  const authorityOwnersByKey: Record<string, GraphDomainId> = {};
  const normalizedAuthorities: NormalizedAuthorityAssignment[] = [];

  for (let i = 0; i < raw.authorityAssignments.length; i += 1) {
    const entry = raw.authorityAssignments[i];
    const target = `authorityAssignments[${i}]`;
    if (!isPlainObject(entry)) {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        target,
        'Authority assignment must be a plain object.',
      );
      continue;
    }
    const authorityKey = validateSafeId(entry.authorityKey);
    if (!authorityKey) {
      collector.add(
        DependencyGraphFindingCode.InvalidIdentifier,
        'error',
        `${target}.authorityKey`,
        'Invalid authorityKey format.',
      );
      continue;
    }
    if (typeof entry.ownerDomain !== 'string' || !VALID_DOMAINS.has(entry.ownerDomain)) {
      collector.add(
        DependencyGraphFindingCode.InvalidDomainId,
        'error',
        `${target}.ownerDomain`,
        `Invalid ownerDomain "${String(entry.ownerDomain)}" for authority "${authorityKey}".`,
        [authorityKey],
      );
      continue;
    }
    const ownerDomain = entry.ownerDomain as GraphDomainId;
    const ownerNodeId = validateSafeId(entry.ownerNodeId);
    if (!ownerNodeId || !nodesById.has(ownerNodeId)) {
      collector.add(
        DependencyGraphFindingCode.MissingSourceNode,
        'error',
        `${target}.ownerNodeId`,
        `Authority "${authorityKey}" references missing ownerNodeId "${String(entry.ownerNodeId)}".`,
        [authorityKey],
      );
      continue;
    }
    if (
      typeof entry.authorityStatus !== 'string' ||
      !VALID_AUTHORITY_STATUSES.has(entry.authorityStatus)
    ) {
      collector.add(
        DependencyGraphFindingCode.MalformedInput,
        'error',
        `${target}.authorityStatus`,
        `Invalid authorityStatus "${String(entry.authorityStatus)}" for "${authorityKey}".`,
        [authorityKey],
      );
      continue;
    }
    const authorityStatus = entry.authorityStatus as AuthorityStatus;
    const evidenceRef = validateSafeText(entry.evidenceRef);
    if (!evidenceRef) {
      collector.add(
        DependencyGraphFindingCode.MissingSourceReference,
        'error',
        `${target}.evidenceRef`,
        `Authority "${authorityKey}" requires a non-empty evidenceRef.`,
        [authorityKey],
      );
      continue;
    }

    const replacesAuthority = entry.replacesAuthority === true;
    const replacesDomain =
      entry.replacesDomain === undefined || entry.replacesDomain === null
        ? null
        : VALID_DOMAINS.has(String(entry.replacesDomain))
          ? (entry.replacesDomain as GraphDomainId)
          : null;

    if (seenAuthorityKeys.has(authorityKey)) {
      collector.add(
        DependencyGraphFindingCode.DuplicateAuthorityKey,
        'critical',
        `${target}.authorityKey`,
        `Duplicate authority assignment for "${authorityKey}".`,
        [authorityKey, ownerNodeId],
      );
      if (authorityOwnersByKey[authorityKey] !== ownerDomain) {
        collector.add(
          DependencyGraphFindingCode.AuthorityOwnershipConflict,
          'critical',
          `${target}.ownerDomain`,
          `Conflicting owners for "${authorityKey}": "${authorityOwnersByKey[authorityKey]}" vs "${ownerDomain}".`,
          [authorityKey, ownerNodeId],
        );
      }
    } else {
      seenAuthorityKeys.add(authorityKey);
      authorityOwnersByKey[authorityKey] = ownerDomain;
    }

    const canonicalDef = CANONICAL_AUTHORITY_BY_KEY.get(authorityKey);
    if (canonicalDef && canonicalDef.ownerDomain !== ownerDomain) {
      collector.add(
        DependencyGraphFindingCode.AuthorityOwnershipConflict,
        'critical',
        `${target}.ownerDomain`,
        `Authority "${authorityKey}" is canonically owned by "${canonicalDef.ownerDomain}", not "${ownerDomain}".`,
        [authorityKey, ownerNodeId],
      );
    }

    if (replacesAuthority) {
      collector.add(
        DependencyGraphFindingCode.UnauthorizedAuthorityReplacement,
        'critical',
        target,
        `Unauthorized attempt to replace domain authority via "${authorityKey}" (${ownerDomain}).`,
        [authorityKey, ownerNodeId],
      );
    }

    if (
      ownerDomain === GraphDomainId.P3102IntegrationContract &&
      authorityStatus === 'AUTHORITATIVE'
    ) {
      collector.add(
        DependencyGraphFindingCode.UnauthorizedAuthorityReplacement,
        'critical',
        target,
        `P3.10.2 integration contract cannot hold AUTHORITATIVE status for "${authorityKey}".`,
        [authorityKey, ownerNodeId],
      );
    }

    normalizedAuthorities.push({
      authorityKey,
      ownerDomain,
      ownerNodeId,
      authorityStatus,
      replacesAuthority,
      replacesDomain,
      evidenceRef,
    });
  }
  normalizedAuthorities.sort(
    (a, b) =>
      compareAscii(a.authorityKey, b.authorityKey) || compareAscii(a.ownerNodeId, b.ownerNodeId),
  );

  // 6. Cycle detection (runtime value edges vs full static edges including type-only)
  const allNodeIds = normalizedNodes.map((n) => n.nodeId);
  const runtimeCycles = detectDirectedCycles(allNodeIds, normalizedEdges, false);
  const allStaticCycles = detectDirectedCycles(allNodeIds, normalizedEdges, true);
  const typeOnlyCycles = allStaticCycles.filter((c) => c.kind === 'TYPE_ONLY_CYCLE');

  for (let i = 0; i < runtimeCycles.length; i += 1) {
    const cyc = runtimeCycles[i];
    collector.add(
      DependencyGraphFindingCode.CircularDependency,
      'critical',
      'edges',
      `Runtime circular dependency detected: ${cyc.nodeIds.join(' -> ')}.`,
      cyc.edgeIds,
    );
  }
  for (let i = 0; i < typeOnlyCycles.length; i += 1) {
    const cyc = typeOnlyCycles[i];
    collector.add(
      DependencyGraphFindingCode.TypeOnlyDependencyCycle,
      'warning',
      'edges',
      `Type-only static dependency cycle detected (erased at runtime): ${cyc.nodeIds.join(' -> ')}.`,
      cyc.edgeIds,
    );
  }

  const topologicalOrder =
    runtimeCycles.length === 0 ? computeTopologicalOrder(allNodeIds, normalizedEdges) : null;

  const hasBlockingFinding = collector.list.some(
    (f) => f.severity === 'critical' || f.severity === 'error',
  );

  const normalizedGraph: NormalizedDomainDependencyGraph = {
    graphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
    nodes: normalizedNodes,
    edges: normalizedEdges,
    authorityAssignments: normalizedAuthorities,
  };

  return deepFreeze({
    ok: !hasBlockingFinding,
    graph: normalizedGraph,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    runtimeCycles,
    typeOnlyCycles,
    topologicalOrder,
    authorityOwnersByKey,
    observations: HISTORICAL_OBSERVATIONS,
    unsupportedSourceGaps: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: DOMAIN_DEPENDENCY_GRAPH_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 8. Canonical Verified DISTROVA Dependency & Authority Graph (P3.3–P3.10.2)
// ---------------------------------------------------------------------------

export function buildCanonicalDistrovaDependencyGraph(): RawDomainDependencyGraph {
  const nodes: RawGraphNode[] = [
    {
      nodeId: 'p3.3.inventory-contracts',
      domain: GraphDomainId.P33StockLedger,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'src/shared/inventory.ts',
      contractVersion: 'p3.3.v1',
      isReadOnly: true,
      description: 'Stock ledger shared contracts and exact scaled quantity primitives.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.3.stock-ledger-service',
      domain: GraphDomainId.P33StockLedger,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'server/modules/core-distribution/inventory/service.ts',
      contractVersion: 'p3.3.v1',
      isReadOnly: false,
      description: 'Authoritative in-memory StockLedgerService posting/reversal (HIGH-01 open).',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.4.batch-inventory',
      domain: GraphDomainId.P34BatchFefo,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'src/shared/batchInventory.ts',
      contractVersion: 'p3.4.v1',
      isReadOnly: true,
      description: 'Batch identity contracts and strict identifier validators.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.4.fefo-allocation',
      domain: GraphDomainId.P34BatchFefo,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'server/modules/core-distribution/inventory/fefoAllocation.ts',
      contractVersion: 'p3.4.v1',
      isReadOnly: true,
      description: 'Physical FEFO allocation engine.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.4.expiry-intelligence',
      domain: GraphDomainId.P34BatchFefo,
      role: 'ADVISORY_PROVIDER',
      modulePath: 'server/modules/core-distribution/inventory/expiryIntelligence.ts',
      contractVersion: 'p3.4.v1',
      isReadOnly: true,
      description: 'Batch expiry lifecycle intelligence.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.5.reservation-contracts',
      domain: GraphDomainId.P35Reservation,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'src/shared/inventoryReservation.ts',
      contractVersion: 'p3.5.v1',
      isReadOnly: true,
      description: 'Reservation contracts (no first-class warehouseId on ReservationIdentity).',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.5.reservation-lifecycle',
      domain: GraphDomainId.P35Reservation,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'server/modules/core-distribution/inventory/reservationLifecycleService.ts',
      contractVersion: 'p3.5.v1',
      isReadOnly: false,
      description: 'In-memory reservation lifecycle service (not HTTP-mounted; no shared ACID tx).',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.6.warehouse-contracts',
      domain: GraphDomainId.P36Warehouse,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'src/shared/warehouse.ts',
      contractVersion: 'p3.6.v1',
      isReadOnly: true,
      description: 'Warehouse identity and attribution contracts.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.6.warehouse-availability',
      domain: GraphDomainId.P36Warehouse,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'server/modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts',
      contractVersion: 'p3.6.v1',
      isReadOnly: true,
      description: 'Read-only warehouse availability planning (posting disabled).',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.7.security-tenant-isolation',
      domain: GraphDomainId.P37Distribution,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'src/shared/securityTenantIsolationContracts.ts',
      contractVersion: 'p3.7.v1',
      isReadOnly: true,
      description: 'Tenant and MW-GAP-10 warehouse access scope contracts.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.7.reconciliation-kpi',
      domain: GraphDomainId.P37Distribution,
      role: 'AUTHORITATIVE_OWNER',
      modulePath: 'server/modules/core-distribution/inventory/distributionReconciliationRecoveryKpi.ts',
      contractVersion: 'p3.7.12.v1',
      isReadOnly: true,
      description: 'P3.7.12 reconciliation and recovery KPI engine (not HTTP-mounted, OBS-P3713-03).',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.8.inventory-evidence',
      domain: GraphDomainId.P38Intelligence,
      role: 'ADVISORY_PROVIDER',
      modulePath: 'src/shared/inventoryEvidenceContracts.ts',
      contractVersion: 'p3.8.2.v1',
      isReadOnly: true,
      description: 'P3.8.2 read-only inventory evidence and strict ISO timestamp contracts.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.9.cost-evidence',
      domain: GraphDomainId.P39CostIntelligence,
      role: 'ADVISORY_PROVIDER',
      modulePath: 'src/shared/costEvidenceContracts.ts',
      contractVersion: 'p3.9.2.v1',
      isReadOnly: true,
      description: 'P3.9.2 exact BigInt paisa cost evidence contracts.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.9.inventory-valuation',
      domain: GraphDomainId.P39CostIntelligence,
      role: 'ADVISORY_PROVIDER',
      modulePath: 'src/shared/inventoryValuationEngine.ts',
      contractVersion: 'p3.9.8.v1',
      isReadOnly: true,
      description: 'P3.9.8 non-persistent read-only inventory valuation engine.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.9.cogs-margin',
      domain: GraphDomainId.P39CostIntelligence,
      role: 'ADVISORY_PROVIDER',
      modulePath: 'src/shared/cogsGrossMarginEngine.ts',
      contractVersion: 'p3.9.9.v1',
      isReadOnly: true,
      description: 'P3.9.9 non-persistent read-only COGS and gross-margin engine.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.9.returns-damage-reconciliation',
      domain: GraphDomainId.P39CostIntelligence,
      role: 'ADVISORY_PROVIDER',
      modulePath: 'src/shared/returnsDamageCostReconciliation.ts',
      contractVersion: 'p3.9.10.v1',
      isReadOnly: true,
      description: 'P3.9.10 non-persistent returns, damage, and cost reconciliation engine.',
      verifiedOnDisk: true,
    },
    {
      nodeId: 'p3.10.2.integration-contract',
      domain: GraphDomainId.P3102IntegrationContract,
      role: 'INTEGRATION_ONLY_CONTRACT',
      modulePath: 'src/shared/crossDomainIntegrationContracts.ts',
      contractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
      isReadOnly: true,
      description: 'P3.10.2 cross-domain integration envelope only; replaces no domain authority.',
      verifiedOnDisk: true,
    },
  ];

  // Note on OBS-P3713-01:
  // `src/shared/warehouse.ts:44` value-imports `src/shared/batchInventory.ts`,
  // `src/shared/batchInventory.ts:33` value-imports `src/shared/inventory.ts`,
  // and `src/shared/inventory.ts:50` uses `import type` from `src/shared/warehouse.ts`.
  // That static 3-node cycle is preserved explicitly here as a TYPE_ONLY_IMPORT edge
  // so it is surfaced as `OBS-P3713-01` (erased at runtime, zero runtime cycle).
  const edges: RawGraphEdge[] = [
    {
      edgeId: 'e.p34.batch-to-p33.inventory',
      fromNodeId: 'p3.4.batch-inventory',
      toNodeId: 'p3.3.inventory-contracts',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/batchInventory.ts:33',
      targetRef: 'src/shared/inventory.ts',
      contractVersion: 'p3.3.v1',
      verified: true,
    },
    {
      edgeId: 'e.p33.inventory-type-to-p36.warehouse',
      fromNodeId: 'p3.3.inventory-contracts',
      toNodeId: 'p3.6.warehouse-contracts',
      classification: 'TYPE_ONLY_IMPORT',
      requirement: 'OPTIONAL',
      sourceRef: 'src/shared/inventory.ts:50',
      targetRef: 'src/shared/warehouse.ts (import type WarehouseAttributionRef)',
      contractVersion: 'p3.6.v1',
      verified: true,
      notes: 'OBS-P3713-01: type-only edge erased at runtime.',
    },
    {
      edgeId: 'e.p35.reservation-to-p34.batch',
      fromNodeId: 'p3.5.reservation-contracts',
      toNodeId: 'p3.4.batch-inventory',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/inventoryReservation.ts',
      targetRef: 'src/shared/batchInventory.ts',
      contractVersion: 'p3.4.v1',
      verified: true,
    },
    {
      edgeId: 'e.p35.reservation-to-p33.inventory',
      fromNodeId: 'p3.5.reservation-contracts',
      toNodeId: 'p3.3.inventory-contracts',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/inventoryReservation.ts',
      targetRef: 'src/shared/inventory.ts',
      contractVersion: 'p3.3.v1',
      verified: true,
    },
    {
      edgeId: 'e.p36.warehouse-to-p34.batch',
      fromNodeId: 'p3.6.warehouse-contracts',
      toNodeId: 'p3.4.batch-inventory',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/warehouse.ts:44',
      targetRef: 'src/shared/batchInventory.ts (validateBatchIdentifierStrict)',
      contractVersion: 'p3.4.v1',
      verified: true,
      notes: 'Forms static cycle with OBS-P3713-01 type-only edge; acyclic at runtime.',
    },
    {
      edgeId: 'e.p37.security-to-p36.warehouse',
      fromNodeId: 'p3.7.security-tenant-isolation',
      toNodeId: 'p3.6.warehouse-contracts',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/securityTenantIsolationContracts.ts',
      targetRef: 'src/shared/warehouse.ts',
      contractVersion: 'p3.6.v1',
      verified: true,
    },
    {
      edgeId: 'e.p38.evidence-to-p34.batch',
      fromNodeId: 'p3.8.inventory-evidence',
      toNodeId: 'p3.4.batch-inventory',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/inventoryEvidenceContracts.ts',
      targetRef: 'src/shared/batchInventory.ts',
      contractVersion: 'p3.4.v1',
      verified: true,
    },
    {
      edgeId: 'e.p38.evidence-to-p37.security',
      fromNodeId: 'p3.8.inventory-evidence',
      toNodeId: 'p3.7.security-tenant-isolation',
      classification: 'TYPE_ONLY_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/inventoryEvidenceContracts.ts',
      targetRef: 'src/shared/securityTenantIsolationContracts.ts',
      contractVersion: 'p3.7.v1',
      verified: true,
    },
    {
      edgeId: 'e.p39.cost-evidence-to-p38.evidence',
      fromNodeId: 'p3.9.cost-evidence',
      toNodeId: 'p3.8.inventory-evidence',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/costEvidenceContracts.ts',
      targetRef: 'src/shared/inventoryEvidenceContracts.ts',
      contractVersion: 'p3.8.2.v1',
      verified: true,
    },
    {
      edgeId: 'e.p39.valuation-to-p39.cost-evidence',
      fromNodeId: 'p3.9.inventory-valuation',
      toNodeId: 'p3.9.cost-evidence',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/inventoryValuationEngine.ts',
      targetRef: 'src/shared/costEvidenceContracts.ts',
      contractVersion: 'p3.9.2.v1',
      verified: true,
    },
    {
      edgeId: 'e.p39.cogs-to-p39.valuation',
      fromNodeId: 'p3.9.cogs-margin',
      toNodeId: 'p3.9.inventory-valuation',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/cogsGrossMarginEngine.ts',
      targetRef: 'src/shared/inventoryValuationEngine.ts',
      contractVersion: 'p3.9.8.v1',
      verified: true,
    },
    {
      edgeId: 'e.p39.returns-to-p39.cogs',
      fromNodeId: 'p3.9.returns-damage-reconciliation',
      toNodeId: 'p3.9.cogs-margin',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/returnsDamageCostReconciliation.ts',
      targetRef: 'src/shared/cogsGrossMarginEngine.ts',
      contractVersion: 'p3.9.9.v1',
      verified: true,
    },
    {
      edgeId: 'e.p3102.contract-to-p33.inventory',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.3.inventory-contracts',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:46',
      targetRef: 'src/shared/inventory.ts',
      contractVersion: 'p3.3.v1',
      verified: true,
    },
    {
      edgeId: 'e.p3102.contract-to-p34.batch',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.4.batch-inventory',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:35',
      targetRef: 'src/shared/batchInventory.ts',
      contractVersion: 'p3.4.v1',
      verified: true,
    },
    {
      edgeId: 'e.p3102.contract-to-p36.warehouse',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.6.warehouse-contracts',
      classification: 'VALUE_IMPORT',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:59',
      targetRef: 'src/shared/warehouse.ts',
      contractVersion: 'p3.6.v1',
      verified: true,
    },
    {
      edgeId: 'e.p3102.contract-to-p37.security',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.7.security-tenant-isolation',
      classification: 'SECURITY_BOUNDARY_REUSE',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:55',
      targetRef: 'src/shared/securityTenantIsolationContracts.ts (type WarehouseAccessGrant)',
      contractVersion: 'p3.7.v1',
      verified: true,
    },
    {
      edgeId: 'e.p3102.contract-to-p37.reconciliation-ref',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.7.reconciliation-kpi',
      classification: 'CONTRACT_REFERENCE',
      requirement: 'OPTIONAL',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:162',
      targetRef: 'DomainPayloadRefKind.P37DistributionReconciliation',
      contractVersion: 'p3.7.12.v1',
      verified: true,
      notes: 'OBS-P3713-03: referenced by schema version only; not HTTP-mounted.',
    },
    {
      edgeId: 'e.p3102.contract-to-p38.evidence',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.8.inventory-evidence',
      classification: 'ADVISORY_CONSUMPTION',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:52',
      targetRef: 'src/shared/inventoryEvidenceContracts.ts',
      contractVersion: 'p3.8.2.v1',
      verified: true,
    },
    {
      edgeId: 'e.p3102.contract-to-p39.cost-evidence',
      fromNodeId: 'p3.10.2.integration-contract',
      toNodeId: 'p3.9.cost-evidence',
      classification: 'ADVISORY_CONSUMPTION',
      requirement: 'REQUIRED',
      sourceRef: 'src/shared/crossDomainIntegrationContracts.ts:42',
      targetRef: 'src/shared/costEvidenceContracts.ts',
      contractVersion: 'p3.9.2.v1',
      verified: true,
    },
  ];

  const authorityAssignments: RawAuthorityAssignment[] = [
    {
      authorityKey: 'stock_ledger_posting_and_reversal',
      ownerDomain: GraphDomainId.P33StockLedger,
      ownerNodeId: 'p3.3.stock-ledger-service',
      authorityStatus: 'AUTHORITATIVE',
      evidenceRef: 'server/modules/core-distribution/inventory/service.ts',
    },
    {
      authorityKey: 'batch_identity_and_physical_fefo',
      ownerDomain: GraphDomainId.P34BatchFefo,
      ownerNodeId: 'p3.4.fefo-allocation',
      authorityStatus: 'AUTHORITATIVE',
      evidenceRef: 'src/shared/batchInventory.ts; server/modules/core-distribution/inventory/fefoAllocation.ts',
    },
    {
      authorityKey: 'reservation_lifecycle_and_allocation',
      ownerDomain: GraphDomainId.P35Reservation,
      ownerNodeId: 'p3.5.reservation-lifecycle',
      authorityStatus: 'AUTHORITATIVE',
      evidenceRef: 'server/modules/core-distribution/inventory/reservationLifecycleService.ts',
    },
    {
      authorityKey: 'warehouse_identity_and_availability',
      ownerDomain: GraphDomainId.P36Warehouse,
      ownerNodeId: 'p3.6.warehouse-availability',
      authorityStatus: 'AUTHORITATIVE',
      evidenceRef: 'src/shared/warehouse.ts; server/modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts',
    },
    {
      authorityKey: 'distribution_transfer_and_custody',
      ownerDomain: GraphDomainId.P37Distribution,
      ownerNodeId: 'p3.7.reconciliation-kpi',
      authorityStatus: 'READ_ONLY_NON_POSTING',
      evidenceRef: 'server/modules/core-distribution/inventory/distributionReconciliationRecoveryKpi.ts',
    },
    {
      authorityKey: 'read_only_inventory_intelligence',
      ownerDomain: GraphDomainId.P38Intelligence,
      ownerNodeId: 'p3.8.inventory-evidence',
      authorityStatus: 'READ_ONLY_NON_POSTING',
      evidenceRef: 'src/shared/inventoryEvidenceContracts.ts',
    },
    {
      authorityKey: 'non_persistent_cost_and_valuation_intelligence',
      ownerDomain: GraphDomainId.P39CostIntelligence,
      ownerNodeId: 'p3.9.inventory-valuation',
      authorityStatus: 'READ_ONLY_NON_POSTING',
      evidenceRef: 'src/shared/inventoryValuationEngine.ts',
    },
    {
      authorityKey: 'cross_domain_integration_contract_envelope',
      ownerDomain: GraphDomainId.P3102IntegrationContract,
      ownerNodeId: 'p3.10.2.integration-contract',
      authorityStatus: 'CONTRACT_ONLY',
      evidenceRef: 'src/shared/crossDomainIntegrationContracts.ts',
    },
  ];

  return {
    graphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
    nodes,
    edges,
    authorityAssignments,
  };
}

// ---------------------------------------------------------------------------
// 9. Deterministic Canonical Serialization
// ---------------------------------------------------------------------------

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeForJson(item));
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort(compareAscii);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i];
    out[k] = canonicalizeForJson(record[k]);
  }
  return out;
}

export function serializeDependencyGraphDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}
