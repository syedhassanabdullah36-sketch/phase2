/**
 * P8.16 — Pure Offline Delivery Replay & Recovery Validators.
 *
 * Deterministic, zero-I/O, zero-mutation evaluator preserving original
 * operation order and history. Never silently discards, reorders, or marks
 * rejected/interrupted operations successful.
 *
 * Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { DELIVERY_LOCK_SUB_TIER, type DeliveryOfflineOpId } from './deliveryContracts.ts';
import {
  ALLOWED_DELIVERY_OFFLINE_OPERATION_TYPES,
  DELIVERY_OFFLINE_GOVERNANCE_VERSION,
  DELIVERY_OFFLINE_NON_CLAIMS,
  DELIVERY_OFFLINE_STATUS_TO_SYNC_STATE,
  DeliveryOfflineErrorCode,
  FORBIDDEN_OFFLINE_AUTHORITY_ACTIONS,
  MAX_DELIVERY_OFFLINE_BATCH_SIZE,
  MAX_DELIVERY_OFFLINE_DEPENDENCIES,
  MAX_DELIVERY_OFFLINE_RETRY_ATTEMPTS,
  SUPPORTED_DELIVERY_DIGEST_ALGORITHMS,
  SUPPORTED_DELIVERY_OFFLINE_SCHEMA_VERSIONS,
  type DeliveryOfflineIssue,
  type DeliveryOfflineOperationEnvelope,
  type DeliveryOfflineRecoveryScenario,
  type DeliveryOfflineReplayEvaluationResult,
  type DeliveryOfflineReplayStatus,
  type EvaluateDeliveryOfflineReplayInput,
  type EvaluatedOfflineOperationResult,
  type PriorProcessedOfflineOperationRef,
} from './deliveryOfflineContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import { validateAuthorityBoundariesInvariant } from './deliveryWorkflowInvariants.ts';
import { ActorKind } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ALLOWED_OP_TYPES = new Set<string>(ALLOWED_DELIVERY_OFFLINE_OPERATION_TYPES);
const FORBIDDEN_OP_TYPES = new Set<string>(FORBIDDEN_OFFLINE_AUTHORITY_ACTIONS);
const SUPPORTED_SCHEMAS = new Set<string>(SUPPORTED_DELIVERY_OFFLINE_SCHEMA_VERSIONS);
const SUPPORTED_DIGESTS = new Set<string>(SUPPORTED_DELIVERY_DIGEST_ALGORITHMS);

function isNonEmpty(v: unknown, maxLen = 512): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function hasUntrustedClaims(op: DeliveryOfflineOperationEnvelope): boolean {
  const c = op.untrustedClientClaims;
  if (!c) return false;
  return (
    c.bypassAuth === true ||
    c.bypassSod === true ||
    c.assertedApproved === true ||
    typeof c.assertedActorId === 'string' ||
    typeof c.assertedTenantId === 'string' ||
    (Array.isArray(c.assertedRoleIds) && c.assertedRoleIds.length > 0)
  );
}

/**
 * Deterministic 3-color DFS detecting all operation IDs participating in any
 * dependency cycle within the submitted batch.
 */
function findCycleOperationIds(
  operations: readonly DeliveryOfflineOperationEnvelope[],
): Set<string> {
  const graph = new Map<string, readonly string[]>();
  for (const op of operations) {
    if (!graph.has(op.operationId)) {
      graph.set(op.operationId, op.dependsOnOperationIds);
    }
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const inCycle = new Set<string>();
  const stack: string[] = [];

  const dfs = (id: string): void => {
    state.set(id, 1);
    stack.push(id);
    const deps = graph.get(id) ?? [];
    for (const dep of deps) {
      if (!graph.has(dep)) continue;
      const ds = state.get(dep) ?? 0;
      if (ds === 0) {
        dfs(dep);
      } else if (ds === 1) {
        const startIdx = stack.indexOf(dep);
        if (startIdx >= 0) {
          for (let i = startIdx; i < stack.length; i++) {
            inCycle.add(stack[i]);
          }
        }
      }
    }
    stack.pop();
    state.set(id, 2);
  };

  for (const op of operations) {
    if ((state.get(op.operationId) ?? 0) === 0) {
      dfs(op.operationId);
    }
  }
  return inCycle;
}

/**
 * Pure, deterministic, fail-closed offline delivery replay batch evaluator.
 * Never claims durable persistence or live authenticated sync when the backing
 * infrastructure flags are false.
 */
export function evaluateDeliveryOfflineReplayBatch(
  input: EvaluateDeliveryOfflineReplayInput,
): DeliveryOfflineReplayEvaluationResult {
  const batchIssues: DeliveryOfflineIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];
  const recoverySet = new Set<DeliveryOfflineRecoveryScenario>();
  const preservedOperationOrderIds: DeliveryOfflineOpId[] = input.operations.map(
    (o) => o.operationId,
  );

  // 1. Authority boundary non-claims (reuse P8.06 invariant).
  if (input.requestedAuthorityClaims) {
    const boundaryDiags = validateAuthorityBoundariesInvariant(
      'delivery_trip',
      input.requestedAuthorityClaims,
      input.batchId,
    );
    if (boundaryDiags.length > 0) {
      workflowDiagnostics.push(...boundaryDiags);
      batchIssues.push({
        code: DeliveryOfflineErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        operationId: null,
        message: 'Requested authority claims violate P8.16 offline delivery non-claim boundaries.',
        recoveryGuidance:
          'Offline delivery cannot claim inventory, reservation, receipt, Khata, financial, or warehouse posting authority.',
      });
    }
  }

  // 2. Batch size cap.
  if (input.operations.length > MAX_DELIVERY_OFFLINE_BATCH_SIZE) {
    batchIssues.push({
      code: DeliveryOfflineErrorCode.BatchLimitExceeded,
      severity: 'error',
      operationId: null,
      message: `Replay batch size (${input.operations.length}) exceeds cap (${MAX_DELIVERY_OFFLINE_BATCH_SIZE}).`,
      recoveryGuidance: 'Split replay batch while preserving original clientSequenceNumber order.',
    });
  }

  // 3. NO_AI enforcement on principal.
  if (input.auth.principal.actorKind === ActorKind.AiAgent) {
    batchIssues.push({
      code: DeliveryOfflineErrorCode.AiActorForbidden,
      severity: 'error',
      operationId: null,
      message: 'AI actor is forbidden for consequential offline delivery replay decisions (NO_AI).',
      recoveryGuidance: 'Require an authenticated human principal for replay submission.',
    });
  }

  // 4. Server & auth availability gates.
  const serverUnavailable = !input.auth.serverAvailable;
  const authUnavailable =
    !input.auth.authResolverAvailable || input.auth.tenantContext.source !== 'auth_token';

  if (serverUnavailable) {
    recoverySet.add('server_unavailable');
    batchIssues.push({
      code: DeliveryOfflineErrorCode.ServerUnavailable,
      severity: 'error',
      operationId: null,
      message: 'Authoritative server is unavailable; offline replay cannot be confirmed.',
      recoveryGuidance:
        'Retain operations locally as pending_local/queued_for_upload without claiming sync succeeded.',
    });
  }
  if (authUnavailable) {
    recoverySet.add('authorization_unavailable');
    batchIssues.push({
      code: DeliveryOfflineErrorCode.AuthUnavailable,
      severity: 'error',
      operationId: null,
      message: 'Server authentication resolver is unavailable or tenant context is unverified.',
      recoveryGuidance: 'Fail closed until verified auth_token context is supplied.',
    });
  }

  // 5. Batch-level tenant isolation.
  if (
    input.auth.tenantContext.tenantId !== input.tenantId ||
    input.auth.principal.tenantId !== input.tenantId
  ) {
    recoverySet.add('cross_tenant_operation');
    batchIssues.push({
      code: DeliveryOfflineErrorCode.CrossTenantMismatch,
      severity: 'error',
      operationId: null,
      message: 'Replay batch tenantId does not match authenticated principal/tenant context.',
      recoveryGuidance: 'Reject cross-tenant replay batches permanently.',
    });
  }

  // 6. Durable persistence capability gate (never claim durability unless ALL 7 hold).
  const infra = input.infrastructure;
  const allDurableCapabilitiesVerified =
    infra.durableClientQueue &&
    infra.atomicOperationInsert &&
    infra.crashSafeReplayCheckpoints &&
    infra.serverUniqueIdempotencyConstraint &&
    infra.tenantScopedReplayTransactions &&
    infra.durableAuditOutbox &&
    infra.authenticatedSyncTransport;
  const persistenceUnavailable = !allDurableCapabilitiesVerified;

  if (persistenceUnavailable) {
    batchIssues.push({
      code: DeliveryOfflineErrorCode.PersistenceUnavailable,
      severity: 'error',
      operationId: null,
      message:
        'One or more required durable offline/server persistence capabilities are unavailable; replay is non-durable policy evaluation only.',
      recoveryGuidance:
        'Do not claim durable offline synchronization until local queue, atomic insert, checkpoints, unique idempotency, tenant transactions, audit outbox, and authenticated sync exist.',
    });
  }

  // 7. Build immutable lookup indices (prior processed ops + batch deps + cycle detection).
  const priorByOpId = new Map<string, PriorProcessedOfflineOperationRef>();
  const priorByIdemKey = new Map<string, PriorProcessedOfflineOperationRef>();
  const priorAttempts = new Map<string, PriorProcessedOfflineOperationRef>();

  for (const p of input.priorProcessedOperations) {
    if (p.tenantId === input.tenantId) {
      priorByOpId.set(p.operationId, p);
      priorByIdemKey.set(p.idempotencyKey, p);
      if (p.stopId !== null && p.attemptId !== null) {
        priorAttempts.set(`${p.stopId}:${p.attemptId}`, p);
      }
    }
  }

  const batchOpIds = new Set<string>(input.operations.map((o) => o.operationId));
  const cycleIds = findCycleOperationIds(input.operations);
  const seenBatchOpIds = new Set<string>();
  const seenBatchIdemKeys = new Set<string>();
  const seenBatchAttempts = new Map<string, DeliveryOfflineOperationEnvelope>();
  const effectiveMaxRetries =
    Number.isSafeInteger(input.maxRetryAttempts) && input.maxRetryAttempts > 0
      ? Math.min(input.maxRetryAttempts, MAX_DELIVERY_OFFLINE_RETRY_ATTEMPTS)
      : MAX_DELIVERY_OFFLINE_RETRY_ATTEMPTS;

  let expectedSeq = input.startingExpectedSequence;
  let interruptedReached = false;

  const orderedOperationResults: EvaluatedOfflineOperationResult[] = [];

  for (let i = 0; i < input.operations.length; i++) {
    const op = input.operations[i];
    const opIssues: DeliveryOfflineIssue[] = [];
    let recoveryScenario: DeliveryOfflineRecoveryScenario | null = null;
    let idempotentReplay = false;
    let nextStatus: DeliveryOfflineReplayStatus = 'accepted_for_server_eval';

    const mark = (
      status: DeliveryOfflineReplayStatus,
      scenario: DeliveryOfflineRecoveryScenario | null,
    ) => {
      // Precedence: unresolved_interrupted / rejected / conflicted / dependency_blocked / sequence_gap_held / retry_exhausted
      nextStatus = status;
      if (scenario !== null) {
        recoveryScenario = scenario;
        recoverySet.add(scenario);
      }
    };

    // Interrupted replay latch: never convert interrupted or later ops to success!
    if (interruptedReached || input.interruptedAtOperationId === op.operationId) {
      interruptedReached = true;
      opIssues.push({
        code: DeliveryOfflineErrorCode.PartialReplayInterrupted,
        severity: 'error',
        operationId: op.operationId,
        message:
          input.interruptedAtOperationId === op.operationId
            ? `Replay interrupted at operation '${op.operationId}'; outcome is unknown.`
            : `Operation '${op.operationId}' follows interrupted operation '${input.interruptedAtOperationId}'; held unresolved.`,
        recoveryGuidance:
          'Leave interrupted and subsequent operations unresolved until durable server checkpoint reconciliation runs.',
      });
      mark('unresolved_interrupted', 'partial_replay_interruption');
    } else {
      // Envelope structural checks.
      if (
        !isNonEmpty(op.operationId, 128) ||
        !isNonEmpty(op.idempotencyKey, 128) ||
        !isNonEmpty(op.capturedAtUtc, 64) ||
        !Number.isSafeInteger(op.clientSequenceNumber) ||
        op.clientSequenceNumber < 1 ||
        !Number.isSafeInteger(op.expectedAggregateVersion) ||
        op.expectedAggregateVersion < 1 ||
        !Number.isSafeInteger(op.attemptCount) ||
        op.attemptCount < 0
      ) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.MalformedEnvelope,
          severity: 'error',
          operationId: op.operationId || null,
          message: 'Offline operation envelope is missing required valid identifiers, timestamps, sequence, or version fields.',
          recoveryGuidance: 'Preserve malformed envelope immutably and reject replay.',
        });
        mark('rejected', null);
      }

      // Retry exhaustion check.
      if (op.attemptCount > effectiveMaxRetries) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.RetryExhausted,
          severity: 'error',
          operationId: op.operationId,
          message: `attemptCount (${op.attemptCount}) exceeds maxRetryAttempts (${effectiveMaxRetries}).`,
          recoveryGuidance: 'Halt automatic retries and escalate preserved envelope to manual review.',
        });
        mark('retry_exhausted', 'retry_exhausted');
      }

      // Untrusted client claims check (NEVER trust client identity/role/approval).
      if (hasUntrustedClaims(op)) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.UntrustedClientClaim,
          severity: 'error',
          operationId: op.operationId,
          message: 'Client-supplied identity, role, tenant, approval, or bypass claims are rejected.',
          recoveryGuidance: 'Re-authenticate server-side and strip client-asserted authority claims.',
        });
        mark('rejected', 'authorization_unavailable');
      }

      // Cross-tenant & trip binding checks.
      if (op.tenantId !== input.tenantId) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.CrossTenantMismatch,
          severity: 'error',
          operationId: op.operationId,
          message: `Operation '${op.operationId}' tenantId ('${op.tenantId}') does not match batch tenantId ('${input.tenantId}').`,
          recoveryGuidance: 'Quarantine and permanently reject cross-tenant offline operations.',
        });
        mark('rejected', 'cross_tenant_operation');
      }

      if (op.tripId !== input.tripId) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.MalformedEnvelope,
          severity: 'error',
          operationId: op.operationId,
          message: `Operation '${op.operationId}' tripId ('${op.tripId}') does not match batch tripId ('${input.tripId}').`,
          recoveryGuidance: 'Submit operations within their matching trip replay batch.',
        });
        mark('rejected', null);
      }

      // Forbidden authority actions & bounded scope allowlist.
      if (FORBIDDEN_OP_TYPES.has(op.operationType)) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.ForbiddenOfflineAction,
          severity: 'error',
          operationId: op.operationId,
          message: `Offline clients are forbidden from executing '${op.operationType}'.`,
          recoveryGuidance:
            'Perform driver assignment, custody transfer, warehouse receiving, inventory, receipt/Khata, refund, or lifecycle decisions online through verified authorities.',
        });
        mark('rejected', null);
      } else if (!ALLOWED_OP_TYPES.has(op.operationType)) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.UnsupportedOperationType,
          severity: 'error',
          operationId: op.operationId,
          message: `Unsupported offline operationType '${op.operationType}'.`,
          recoveryGuidance: 'Restrict offline capture to allowed P8.16 delivery operation types.',
        });
        mark('rejected', null);
      }

      // Schema version validation.
      if (!SUPPORTED_SCHEMAS.has(op.schemaVersion)) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.UnsupportedSchemaVersion,
          severity: 'error',
          operationId: op.operationId,
          message: `Unsupported schemaVersion '${op.schemaVersion}'.`,
          recoveryGuidance: `Upgrade envelope schema to one of: ${SUPPORTED_DELIVERY_OFFLINE_SCHEMA_VERSIONS.join(', ')}.`,
        });
        mark('rejected', 'unsupported_schema');
      }

      // Digest algorithm discriminator & digest integrity check.
      if (!SUPPORTED_DIGESTS.has(op.digestAlgorithm) || !SHA256_HEX_RE.test(op.payloadDigest)) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.InvalidDigest,
          severity: 'error',
          operationId: op.operationId,
          message: `Invalid digestAlgorithm ('${op.digestAlgorithm}') or payloadDigest format.`,
          recoveryGuidance: 'Use lowercase 64-hex sha256 payload digest.',
        });
        mark('rejected', 'digest_mismatch');
      } else if (
        input.serverVerifiedDigests &&
        input.serverVerifiedDigests.has(op.operationId) &&
        input.serverVerifiedDigests.get(op.operationId) !== op.payloadDigest
      ) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.DigestMismatch,
          severity: 'error',
          operationId: op.operationId,
          message: `payloadDigest for '${op.operationId}' does not match server-recomputed digest.`,
          recoveryGuidance: 'Reject corrupted or tampered operation envelope and audit immediately.',
        });
        mark('rejected', 'digest_mismatch');
      }

      // Dependency cap, missing parents, and cycle detection.
      if (op.dependsOnOperationIds.length > MAX_DELIVERY_OFFLINE_DEPENDENCIES) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.MalformedEnvelope,
          severity: 'error',
          operationId: op.operationId,
          message: `Dependency count exceeds cap (${MAX_DELIVERY_OFFLINE_DEPENDENCIES}).`,
          recoveryGuidance: 'Reduce operation dependency fan-in.',
        });
        mark('rejected', null);
      }
      if (cycleIds.has(op.operationId)) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.DependencyCycle,
          severity: 'error',
          operationId: op.operationId,
          message: `Operation '${op.operationId}' participates in a dependency cycle.`,
          recoveryGuidance: 'Break cyclic dependency graph before replay.',
        });
        mark('conflicted', 'dependency_cycle');
      } else {
        for (const depId of op.dependsOnOperationIds) {
          if (!priorByOpId.has(depId) && !batchOpIds.has(depId)) {
            opIssues.push({
              code: DeliveryOfflineErrorCode.MissingParentOperation,
              severity: 'error',
              operationId: op.operationId,
              message: `Missing parent dependency '${depId}' for operation '${op.operationId}'.`,
              recoveryGuidance: 'Hold operation dependency_blocked until parent operation arrives.',
            });
            mark('dependency_blocked', 'missing_parent_operation');
          }
        }
      }

      // Idempotency & duplicate detection (prior history + intra-batch).
      const priorMatch = priorByOpId.get(op.operationId) ?? priorByIdemKey.get(op.idempotencyKey);
      if (priorMatch) {
        if (
          priorMatch.operationId === op.operationId &&
          priorMatch.idempotencyKey === op.idempotencyKey &&
          priorMatch.payloadDigest === op.payloadDigest &&
          priorMatch.digestAlgorithm === op.digestAlgorithm
        ) {
          idempotentReplay = true;
          recoverySet.add('duplicate_replay');
          if (opIssues.length === 0) {
            nextStatus = 'idempotent_replay';
            recoveryScenario = 'duplicate_replay';
          }
        } else {
          opIssues.push({
            code: DeliveryOfflineErrorCode.IdempotencyPayloadConflict,
            severity: 'error',
            operationId: op.operationId,
            message: `Operation '${op.operationId}' or idempotencyKey '${op.idempotencyKey}' conflicts with prior digest/identity.`,
            recoveryGuidance: 'Reject conflicting replay; preserve both records for audit.',
          });
          mark('conflicted', 'duplicate_replay');
        }
      } else if (
        seenBatchOpIds.has(op.operationId) ||
        seenBatchIdemKeys.has(op.idempotencyKey)
      ) {
        opIssues.push({
          code: DeliveryOfflineErrorCode.DuplicateOperation,
          severity: 'error',
          operationId: op.operationId,
          message: `Duplicate operationId or idempotencyKey '${op.operationId}' inside same replay batch.`,
          recoveryGuidance: 'Deduplicate batch while preserving original capture history.',
        });
        mark('conflicted', 'duplicate_replay');
      }
      seenBatchOpIds.add(op.operationId);
      seenBatchIdemKeys.add(op.idempotencyKey);

      // Client sequence ordering & gap detection (never reorder silently).
      if (!idempotentReplay && Number.isSafeInteger(op.clientSequenceNumber) && op.clientSequenceNumber >= 1) {
        if (op.clientSequenceNumber > expectedSeq) {
          opIssues.push({
            code: DeliveryOfflineErrorCode.SequenceGap,
            severity: 'error',
            operationId: op.operationId,
            message: `Sequence gap: expected ${expectedSeq}, received ${op.clientSequenceNumber}.`,
            recoveryGuidance: 'Hold in sequence_gap_held until missing earlier operation arrives.',
          });
          mark('sequence_gap_held', 'sequence_gap');
        } else if (op.clientSequenceNumber < expectedSeq) {
          opIssues.push({
            code: DeliveryOfflineErrorCode.OutOfOrderSequence,
            severity: 'error',
            operationId: op.operationId,
            message: `Out-of-order sequence: expected >= ${expectedSeq}, received ${op.clientSequenceNumber}.`,
            recoveryGuidance: 'Preserve original order and escalate out-of-order replay for review.',
          });
          mark('conflicted', 'sequence_gap');
        } else {
          expectedSeq += 1;
        }
      }

      // Stale aggregate version detection (trip-level and stop-level).
      if (!idempotentReplay) {
        if (op.stopId !== null && input.currentStopVersions.has(op.stopId)) {
          const currentStopVer = input.currentStopVersions.get(op.stopId)!;
          if (op.expectedAggregateVersion < currentStopVer) {
            opIssues.push({
              code: DeliveryOfflineErrorCode.StaleStopVersion,
              severity: 'error',
              operationId: op.operationId,
              message: `Stale stop version for '${op.stopId}': expected=${op.expectedAggregateVersion} < server=${currentStopVer}.`,
              recoveryGuidance: 'Hold conflicted until server stop state is reconciled manually.',
            });
            mark('conflicted', 'stale_stop_version');
          }
        } else if (op.expectedAggregateVersion < input.currentTripVersion) {
          opIssues.push({
            code: DeliveryOfflineErrorCode.StaleTripVersion,
            severity: 'error',
            operationId: op.operationId,
            message: `Stale trip version for '${op.tripId}': expected=${op.expectedAggregateVersion} < server=${input.currentTripVersion}.`,
            recoveryGuidance: 'Hold conflicted until current server trip snapshot is reviewed.',
          });
          mark('conflicted', 'stale_trip_version');
        }
      }

      // Conflicting delivery attempts on identical (stopId, attemptId).
      if (!idempotentReplay && op.stopId !== null && op.attemptId !== null) {
        const attemptKey = `${op.stopId}:${op.attemptId}`;
        const priorAtt = priorAttempts.get(attemptKey);
        if (
          priorAtt &&
          (priorAtt.payloadDigest !== op.payloadDigest ||
            (op.outcomeFingerprint != null &&
              priorAtt.outcomeFingerprint != null &&
              priorAtt.outcomeFingerprint !== op.outcomeFingerprint))
        ) {
          opIssues.push({
            code: DeliveryOfflineErrorCode.ConflictingDeliveryAttempt,
            severity: 'error',
            operationId: op.operationId,
            message: `Conflicting delivery attempt on '${attemptKey}' vs prior operation '${priorAtt.operationId}'.`,
            recoveryGuidance: 'Preserve both attempts and escalate for independent supervisor review.',
          });
          mark('conflicted', 'conflicting_delivery_attempts');
        }
        const batchAtt = seenBatchAttempts.get(attemptKey);
        if (
          batchAtt &&
          (batchAtt.payloadDigest !== op.payloadDigest ||
            (op.outcomeFingerprint != null &&
              batchAtt.outcomeFingerprint != null &&
              batchAtt.outcomeFingerprint !== op.outcomeFingerprint))
        ) {
          opIssues.push({
            code: DeliveryOfflineErrorCode.ConflictingDeliveryAttempt,
            severity: 'error',
            operationId: op.operationId,
            message: `Conflicting delivery attempt on '${attemptKey}' within replay batch.`,
            recoveryGuidance: 'Preserve both attempts and escalate for independent supervisor review.',
          });
          mark('conflicted', 'conflicting_delivery_attempts');
        }
        seenBatchAttempts.set(attemptKey, op);
      }

      // If server/auth unavailable and op was otherwise structurally valid, hold non-confirmed.
      if ((serverUnavailable || authUnavailable) && nextStatus === 'accepted_for_server_eval') {
        nextStatus = serverUnavailable ? 'queued_for_upload' : 'pending_local';
        if (recoveryScenario === null) {
          recoveryScenario = serverUnavailable ? 'server_unavailable' : 'authorization_unavailable';
        }
      }
    }

    batchIssues.push(...opIssues);

    orderedOperationResults.push(
      Object.freeze({
        operationId: op.operationId,
        originalIndex: i,
        clientSequenceNumber: op.clientSequenceNumber,
        nextReplayStatus: nextStatus,
        canonicalSyncState: DELIVERY_OFFLINE_STATUS_TO_SYNC_STATE[nextStatus],
        idempotentReplay,
        preservedOriginalHistory: true as const,
        issues: Object.freeze(opIssues.map((issue) => Object.freeze({ ...issue }))),
        recoveryScenario,
      }),
    );
  }

  const hasErrors = batchIssues.some((issue) => issue.severity === 'error');
  const allowed = !hasErrors && workflowDiagnostics.length === 0;

  return Object.freeze({
    governanceVersion: DELIVERY_OFFLINE_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: DELIVERY_OFFLINE_NON_CLAIMS.warehousePostingFlag,
    batchId: input.batchId,
    allowed,
    persistenceUnavailable,
    allDurableCapabilitiesVerified,
    orderedOperationResults: Object.freeze(orderedOperationResults),
    preservedOperationOrderIds: Object.freeze(preservedOperationOrderIds),
    recoveryScenariosTriggered: Object.freeze([...recoverySet]),
    issues: Object.freeze(batchIssues.map((issue) => Object.freeze({ ...issue }))),
    workflowDiagnostics: Object.freeze(
      workflowDiagnostics.map((diag) => Object.freeze({ ...diag })),
    ),
    durableLocalQueueImplemented: DELIVERY_OFFLINE_NON_CLAIMS.durableLocalQueueImplemented,
    durableServerIdempotencyImplemented:
      DELIVERY_OFFLINE_NON_CLAIMS.durableServerIdempotencyImplemented,
    crashSafeCheckpointsImplemented: DELIVERY_OFFLINE_NON_CLAIMS.crashSafeCheckpointsImplemented,
    liveAuthenticatedSyncImplemented: DELIVERY_OFFLINE_NON_CLAIMS.liveAuthenticatedSyncImplemented,
    inMemorySimulationIsDurable: DELIVERY_OFFLINE_NON_CLAIMS.inMemorySimulationIsDurable,
    realPostgresVerified: DELIVERY_OFFLINE_NON_CLAIMS.realPostgresVerified,
    realSqliteVerified: DELIVERY_OFFLINE_NON_CLAIMS.realSqliteVerified,
    clientAuthTrusted: DELIVERY_OFFLINE_NON_CLAIMS.clientAuthTrusted,
    allowsAiOfflineDecisions: DELIVERY_OFFLINE_NON_CLAIMS.allowsAiOfflineDecisions,
    mutatesInventoryOrReservations: DELIVERY_OFFLINE_NON_CLAIMS.mutatesInventoryOrReservations,
    issuesReceiptOrKhata: DELIVERY_OFFLINE_NON_CLAIMS.issuesReceiptOrKhata,
    approvesFinancialPostings: DELIVERY_OFFLINE_NON_CLAIMS.approvesFinancialPostings,
    overridesServerLifecycle: DELIVERY_OFFLINE_NON_CLAIMS.overridesServerLifecycle,
    enablesWarehousePosting: DELIVERY_OFFLINE_NON_CLAIMS.enablesWarehousePosting,
    isLiveAuthorization: DELIVERY_OFFLINE_NON_CLAIMS.isLiveAuthorization,
    isPersisted: DELIVERY_OFFLINE_NON_CLAIMS.isPersisted,
  });
}
