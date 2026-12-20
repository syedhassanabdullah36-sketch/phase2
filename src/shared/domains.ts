/**
 * Canonical Phase 2 domain boundaries and explicit module ownership manifest.
 * No existing DISTROVA business logic or tables are duplicated or invented here.
 */

import { AiAuthorityLevel, API_BASE_PATH, DomainId } from './constants.ts';
import type { AiGovernanceConstraint } from './security.ts';

export interface DomainManifest {
  readonly id: DomainId;
  readonly order: number;
  readonly name: string;
  readonly shortName: string;
  readonly summary: string;
  readonly ownerRole: string;
  readonly routePrefix: string;
  readonly eventNamespace: string;
  readonly rbacPrefix: string;
  readonly offlineSyncSupport: 'queued_idempotent' | 'read_cache_only' | 'authoritative_only';
  readonly aiGovernance: AiGovernanceConstraint;
  readonly boundaryNotes: readonly string[];
  readonly status: 'boundary_ready';
}

const NO_AI: AiGovernanceConstraint = {
  level: AiAuthorityLevel.None,
  canMutateLedger: false,
  canBypassApproval: false,
  requiresHumanConfirmation: false,
};

const ADVISORY_AI: AiGovernanceConstraint = {
  level: AiAuthorityLevel.AdvisoryOnly,
  canMutateLedger: false,
  canBypassApproval: false,
  requiresHumanConfirmation: true,
};

export const DOMAIN_MANIFESTS: readonly DomainManifest[] = [
  {
    id: DomainId.CoreDistribution,
    order: 1,
    name: 'Core Distribution Operations',
    shortName: 'Core Distribution',
    summary:
      'Boundary for authoritative order, fulfillment, inventory, and monetary-ledger extensions built strictly atop existing DISTROVA schemas.',
    ownerRole: 'Distribution Operations Engineering',
    routePrefix: `${API_BASE_PATH}/core-distribution`,
    eventNamespace: 'core.distribution',
    rbacPrefix: `${DomainId.CoreDistribution}:`,
    offlineSyncSupport: 'queued_idempotent',
    aiGovernance: NO_AI,
    boundaryNotes: [
      'All monetary amounts must use BigInt paisa arithmetic.',
      'All quantity values must preserve QUANTITY_SCALE = 1000.',
      'Integrates by contract; does not duplicate Phase 1 core tables.',
    ],
    status: 'boundary_ready',
  },
  {
    id: DomainId.CommercialIntelligence,
    order: 2,
    name: 'Commercial Intelligence',
    shortName: 'Commercial Intel',
    summary:
      'Boundary for pricing recommendations, margin signals, assortment analysis, and demand planning outputs.',
    ownerRole: 'Commercial Analytics Team',
    routePrefix: `${API_BASE_PATH}/commercial-intelligence`,
    eventNamespace: 'commercial.intelligence',
    rbacPrefix: `${DomainId.CommercialIntelligence}:`,
    offlineSyncSupport: 'read_cache_only',
    aiGovernance: ADVISORY_AI,
    boundaryNotes: [
      'Recommendations are advisory only and require explicit human approval.',
      'Consumes immutable domain events without mutating core ledgers directly.',
      'Outputs preserve exact paisa representations for comparative pricing.',
    ],
    status: 'boundary_ready',
  },
  {
    id: DomainId.OperationalIntelligence,
    order: 3,
    name: 'Operational Intelligence',
    shortName: 'Operational Intel',
    summary:
      'Boundary for route efficiency insights, replenishment alerts, exception forecasting, and warehouse utilization analysis.',
    ownerRole: 'Supply Chain Intelligence Team',
    routePrefix: `${API_BASE_PATH}/operational-intelligence`,
    eventNamespace: 'operational.intelligence',
    rbacPrefix: `${DomainId.OperationalIntelligence}:`,
    offlineSyncSupport: 'read_cache_only',
    aiGovernance: ADVISORY_AI,
    boundaryNotes: [
      'Cannot trigger dispatches, stock transfers, or adjustments autonomously.',
      'Operates on tenant-scoped projections and deterministic baseline metrics.',
      'Exception proposals flow through Core Distribution approval contracts.',
    ],
    status: 'boundary_ready',
  },
  {
    id: DomainId.DigitalOperations,
    order: 4,
    name: 'Digital Operations',
    shortName: 'Digital Ops',
    summary:
      'Boundary for offline-first field execution, SQLite synchronization queues, idempotency tracking, and external channel adapters.',
    ownerRole: 'Platform & Sync Engineering',
    routePrefix: `${API_BASE_PATH}/digital-operations`,
    eventNamespace: 'digital.operations',
    rbacPrefix: `${DomainId.DigitalOperations}:`,
    offlineSyncSupport: 'queued_idempotent',
    aiGovernance: NO_AI,
    boundaryNotes: [
      'SQLite acts as offline buffer; PostgreSQL remains authoritative.',
      'Every mutating sync envelope requires an idempotency key and checksum.',
      'Conflicts escalate to explicit policy handling instead of silent overwrite.',
    ],
    status: 'boundary_ready',
  },
  {
    id: DomainId.ControlReliability,
    order: 5,
    name: 'Control & Reliability',
    shortName: 'Control & Reliability',
    summary:
      'Boundary for tenant-isolation verification, RBAC policy enforcement, audit trails, reconciliation checks, and runtime health.',
    ownerRole: 'Security & Reliability Engineering',
    routePrefix: `${API_BASE_PATH}/control-reliability`,
    eventNamespace: 'control.reliability',
    rbacPrefix: `${DomainId.ControlReliability}:`,
    offlineSyncSupport: 'authoritative_only',
    aiGovernance: NO_AI,
    boundaryNotes: [
      'Fail-closed enforcement for missing tenant context or permissions.',
      'Tracks idempotency replay and deterministic invariant verification.',
      'Provides honest health and database verification status reporting.',
    ],
    status: 'boundary_ready',
  },
] as const;

export function getDomainManifest(id: DomainId): DomainManifest {
  const manifest = DOMAIN_MANIFESTS.find((entry) => entry.id === id);
  if (!manifest) {
    throw new Error(`Unknown domain ID: ${id}`);
  }
  return manifest;
}
