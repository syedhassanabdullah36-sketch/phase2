/**
 * DISTROVA — P6.15: Invoice, Tax Scope & Commercial Document Governance.
 *
 * Module Version: `p6.15.v1`
 *
 * CRITICAL AUTHORITY & INFRASTRUCTURE BOUNDARY (VERIFIED):
 * - Pure deterministic invoice eligibility governance, tax-policy boundary
 *   evaluation, invoice-numbering boundary evaluation, credit-note eligibility
 *   linked to verified P6.14 return/compensation snapshots, finalized-document
 *   immutability enforcement, snapshot integrity/recomputation verification,
 *   and a strictly fail-closed execution boundary.
 * - Reuses P5 (`validatePartyApprovalEvidence`), P6.02
 *   (`P6_OWNER_DECISION_REGISTER`, `INVOICE_TRANSITIONS`,
 *   `INVOICE_TERMINAL_STATES`, `CREDIT_NOTE_TRANSITIONS`,
 *   `CREDIT_NOTE_TERMINAL_STATES`, `SALES_PROVISIONAL_PERMISSIONS`), P6.07
 *   (`TransactionalUnitOfWork`, `createCanonicalLockKey`,
 *   `sortAndDedupeCanonicalLocks`), P6.08 (`verifyPricingSnapshot`), and P6.14
 *   (`verifySalesReturnPlanSnapshot`, `verifyCompensationPlanSnapshot`).
 * - Preserves exact `BigInt` paisa and `QUANTITY_SCALE = 1000`. Zero floats.
 * - Never invents GST/FBR rates, exemptions, fiscal-year resets, or numbering
 *   sequences. Never coerces unknown tax to zero. Never finalizes documents
 *   behind unresolved `P6-OD-04` or `P6-OD-05`. Never treats credit notes as
 *   refunds. Never mutates finalized documents or confirmed pricing snapshots.
 * - Live PostgreSQL ACID (`RC-DB-01`, `P2.4`), durable idempotency
 *   (`RC-IDEM-01`), persisted audit/outbox, shared P3.3/P3.5 transactions
 *   (`P3_5_HIGH_01_UNRESOLVED`), `NO_TAX_DETERMINATION_ENGINE`,
 *   `NO_INVOICE_PERSISTENCE_SCHEMA`, and `NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY`
 *   remain unresolved.
 */

import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  QUANTITY_SCALE,
} from '../../src/shared/constants.ts';
import {
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from '../../src/shared/costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../src/shared/inventory.ts';
import type { CustomerId, PartyId } from '../../src/shared/partyIdentityContracts.ts';
import { validatePartyApprovalEvidence } from '../../src/shared/partyIdentityValidators.ts';
import type { CustomerRelationshipId } from '../../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  CREDIT_NOTE_TERMINAL_STATES,
  CREDIT_NOTE_TRANSITIONS,
  INVOICE_TERMINAL_STATES,
  INVOICE_TRANSITIONS,
  P6_OWNER_DECISION_REGISTER,
  SALES_PROVISIONAL_PERMISSIONS,
  type CreditNoteId,
  type CreditNoteLineId,
  type CreditNoteStatus,
  type InvoiceId,
  type InvoiceLineId,
  type InvoiceStatus,
  type P6OwnerDecisionId,
  type SaleId,
  type SaleLineId,
  type SaleStatus,
  type SalesApprovalEvidenceRef,
  type SalesOrderId,
  type SalesOrderStatus,
  type SalesPriceSnapshotId,
  type SalesReturnId,
} from '../../src/shared/salesOrderContracts.ts';
import {
  verifyPricingSnapshot,
  type ImmutablePricingCalculationSnapshot,
} from '../../src/shared/salesPricingEngine.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import {
  createCanonicalLockKey,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';
import {
  verifyCompensationPlanSnapshot,
  verifySalesReturnPlanSnapshot,
  type ImmutableCompensationPlanSnapshot,
  type ImmutableSalesReturnPlanSnapshot,
} from './cancellationReturns.ts';

export const INVOICE_GOVERNANCE_VERSION = 'p6.15.v1' as const;
export const INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const INVOICE_GOVERNANCE_QUANTITY_SCALE = QUANTITY_SCALE;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ID_LENGTH = 128;
const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 25_000;

const IMMUTABLE_INVOICE_STATES: ReadonlySet<InvoiceStatus> = new Set<InvoiceStatus>([
  'finalized',
  'partially_paid',
  'paid',
  'credited',
]);

export type TaxTreatmentMode = 'exclusive' | 'inclusive' | 'unspecified';

export type DocumentGovernanceReasonCode =
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'INVALID_INPUT'
  | 'UNSAFE_OBJECT_STRUCTURE'
  | 'SALE_NOT_POSTED'
  | 'IDENTITY_MISMATCH'
  | 'CURRENCY_UNSUPPORTED'
  | 'PRICING_SNAPSHOT_INVALID_OR_TAMPERED'
  | 'PRICING_LINE_MISMATCH'
  | 'INVOICE_TERMINAL_STATE'
  | 'FINALIZED_DOCUMENT_IMMUTABLE'
  | 'ILLEGAL_INVOICE_TRANSITION'
  | 'CREDIT_NOTE_TERMINAL_STATE'
  | 'ILLEGAL_CREDIT_NOTE_TRANSITION'
  | 'AUTHORIZED_RETURN_EVIDENCE_REQUIRED'
  | 'CREDITED_QTY_EXCEEDS_RETURN_EVIDENCE'
  | 'PARTIAL_INVOICE_POLICY_UNRESOLVED'
  | 'TAX_POLICY_UNRESOLVED'
  | 'TAX_EVIDENCE_CONTRADICTORY'
  | 'TAX_COERCION_TO_ZERO_FORBIDDEN'
  | 'NUMBERING_POLICY_UNRESOLVED'
  | 'UNAPPROVED_INVOICE_NUMBER_FORBIDDEN'
  | 'DUPLICATE_DOCUMENT_COMMAND'
  | 'AMBIGUOUS_RETRY_OUTCOME'
  | 'DUPLICATE_LINE_REFERENCE'
  | 'NEGATIVE_VALUE_FORBIDDEN'
  | 'APPROVAL_MISSING_OR_INVALID'
  | 'APPROVAL_EXPIRED'
  | 'SEGREGATION_OF_DUTIES_VIOLATION'
  | 'CORRECTION_REQUIRES_COMPENSATING_DOCUMENT'
  | 'SNAPSHOT_VERSION_UNSUPPORTED'
  | 'SNAPSHOT_INTEGRITY_MISMATCH'
  | 'SNAPSHOT_RECOMPUTATION_MISMATCH'
  | 'SNAPSHOT_NOT_IMMUTABLE'
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'SHARED_TX_PARTICIPATION_UNAVAILABLE'
  | 'POLICY_GATE_UNRESOLVED';

export interface DocumentGovernanceDiagnostic {
  readonly code: DocumentGovernanceReasonCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly path: string;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// 1. Tax & Numbering Policy Boundary Contracts
// ---------------------------------------------------------------------------

export interface TaxEvidenceInput {
  readonly treatment: TaxTreatmentMode;
  readonly netBeforeTaxPaisa: bigint;
  /** Must remain null when unknown — NEVER coerced to 0n. */
  readonly claimedTaxAmountPaisa: bigint | null;
  /** Claimed total including tax (for consistency checking only, never authoritative). */
  readonly claimedTotalWithTaxPaisa: bigint | null;
  readonly declaredRateBasisRef: string | null;
  /** Strictly ignored; P6-OD-04 cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface TaxBoundaryEvaluation {
  readonly policyDecisionId: 'P6-OD-04';
  readonly policyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly fbrFilingStatus: 'NOT_APPLICABLE_UNVERIFIED';
  readonly treatment: TaxTreatmentMode;
  readonly authoritativeTaxAmountPaisa: null;
  readonly authoritativeGrandTotalPaisa: null;
  readonly evidenceConsistent: boolean;
  readonly diagnostics: readonly DocumentGovernanceDiagnostic[];
}

export interface InvoiceNumberingEvidenceInput {
  readonly requestedSequenceSeriesId: string | null;
  readonly requestedFiscalPeriodKey: string | null;
  readonly claimedFinalInvoiceNumber: string | null;
  /** Strictly ignored; P6-OD-05 cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface InvoiceNumberingBoundaryEvaluation {
  readonly policyDecisionId: 'P6-OD-05';
  readonly policyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly assignedDocumentNumber: null;
  readonly authoritativeFiscalPeriodKey: null;
  readonly sequencePolicyInvented: false;
  readonly diagnostics: readonly DocumentGovernanceDiagnostic[];
}

export interface PriorDocumentCommandRecord {
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly outcome: 'committed_simulated' | 'ambiguous_unknown';
}

// ---------------------------------------------------------------------------
// 2. Invoice Governance Contracts
// ---------------------------------------------------------------------------

export interface InvoiceGovernanceLineInput {
  readonly invoiceLineId: InvoiceLineId;
  readonly saleLineId: SaleLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly invoicedQty: bigint;
  readonly unitNetPricePaisa: bigint;
  readonly lineNetBeforeTaxPaisa: bigint;
}

export interface InvoiceGovernanceRequest {
  readonly planId: string;
  readonly invoiceId: InvoiceId;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly sourceOrderId: SalesOrderId;
  readonly sourceOrderStatus: SalesOrderStatus;
  readonly sourceSaleId: SaleId;
  readonly sourceSaleStatus: SaleStatus;
  readonly sourceSaleTenantId: TenantId;
  readonly sourceSaleCustomerId: CustomerId;
  readonly sourceSaleOrderId: SalesOrderId;
  readonly currency: SupportedCostCurrency;
  readonly currentStatus: InvoiceStatus;
  readonly targetStatus: InvoiceStatus;
  readonly isInPlaceMutationAttempt: boolean;
  readonly evaluatedAtIso: string;
  readonly confirmedPricingSnapshot: ImmutablePricingCalculationSnapshot;
  readonly taxEvidence: TaxEvidenceInput;
  readonly numberingEvidence: InvoiceNumberingEvidenceInput;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
  readonly priorCommands: readonly PriorDocumentCommandRecord[];
  readonly lines: readonly InvoiceGovernanceLineInput[];
  /** Strictly ignored; policy gates cannot be bypassed by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface SerializedInvoiceGovernanceLine {
  readonly invoiceLineId: string;
  readonly saleLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly priceSnapshotId: string;
  readonly invoicedQtyScaled: string;
  readonly unitNetPricePaisa: string;
  readonly lineNetBeforeTaxPaisa: string;
  readonly taxAmountPaisa: null;
  readonly lineTotalPaisa: null;
}

export interface ImmutableInvoiceGovernanceSnapshot {
  readonly version: typeof INVOICE_GOVERNANCE_VERSION;
  readonly integrityAlgorithm: typeof INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly kind: 'invoice_governance_snapshot';
  readonly planId: string;
  readonly invoiceId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly quantityScale: typeof INVOICE_GOVERNANCE_QUANTITY_SCALE;
  readonly isImmutable: true;
  readonly isInvoiceFinalized: false;
  readonly isTaxComputedAuthoritatively: false;
  readonly isFbrFiled: false;
  readonly isNumberAssigned: false;
  readonly isPricingSnapshotMutated: false;
  readonly isOriginalInvoiceMutated: false;
  readonly isLedgerEntryPosted: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly header: {
    readonly tenantId: string;
    readonly partyId: string;
    readonly customerId: string;
    readonly customerRelationshipId: string;
    readonly sourceOrderId: string;
    readonly sourceOrderStatus: SalesOrderStatus;
    readonly sourceSaleId: string;
    readonly currency: SupportedCostCurrency;
    readonly currentStatus: InvoiceStatus;
    readonly targetStatus: InvoiceStatus;
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly evaluatedAtIso: string;
    readonly confirmedPricingSnapshotId: string;
    readonly confirmedPricingSnapshotDigest: string;
    readonly approvalRefId: string | null;
    readonly taxPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
    readonly numberingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
    readonly assignedInvoiceNumber: null;
    readonly correctionMode: 'linked_credit_note_required';
  };
  readonly lines: readonly SerializedInvoiceGovernanceLine[];
  readonly totals: {
    readonly totalInvoicedQtyScaled: string;
    readonly totalNetBeforeTaxPaisa: string;
    readonly totalTaxPaisa: null;
    readonly grandTotalPaisa: null;
  };
  readonly blockedPolicyGates: readonly P6OwnerDecisionId[];
  readonly unmetPrerequisites: readonly string[];
}

export interface InvoiceGovernanceResult {
  readonly ok: boolean;
  readonly status: 'ELIGIBLE_DRAFT_POLICY_BLOCKED' | 'REJECTED';
  readonly snapshot: ImmutableInvoiceGovernanceSnapshot | null;
  readonly taxEvaluation: TaxBoundaryEvaluation;
  readonly numberingEvaluation: InvoiceNumberingBoundaryEvaluation;
  readonly isInvoiceFinalized: false;
  readonly isTaxComputedAuthoritatively: false;
  readonly isNumberAssigned: false;
  readonly isLedgerEntryPosted: false;
  readonly diagnostics: readonly DocumentGovernanceDiagnostic[];
}

// ---------------------------------------------------------------------------
// 3. Credit-Note Governance Contracts
// ---------------------------------------------------------------------------

export interface CreditNoteLineInput {
  readonly creditNoteLineId: CreditNoteLineId;
  readonly sourceInvoiceLineId: InvoiceLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly originalPriceSnapshotId: SalesPriceSnapshotId;
  readonly creditedQty: bigint;
  readonly lineNetCreditPaisa: bigint;
}

export interface CreditNoteGovernanceRequest {
  readonly planId: string;
  readonly creditNoteId: CreditNoteId;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly targetInvoiceId: InvoiceId;
  readonly targetInvoiceTenantId: TenantId;
  readonly targetInvoiceCustomerId: CustomerId;
  readonly targetInvoiceStatus: InvoiceStatus;
  readonly sourceSalesReturnId: SalesReturnId;
  readonly currency: SupportedCostCurrency;
  readonly currentStatus: CreditNoteStatus;
  readonly targetStatus: CreditNoteStatus;
  readonly evaluatedAtIso: string;
  readonly originalPricingSnapshot: ImmutablePricingCalculationSnapshot;
  /** Must be a verified P6.14 sales-return snapshot (bare return request rejected). */
  readonly authorizedReturnSnapshot: ImmutableSalesReturnPlanSnapshot | null;
  /** Optional linked P6.14 compensation snapshot for additional traceability. */
  readonly compensationSnapshot: ImmutableCompensationPlanSnapshot | null;
  readonly taxEvidence: TaxEvidenceInput;
  readonly numberingEvidence: InvoiceNumberingEvidenceInput;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
  readonly priorCommands: readonly PriorDocumentCommandRecord[];
  readonly lines: readonly CreditNoteLineInput[];
  /** Caller boolean strictly ignored. */
  readonly ownerRatificationClaim?: boolean;
}

export interface SerializedCreditNoteGovernanceLine {
  readonly creditNoteLineId: string;
  readonly sourceInvoiceLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly originalPriceSnapshotId: string;
  readonly creditedQtyScaled: string;
  readonly lineNetCreditPaisa: string;
  readonly taxCreditPaisa: null;
  readonly lineTotalCreditPaisa: null;
}

export interface ImmutableCreditNoteGovernanceSnapshot {
  readonly version: typeof INVOICE_GOVERNANCE_VERSION;
  readonly integrityAlgorithm: typeof INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly kind: 'credit_note_governance_snapshot';
  readonly planId: string;
  readonly creditNoteId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly quantityScale: typeof INVOICE_GOVERNANCE_QUANTITY_SCALE;
  readonly isImmutable: true;
  readonly isCreditNoteIssued: false;
  readonly impliesRefundAuthorization: false;
  readonly isTaxComputedAuthoritatively: false;
  readonly isNumberAssigned: false;
  readonly originalInvoiceMutated: false;
  readonly originalPricingSnapshotMutated: false;
  readonly isLedgerEntryPosted: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly header: {
    readonly tenantId: string;
    readonly partyId: string;
    readonly customerId: string;
    readonly customerRelationshipId: string;
    readonly targetInvoiceId: string;
    readonly sourceSalesReturnId: string;
    readonly sourceReturnSnapshotDigest: string;
    readonly compensationSnapshotDigest: string | null;
    readonly currency: SupportedCostCurrency;
    readonly currentStatus: CreditNoteStatus;
    readonly targetStatus: CreditNoteStatus;
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly evaluatedAtIso: string;
    readonly originalPricingSnapshotId: string;
    readonly originalPricingSnapshotDigest: string;
    readonly approvalRefId: string | null;
    readonly assignedCreditNoteNumber: null;
  };
  readonly lines: readonly SerializedCreditNoteGovernanceLine[];
  readonly totals: {
    readonly totalCreditedQtyScaled: string;
    readonly totalNetCreditBeforeTaxPaisa: string;
    readonly totalTaxCreditPaisa: null;
    readonly totalCreditPaisa: null;
  };
  readonly blockedPolicyGates: readonly P6OwnerDecisionId[];
  readonly unmetPrerequisites: readonly string[];
}

export interface CreditNoteGovernanceResult {
  readonly ok: boolean;
  readonly status: 'ELIGIBLE_DRAFT_POLICY_BLOCKED' | 'REJECTED';
  readonly snapshot: ImmutableCreditNoteGovernanceSnapshot | null;
  readonly isCreditNoteIssued: false;
  readonly impliesRefundAuthorization: false;
  readonly isTaxComputedAuthoritatively: false;
  readonly isNumberAssigned: false;
  readonly originalInvoiceMutated: false;
  readonly diagnostics: readonly DocumentGovernanceDiagnostic[];
}

export interface GovernanceSnapshotVerificationResult {
  readonly valid: boolean;
  readonly version: string | null;
  readonly diagnostics: readonly DocumentGovernanceDiagnostic[];
}

export interface DocumentExecutionPorts {
  readonly invoiceRepository: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly sequenceSeries: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly arLedger: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly creditNoteRepository: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly idempotency: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly auditOutbox: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
}

export interface ExecuteDocumentGovernanceCommand {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly salesOrderId: SalesOrderId;
  readonly sequenceSeriesKey: string;
  readonly snapshot: ImmutableInvoiceGovernanceSnapshot | ImmutableCreditNoteGovernanceSnapshot;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly knownIdempotencyOutcome?: PriorDocumentCommandRecord | null;
  /** Strictly ignored. */
  readonly ownerRatificationClaim?: boolean;
}

export interface DocumentGovernanceExecutionResult {
  readonly ok: false;
  readonly status: 'blocked_no_atomic_transaction' | 'blocked_unresolved_policy' | 'rejected';
  readonly code: DocumentGovernanceReasonCode;
  readonly message: string;
  readonly blockedDecisionIds: readonly P6OwnerDecisionId[];
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly isProductionSafe: false;
  readonly isInvoiceFinalized: false;
  readonly isCreditNoteIssued: false;
  readonly isTaxComputedAuthoritatively: false;
  readonly isFbrFiled: false;
  readonly isLedgerEntryPosted: false;
  readonly mutationsPerformed: false;
  readonly canonicalLockOrder: readonly CanonicalLockKey[];
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function utf16Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTrimmedId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw === raw.trim() &&
    raw.length <= MAX_ID_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function parseIsoUtcSeconds(iso: string): bigint | null {
  if (!STRICT_ISO_UTC_PATTERN.test(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;
  const y = BigInt(year);
  const prevY = y - 1n;
  const monthOffsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const days =
    prevY * 365n +
    prevY / 4n -
    prevY / 100n +
    prevY / 400n +
    BigInt(monthOffsets[month - 1] + (month > 2 && isLeap ? 1 : 0) + (day - 1));
  return days * 86400n + BigInt(hour) * 3600n + BigInt(minute) * 60n + BigInt(second);
}

function diag(
  code: DocumentGovernanceReasonCode,
  severity: DocumentGovernanceDiagnostic['severity'],
  path: string,
  message: string,
): DocumentGovernanceDiagnostic {
  return Object.freeze({ code, severity, path, message });
}

function scanHostileInput(
  value: unknown,
  path: string,
  diagnostics: DocumentGovernanceDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input nesting exceeds safe depth.'));
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input graph exceeds safe node bound.'));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Circular object reference rejected.'));
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}[${i}]`, 'Sparse or accessor array rejected.'));
        return;
      }
      scanHostileInput(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Only plain data objects and arrays are accepted.'));
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, `Forbidden key "${String(key)}" rejected.`));
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}.${key}`, 'Accessor properties are rejected.'));
      return;
    }
    scanHostileInput(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJsonStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(utf16Compare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

function computeCanonicalDigest(payload: unknown): string {
  const text = canonicalJsonStringify(payload);
  const MASK_64 = 0xffffffffffffffffn;
  const PRIME_64 = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let i = 0; i < text.length; i += 1) {
    const code = BigInt(text.charCodeAt(i));
    h1 ^= code;
    h1 = (h1 * PRIME_64) & MASK_64;
    h2 ^= code ^ BigInt((i + 1) & 0xff);
    h2 = (h2 * PRIME_64) & MASK_64;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function collectUnresolvedGates(candidates: readonly P6OwnerDecisionId[]): P6OwnerDecisionId[] {
  const unique = new Set<P6OwnerDecisionId>();
  for (const id of candidates) {
    if (P6_OWNER_DECISION_REGISTER[id]?.status === 'UNRESOLVED_POLICY_REQUIRED') {
      unique.add(id);
    }
  }
  return [...unique].sort(utf16Compare);
}

function validateAuth(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
}): DocumentGovernanceDiagnostic | null {
  if (
    !params.tenantContext ||
    params.tenantContext.source !== 'auth_token' ||
    params.tenantContext.isolationMode !== 'strict_row_scoped'
  ) {
    return diag('UNVERIFIED_TENANT_CONTEXT', 'blocking', 'tenantContext', 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.');
  }
  if (params.tenantContext.tenantId !== params.targetTenantId) {
    return diag('TENANT_MISMATCH', 'blocking', 'targetTenantId', 'targetTenantId does not match verified TenantContext.tenantId.');
  }
  if (params.principal?.actorKind === ActorKind.AiAgent) {
    return diag('AI_ACTOR_FORBIDDEN', 'blocking', 'principal.actorKind', 'AI actors cannot finalize invoices, determine tax policy, or issue credit notes (NO_AI).');
  }
  const guard = evaluateGovernanceGuard({
    principal: params.principal,
    targetTenantId: params.targetTenantId,
    requiredPermission: params.requiredPermission,
    isStateMutating: false,
  });
  if (!guard.allowed) {
    return diag(
      params.principal.tenantId !== params.targetTenantId ? 'TENANT_MISMATCH' : 'PERMISSION_DENIED',
      'blocking',
      'principal',
      guard.reason,
    );
  }
  return null;
}

function validateApprovalRef(
  ref: SalesApprovalEvidenceRef | null | undefined,
  params: {
    readonly expectedTenantId: TenantId;
    readonly expectedSubjectId: string;
    readonly expectedSubjectType: SalesApprovalEvidenceRef['subjectType'];
    readonly initiatorActorId: ActorId;
    readonly evaluatedAtIso: string;
    readonly evalSec: bigint;
  },
): DocumentGovernanceDiagnostic | null {
  if (!ref || typeof ref !== 'object') {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef', `Approval evidence of type "${params.expectedSubjectType}" is required.`);
  }
  if (ref.tenantId !== params.expectedTenantId) {
    return diag('TENANT_MISMATCH', 'blocking', 'approvalRef.tenantId', 'Approval tenantId does not match targetTenantId.');
  }
  if (ref.subjectId !== params.expectedSubjectId || ref.subjectType !== params.expectedSubjectType) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef', `Approval must bind to subjectType="${params.expectedSubjectType}" and subjectId="${params.expectedSubjectId}".`);
  }
  if (ref.status !== 'approved') {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.status', `Approval status must be "approved" (received "${ref.status}").`);
  }
  if ((ref.approvedByActorKind as ActorKind) === ActorKind.AiAgent) {
    return diag('AI_ACTOR_FORBIDDEN', 'blocking', 'approvalRef.approvedByActorKind', 'AI actors cannot issue approval evidence.');
  }
  if (!isValidTrimmedId(ref.approvalRefId) || !isValidTrimmedId(ref.approvedByActorId) || !isValidTrimmedId(ref.submittedByActorId)) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef', 'Approval identifiers must be valid.');
  }
  if (ref.approvedByActorId === ref.submittedByActorId || ref.approvedByActorId === params.initiatorActorId) {
    return diag('SEGREGATION_OF_DUTIES_VIOLATION', 'blocking', 'approvalRef', 'Approver must differ from both submitter and initiating actor (SoD).');
  }
  if (ref.expiresAtIso !== null) {
    const expSec = parseIsoUtcSeconds(ref.expiresAtIso);
    if (expSec === null || params.evalSec > expSec) {
      return diag('APPROVAL_EXPIRED', 'blocking', 'approvalRef.expiresAtIso', 'Approval evidence has expired.');
    }
  }
  const p5Check = validatePartyApprovalEvidence(
    ref.partyApprovalEvidence,
    params.expectedTenantId,
    params.evaluatedAtIso,
  );
  if (!p5Check.valid || !p5Check.value) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.partyApprovalEvidence', `Inner P5 approval invalid (${p5Check.findings.map((f) => f.code).join(', ')}).`);
  }
  if (p5Check.value.status !== 'approved' || !p5Check.value.approverPermissionGranted) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.partyApprovalEvidence', 'Inner P5 approval not approved or lacks permission.');
  }
  if (p5Check.value.approverActorKind === ActorKind.AiAgent) {
    return diag('AI_ACTOR_FORBIDDEN', 'blocking', 'approvalRef.partyApprovalEvidence.approverActorKind', 'AI actor forbidden.');
  }
  if (p5Check.value.approverActorId !== ref.approvedByActorId) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.partyApprovalEvidence.approverActorId', 'Approver ID mismatch.');
  }
  return null;
}

// ---------------------------------------------------------------------------
// 4. Tax & Numbering Policy Boundary Evaluators
// ---------------------------------------------------------------------------

export function evaluateTaxPolicyBoundary(evidence: TaxEvidenceInput): TaxBoundaryEvaluation {
  const diagnostics: DocumentGovernanceDiagnostic[] = [];
  let evidenceConsistent = true;

  if (typeof evidence.netBeforeTaxPaisa !== 'bigint' || evidence.netBeforeTaxPaisa < 0n) {
    evidenceConsistent = false;
    diagnostics.push(diag('NEGATIVE_VALUE_FORBIDDEN', 'blocking', 'taxEvidence.netBeforeTaxPaisa', 'netBeforeTaxPaisa must be a non-negative BigInt.'));
  } else if (evidence.claimedTaxAmountPaisa !== null) {
    if (typeof evidence.claimedTaxAmountPaisa !== 'bigint' || evidence.claimedTaxAmountPaisa < 0n) {
      evidenceConsistent = false;
      diagnostics.push(diag('NEGATIVE_VALUE_FORBIDDEN', 'blocking', 'taxEvidence.claimedTaxAmountPaisa', 'claimedTaxAmountPaisa must be a non-negative BigInt or null.'));
    } else if (evidence.treatment === 'unspecified') {
      evidenceConsistent = false;
      diagnostics.push(diag('TAX_EVIDENCE_CONTRADICTORY', 'blocking', 'taxEvidence.treatment', 'claimedTaxAmountPaisa supplied while tax treatment is unspecified.'));
    } else if (evidence.claimedTotalWithTaxPaisa !== null) {
      if (typeof evidence.claimedTotalWithTaxPaisa !== 'bigint' || evidence.claimedTotalWithTaxPaisa < 0n) {
        evidenceConsistent = false;
        diagnostics.push(diag('NEGATIVE_VALUE_FORBIDDEN', 'blocking', 'taxEvidence.claimedTotalWithTaxPaisa', 'claimedTotalWithTaxPaisa must be non-negative BigInt.'));
      } else if (evidence.treatment === 'exclusive') {
        if (evidence.netBeforeTaxPaisa + evidence.claimedTaxAmountPaisa !== evidence.claimedTotalWithTaxPaisa) {
          evidenceConsistent = false;
          diagnostics.push(diag('TAX_EVIDENCE_CONTRADICTORY', 'blocking', 'taxEvidence', 'Tax-exclusive evidence fails netBeforeTax + tax === totalWithTax.'));
        }
      } else if (evidence.treatment === 'inclusive') {
        if (evidence.claimedTotalWithTaxPaisa < evidence.claimedTaxAmountPaisa || evidence.claimedTotalWithTaxPaisa - evidence.claimedTaxAmountPaisa !== evidence.netBeforeTaxPaisa) {
          evidenceConsistent = false;
          diagnostics.push(diag('TAX_EVIDENCE_CONTRADICTORY', 'blocking', 'taxEvidence', 'Tax-inclusive evidence fails totalWithTax - tax === netBeforeTax.'));
        }
      }
    }
  } else if (evidence.claimedTotalWithTaxPaisa !== null && evidence.claimedTotalWithTaxPaisa === evidence.netBeforeTaxPaisa && evidence.treatment !== 'unspecified') {
    diagnostics.push(diag('TAX_COERCION_TO_ZERO_FORBIDDEN', 'warning', 'taxEvidence', 'Unknown tax cannot be silently defaulted to zero under unresolved P6-OD-04.'));
  }

  diagnostics.push(
    diag('TAX_POLICY_UNRESOLVED', 'warning', 'taxEvidence', 'Tax determination, GST/FBR rules, and exemptions remain blocked behind P6-OD-04 (caller flags ignored).'),
  );

  return deepFreeze({
    policyDecisionId: 'P6-OD-04',
    policyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    fbrFilingStatus: 'NOT_APPLICABLE_UNVERIFIED',
    treatment: evidence.treatment,
    authoritativeTaxAmountPaisa: null,
    authoritativeGrandTotalPaisa: null,
    evidenceConsistent,
    diagnostics,
  });
}

export function evaluateInvoiceNumberingBoundary(
  evidence: InvoiceNumberingEvidenceInput,
): InvoiceNumberingBoundaryEvaluation {
  const diagnostics: DocumentGovernanceDiagnostic[] = [];
  if (evidence.claimedFinalInvoiceNumber !== null && evidence.claimedFinalInvoiceNumber.trim().length > 0) {
    diagnostics.push(
      diag(
        'UNAPPROVED_INVOICE_NUMBER_FORBIDDEN',
        'blocking',
        'numberingEvidence.claimedFinalInvoiceNumber',
        'Official invoice/credit-note numbers cannot be assigned while P6-OD-05 is unresolved.',
      ),
    );
  }
  diagnostics.push(
    diag('NUMBERING_POLICY_UNRESOLVED', 'warning', 'numberingEvidence', 'Sequence series, prefixes, and fiscal-year resets remain unresolved behind P6-OD-05.'),
  );
  return deepFreeze({
    policyDecisionId: 'P6-OD-05',
    policyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    assignedDocumentNumber: null,
    authoritativeFiscalPeriodKey: null,
    sequencePolicyInvented: false,
    diagnostics,
  });
}

// ---------------------------------------------------------------------------
// 5. Invoice Governance Evaluator
// ---------------------------------------------------------------------------

export function evaluateInvoiceGovernance(request: InvoiceGovernanceRequest): InvoiceGovernanceResult {
  const diagnostics: DocumentGovernanceDiagnostic[] = [];
  const defaultTax = evaluateTaxPolicyBoundary({
    treatment: 'unspecified',
    netBeforeTaxPaisa: 0n,
    claimedTaxAmountPaisa: null,
    claimedTotalWithTaxPaisa: null,
    declaredRateBasisRef: null,
  });
  const defaultNum = evaluateInvoiceNumberingBoundary({
    requestedSequenceSeriesId: null,
    requestedFiscalPeriodKey: null,
    claimedFinalInvoiceNumber: null,
  });

  const reject = (
    ds: readonly DocumentGovernanceDiagnostic[],
    taxEval: TaxBoundaryEvaluation = defaultTax,
    numEval: InvoiceNumberingBoundaryEvaluation = defaultNum,
  ): InvoiceGovernanceResult =>
    deepFreeze({
      ok: false,
      status: 'REJECTED',
      snapshot: null,
      taxEvaluation: taxEval,
      numberingEvaluation: numEval,
      isInvoiceFinalized: false,
      isTaxComputedAuthoritatively: false,
      isNumberAssigned: false,
      isLedgerEntryPosted: false,
      diagnostics: ds,
    });

  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) return reject(diagnostics);

  const rule = INVOICE_TRANSITIONS.find(
    (r) => r.from === request.currentStatus && r.to === request.targetStatus,
  );
  const reqPerm = rule?.requiredPermission ?? SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT;
  const authErr = validateAuth({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.targetTenantId,
    requiredPermission: reqPerm,
  });
  if (authErr) return reject([authErr]);

  if (
    !isValidTrimmedId(request.planId) ||
    !isValidTrimmedId(request.invoiceId) ||
    !isValidTrimmedId(request.idempotencyKey) ||
    !SHA256_HEX_PATTERN.test(request.requestHashSha256) ||
    !isValidTrimmedId(request.partyId) ||
    !isValidTrimmedId(request.customerId) ||
    !isValidTrimmedId(request.customerRelationshipId) ||
    !isValidTrimmedId(request.sourceOrderId) ||
    !isValidTrimmedId(request.sourceSaleId)
  ) {
    return reject([diag('INVALID_INPUT', 'blocking', 'request', 'Invalid invoice governance identifiers or request hash.')]);
  }
  const evalSec = parseIsoUtcSeconds(request.evaluatedAtIso);
  if (evalSec === null) {
    return reject([diag('INVALID_INPUT', 'blocking', 'evaluatedAtIso', 'Invalid ISO-8601 UTC timestamp.')]);
  }
  if (request.currency !== SUPPORTED_COST_CURRENCY) {
    return reject([diag('CURRENCY_UNSUPPORTED', 'blocking', 'currency', `Only "${SUPPORTED_COST_CURRENCY}" is currently supported.`)]);
  }

  // Tenant, customer, order, sale identity consistency
  if (request.sourceSaleTenantId !== request.targetTenantId) {
    return reject([diag('TENANT_MISMATCH', 'blocking', 'sourceSaleTenantId', 'Source sale belongs to a different tenant.')]);
  }
  if (request.sourceSaleCustomerId !== request.customerId || request.sourceSaleOrderId !== request.sourceOrderId) {
    return reject([diag('IDENTITY_MISMATCH', 'blocking', 'sourceSale', 'Source sale customer or order does not match invoice request.')]);
  }
  if (request.sourceSaleStatus !== 'posted') {
    return reject([diag('SALE_NOT_POSTED', 'blocking', 'sourceSaleStatus', `Invoice eligibility requires a "posted" sale (received "${request.sourceSaleStatus}").`)]);
  }

  // Duplicate / ambiguous command check
  for (const prev of request.priorCommands) {
    if (prev.idempotencyKey === request.idempotencyKey) {
      return reject([
        diag(
          prev.outcome === 'ambiguous_unknown' || prev.requestHashSha256 !== request.requestHashSha256
            ? 'AMBIGUOUS_RETRY_OUTCOME'
            : 'DUPLICATE_DOCUMENT_COMMAND',
          'blocking',
          'idempotencyKey',
          'Duplicate or ambiguous invoice command rejected.',
        ),
      ]);
    }
  }

  // Immutability & lifecycle rules
  if (request.isInPlaceMutationAttempt && IMMUTABLE_INVOICE_STATES.has(request.currentStatus)) {
    return reject([
      diag(
        'FINALIZED_DOCUMENT_IMMUTABLE',
        'blocking',
        'currentStatus',
        `Invoice in "${request.currentStatus}" is immutable and cannot be edited or rewritten in place; use a linked CreditNote.`,
      ),
    ]);
  }
  if (INVOICE_TERMINAL_STATES.includes(request.currentStatus)) {
    return reject([diag('INVOICE_TERMINAL_STATE', 'blocking', 'currentStatus', `Terminal invoice status "${request.currentStatus}" cannot transition.`)]);
  }
  if (!rule) {
    return reject([diag('ILLEGAL_INVOICE_TRANSITION', 'blocking', 'targetStatus', `Illegal invoice transition "${request.currentStatus}" -> "${request.targetStatus}".`)]);
  }
  if (request.targetStatus === 'finalized') {
    return reject([
      diag(
        'TAX_POLICY_UNRESOLVED',
        'blocking',
        'targetStatus',
        'Invoice finalization is strictly blocked behind unresolved P6-OD-04 (tax) and P6-OD-05 (numbering).',
      ),
    ]);
  }

  // Verify immutable P6.08 pricing snapshot
  const pv = verifyPricingSnapshot(request.confirmedPricingSnapshot);
  if (!pv.valid) {
    return reject([diag('PRICING_SNAPSHOT_INVALID_OR_TAMPERED', 'blocking', 'confirmedPricingSnapshot', 'Confirmed pricing snapshot failed P6.08 verification.')]);
  }
  if (request.confirmedPricingSnapshot.inputs.tenantId !== request.targetTenantId) {
    return reject([diag('TENANT_MISMATCH', 'blocking', 'confirmedPricingSnapshot.inputs.tenantId', 'Pricing snapshot tenant mismatch.')]);
  }
  if (request.confirmedPricingSnapshot.inputs.customerRelationshipId !== request.customerRelationshipId) {
    return reject([diag('IDENTITY_MISMATCH', 'blocking', 'confirmedPricingSnapshot.inputs.customerRelationshipId', 'Pricing snapshot customer relationship mismatch.')]);
  }

  // Approval check if transition requires SoD
  let approvalRefId: string | null = null;
  if (rule.requiresSegregationOfDuties) {
    const appErr = validateApprovalRef(request.approvalRef, {
      expectedTenantId: request.targetTenantId,
      expectedSubjectId: request.invoiceId,
      expectedSubjectType: 'invoice_finalization',
      initiatorActorId: request.principal.actorId,
      evaluatedAtIso: request.evaluatedAtIso,
      evalSec,
    });
    if (appErr) return reject([appErr]);
    approvalRefId = request.approvalRef!.approvalRefId;
  }

  // Tax & numbering policy boundary checks
  const taxEval = evaluateTaxPolicyBoundary(request.taxEvidence);
  const numEval = evaluateInvoiceNumberingBoundary(request.numberingEvidence);
  if (!taxEval.evidenceConsistent) {
    return reject(taxEval.diagnostics, taxEval, numEval);
  }
  if (numEval.diagnostics.some((d) => d.severity === 'blocking')) {
    return reject(numEval.diagnostics, taxEval, numEval);
  }

  // Validate lines and exact BigInt paisa / quantity precision
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    return reject([diag('INVALID_INPUT', 'blocking', 'lines', 'At least one invoice line is required.')], taxEval, numEval);
  }
  const seenLines = new Set<string>();
  const linesOut: SerializedInvoiceGovernanceLine[] = [];
  let sumQty = 0n;
  let sumNet = 0n;
  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `lines[${i}]`;
    if (
      !isValidTrimmedId(line.invoiceLineId) ||
      !isValidTrimmedId(line.saleLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId) ||
      !isValidTrimmedId(line.priceSnapshotId)
    ) {
      return reject([diag('INVALID_INPUT', 'blocking', lp, 'Invalid invoice line identifiers.')], taxEval, numEval);
    }
    if (seenLines.has(line.invoiceLineId)) {
      return reject([diag('DUPLICATE_LINE_REFERENCE', 'blocking', `${lp}.invoiceLineId`, `Duplicate invoice line "${line.invoiceLineId}".`)], taxEval, numEval);
    }
    seenLines.add(line.invoiceLineId);
    if (line.tenantId !== request.targetTenantId) {
      return reject([diag('TENANT_MISMATCH', 'blocking', `${lp}.tenantId`, 'Invoice line tenant mismatch.')], taxEval, numEval);
    }
    if (line.priceSnapshotId !== request.confirmedPricingSnapshot.priceSnapshotId) {
      return reject([diag('PRICING_LINE_MISMATCH', 'blocking', `${lp}.priceSnapshotId`, 'Invoice line priceSnapshotId does not match confirmed pricing snapshot.')], taxEval, numEval);
    }
    if (
      typeof line.invoicedQty !== 'bigint' ||
      typeof line.unitNetPricePaisa !== 'bigint' ||
      typeof line.lineNetBeforeTaxPaisa !== 'bigint' ||
      line.invoicedQty <= 0n ||
      line.invoicedQty > MAX_INVENTORY_SCALED_QUANTITY ||
      line.unitNetPricePaisa < 0n ||
      line.lineNetBeforeTaxPaisa < 0n
    ) {
      return reject([diag('NEGATIVE_VALUE_FORBIDDEN', 'blocking', lp, 'Invoice line quantities and paisa amounts must be valid non-negative BigInt values.')], taxEval, numEval);
    }
    linesOut.push({
      invoiceLineId: line.invoiceLineId,
      saleLineId: line.saleLineId,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      priceSnapshotId: line.priceSnapshotId,
      invoicedQtyScaled: line.invoicedQty.toString(),
      unitNetPricePaisa: line.unitNetPricePaisa.toString(),
      lineNetBeforeTaxPaisa: line.lineNetBeforeTaxPaisa.toString(),
      taxAmountPaisa: null,
      lineTotalPaisa: null,
    });
    sumQty += line.invoicedQty;
    sumNet += line.lineNetBeforeTaxPaisa;
  }

  linesOut.sort((a, b) => utf16Compare(a.invoiceLineId, b.invoiceLineId));

  const gateList: P6OwnerDecisionId[] = [...rule.requiredPolicyGates, 'P6-OD-04', 'P6-OD-05', 'P6-OD-09'];
  if (request.sourceOrderStatus === 'partially_fulfilled') {
    gateList.push('P6-OD-06');
    diagnostics.push(diag('PARTIAL_INVOICE_POLICY_UNRESOLVED', 'warning', 'sourceOrderStatus', 'Partial-order invoicing policy remains unresolved behind P6-OD-06.'));
  }
  const blockedPolicyGates = collectUnresolvedGates(gateList);
  const unmetPrerequisites = [
    ...blockedPolicyGates.map((g) => `${g}_UNRESOLVED`),
    'RC-DB-01_NO_AUTHORITATIVE_POSTGRES',
    'RC-IDEM-01_NO_DURABLE_IDEMPOTENCY',
    'NO_TAX_DETERMINATION_ENGINE',
    'NO_INVOICE_PERSISTENCE_SCHEMA',
    'NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY',
  ];

  const unsigned: Omit<ImmutableInvoiceGovernanceSnapshot, 'integrityDigest'> = {
    version: INVOICE_GOVERNANCE_VERSION,
    integrityAlgorithm: INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM,
    kind: 'invoice_governance_snapshot',
    planId: request.planId,
    invoiceId: request.invoiceId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    quantityScale: INVOICE_GOVERNANCE_QUANTITY_SCALE,
    isImmutable: true,
    isInvoiceFinalized: false,
    isTaxComputedAuthoritatively: false,
    isFbrFiled: false,
    isNumberAssigned: false,
    isPricingSnapshotMutated: false,
    isOriginalInvoiceMutated: false,
    isLedgerEntryPosted: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    header: {
      tenantId: request.targetTenantId,
      partyId: request.partyId,
      customerId: request.customerId,
      customerRelationshipId: request.customerRelationshipId,
      sourceOrderId: request.sourceOrderId,
      sourceOrderStatus: request.sourceOrderStatus,
      sourceSaleId: request.sourceSaleId,
      currency: request.currency,
      currentStatus: request.currentStatus,
      targetStatus: request.targetStatus,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: request.requestHashSha256,
      evaluatedAtIso: request.evaluatedAtIso,
      confirmedPricingSnapshotId: request.confirmedPricingSnapshot.priceSnapshotId,
      confirmedPricingSnapshotDigest: request.confirmedPricingSnapshot.integrityDigest,
      approvalRefId,
      taxPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      numberingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      assignedInvoiceNumber: null,
      correctionMode: 'linked_credit_note_required',
    },
    lines: linesOut,
    totals: {
      totalInvoicedQtyScaled: sumQty.toString(),
      totalNetBeforeTaxPaisa: sumNet.toString(),
      totalTaxPaisa: null,
      grandTotalPaisa: null,
    },
    blockedPolicyGates,
    unmetPrerequisites,
  };

  const snapshot: ImmutableInvoiceGovernanceSnapshot = deepFreeze({
    ...unsigned,
    integrityDigest: computeCanonicalDigest(unsigned),
  });

  return deepFreeze({
    ok: true,
    status: 'ELIGIBLE_DRAFT_POLICY_BLOCKED',
    snapshot,
    taxEvaluation: taxEval,
    numberingEvaluation: numEval,
    isInvoiceFinalized: false,
    isTaxComputedAuthoritatively: false,
    isNumberAssigned: false,
    isLedgerEntryPosted: false,
    diagnostics: [...diagnostics, ...taxEval.diagnostics, ...numEval.diagnostics],
  });
}

// ---------------------------------------------------------------------------
// 6. Credit-Note Governance Evaluator
// ---------------------------------------------------------------------------

export function evaluateCreditNoteGovernance(
  request: CreditNoteGovernanceRequest,
): CreditNoteGovernanceResult {
  const diagnostics: DocumentGovernanceDiagnostic[] = [];
  const reject = (ds: readonly DocumentGovernanceDiagnostic[]): CreditNoteGovernanceResult =>
    deepFreeze({
      ok: false,
      status: 'REJECTED',
      snapshot: null,
      isCreditNoteIssued: false,
      impliesRefundAuthorization: false,
      isTaxComputedAuthoritatively: false,
      isNumberAssigned: false,
      originalInvoiceMutated: false,
      diagnostics: ds,
    });

  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) return reject(diagnostics);

  const rule = CREDIT_NOTE_TRANSITIONS.find(
    (r) => r.from === request.currentStatus && r.to === request.targetStatus,
  );
  const reqPerm = rule?.requiredPermission ?? SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_DRAFT;
  const authErr = validateAuth({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.targetTenantId,
    requiredPermission: reqPerm,
  });
  if (authErr) return reject([authErr]);

  if (
    !isValidTrimmedId(request.planId) ||
    !isValidTrimmedId(request.creditNoteId) ||
    !isValidTrimmedId(request.idempotencyKey) ||
    !SHA256_HEX_PATTERN.test(request.requestHashSha256) ||
    !isValidTrimmedId(request.partyId) ||
    !isValidTrimmedId(request.customerId) ||
    !isValidTrimmedId(request.customerRelationshipId) ||
    !isValidTrimmedId(request.targetInvoiceId) ||
    !isValidTrimmedId(request.sourceSalesReturnId)
  ) {
    return reject([diag('INVALID_INPUT', 'blocking', 'request', 'Invalid credit-note identifiers or request hash.')]);
  }
  const evalSec = parseIsoUtcSeconds(request.evaluatedAtIso);
  if (evalSec === null) {
    return reject([diag('INVALID_INPUT', 'blocking', 'evaluatedAtIso', 'Invalid ISO-8601 UTC timestamp.')]);
  }
  if (request.currency !== SUPPORTED_COST_CURRENCY) {
    return reject([diag('CURRENCY_UNSUPPORTED', 'blocking', 'currency', `Only "${SUPPORTED_COST_CURRENCY}" is supported.`)]);
  }
  if (request.targetInvoiceTenantId !== request.targetTenantId) {
    return reject([diag('TENANT_MISMATCH', 'blocking', 'targetInvoiceTenantId', 'Target invoice belongs to a different tenant.')]);
  }
  if (request.targetInvoiceCustomerId !== request.customerId) {
    return reject([diag('IDENTITY_MISMATCH', 'blocking', 'targetInvoiceCustomerId', 'Target invoice customer mismatch.')]);
  }

  // Duplicate / ambiguous command protection
  for (const prev of request.priorCommands) {
    if (prev.idempotencyKey === request.idempotencyKey) {
      return reject([
        diag(
          prev.outcome === 'ambiguous_unknown' || prev.requestHashSha256 !== request.requestHashSha256
            ? 'AMBIGUOUS_RETRY_OUTCOME'
            : 'DUPLICATE_DOCUMENT_COMMAND',
          'blocking',
          'idempotencyKey',
          'Duplicate or ambiguous credit-note command rejected.',
        ),
      ]);
    }
  }

  // Lifecycle transition validation
  if (CREDIT_NOTE_TERMINAL_STATES.includes(request.currentStatus)) {
    return reject([diag('CREDIT_NOTE_TERMINAL_STATE', 'blocking', 'currentStatus', `Terminal credit-note status "${request.currentStatus}" cannot transition.`)]);
  }
  if (!rule) {
    return reject([diag('ILLEGAL_CREDIT_NOTE_TRANSITION', 'blocking', 'targetStatus', `Illegal credit-note transition "${request.currentStatus}" -> "${request.targetStatus}".`)]);
  }
  if (request.targetStatus === 'issued' || request.targetStatus === 'applied') {
    return reject([diag('POLICY_GATE_UNRESOLVED', 'blocking', 'targetStatus', 'Credit-note issuance/application is blocked behind unresolved P6-OD-04, P6-OD-05, P6-OD-07, and P6-OD-09.')]);
  }

  // Must link to verified P6.14 sales-return snapshot (never bare request alone!)
  if (!request.authorizedReturnSnapshot) {
    return reject([diag('AUTHORIZED_RETURN_EVIDENCE_REQUIRED', 'blocking', 'authorizedReturnSnapshot', 'Credit note requires a verified P6.14 sales-return snapshot; return requests alone never create credit notes.')]);
  }
  const retVerify = verifySalesReturnPlanSnapshot(request.authorizedReturnSnapshot);
  if (!retVerify.valid) {
    return reject([diag('AUTHORIZED_RETURN_EVIDENCE_REQUIRED', 'blocking', 'authorizedReturnSnapshot', 'Linked P6.14 return snapshot failed integrity verification.')]);
  }
  const retSnap = request.authorizedReturnSnapshot;
  if (
    retSnap.header.tenantId !== request.targetTenantId ||
    retSnap.header.customerId !== request.customerId ||
    retSnap.salesReturnId !== request.sourceSalesReturnId ||
    (retSnap.header.sourceInvoiceId !== null && retSnap.header.sourceInvoiceId !== request.targetInvoiceId)
  ) {
    return reject([diag('IDENTITY_MISMATCH', 'blocking', 'authorizedReturnSnapshot', 'Linked return snapshot tenant/customer/return/invoice mismatch.')]);
  }

  let compDigest: string | null = null;
  if (request.compensationSnapshot !== null) {
    const compVerify = verifyCompensationPlanSnapshot(request.compensationSnapshot);
    if (!compVerify.valid || request.compensationSnapshot.tenantId !== request.targetTenantId) {
      return reject([diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'compensationSnapshot', 'Linked compensation snapshot invalid or tenant-mismatched.')]);
    }
    compDigest = request.compensationSnapshot.integrityDigest;
  }

  // Verify immutable P6.08 original pricing snapshot
  const pv = verifyPricingSnapshot(request.originalPricingSnapshot);
  if (!pv.valid) {
    return reject([diag('PRICING_SNAPSHOT_INVALID_OR_TAMPERED', 'blocking', 'originalPricingSnapshot', 'Original pricing snapshot failed P6.08 verification.')]);
  }
  if (request.originalPricingSnapshot.inputs.tenantId !== request.targetTenantId) {
    return reject([diag('TENANT_MISMATCH', 'blocking', 'originalPricingSnapshot.inputs.tenantId', 'Pricing snapshot tenant mismatch.')]);
  }

  // Validate tax & numbering boundaries (never default unknown tax to zero)
  const taxEval = evaluateTaxPolicyBoundary(request.taxEvidence);
  const numEval = evaluateInvoiceNumberingBoundary(request.numberingEvidence);
  if (!taxEval.evidenceConsistent) return reject(taxEval.diagnostics);
  if (numEval.diagnostics.some((d) => d.severity === 'blocking')) return reject(numEval.diagnostics);

  // Approval validation when SoD required
  let approvalRefId: string | null = null;
  if (rule.requiresSegregationOfDuties) {
    const appErr = validateApprovalRef(request.approvalRef, {
      expectedTenantId: request.targetTenantId,
      expectedSubjectId: request.creditNoteId,
      expectedSubjectType: 'credit_note_approval',
      initiatorActorId: request.principal.actorId,
      evaluatedAtIso: request.evaluatedAtIso,
      evalSec,
    });
    if (appErr) return reject([appErr]);
    approvalRefId = request.approvalRef!.approvalRefId;
  }

  // Map returned quantities by product/unit to ensure creditedQty <= returnedQty
  const returnedBySku = new Map<string, bigint>();
  for (const rl of retSnap.linePlans) {
    const key = `${rl.productId}|${rl.baseUnitId}`;
    returnedBySku.set(key, (returnedBySku.get(key) ?? 0n) + BigInt(rl.requestedReturnQtyScaled));
  }

  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    return reject([diag('INVALID_INPUT', 'blocking', 'lines', 'At least one credit-note line is required.')]);
  }
  const seenLines = new Set<string>();
  const linesOut: SerializedCreditNoteGovernanceLine[] = [];
  let sumQty = 0n;
  let sumNet = 0n;

  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `lines[${i}]`;
    if (
      !isValidTrimmedId(line.creditNoteLineId) ||
      !isValidTrimmedId(line.sourceInvoiceLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId) ||
      !isValidTrimmedId(line.originalPriceSnapshotId)
    ) {
      return reject([diag('INVALID_INPUT', 'blocking', lp, 'Invalid credit-note line identifiers.')]);
    }
    if (seenLines.has(line.creditNoteLineId)) {
      return reject([diag('DUPLICATE_LINE_REFERENCE', 'blocking', `${lp}.creditNoteLineId`, `Duplicate credit-note line "${line.creditNoteLineId}".`)]);
    }
    seenLines.add(line.creditNoteLineId);
    if (line.tenantId !== request.targetTenantId) {
      return reject([diag('TENANT_MISMATCH', 'blocking', `${lp}.tenantId`, 'Credit-note line tenant mismatch.')]);
    }
    if (line.originalPriceSnapshotId !== request.originalPricingSnapshot.priceSnapshotId) {
      return reject([diag('PRICING_LINE_MISMATCH', 'blocking', `${lp}.originalPriceSnapshotId`, 'Credit-note line pricing snapshot mismatch.')]);
    }
    if (typeof line.creditedQty !== 'bigint' || typeof line.lineNetCreditPaisa !== 'bigint' || line.creditedQty <= 0n || line.lineNetCreditPaisa < 0n) {
      return reject([diag('NEGATIVE_VALUE_FORBIDDEN', 'blocking', lp, 'Credit-note quantities and paisa amounts must be valid non-negative BigInt.')]);
    }
    const skuKey = `${line.productId}|${line.baseUnitId}`;
    const availReturn = returnedBySku.get(skuKey) ?? 0n;
    if (line.creditedQty > availReturn) {
      return reject([diag('CREDITED_QTY_EXCEEDS_RETURN_EVIDENCE', 'blocking', `${lp}.creditedQty`, `Credited qty (${line.creditedQty.toString()}) exceeds linked return evidence (${availReturn.toString()}).`)]);
    }
    returnedBySku.set(skuKey, availReturn - line.creditedQty);

    linesOut.push({
      creditNoteLineId: line.creditNoteLineId,
      sourceInvoiceLineId: line.sourceInvoiceLineId,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      originalPriceSnapshotId: line.originalPriceSnapshotId,
      creditedQtyScaled: line.creditedQty.toString(),
      lineNetCreditPaisa: line.lineNetCreditPaisa.toString(),
      taxCreditPaisa: null,
      lineTotalCreditPaisa: null,
    });
    sumQty += line.creditedQty;
    sumNet += line.lineNetCreditPaisa;
  }

  linesOut.sort((a, b) => utf16Compare(a.creditNoteLineId, b.creditNoteLineId));
  const blockedPolicyGates = collectUnresolvedGates([...rule.requiredPolicyGates, 'P6-OD-04', 'P6-OD-05', 'P6-OD-07', 'P6-OD-09']);
  const unmetPrerequisites = [
    ...blockedPolicyGates.map((g) => `${g}_UNRESOLVED`),
    'RC-DB-01_NO_AUTHORITATIVE_POSTGRES',
    'RC-IDEM-01_NO_DURABLE_IDEMPOTENCY',
    'NO_TAX_DETERMINATION_ENGINE',
    'NO_INVOICE_PERSISTENCE_SCHEMA',
  ];

  const unsigned: Omit<ImmutableCreditNoteGovernanceSnapshot, 'integrityDigest'> = {
    version: INVOICE_GOVERNANCE_VERSION,
    integrityAlgorithm: INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM,
    kind: 'credit_note_governance_snapshot',
    planId: request.planId,
    creditNoteId: request.creditNoteId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    quantityScale: INVOICE_GOVERNANCE_QUANTITY_SCALE,
    isImmutable: true,
    isCreditNoteIssued: false,
    impliesRefundAuthorization: false,
    isTaxComputedAuthoritatively: false,
    isNumberAssigned: false,
    originalInvoiceMutated: false,
    originalPricingSnapshotMutated: false,
    isLedgerEntryPosted: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    header: {
      tenantId: request.targetTenantId,
      partyId: request.partyId,
      customerId: request.customerId,
      customerRelationshipId: request.customerRelationshipId,
      targetInvoiceId: request.targetInvoiceId,
      sourceSalesReturnId: request.sourceSalesReturnId,
      sourceReturnSnapshotDigest: retSnap.integrityDigest,
      compensationSnapshotDigest: compDigest,
      currency: request.currency,
      currentStatus: request.currentStatus,
      targetStatus: request.targetStatus,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: request.requestHashSha256,
      evaluatedAtIso: request.evaluatedAtIso,
      originalPricingSnapshotId: request.originalPricingSnapshot.priceSnapshotId,
      originalPricingSnapshotDigest: request.originalPricingSnapshot.integrityDigest,
      approvalRefId,
      assignedCreditNoteNumber: null,
    },
    lines: linesOut,
    totals: {
      totalCreditedQtyScaled: sumQty.toString(),
      totalNetCreditBeforeTaxPaisa: sumNet.toString(),
      totalTaxCreditPaisa: null,
      totalCreditPaisa: null,
    },
    blockedPolicyGates,
    unmetPrerequisites,
  };

  const snapshot: ImmutableCreditNoteGovernanceSnapshot = deepFreeze({
    ...unsigned,
    integrityDigest: computeCanonicalDigest(unsigned),
  });

  return deepFreeze({
    ok: true,
    status: 'ELIGIBLE_DRAFT_POLICY_BLOCKED',
    snapshot,
    isCreditNoteIssued: false,
    impliesRefundAuthorization: false,
    isTaxComputedAuthoritatively: false,
    isNumberAssigned: false,
    originalInvoiceMutated: false,
    diagnostics: [
      diag('POLICY_GATE_UNRESOLVED', 'warning', 'blockedPolicyGates', 'Credit-note draft eligible for review only; never implies refund authorization.'),
    ],
  });
}

// ---------------------------------------------------------------------------
// 7. Snapshot Integrity & Recomputation Verifiers
// ---------------------------------------------------------------------------

export function verifyInvoiceGovernanceSnapshot(snapshot: unknown): GovernanceSnapshotVerificationResult {
  const diagnostics: DocumentGovernanceDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({ valid: false, version: null, diagnostics: diagnostics.length > 0 ? diagnostics : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')] });
  }
  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== INVOICE_GOVERNANCE_VERSION || snapshot.kind !== 'invoice_governance_snapshot') {
    return deepFreeze({ valid: false, version, diagnostics: [diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', 'Unsupported invoice governance snapshot version or kind.')] });
  }
  if (
    snapshot.integrityAlgorithm !== INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM ||
    snapshot.quantityScale !== INVOICE_GOVERNANCE_QUANTITY_SCALE ||
    snapshot.isImmutable !== true ||
    snapshot.domainId !== DomainId.CoreDistribution ||
    snapshot.aiAuthorityLevel !== AiAuthorityLevel.None ||
    snapshot.isInvoiceFinalized !== false ||
    snapshot.isTaxComputedAuthoritatively !== false ||
    snapshot.isFbrFiled !== false ||
    snapshot.isNumberAssigned !== false ||
    snapshot.isPricingSnapshotMutated !== false ||
    snapshot.isOriginalInvoiceMutated !== false ||
    snapshot.isLedgerEntryPosted !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false
  ) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Invoice snapshot non-claim invariant violated.'));
  }
  const { header, lines, totals, blockedPolicyGates, unmetPrerequisites } = snapshot;
  if (!isPlainObject(header) || !Array.isArray(lines) || !isPlainObject(totals) || !Array.isArray(blockedPolicyGates) || !Array.isArray(unmetPrerequisites)) {
    diagnostics.push(diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot missing required sections.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }
  const unsigned = {
    version: snapshot.version,
    integrityAlgorithm: snapshot.integrityAlgorithm,
    kind: snapshot.kind,
    planId: snapshot.planId,
    invoiceId: snapshot.invoiceId,
    domainId: snapshot.domainId,
    aiAuthorityLevel: snapshot.aiAuthorityLevel,
    quantityScale: snapshot.quantityScale,
    isImmutable: snapshot.isImmutable,
    isInvoiceFinalized: snapshot.isInvoiceFinalized,
    isTaxComputedAuthoritatively: snapshot.isTaxComputedAuthoritatively,
    isFbrFiled: snapshot.isFbrFiled,
    isNumberAssigned: snapshot.isNumberAssigned,
    isPricingSnapshotMutated: snapshot.isPricingSnapshotMutated,
    isOriginalInvoiceMutated: snapshot.isOriginalInvoiceMutated,
    isLedgerEntryPosted: snapshot.isLedgerEntryPosted,
    isPolicyRatified: snapshot.isPolicyRatified,
    isProductionAuthorized: snapshot.isProductionAuthorized,
    header,
    lines,
    totals,
    blockedPolicyGates,
    unmetPrerequisites,
  };
  if (typeof snapshot.integrityDigest !== 'string' || computeCanonicalDigest(unsigned) !== snapshot.integrityDigest) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Digest mismatch.'));
  }

  let sQty = 0n;
  let sNet = 0n;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (
      !isPlainObject(l) ||
      typeof l.invoicedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(l.invoicedQtyScaled) ||
      typeof l.lineNetBeforeTaxPaisa !== 'string' || !UNSIGNED_INT_PATTERN.test(l.lineNetBeforeTaxPaisa) ||
      l.taxAmountPaisa !== null ||
      l.lineTotalPaisa !== null
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `lines[${i}]`, 'Malformed or prematurely taxed invoice line.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    sQty += BigInt(l.invoicedQtyScaled);
    sNet += BigInt(l.lineNetBeforeTaxPaisa);
  }
  if (
    totals.totalInvoicedQtyScaled !== sQty.toString() ||
    totals.totalNetBeforeTaxPaisa !== sNet.toString() ||
    totals.totalTaxPaisa !== null ||
    totals.grandTotalPaisa !== null
  ) {
    diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', 'snapshot.totals', 'Invoice totals mismatch.'));
  }
  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

export function verifyCreditNoteGovernanceSnapshot(snapshot: unknown): GovernanceSnapshotVerificationResult {
  const diagnostics: DocumentGovernanceDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({ valid: false, version: null, diagnostics: diagnostics.length > 0 ? diagnostics : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')] });
  }
  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== INVOICE_GOVERNANCE_VERSION || snapshot.kind !== 'credit_note_governance_snapshot') {
    return deepFreeze({ valid: false, version, diagnostics: [diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', 'Unsupported credit-note snapshot version or kind.')] });
  }
  if (
    snapshot.integrityAlgorithm !== INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM ||
    snapshot.quantityScale !== INVOICE_GOVERNANCE_QUANTITY_SCALE ||
    snapshot.isImmutable !== true ||
    snapshot.domainId !== DomainId.CoreDistribution ||
    snapshot.aiAuthorityLevel !== AiAuthorityLevel.None ||
    snapshot.isCreditNoteIssued !== false ||
    snapshot.impliesRefundAuthorization !== false ||
    snapshot.isTaxComputedAuthoritatively !== false ||
    snapshot.isNumberAssigned !== false ||
    snapshot.originalInvoiceMutated !== false ||
    snapshot.originalPricingSnapshotMutated !== false ||
    snapshot.isLedgerEntryPosted !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false
  ) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Credit-note snapshot non-claim invariant violated.'));
  }
  const { header, lines, totals, blockedPolicyGates, unmetPrerequisites } = snapshot;
  if (!isPlainObject(header) || !Array.isArray(lines) || !isPlainObject(totals) || !Array.isArray(blockedPolicyGates) || !Array.isArray(unmetPrerequisites)) {
    diagnostics.push(diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot missing required sections.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }
  const unsigned = {
    version: snapshot.version,
    integrityAlgorithm: snapshot.integrityAlgorithm,
    kind: snapshot.kind,
    planId: snapshot.planId,
    creditNoteId: snapshot.creditNoteId,
    domainId: snapshot.domainId,
    aiAuthorityLevel: snapshot.aiAuthorityLevel,
    quantityScale: snapshot.quantityScale,
    isImmutable: snapshot.isImmutable,
    isCreditNoteIssued: snapshot.isCreditNoteIssued,
    impliesRefundAuthorization: snapshot.impliesRefundAuthorization,
    isTaxComputedAuthoritatively: snapshot.isTaxComputedAuthoritatively,
    isNumberAssigned: snapshot.isNumberAssigned,
    originalInvoiceMutated: snapshot.originalInvoiceMutated,
    originalPricingSnapshotMutated: snapshot.originalPricingSnapshotMutated,
    isLedgerEntryPosted: snapshot.isLedgerEntryPosted,
    isPolicyRatified: snapshot.isPolicyRatified,
    isProductionAuthorized: snapshot.isProductionAuthorized,
    header,
    lines,
    totals,
    blockedPolicyGates,
    unmetPrerequisites,
  };
  if (typeof snapshot.integrityDigest !== 'string' || computeCanonicalDigest(unsigned) !== snapshot.integrityDigest) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Digest mismatch.'));
  }

  let sQty = 0n;
  let sNet = 0n;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (
      !isPlainObject(l) ||
      typeof l.creditedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(l.creditedQtyScaled) ||
      typeof l.lineNetCreditPaisa !== 'string' || !UNSIGNED_INT_PATTERN.test(l.lineNetCreditPaisa) ||
      l.taxCreditPaisa !== null ||
      l.lineTotalCreditPaisa !== null
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `lines[${i}]`, 'Malformed or prematurely taxed credit-note line.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    sQty += BigInt(l.creditedQtyScaled);
    sNet += BigInt(l.lineNetCreditPaisa);
  }
  if (
    totals.totalCreditedQtyScaled !== sQty.toString() ||
    totals.totalNetCreditBeforeTaxPaisa !== sNet.toString() ||
    totals.totalTaxCreditPaisa !== null ||
    totals.totalCreditPaisa !== null
  ) {
    diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', 'snapshot.totals', 'Credit-note totals mismatch.'));
  }
  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

// ---------------------------------------------------------------------------
// 8. Strictly Fail-Closed Document Execution Boundary
// ---------------------------------------------------------------------------

export function buildDocumentLockKeys(params: {
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly sequenceSeriesKey: string;
  readonly salesOrderId: SalesOrderId;
}): readonly CanonicalLockKey[] {
  return sortAndDedupeCanonicalLocks([
    createCanonicalLockKey('idempotency', params.tenantId, `sales_doc:${params.idempotencyKey}`),
    createCanonicalLockKey('customer_credit_account', params.tenantId, params.customerRelationshipId),
    createCanonicalLockKey('invoice_sequence_series', params.tenantId, params.sequenceSeriesKey),
    createCanonicalLockKey('sales_order', params.tenantId, params.salesOrderId),
  ]);
}

export class InvoiceDocumentGovernanceCoordinator {
  private readonly uow: TransactionalUnitOfWork;
  private readonly ports: DocumentExecutionPorts;

  constructor(uow: TransactionalUnitOfWork, ports: DocumentExecutionPorts) {
    this.uow = uow;
    this.ports = ports;
  }

  async executeDocumentGovernance(
    cmd: ExecuteDocumentGovernanceCommand,
  ): Promise<DocumentGovernanceExecutionResult> {
    const base = {
      ok: false as const,
      driverKind: this.uow.getDriverKind(),
      atomicityClaim: this.uow.getAtomicityClaim(),
      realPostgresVerified: false as const,
      isProductionSafe: false as const,
      isInvoiceFinalized: false as const,
      isCreditNoteIssued: false as const,
      isTaxComputedAuthoritatively: false as const,
      isFbrFiled: false as const,
      isLedgerEntryPosted: false as const,
      mutationsPerformed: false as const,
    };

    const verify =
      cmd.snapshot?.kind === 'invoice_governance_snapshot'
        ? verifyInvoiceGovernanceSnapshot(cmd.snapshot)
        : verifyCreditNoteGovernanceSnapshot(cmd.snapshot);
    if (!verify.valid) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: verify.diagnostics[0]?.code ?? 'SNAPSHOT_INTEGRITY_MISMATCH',
        message: 'Document governance snapshot failed integrity verification.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const reqPerm =
      cmd.snapshot.kind === 'invoice_governance_snapshot'
        ? SALES_PROVISIONAL_PERMISSIONS.INVOICE_FINALIZE
        : SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPROVE;
    const authErr = validateAuth({
      principal: cmd.principal,
      tenantContext: cmd.tenantContext,
      targetTenantId: cmd.targetTenantId,
      requiredPermission: reqPerm,
    });
    if (authErr) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: authErr.code,
        message: authErr.message,
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.snapshot.header.tenantId !== cmd.targetTenantId) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'TENANT_MISMATCH',
        message: 'Document snapshot tenantId mismatch.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (!isValidTrimmedId(cmd.idempotencyKey) || !SHA256_HEX_PATTERN.test(cmd.requestHashSha256)) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'idempotencyKey and 64-hex requestHashSha256 are required.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.knownIdempotencyOutcome && cmd.knownIdempotencyOutcome.idempotencyKey === cmd.idempotencyKey) {
      const hashMatches = cmd.knownIdempotencyOutcome.requestHashSha256 === cmd.requestHashSha256;
      const isAmbiguous = cmd.knownIdempotencyOutcome.outcome === 'ambiguous_unknown';
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: !hashMatches || isAmbiguous ? 'AMBIGUOUS_RETRY_OUTCOME' : 'DUPLICATE_DOCUMENT_COMMAND',
        message: 'Duplicate or ambiguous document command rejected without automatic retry.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const canonicalLockOrder = buildDocumentLockKeys({
      tenantId: cmd.targetTenantId,
      idempotencyKey: cmd.idempotencyKey,
      customerRelationshipId: cmd.customerRelationshipId,
      sequenceSeriesKey: cmd.sequenceSeriesKey,
      salesOrderId: cmd.salesOrderId,
    });

    if (this.uow.getDriverKind() === 'unconfigured_postgres') {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'NO_AUTHORITATIVE_DATABASE',
        message: 'Authoritative PostgreSQL database unavailable (RC-DB-01 / P2.4). Zero mutations performed.',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    const allBound =
      this.ports.invoiceRepository?.supportsSharedUnitOfWorkTx === true &&
      this.ports.sequenceSeries?.supportsSharedUnitOfWorkTx === true &&
      this.ports.arLedger?.supportsSharedUnitOfWorkTx === true &&
      this.ports.creditNoteRepository?.supportsSharedUnitOfWorkTx === true &&
      this.ports.idempotency?.supportsSharedUnitOfWorkTx === true &&
      this.ports.auditOutbox?.supportsSharedUnitOfWorkTx === true;
    if (!allBound) {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'SHARED_TX_PARTICIPATION_UNAVAILABLE',
        message: 'Shared UnitOfWork transaction participation unavailable across billing/sequence/AR ports.',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    const blocked = collectUnresolvedGates(cmd.snapshot.blockedPolicyGates);
    if (blocked.length > 0) {
      return deepFreeze({
        ...base,
        status: 'blocked_unresolved_policy',
        code: 'POLICY_GATE_UNRESOLVED',
        message: 'Document finalization/issuance blocked by unresolved P6 owner policy gates (caller ratification flags ignored).',
        blockedDecisionIds: blocked,
        canonicalLockOrder,
      });
    }

    return deepFreeze({
      ...base,
      status: 'blocked_no_atomic_transaction',
      code: 'TAX_POLICY_UNRESOLVED',
      message: 'Live invoice finalization and credit-note issuance are disabled in P6.15.',
      blockedDecisionIds: [],
      canonicalLockOrder,
    });
  }
}
