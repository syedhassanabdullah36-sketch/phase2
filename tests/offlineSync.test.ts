/**
 * Adversarial Contract & Controlled Boundary Tests for
 * `server/sales/offlineSync.ts` (P6.16).
 *
 * IMPORTANT: Controlled test doubles in this file simulate receipt storage,
 * sequence tracking, dependency checks, and restart lookups strictly in memory.
 * They are NOT live PostgreSQL ACID durability tests (`realPostgresVerified: false`),
 * do NOT mutate inventory/reservations/AR/invoices/taxes/payments, and do NOT
 * enable live offline synchronization (`P6-OD-10` remains unresolved).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import type { CustomerId } from '../src/shared/partyIdentityContracts.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type SalesOrderId,
  type SalesOrderLineId,
} from '../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import {
  MAX_OFFLINE_PAYLOAD_BYTES,
  OFFLINE_SYNC_VERSION,
  OfflineSyncCoordinator,
  buildOfflineSyncLockKeys,
  computeCanonicalPayloadHash,
  createUnavailableOfflineSyncPersistencePort,
  validateOfflineCommandEnvelope,
  verifyOfflineSyncReceipt,
  type OfflineCommandEnvelope,
  type OfflineSalesCommandPayload,
  type OfflineSyncPersistencePort,
  type OfflineSyncReceipt,
  type RecordOfflineReceiptInput,
  type RecordOfflineReceiptOutcome,
} from '../server/sales/offlineSync.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const CUST_1 = 'cust-1' as CustomerId;
const CUST_REL_1 = 'cust-rel-1' as CustomerRelationshipId;
const WH_1 = 'wh-main' as WarehouseId;
const PROD_1 = 'prod-rice' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const ORDER_1 = 'so-offline-1' as SalesOrderId;
const LINE_1 = 'sol-offline-1' as SalesOrderLineId;
const SERVER_ISO = '2026-06-15T12:00:00Z';

const PRINCIPAL_A: AuthPrincipal = Object.freeze({
  actorId: 'rep-human-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['field_sales_rep'],
  permissions: [SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK],
});

const PRINCIPAL_B: AuthPrincipal = Object.freeze({
  actorId: 'rep-human-2',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_B,
  roleIds: ['field_sales_rep'],
  permissions: [SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK],
});

const AI_PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'ai-sync-agent',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['ai_assistant'],
  permissions: [SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK],
});

const CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const CTX_B: TenantContext = Object.freeze({
  tenantId: TENANT_B,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

function makePayload(
  overrides: Partial<OfflineSalesCommandPayload> = {},
): OfflineSalesCommandPayload {
  return {
    lines: [
      {
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        requestedQty: 5_000n,
      },
    ],
    notes: 'Offline booking pending server revalidation',
    requestedDeliveryDateIso: '2026-06-20T00:00:00Z',
    amendReason: null,
    ...overrides,
  };
}

function makeEnvelope(
  overrides: Partial<OfflineCommandEnvelope> = {},
): OfflineCommandEnvelope {
  const payload = overrides.payload ?? makePayload();
  return {
    envelopeVersion: OFFLINE_SYNC_VERSION,
    schemaVersion: 'sales.offline.v1',
    commandId: 'cmd-101',
    idempotencyKey: 'idem-offline-101',
    deviceId: 'device-field-01',
    deviceSequence: 1,
    correlationId: 'corr-101',
    commandType: 'sales_order.create_draft',
    claimedTenantId: TENANT_A,
    claimedActorId: PRINCIPAL_A.actorId,
    claimedActorKind: ActorKind.HumanUser,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    salesOrderId: ORDER_1,
    warehouseId: WH_1,
    currency: SUPPORTED_COST_CURRENCY,
    expectedBusinessVersion: null,
    clientCreatedAtIso: '2026-06-15T11:30:00Z',
    dependencyCommandIds: [],
    payload,
    payloadHash: overrides.payloadHash ?? computeCanonicalPayloadHash(payload),
    syncMetadata: {
      attemptNumber: 1,
      originChannel: 'offline_field',
      appVersion: '1.0.0',
      offlineQueueId: 'queue-101',
    },
    ...overrides,
  };
}

interface SimulatedStoreState {
  readonly byKey: Map<string, OfflineSyncReceipt>;
  readonly byCmdId: Map<string, OfflineSyncReceipt>;
  readonly nextSeqByDevice: Map<string, number>;
  readonly businessVersions: Map<string, number>;
  throwOnRecord?: Error | null;
  returnAmbiguousOnRecord?: boolean;
  recordCalls: number;
}

function createControlledTestPersistence(
  sharedState?: SimulatedStoreState,
): { readonly port: OfflineSyncPersistencePort; readonly state: SimulatedStoreState } {
  const state: SimulatedStoreState = sharedState ?? {
    byKey: new Map(),
    byCmdId: new Map(),
    nextSeqByDevice: new Map(),
    businessVersions: new Map(),
    throwOnRecord: null,
    returnAmbiguousOnRecord: false,
    recordCalls: 0,
  };

  const scopeKey = (tenantId: TenantId, k: string) => `${tenantId}::${k}`;

  const port: OfflineSyncPersistencePort = {
    isDurable: true,
    adapterKind: 'controlled_test_double',
    realPostgresVerified: false,
    async lookupReceiptByIdempotencyKey(tenantId, idempotencyKey) {
      return state.byKey.get(scopeKey(tenantId, idempotencyKey)) ?? null;
    },
    async lookupReceiptByCommandId(tenantId, commandId) {
      return state.byCmdId.get(scopeKey(tenantId, commandId)) ?? null;
    },
    async getNextExpectedDeviceSequence(tenantId, deviceId) {
      return state.nextSeqByDevice.get(scopeKey(tenantId, deviceId)) ?? 1;
    },
    async checkDependenciesCommitted(tenantId, dependencyCommandIds) {
      const missingIds: string[] = [];
      for (const dep of dependencyCommandIds) {
        const rec = state.byCmdId.get(scopeKey(tenantId, dep));
        if (!rec || rec.isAmbiguous || rec.outcome !== 'accepted_provisional_staged') {
          missingIds.push(dep);
        }
      }
      return { missingIds };
    },
    async getCurrentBusinessVersion(tenantId, salesOrderId) {
      return state.businessVersions.get(scopeKey(tenantId, salesOrderId)) ?? null;
    },
    async recordReceiptAtomic(input: RecordOfflineReceiptInput): Promise<RecordOfflineReceiptOutcome> {
      state.recordCalls += 1;
      if (state.throwOnRecord) {
        throw state.throwOnRecord;
      }
      if (state.returnAmbiguousOnRecord) {
        return {
          status: 'ambiguous_outcome',
          receipt: null,
          message: 'Simulated commit acknowledgement lost.',
        };
      }
      const k = scopeKey(input.tenantId, input.receipt.idempotencyKey);
      const existing = state.byKey.get(k);
      if (existing) {
        if (existing.payloadHash !== input.receipt.payloadHash) {
          return { status: 'payload_conflict', receipt: existing };
        }
        return { status: 'duplicate_existing', receipt: existing };
      }
      state.byKey.set(k, input.receipt);
      state.byCmdId.set(scopeKey(input.tenantId, input.receipt.commandId), input.receipt);
      const dk = scopeKey(input.tenantId, input.receipt.deviceId);
      const cur = state.nextSeqByDevice.get(dk) ?? 1;
      if (input.receipt.deviceSequence === cur) {
        state.nextSeqByDevice.set(dk, cur + 1);
      }
      return { status: 'recorded', receipt: input.receipt };
    },
  };

  return { port, state };
}

// ---------------------------------------------------------------------------
// 1. Exact duplicate replay
// ---------------------------------------------------------------------------
test('P6.16-01: exact duplicate replay returns duplicate_command without repeating effects', async () => {
  const { port, state } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);
  const env = makeEnvelope();

  const first = await coord.processOfflineCommand({
    envelope: env,
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(first.ok, true);
  assert.equal(first.outcome, 'accepted_provisional_staged');
  assert.equal(first.routingDecision, 'staged_pending_p6_revalidation');
  assert.equal(first.businessStateMutated, false);
  assert.equal(first.inventoryMutated, false);
  assert.equal(first.ledgerMutated, false);
  assert.equal(first.invoiceFinalized, false);
  assert.equal(first.realPostgresVerified, false);
  assert.equal(first.isProductionReady, false);
  assert.equal(QUANTITY_SCALE, 1000);
  assert.ok(first.receipt);
  assert.equal(verifyOfflineSyncReceipt(first.receipt).valid, true);
  assert.equal(state.recordCalls, 1);

  const replay = await coord.processOfflineCommand({
    envelope: env,
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: '2026-06-15T12:05:00Z',
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.outcome, 'duplicate_command');
  assert.equal(replay.reasonCode, 'EXACT_DUPLICATE_REPLAY');
  assert.equal(replay.recoveryAction, 'none_safe_to_ignore');
  assert.equal(replay.routingDecision, 'none');
  assert.equal(state.recordCalls, 1);
});

// ---------------------------------------------------------------------------
// 2. Same key with altered payload
// ---------------------------------------------------------------------------
test('P6.16-02: same idempotencyKey with altered payload is rejected as payload_mismatch', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const first = await coord.processOfflineCommand({
    envelope: makeEnvelope(),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(first.ok, true);

  const alteredPayload = makePayload({ notes: 'Altered quantity or notes' });
  const conflict = await coord.processOfflineCommand({
    envelope: makeEnvelope({
      payload: alteredPayload,
      payloadHash: computeCanonicalPayloadHash(alteredPayload),
    }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.outcome, 'payload_mismatch');
  assert.equal(conflict.reasonCode, 'IDEMPOTENCY_PAYLOAD_MISMATCH');
  assert.equal(conflict.recoveryAction, 'manual_reconciliation_required');
  assert.equal(conflict.implicitLastWriteWins, false);
});

// ---------------------------------------------------------------------------
// 3. Cross-tenant replay
// ---------------------------------------------------------------------------
test('P6.16-03: cross-tenant replay isolates receipts and rejects mismatched claimedTenantId', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const tenantARes = await coord.processOfflineCommand({
    envelope: makeEnvelope({ claimedTenantId: TENANT_A }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(tenantARes.ok, true);

  // Tenant B replaying Tenant A's envelope with claimedTenantId=TENANT_A must fail closed
  const crossReplay = await coord.processOfflineCommand({
    envelope: makeEnvelope({ claimedTenantId: TENANT_A }),
    principal: PRINCIPAL_B,
    tenantContext: CTX_B,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(crossReplay.ok, false);
  assert.equal(crossReplay.outcome, 'tenant_mismatch');
  assert.equal(crossReplay.reasonCode, 'FORGED_AUTHORITY_CLAIM');

  // Tenant B with its own matching context/claims does NOT collide with Tenant A's receipt
  const tenantBRes = await coord.processOfflineCommand({
    envelope: makeEnvelope({
      claimedTenantId: TENANT_B,
      claimedActorId: PRINCIPAL_B.actorId,
    }),
    principal: PRINCIPAL_B,
    tenantContext: CTX_B,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(tenantBRes.ok, true);
  assert.equal(tenantBRes.outcome, 'accepted_provisional_staged');
});

// ---------------------------------------------------------------------------
// 4. Forged tenant and actor claims
// ---------------------------------------------------------------------------
test('P6.16-04: rejects forged actor, forged tenant, and header_unverified TenantContext', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const unverifiedCtx: TenantContext = {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'header_unverified',
  };
  const headerRes = await coord.processOfflineCommand({
    envelope: makeEnvelope(),
    principal: PRINCIPAL_A,
    tenantContext: unverifiedCtx,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(headerRes.ok, false);
  assert.equal(headerRes.reasonCode, 'UNVERIFIED_TENANT_CONTEXT');

  const forgedActor = await coord.processOfflineCommand({
    envelope: makeEnvelope({ claimedActorId: 'admin-forged' }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(forgedActor.ok, false);
  assert.equal(forgedActor.reasonCode, 'FORGED_AUTHORITY_CLAIM');

  const forgedTenant = await coord.processOfflineCommand({
    envelope: makeEnvelope({ claimedTenantId: TENANT_B }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(forgedTenant.ok, false);
  assert.equal(forgedTenant.outcome, 'tenant_mismatch');
  assert.equal(forgedTenant.reasonCode, 'FORGED_AUTHORITY_CLAIM');
});

// ---------------------------------------------------------------------------
// 5. Invalid payload hash
// ---------------------------------------------------------------------------
test('P6.16-05: rejects invalid or tampered payloadHash', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope({ payloadHash: '0'.repeat(32) }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reasonCode, 'INVALID_PAYLOAD_HASH');
});

// ---------------------------------------------------------------------------
// 6. Circular / accessor-based / prototype-polluted payload
// ---------------------------------------------------------------------------
test('P6.16-06: rejects circular references, getter accessors, and float quantities', () => {
  const circular: Record<string, unknown> = { ...makeEnvelope() };
  circular.self = circular;
  const circRes = validateOfflineCommandEnvelope(circular);
  assert.equal(circRes.valid, false);
  assert.equal(circRes.diagnostics[0]?.code, 'UNSAFE_OBJECT_STRUCTURE');

  const accessorPayload: Record<string, unknown> = { ...makePayload() };
  Object.defineProperty(accessorPayload, 'notes', {
    enumerable: true,
    get() {
      return 'evil-getter';
    },
  });
  const accRes = validateOfflineCommandEnvelope({
    ...makeEnvelope(),
    payload: accessorPayload,
  });
  assert.equal(accRes.valid, false);
  assert.equal(accRes.diagnostics[0]?.code, 'UNSAFE_OBJECT_STRUCTURE');

  const floatRes = validateOfflineCommandEnvelope({
    ...makeEnvelope(),
    payload: {
      ...makePayload(),
      lines: [
        {
          salesOrderLineId: LINE_1,
          productId: PROD_1,
          baseUnitId: UNIT_KG,
          requestedQty: 1.5,
        },
      ],
    },
  });
  assert.equal(floatRes.valid, false);
  assert.equal(floatRes.diagnostics[0]?.code, 'FLOAT_NUMBER_FORBIDDEN');
});

// ---------------------------------------------------------------------------
// 7. Oversized payload
// ---------------------------------------------------------------------------
test('P6.16-07: rejects oversized payloads exceeding MAX_OFFLINE_PAYLOAD_BYTES', () => {
  const bigLines = Array.from({ length: 100 }, (_, i) => ({
    salesOrderLineId: `sol-line-${String(i).padStart(4, '0')}-${'x'.repeat(60)}` as SalesOrderLineId,
    productId: `prod-${String(i).padStart(4, '0')}-${'p'.repeat(60)}` as ProductId,
    baseUnitId: UNIT_KG,
    requestedQty: 1_000n,
  }));
  const bigPayload = makePayload({ lines: bigLines });
  const env = makeEnvelope({
    payload: bigPayload,
    payloadHash: 'a'.repeat(32),
  });
  const res = validateOfflineCommandEnvelope(env);
  assert.equal(res.valid, false);
  assert.ok(res.payloadByteLength > MAX_OFFLINE_PAYLOAD_BYTES);
  assert.equal(res.diagnostics[0]?.code, 'PAYLOAD_TOO_LARGE');
});

// ---------------------------------------------------------------------------
// 8. Unsupported schema version
// ---------------------------------------------------------------------------
test('P6.16-08: rejects unsupported envelopeVersion and schemaVersion', () => {
  const badSchema = validateOfflineCommandEnvelope({
    ...makeEnvelope(),
    schemaVersion: 'sales.offline.v99',
  });
  assert.equal(badSchema.valid, false);
  assert.equal(badSchema.outcome, 'unsupported_schema');
  assert.equal(badSchema.diagnostics[0]?.code, 'UNSUPPORTED_SCHEMA');

  const badEnv = validateOfflineCommandEnvelope({
    ...makeEnvelope(),
    envelopeVersion: 'p6.99.v1',
  });
  assert.equal(badEnv.valid, false);
  assert.equal(badEnv.outcome, 'unsupported_schema');
});

// ---------------------------------------------------------------------------
// 9. Missing dependency
// ---------------------------------------------------------------------------
test('P6.16-09: rejects commands whose durable dependencies are missing', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope({
      commandId: 'cmd-102',
      idempotencyKey: 'idem-offline-102',
      dependencyCommandIds: ['cmd-missing-parent'],
    }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'missing_dependency');
  assert.equal(res.reasonCode, 'MISSING_DEPENDENCY');
  assert.equal(res.recoveryAction, 'wait_for_dependency_and_resubmit');
  assert.deepEqual(res.missingDependencyIds, ['cmd-missing-parent']);
});

// ---------------------------------------------------------------------------
// 10. Out-of-order device sequence
// ---------------------------------------------------------------------------
test('P6.16-10: rejects out-of-order device sequence numbers deterministically', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope({
      commandId: 'cmd-seq-3',
      idempotencyKey: 'idem-seq-3',
      deviceSequence: 3,
    }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'out_of_order_command');
  assert.equal(res.reasonCode, 'OUT_OF_ORDER_SEQUENCE');
  assert.equal(res.expectedDeviceSequence, 1);
  assert.equal(res.recoveryAction, 'resync_device_sequence');
});

// ---------------------------------------------------------------------------
// 11. Stale business version
// ---------------------------------------------------------------------------
test('P6.16-11: rejects stale business version without implicit last-write-wins', async () => {
  const { port, state } = createControlledTestPersistence();
  state.businessVersions.set(`${TENANT_A}::${ORDER_1}`, 4);
  const coord = new OfflineSyncCoordinator(port);

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope({
      commandId: 'cmd-amend-stale',
      idempotencyKey: 'idem-amend-stale',
      commandType: 'sales_order.amend_draft',
      expectedBusinessVersion: 2,
      payload: makePayload({ amendReason: 'Customer requested extra unit' }),
      payloadHash: computeCanonicalPayloadHash(
        makePayload({ amendReason: 'Customer requested extra unit' }),
      ),
    }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'stale_business_version');
  assert.equal(res.reasonCode, 'STALE_BUSINESS_VERSION');
  assert.equal(res.currentBusinessVersion, 4);
  assert.equal(res.implicitLastWriteWins, false);
});

// ---------------------------------------------------------------------------
// 12. Client timestamp manipulation
// ---------------------------------------------------------------------------
test('P6.16-12: client timestamp never affects ordering, auth, or receipt server timestamp', async () => {
  const { port } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const futureClientEnv = makeEnvelope({
    commandId: 'cmd-future-ts',
    idempotencyKey: 'idem-future-ts',
    deviceSequence: 2,
    clientCreatedAtIso: '2099-12-31T23:59:59Z',
  });
  const blockedBySeq = await coord.processOfflineCommand({
    envelope: futureClientEnv,
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(blockedBySeq.ok, false);
  assert.equal(blockedBySeq.outcome, 'out_of_order_command');
  assert.equal(blockedBySeq.clientTimestampUsedForOrdering, false);
  assert.equal(blockedBySeq.clientTimestampUsedForAuth, false);

  const pastClientEnv = makeEnvelope({
    clientCreatedAtIso: '2001-01-01T00:00:00Z',
  });
  const accepted = await coord.processOfflineCommand({
    envelope: pastClientEnv,
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.receipt?.serverReceivedAtIso, SERVER_ISO);
  assert.equal(
    accepted.receipt?.clientCreatedAtIsoInformational,
    '2001-01-01T00:00:00Z',
  );
  assert.equal(accepted.auditEvent.serverReceivedAtIso, SERVER_ISO);
  assert.equal(accepted.auditEvent.isPersisted, false);
});

// ---------------------------------------------------------------------------
// 13. AI-originated mutation attempt (NO_AI)
// ---------------------------------------------------------------------------
test('P6.16-13: strictly blocks AI-originated offline sales mutations (NO_AI)', async () => {
  const { port, state } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope({
      claimedActorId: AI_PRINCIPAL.actorId,
      claimedActorKind: ActorKind.AiAgent,
    }),
    principal: AI_PRINCIPAL,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'policy_or_auth_rejected');
  assert.equal(res.reasonCode, 'AI_ACTOR_FORBIDDEN');
  assert.equal(state.recordCalls, 0);
});

// ---------------------------------------------------------------------------
// 14. Unauthorized price / discount / credit / tax override in payload
// ---------------------------------------------------------------------------
test('P6.16-14: rejects client payloads attempting price, discount, credit, or tax overrides', () => {
  for (const [k, v] of [
    ['unitPricePaisa', 100n],
    ['discountBps', 500],
    ['creditOverride', true],
    ['taxAmountPaisa', 0n],
    ['finalInvoiceNumber', 'INV-001'],
    ['ownerRatificationClaim', true],
    ['tenantId', TENANT_B],
  ] as const) {
    const res = validateOfflineCommandEnvelope({
      ...makeEnvelope(),
      payload: {
        ...makePayload(),
        [k]: v,
      },
    });
    assert.equal(res.valid, false, `Expected ${k} to be rejected`);
    assert.equal(res.diagnostics[0]?.code, 'UNAUTHORIZED_COMMERCIAL_OVERRIDE');
  }
});

// ---------------------------------------------------------------------------
// 15. Direct inventory or financial mutation attempt
// ---------------------------------------------------------------------------
test('P6.16-15: rejects offline command types targeting inventory, reservations, ledger, invoices, tax, or payments', async () => {
  const { port, state } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);

  for (const cmdType of [
    'inventory.deduct_stock',
    'reservation.consume',
    'ledger.post_ar',
    'invoice.finalize',
    'tax.file_fbr',
    'credit_note.issue',
    'payment.post_receipt',
  ]) {
    const res = await coord.processOfflineCommand({
      envelope: { ...makeEnvelope(), commandType: cmdType },
      principal: PRINCIPAL_A,
      tenantContext: CTX_A,
      serverReceivedAtIso: SERVER_ISO,
    });
    assert.equal(res.ok, false);
    assert.equal(res.reasonCode, 'DIRECT_MUTATION_FORBIDDEN');
  }
  assert.equal(state.recordCalls, 0);
});

// ---------------------------------------------------------------------------
// 16. Persistence unavailable (default fail-closed adapter)
// ---------------------------------------------------------------------------
test('P6.16-16: default unavailable persistence port fails closed with persistence_unavailable', async () => {
  const coord = new OfflineSyncCoordinator(createUnavailableOfflineSyncPersistencePort());

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope(),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'persistence_unavailable');
  assert.equal(res.reasonCode, 'PERSISTENCE_UNAVAILABLE');
  assert.equal(res.recoveryAction, 'retry_when_persistence_available');
  assert.equal(res.persistenceAdapterKind, 'unavailable_default');
  assert.equal(res.businessStateMutated, false);
  assert.equal(res.realPostgresVerified, false);

  const rec = await coord.recoverCommandOutcome({
    tenantContext: CTX_A,
    commandId: 'cmd-101',
    idempotencyKey: 'idem-offline-101',
  });
  assert.equal(rec.status, 'persistence_unavailable');
  assert.equal(rec.safeToAutoRetry, false);
});

// ---------------------------------------------------------------------------
// 17. Restart with missing durable receipt
// ---------------------------------------------------------------------------
test('P6.16-17: restart recovery fails closed when durable receipt is missing', async () => {
  // Fresh empty store simulates restart where unpersisted receipt was lost
  const { port } = createControlledTestPersistence();
  const restartedCoord = new OfflineSyncCoordinator(port);

  const recovery = await restartedCoord.recoverCommandOutcome({
    tenantContext: CTX_A,
    commandId: 'cmd-lost-on-restart',
    idempotencyKey: 'idem-lost-on-restart',
  });
  assert.equal(recovery.status, 'missing_durable_receipt_fail_closed');
  assert.equal(recovery.safeToAutoRetry, false);
  assert.equal(recovery.receipt, null);
  assert.equal(recovery.realPostgresVerified, false);
});

// ---------------------------------------------------------------------------
// 18. Ambiguous commit outcome
// ---------------------------------------------------------------------------
test('P6.16-18: ambiguous commit outcomes fail closed without automatic retry', async () => {
  const { port, state } = createControlledTestPersistence();
  state.returnAmbiguousOnRecord = true;
  const coord = new OfflineSyncCoordinator(port);

  const res = await coord.processOfflineCommand({
    envelope: makeEnvelope(),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.outcome, 'ambiguous_transaction_outcome');
  assert.equal(res.reasonCode, 'AMBIGUOUS_COMMIT_OUTCOME');
  assert.equal(res.recoveryAction, 'manual_reconciliation_required');
  assert.equal(res.autoRetried, false);

  // Also test thrown exception during persistence commit
  state.returnAmbiguousOnRecord = false;
  state.throwOnRecord = new Error('TCP reset after COMMIT packet');
  const thrownRes = await coord.processOfflineCommand({
    envelope: makeEnvelope({ commandId: 'cmd-throw', idempotencyKey: 'idem-throw' }),
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(thrownRes.ok, false);
  assert.equal(thrownRes.outcome, 'ambiguous_transaction_outcome');
  assert.equal(thrownRes.autoRetried, false);
});

// ---------------------------------------------------------------------------
// 19. Concurrent duplicate submissions
// ---------------------------------------------------------------------------
test('P6.16-19: concurrent duplicate submissions converge to one recorded receipt', async () => {
  const { port, state } = createControlledTestPersistence();
  const coord = new OfflineSyncCoordinator(port);
  const env = makeEnvelope();

  const [r1, r2, r3] = await Promise.all([
    coord.processOfflineCommand({
      envelope: env,
      principal: PRINCIPAL_A,
      tenantContext: CTX_A,
      serverReceivedAtIso: SERVER_ISO,
    }),
    coord.processOfflineCommand({
      envelope: env,
      principal: PRINCIPAL_A,
      tenantContext: CTX_A,
      serverReceivedAtIso: SERVER_ISO,
    }),
    coord.processOfflineCommand({
      envelope: env,
      principal: PRINCIPAL_A,
      tenantContext: CTX_A,
      serverReceivedAtIso: SERVER_ISO,
    }),
  ]);

  const outcomes = [r1.outcome, r2.outcome, r3.outcome];
  assert.equal(
    outcomes.filter((o) => o === 'accepted_provisional_staged').length,
    1,
  );
  assert.equal(outcomes.filter((o) => o === 'duplicate_command').length, 2);
  assert.equal(state.byKey.size, 1);
});

// ---------------------------------------------------------------------------
// 20. Deterministic replay, lock order, restart recovery & runtime purity scan
// ---------------------------------------------------------------------------
test('P6.16-20: deterministic replay, canonical lock ordering, restart recovery, and purity scan', async () => {
  const shared: SimulatedStoreState = {
    byKey: new Map(),
    byCmdId: new Map(),
    nextSeqByDevice: new Map(),
    businessVersions: new Map(),
    recordCalls: 0,
  };
  const { port: p1 } = createControlledTestPersistence(shared);
  const coord1 = new OfflineSyncCoordinator(p1);
  const env = makeEnvelope();

  const first = await coord1.processOfflineCommand({
    envelope: env,
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    serverReceivedAtIso: SERVER_ISO,
  });
  assert.equal(first.ok, true);
  assert.ok(first.receipt);
  assert.deepEqual(
    first.canonicalLockOrder.map((k) => k.scope),
    ['idempotency', 'sales_order'],
  );
  assert.deepEqual(
    buildOfflineSyncLockKeys({
      tenantId: TENANT_A,
      idempotencyKey: env.idempotencyKey,
      salesOrderId: env.salesOrderId,
    }).map((k) => k.scope),
    ['idempotency', 'sales_order'],
  );

  // Simulated restart reading from the same controlled test-double store
  const { port: p2 } = createControlledTestPersistence(shared);
  const coord2 = new OfflineSyncCoordinator(p2);
  const recovered = await coord2.recoverCommandOutcome({
    tenantContext: CTX_A,
    commandId: env.commandId,
    idempotencyKey: env.idempotencyKey,
  });
  assert.equal(recovered.status, 'committed_receipt_found');
  assert.equal(recovered.safeToAutoRetry, false);
  assert.equal(recovered.receipt?.integrityDigest, first.receipt.integrityDigest);
  assert.equal(recovered.realPostgresVerified, false);

  // Tampered receipt fails verification
  assert.equal(
    verifyOfflineSyncReceipt({
      ...first.receipt,
      integrityDigest: 'f'.repeat(32),
    }).valid,
    false,
  );

  // Determinism check for canonical payload hashing
  const h1 = computeCanonicalPayloadHash(makePayload());
  const h2 = computeCanonicalPayloadHash({
    amendReason: null,
    requestedDeliveryDateIso: '2026-06-20T00:00:00Z',
    notes: 'Offline booking pending server revalidation',
    lines: [
      {
        requestedQty: 5_000n,
        baseUnitId: UNIT_KG,
        productId: PROD_1,
        salesOrderLineId: LINE_1,
      },
    ],
  });
  assert.equal(h1, h2);

  // Static purity scan
  const source = fs.readFileSync(path.resolve('server/sales/offlineSync.ts'), 'utf8');
  assert.doesNotMatch(
    source,
    /\b(?:process\.env|localStorage|sessionStorage|eval\(|new Function|Date\.now|new Date|Math\.random|localeCompare)\b/,
  );
});
