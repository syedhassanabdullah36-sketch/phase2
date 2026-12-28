/**
 * P8.06 — Pure, Composable Delivery Workflow Invariants.
 *
 * Implements reusable, zero-mutation invariant validators across five domains:
 *   A. Identity & upstream authority references (P5/P6/P7/P3.3/P3.5)
 *   B. Exact BigInt quantity conservation (`QUANTITY_SCALE = 1000`) & paisa money integrity
 *   C. Lifecycle, version, duplicate operation & manifest amendment integrity
 *   D. Evidence integrity (POD digest/persistence, cash & return separation)
 *   E. Authority boundaries (no posting, no commercial return/refund/ledger claims)
 *
 * Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Never mutates caller-supplied objects; returns frozen diagnostic arrays.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import { MAX_COST_PAISA } from './costEvidenceContracts.ts';
import { MAX_POD_BYTE_LENGTH, type DispatchManifestStatus } from './deliveryContracts.ts';
import {
  DeliveryWorkflowErrorCode,
  type DeliveryWorkflowDomain,
} from './deliveryWorkflowContracts.ts';
import {
  buildDeliveryDiagnostic,
  DeliveryEngineErrorCode,
  type DeliveryWorkflowDiagnostic,
} from './deliveryWorkflowErrors.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import type { TenantId } from './security.ts';

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

function isValidStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 128 &&
    !CONTROL_CHAR_RE.test(raw) &&
    STRICT_ID_RE.test(raw)
  );
}

function isValidSha256(raw: unknown): raw is string {
  return typeof raw === 'string' && SHA256_HEX_RE.test(raw);
}

function isValidNonEmptyText(raw: unknown, maxLen = 512): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_RE.test(raw)
  );
}

function freezeList(items: DeliveryWorkflowDiagnostic[]): readonly DeliveryWorkflowDiagnostic[] {
  return Object.freeze(items);
}

// ---------------------------------------------------------------------------
// A. Identity & Upstream Authority References
// ---------------------------------------------------------------------------

export type AuthorityAvailabilityState = 'verified_available' | 'unavailable' | 'unverified';

export interface UpstreamAuthorityRefCheck {
  readonly authority: 'P5' | 'P6' | 'P7' | 'P3.3' | 'P3.5' | 'P6_PAYMENTS';
  readonly refName: string;
  readonly refId: string | null | undefined;
  readonly refTenantId: TenantId | null | undefined;
  readonly required: boolean;
  readonly availability: AuthorityAvailabilityState;
}

export interface IdentityReferenceInput {
  readonly domain: DeliveryWorkflowDomain;
  readonly expectedTenantId: TenantId;
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly upstreamRefs?: readonly UpstreamAuthorityRefCheck[];
  readonly uniqueIdentifiers?: readonly { readonly label: string; readonly values: readonly string[] }[];
  readonly conflictingPairs?: readonly {
    readonly leftLabel: string;
    readonly leftValue: string | null | undefined;
    readonly rightLabel: string;
    readonly rightValue: string | null | undefined;
  }[];
}

export function validateIdentityAndUpstreamReferences(
  input: IdentityReferenceInput,
): readonly DeliveryWorkflowDiagnostic[] {
  const out: DeliveryWorkflowDiagnostic[] = [];

  if (!isValidStrictId(input.expectedTenantId)) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.UnverifiedTenantContext,
        domain: input.domain,
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'Expected tenantId is missing or malformed.',
        recoveryGuidance: 'Supply a server-verified TenantContext.tenantId.',
      }),
    );
    return freezeList(out);
  }

  for (const ref of input.upstreamRefs ?? []) {
    if (ref.availability !== 'verified_available' && ref.required) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.AuthorityDependencyUnavailable,
          domain: input.domain,
          entityRef: input.entityRef ?? ref.refId ?? null,
          operationId: input.operationId,
          message: `Required ${ref.authority} authority reference "${ref.refName}" is ${ref.availability}.`,
          recoveryGuidance: `Await verified ${ref.authority} availability; never treat unavailable authority as success.`,
        }),
      );
      continue;
    }

    if (ref.required && !isValidStrictId(ref.refId)) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.UpstreamReferenceMissing,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: `Missing or invalid required ${ref.authority} reference "${ref.refName}".`,
          recoveryGuidance: `Provide canonical tenant-scoped ${ref.authority} identifier for "${ref.refName}".`,
        }),
      );
      continue;
    }

    if (ref.refId != null && !isValidStrictId(ref.refId)) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryWorkflowErrorCode.MalformedInput,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: `Optional ${ref.authority} reference "${ref.refName}" is malformed.`,
          recoveryGuidance: `Provide valid strict identifier for "${ref.refName}" or omit it.`,
        }),
      );
    }

    if (ref.refId != null && ref.refTenantId !== undefined) {
      if (!isValidStrictId(ref.refTenantId) || ref.refTenantId !== input.expectedTenantId) {
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryWorkflowErrorCode.CrossTenantMismatch,
            domain: input.domain,
            entityRef: input.entityRef ?? ref.refId,
            operationId: input.operationId,
            message: `${ref.authority} reference "${ref.refName}" belongs to a different or invalid tenant.`,
            recoveryGuidance: 'Reject cross-tenant references permanently.',
          }),
        );
      }
    }
  }

  for (const group of input.uniqueIdentifiers ?? []) {
    const seen = new Set<string>();
    for (const val of group.values) {
      if (!isValidStrictId(val)) {
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryWorkflowErrorCode.MalformedInput,
            domain: input.domain,
            entityRef: input.entityRef,
            operationId: input.operationId,
            message: `Invalid identifier in "${group.label}".`,
            recoveryGuidance: 'Provide strict bounded identifiers without control characters.',
          }),
        );
      } else if (seen.has(val)) {
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryEngineErrorCode.DuplicateIdentifier,
            domain: input.domain,
            entityRef: val,
            operationId: input.operationId,
            message: `Duplicate identifier "${val}" detected in "${group.label}".`,
            recoveryGuidance: 'Deduplicate or reconcile conflicting line/entity identifiers before submitting.',
          }),
        );
      } else {
        seen.add(val);
      }
    }
  }

  for (const pair of input.conflictingPairs ?? []) {
    if (
      pair.leftValue != null &&
      pair.rightValue != null &&
      pair.leftValue === pair.rightValue
    ) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.ConflictingIdentifier,
          domain: input.domain,
          entityRef: pair.leftValue,
          operationId: input.operationId,
          message: `Conflicting identity: "${pair.leftLabel}" must differ from "${pair.rightLabel}".`,
          recoveryGuidance: 'Supply distinct canonical identities (e.g., vehicle != custodian, issuer != driver).',
        }),
      );
    }
  }

  return freezeList(out);
}

// ---------------------------------------------------------------------------
// B. Exact BigInt Quantity Conservation & Paisa Financial Integrity
// ---------------------------------------------------------------------------

export interface QuantityConservationLine {
  readonly lineKey: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string | null;
  readonly dispatchedQtyScaled: unknown;
  readonly deliveredQtyScaled: unknown;
  readonly returnedQtyScaled: unknown;
  readonly unresolvedQtyScaled: unknown;
}

export function validateQuantityConservationInvariant(input: {
  readonly domain: DeliveryWorkflowDomain;
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly lines: readonly QuantityConservationLine[];
}): readonly DeliveryWorkflowDiagnostic[] {
  const out: DeliveryWorkflowDiagnostic[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < input.lines.length; i += 1) {
    const line = input.lines[i];
    const scopeKey = `${line.productId}\u0000${line.baseUnitId}\u0000${line.batchId ?? '__NO_BATCH__'}`;
    if (seenKeys.has(scopeKey)) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.DuplicateIdentifier,
          domain: input.domain,
          entityRef: line.lineKey,
          operationId: input.operationId,
          message: `Duplicate (productId, baseUnitId, batchId) conservation line at index ${i}.`,
          recoveryGuidance: 'Aggregate or uniquely key quantities per (manifest, SKU, unit, batch).',
        }),
      );
    } else {
      seenKeys.add(scopeKey);
    }

    const fields = [
      ['dispatchedQtyScaled', line.dispatchedQtyScaled],
      ['deliveredQtyScaled', line.deliveredQtyScaled],
      ['returnedQtyScaled', line.returnedQtyScaled],
      ['unresolvedQtyScaled', line.unresolvedQtyScaled],
    ] as const;

    let valid = true;
    for (const [label, val] of fields) {
      if (typeof val !== 'bigint') {
        valid = false;
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryEngineErrorCode.QuantityPrecisionInvalid,
            domain: input.domain,
            entityRef: line.lineKey,
            operationId: input.operationId,
            message: `${label} must be an exact BigInt (QUANTITY_SCALE = 1000); numbers/floats are forbidden.`,
            recoveryGuidance: 'Convert input strictly to BigInt scaled integer before validation.',
          }),
        );
      } else if (val < 0n || val > MAX_INVENTORY_SCALED_QUANTITY) {
        valid = false;
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryEngineErrorCode.QuantityPrecisionInvalid,
            domain: input.domain,
            entityRef: line.lineKey,
            operationId: input.operationId,
            message: `${label} must lie within [0n, MAX_INVENTORY_SCALED_QUANTITY].`,
            recoveryGuidance: 'Supply non-negative in-range BigInt scaled quantity.',
          }),
        );
      }
    }

    if (!valid) continue;

    const dispatched = line.dispatchedQtyScaled as bigint;
    const delivered = line.deliveredQtyScaled as bigint;
    const returned = line.returnedQtyScaled as bigint;
    const unresolved = line.unresolvedQtyScaled as bigint;
    const totalAccounted = delivered + returned + unresolved;

    if (totalAccounted > dispatched) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.QuantityOverAllocated,
          domain: input.domain,
          entityRef: line.lineKey,
          operationId: input.operationId,
          message: `Over-allocation on "${line.lineKey}": delivered + returned + unresolved (${totalAccounted}) exceeds dispatched (${dispatched}).`,
          recoveryGuidance: 'Correct line accounting so total accounted quantity never exceeds dispatched quantity.',
        }),
      );
    } else if (totalAccounted !== dispatched) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.QuantityConservationFailed,
          domain: input.domain,
          entityRef: line.lineKey,
          operationId: input.operationId,
          message: `Conservation breach on "${line.lineKey}": Q_dispatched (${dispatched}) != Q_delivered + Q_returned + Q_unresolved (${totalAccounted}).`,
          recoveryGuidance: 'Account for every unit explicitly (never assume unresolved === 0n).',
        }),
      );
    }
  }

  return freezeList(out);
}

export interface CashIntegrityInput {
  readonly domain: DeliveryWorkflowDomain;
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly currency: unknown;
  readonly expectedAmountPaisa: unknown;
  readonly declaredAmountPaisa: unknown;
  readonly verifiedAmountPaisa: unknown;
  readonly variancePaisa: unknown;
  readonly varianceReason: string | null;
  readonly varianceApproved: boolean;
  readonly hasIndependentVerification: boolean;
  readonly driverActorId: string | null;
  readonly verifierActorId: string | null;
  readonly claimsAuthoritativeReceipt: boolean;
}

export function validateCashIntegrityInvariant(
  input: CashIntegrityInput,
): readonly DeliveryWorkflowDiagnostic[] {
  const out: DeliveryWorkflowDiagnostic[] = [];

  if (input.currency !== SUPPORTED_COST_CURRENCY) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryEngineErrorCode.MoneyPrecisionInvalid,
        domain: input.domain,
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: `Unsupported currency; expected "${SUPPORTED_COST_CURRENCY}".`,
        recoveryGuidance: `Use canonical minor-unit currency "${SUPPORTED_COST_CURRENCY}".`,
      }),
    );
  }

  const checkPaisa = (label: string, val: unknown, allowNegative: boolean): val is bigint => {
    if (typeof val !== 'bigint') {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.MoneyPrecisionInvalid,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: `${label} must be an exact BigInt PaisaAmount; floats and numbers are rejected.`,
          recoveryGuidance: 'Represent money strictly in integer paisa BigInt.',
        }),
      );
      return false;
    }
    if ((!allowNegative && val < 0n) || val < -MAX_COST_PAISA || val > MAX_COST_PAISA) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.MoneyPrecisionInvalid,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: `${label} is out of valid PaisaAmount bounds.`,
          recoveryGuidance: 'Verify minor-unit conversion without rounding or overflow.',
        }),
      );
      return false;
    }
    return true;
  };

  const okExp = checkPaisa('expectedAmountPaisa', input.expectedAmountPaisa, false);
  const okDecl = checkPaisa('declaredAmountPaisa', input.declaredAmountPaisa, false);
  const hasVer = input.verifiedAmountPaisa !== null && input.verifiedAmountPaisa !== undefined;

  if (input.claimsAuthoritativeReceipt) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryEngineErrorCode.NonClaimBoundaryBreach,
        domain: input.domain,
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'P8 collection evidence cannot claim authoritative PaymentReceipt or Khata posting.',
        recoveryGuidance: 'Emit non-posting p6_payment_receipt_intent to P6 Payments Authority.',
      }),
    );
  }

  if (input.hasIndependentVerification || hasVer) {
    if (!input.hasIndependentVerification || !hasVer) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: 'Cash verification requires both independent verification record and exact verifiedAmountPaisa.',
          recoveryGuidance: 'Complete independent cashier count before marking cash verified.',
        }),
      );
      return freezeList(out);
    }

    if (input.driverActorId && input.verifierActorId && input.driverActorId === input.verifierActorId) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryWorkflowErrorCode.SodViolation,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: 'SoD violation: driver cannot self-verify cash collection.',
          recoveryGuidance: 'Route cash verification to an independent cashier actor.',
        }),
      );
    }

    const okVer = checkPaisa('verifiedAmountPaisa', input.verifiedAmountPaisa, false);
    const okVar = checkPaisa('variancePaisa', input.variancePaisa, true);
    if (okExp && okDecl && okVer && okVar) {
      const decl = input.declaredAmountPaisa as bigint;
      const ver = input.verifiedAmountPaisa as bigint;
      const variance = input.variancePaisa as bigint;
      if (ver - decl !== variance) {
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
            domain: input.domain,
            entityRef: input.entityRef,
            operationId: input.operationId,
            message: `Cash variance mismatch: verified (${ver}) - declared (${decl}) != variance (${variance}).`,
            recoveryGuidance: 'Recompute exact variancePaisa using BigInt subtraction.',
          }),
        );
      } else if (variance !== 0n && (!isValidNonEmptyText(input.varianceReason) || !input.varianceApproved)) {
        out.push(
          buildDeliveryDiagnostic({
            code: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
            domain: input.domain,
            entityRef: input.entityRef,
            operationId: input.operationId,
            message: 'Non-zero cash variance requires explicit explanation and independent approval.',
            recoveryGuidance: 'Escalate discrepancy under P6-OD-08 / P8-OD-02; automatic write-off is forbidden.',
          }),
        );
      }
    }
  }

  return freezeList(out);
}

// ---------------------------------------------------------------------------
// C. Manifest Amendment & Duplicate/Version Integrity
// ---------------------------------------------------------------------------

export interface ManifestAmendmentInvariantInput {
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly previousStatus: DispatchManifestStatus;
  readonly previousManifestId: string;
  readonly previousVersion: number;
  readonly nextManifestVersion: number;
  readonly supersedesManifestId: string | null;
  readonly amendmentReason: string | null;
}

export function validateManifestAmendmentInvariant(
  input: ManifestAmendmentInvariantInput,
): readonly DeliveryWorkflowDiagnostic[] {
  const out: DeliveryWorkflowDiagnostic[] = [];

  if (input.previousStatus === 'handed_over') {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.ManifestImmutable,
        domain: 'dispatch_manifest',
        entityRef: input.entityRef ?? input.previousManifestId,
        operationId: input.operationId,
        message: 'Post-handover manifest is immutable and cannot be amended.',
        recoveryGuidance: 'Use compensating DeliveryException, recall, or return events instead of amendment.',
      }),
    );
  }
  if (
    !Number.isSafeInteger(input.previousVersion) ||
    !Number.isSafeInteger(input.nextManifestVersion) ||
    input.nextManifestVersion !== input.previousVersion + 1
  ) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.VersionConflict,
        domain: 'dispatch_manifest',
        entityRef: input.entityRef ?? input.previousManifestId,
        operationId: input.operationId,
        message: `Amendment must increment manifestVersion from ${input.previousVersion} to ${input.previousVersion + 1}.`,
        recoveryGuidance: 'Reload latest manifest version and issue monotonic versioned amendment.',
      }),
    );
  }
  if (input.supersedesManifestId !== input.previousManifestId) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.MissingReference,
        domain: 'dispatch_manifest',
        entityRef: input.entityRef ?? input.previousManifestId,
        operationId: input.operationId,
        message: 'Amendment supersedesManifestId must match previous manifestId.',
        recoveryGuidance: 'Link new manifest strictly to the superseded manifest ID.',
      }),
    );
  }
  if (!isValidNonEmptyText(input.amendmentReason)) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.MissingReason,
        domain: 'dispatch_manifest',
        entityRef: input.entityRef ?? input.previousManifestId,
        operationId: input.operationId,
        message: 'Manifest amendment requires explicit bounded amendmentReason.',
        recoveryGuidance: 'Provide auditable rationale for pre-handover manifest amendment.',
      }),
    );
  }

  return freezeList(out);
}

// ---------------------------------------------------------------------------
// D. Evidence Integrity (POD & Physical/Commercial Return Separation)
// ---------------------------------------------------------------------------

export interface PodEvidenceInvariantInput {
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly expectedTenantId: TenantId;
  readonly podTenantId: TenantId;
  readonly objectKey: string | null;
  readonly byteLength: number;
  readonly sha256Digest: string;
  readonly expectedSha256Digest?: string | null;
  readonly writeOnce: boolean;
  readonly storageConfirmed: boolean;
  readonly integrityVerified: boolean;
  readonly alreadyVerified: boolean;
  readonly capturedByActorId: string;
  readonly verifierActorId: string | null;
  readonly claimVerified: boolean;
}

export function validatePodEvidenceIntegrityInvariant(
  input: PodEvidenceInvariantInput,
): readonly DeliveryWorkflowDiagnostic[] {
  const out: DeliveryWorkflowDiagnostic[] = [];

  if (input.podTenantId !== input.expectedTenantId) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.CrossTenantMismatch,
        domain: 'pod_evidence',
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'POD evidence tenantId does not match verified tenant.',
        recoveryGuidance: 'Reject cross-tenant POD references permanently.',
      }),
    );
  }
  if (input.alreadyVerified) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.PodOverwriteForbidden,
        domain: 'pod_evidence',
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'Verified POD evidence is immutable and cannot be overwritten.',
        recoveryGuidance: 'Create a new PodRecordId referencing supersedesPodRecordId.',
      }),
    );
  }
  if (!isValidSha256(input.sha256Digest)) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.PodPersistenceRequired,
        domain: 'pod_evidence',
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'POD sha256Digest must be lowercase 64-hex.',
        recoveryGuidance: 'Recompute SHA-256 digest over stored bytes before verification.',
      }),
    );
  } else if (input.expectedSha256Digest != null && input.sha256Digest !== input.expectedSha256Digest) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.PodPersistenceRequired,
        domain: 'pod_evidence',
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'POD SHA-256 digest mismatch indicates tampered or corrupted evidence.',
        recoveryGuidance: 'Mark POD rejected_tampered and open a critical pod_tampered DeliveryException.',
      }),
    );
  }
  if (
    !input.writeOnce ||
    !input.storageConfirmed ||
    !input.integrityVerified ||
    !isValidNonEmptyText(input.objectKey, 256) ||
    !Number.isSafeInteger(input.byteLength) ||
    input.byteLength <= 0 ||
    input.byteLength > MAX_POD_BYTE_LENGTH
  ) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.PodPersistenceRequired,
        domain: 'pod_evidence',
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'POD evidence persistence/integrity prerequisites are incomplete.',
        recoveryGuidance: 'Keep POD in pending_upload until write-once storage confirms persistence and integrity.',
      }),
    );
  }
  if (input.claimVerified) {
    if (!isValidStrictId(input.verifierActorId) || input.verifierActorId === input.capturedByActorId) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryWorkflowErrorCode.SodViolation,
          domain: 'pod_evidence',
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: 'POD verification requires an independent verifier actor (SoD).',
          recoveryGuidance: 'Assign a reviewer distinct from capturedByActorId.',
        }),
      );
    }
  }

  return freezeList(out);
}

export interface ReturnSeparationInvariantInput {
  readonly domain: 'driver_return_declaration' | 'warehouse_return_handover';
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly driverActorId: string;
  readonly warehouseReceiverActorId: string | null;
  readonly declaredQtyScaled: bigint;
  readonly physicallyReceivedQtyScaled: bigint | null;
  readonly isWarehouseVerifiedClaim: boolean;
  readonly isCommercialReturnClaim: boolean;
  readonly issuesCreditNoteClaim: boolean;
  readonly issuesRefundClaim: boolean;
  readonly makesStockPickableClaim: boolean;
  readonly postsStockReceiptClaim: boolean;
  readonly statusClaim: string;
}

export function validateReturnSeparationInvariant(
  input: ReturnSeparationInvariantInput,
): readonly DeliveryWorkflowDiagnostic[] {
  const out: DeliveryWorkflowDiagnostic[] = [];

  if (
    input.isCommercialReturnClaim ||
    input.issuesCreditNoteClaim ||
    input.issuesRefundClaim ||
    input.makesStockPickableClaim ||
    input.postsStockReceiptClaim
  ) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
        domain: input.domain,
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'Physical return workflows cannot assert commercial return, credit note, refund, stock receipt, or pickability.',
        recoveryGuidance: 'Route commercial actions to P6 and stock inspection/disposition to P7.15 + P3.3.',
      }),
    );
  }

  if (input.domain === 'driver_return_declaration' && input.isWarehouseVerifiedClaim) {
    out.push(
      buildDeliveryDiagnostic({
        code: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
        domain: input.domain,
        entityRef: input.entityRef,
        operationId: input.operationId,
        message: 'Driver return declaration cannot claim warehouse verification.',
        recoveryGuidance: 'Wait for independent dock WarehouseReturnHandover receipt.',
      }),
    );
  }

  if (input.domain === 'warehouse_return_handover') {
    if (
      !isValidStrictId(input.warehouseReceiverActorId) ||
      input.warehouseReceiverActorId === input.driverActorId
    ) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryWorkflowErrorCode.SodViolation,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: 'SoD violation: driver cannot receive their own dock return handover.',
          recoveryGuidance: 'Require independent warehouse dock receiver actor.',
        }),
      );
    }
    if (
      input.physicallyReceivedQtyScaled !== null &&
      input.physicallyReceivedQtyScaled - input.declaredQtyScaled !== 0n &&
      input.statusClaim !== 'handover_discrepancy'
    ) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryWorkflowErrorCode.ReturnDiscrepancyRequired,
          domain: input.domain,
          entityRef: input.entityRef,
          operationId: input.operationId,
          message: 'Non-zero dock return variance requires status "handover_discrepancy".',
          recoveryGuidance: 'Flag discrepancy and open DeliveryException; retain missing qty under driver attribution.',
        }),
      );
    }
  }

  return freezeList(out);
}

// ---------------------------------------------------------------------------
// E. Authority Boundary Non-Claims Guard
// ---------------------------------------------------------------------------

export interface AuthorityBoundaryClaims {
  readonly postsInventory?: boolean;
  readonly mutatesReservations?: boolean;
  readonly issuesInvoice?: boolean;
  readonly postsPaymentReceipt?: boolean;
  readonly issuesRefund?: boolean;
  readonly postsLedgerEntry?: boolean;
  readonly acceptsCommercialReturn?: boolean;
  readonly enablesWarehousePosting?: boolean;
}

export function validateAuthorityBoundariesInvariant(
  domain: DeliveryWorkflowDomain,
  claims: AuthorityBoundaryClaims | null | undefined,
  entityRef?: string | null,
  operationId?: string | null,
): readonly DeliveryWorkflowDiagnostic[] {
  if (!claims) return freezeList([]);
  const out: DeliveryWorkflowDiagnostic[] = [];
  const entries = Object.entries(claims) as [keyof AuthorityBoundaryClaims, boolean | undefined][];
  for (const [key, value] of entries) {
    if (value === true) {
      out.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.NonClaimBoundaryBreach,
          domain,
          entityRef,
          operationId,
          message: `P8 authority boundary violation: "${key}" cannot be true inside delivery workflow governance.`,
          recoveryGuidance: 'Emit typed non-posting external authority intent instead of mutating external domains.',
        }),
      );
    }
  }
  return freezeList(out);
}
