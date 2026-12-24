/**
 * DISTROVA — P4.11: Pure, Deterministic Supplier Invoice Validators &
 * Three-Way Matching Engine (`PO <-> GRN Acceptance <-> Supplier Invoice`).
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic (strict BigInt `PaisaAmount` & `ScaledQuantity`).
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Reuses `normalizeSupplierInvoiceNumber` & `validateNoDuplicateSupplierInvoices`.
 * - Missing PO/GRN/acceptance evidence returns `BLOCKED_MISSING_EVIDENCE`.
 * - Missing prior invoice history (`null`) returns `UNAVAILABLE_HISTORY` (never `0n`).
 * - Missing/unresolved tolerances or rounding returns `UNRESOLVED_POLICY_REQUIRED`.
 * - Duplicate checks are explicitly scoped to caller-supplied inputs only
 *   (`isGloballyAuthoritativeDuplicateCheck: false`).
 * - Matching outcome != approval != financial recognition != AP != payment.
 */

import { validateIsoDateOnly } from './batchInventory.ts';
import type { GoodsReceiptReceivingRecord } from './goodsReceiptReceivingContracts.ts';
import type { GrnAcceptanceDecisionRecord } from './grnAcceptanceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  addPaisa,
  asPaisa,
  multiplyPaisaByScaledQuantity,
  parsePaisaFromMajor,
  subtractPaisa,
  sumPaisa,
  type PaisaAmount,
} from './money.ts';
import type { PurchaseOrderRecord } from './procurementContracts.ts';
import {
  normalizeSupplierInvoiceNumber,
  validateNoDuplicateSupplierInvoices,
} from './procurementValidators.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import type { TenantId } from './security.ts';
import { DISALLOWED_SUPPLIER_PII_FIELDS } from './supplierIdentityContracts.ts';
import {
  INVOICE_MATCH_CONTRACT_VERSION,
  INVOICE_MATCH_NON_CLAIMS,
  InvoiceMatchErrorCode,
  InvoiceMatchSeverity,
  MAX_INVOICE_COLLECTION_SIZE,
  asInvoiceMatchLineId,
  type InvoiceDiscrepancyClassification,
  type InvoiceMatchFinding,
  type InvoiceMatchPolicyRef,
  type InvoiceMatchRunId,
  type InvoiceMatchValidationResult,
  type SupplierInvoiceEvidenceRecord,
  type ThreeWayMatchEvaluationSummary,
  type ThreeWayMatchLineResult,
  type ThreeWayMatchOutcome,
} from './supplierInvoiceMatchingContracts.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: InvoiceMatchErrorCode,
  field: string,
  message: string,
  severity: InvoiceMatchSeverity = InvoiceMatchSeverity.Error,
): InvoiceMatchFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeResult<T>(
  value: T | null,
  findings: readonly InvoiceMatchFinding[],
  statusOverride?: InvoiceMatchValidationResult<T>['status'],
): InvoiceMatchValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === InvoiceMatchSeverity.Error ||
      f.severity === InvoiceMatchSeverity.Critical,
  );
  const status: InvoiceMatchValidationResult<T>['status'] = hasError
    ? 'INVALID'
    : statusOverride ?? 'VALID';
  return Object.freeze({
    valid: status === 'VALID',
    status,
    value: status === 'VALID' ? value : null,
    findings: Object.freeze([...findings]),
    contractVersion: INVOICE_MATCH_CONTRACT_VERSION,
    nonClaims: INVOICE_MATCH_NON_CLAIMS,
  });
}

function makeFailure<T>(
  findings: readonly InvoiceMatchFinding[],
): InvoiceMatchValidationResult<T> {
  return Object.freeze({
    valid: false,
    status: 'INVALID',
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: INVOICE_MATCH_CONTRACT_VERSION,
    nonClaims: INVOICE_MATCH_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: InvoiceMatchFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint' || raw < 0n || raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(
        InvoiceMatchErrorCode.InvalidQuantity,
        field,
        `${field} must be a non-negative BigInt ScaledQuantity within BIGINT ceiling.`,
      ),
    );
    return false;
  }
  return true;
}

function checkPaisaNonNegative(
  raw: unknown,
  field: string,
  findings: InvoiceMatchFinding[],
): raw is PaisaAmount {
  if (typeof raw !== 'bigint' || raw < 0n) {
    findings.push(
      makeFinding(
        InvoiceMatchErrorCode.InvalidMonetaryAmount,
        field,
        `${field} must be a non-negative BigInt PaisaAmount.`,
      ),
    );
    return false;
  }
  return true;
}

function tryParseExactPaisa(canonicalDecimal: string): PaisaAmount | null {
  try {
    return parsePaisaFromMajor(canonicalDecimal);
  } catch {
    return null;
  }
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializeInvoiceMatchDeterministically(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return `${node.toString()}n`;
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(canonicalize);
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(node as Record<string, unknown>).sort(cmpAscii)) {
      sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
    }
    return sorted;
  };
  return JSON.stringify(canonicalize(value));
}

/** Recursively rejects forbidden prototype keys, disallowed PII keys, deep nesting & oversized arrays. */
export function detectInvoiceMatchHostileInput(
  value: unknown,
  maxDepth = 14,
): InvoiceMatchValidationResult<true> {
  const findings: InvoiceMatchFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.MalformedInput,
          path,
          `Input nesting depth exceeds ${maxDepth}.`,
        ),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_INVOICE_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_INVOICE_COLLECTION_SIZE}.`,
          ),
        );
        return;
      }
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            InvoiceMatchSeverity.Critical,
          ),
        );
      } else if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.DisallowedPiiField,
            `${path}.${key}`,
            `Disallowed personal PII field "${key}" rejected in invoice evidence.`,
          ),
        );
      }
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };

  walk(value, '$', 0);
  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 1. Duplicate Invoice, Reuse & Credit-Note Duplication Validator (Local Only)
// ---------------------------------------------------------------------------

export function validateInvoiceDuplicatesAndReuse(
  invoices: readonly SupplierInvoiceEvidenceRecord[],
): InvoiceMatchValidationResult<true> {
  const hostile = detectInvoiceMatchHostileInput(invoices);
  if (!hostile.valid) return hostile;

  const findings: InvoiceMatchFinding[] = [
    makeFinding(
      InvoiceMatchErrorCode.DuplicateCheckLocalOnly,
      'invoices',
      'Duplicate check covers caller-supplied inputs only; not globally authoritative without persisted uniqueness.',
      InvoiceMatchSeverity.Info,
    ),
  ];

  // Reuse canonical P4.2 normalized duplicate invoice detector
  const p42Dup = validateNoDuplicateSupplierInvoices(invoices);
  if (!p42Dup.valid) {
    for (const f of p42Dup.findings) {
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.DuplicateInvoiceSuspected,
          f.field,
          f.message,
          InvoiceMatchSeverity.Error,
        ),
      );
    }
  }

  const seenIdem = new Set<string>();
  const invTargetByNorm = new Map<string, string>();
  const seenCn = new Set<string>();

  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    if (!inv.idempotencyKey || !inv.idempotencyKey.trim()) {
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.DuplicateInvoiceSuspected,
          `invoices[${i}].idempotencyKey`,
          'Non-empty idempotencyKey required.',
        ),
      );
    } else if (seenIdem.has(inv.idempotencyKey)) {
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.DuplicateInvoiceSuspected,
          `invoices[${i}].idempotencyKey`,
          `Replay/duplicate idempotencyKey "${inv.idempotencyKey}".`,
        ),
      );
    } else {
      seenIdem.add(inv.idempotencyKey);
    }

    const norm = normalizeSupplierInvoiceNumber(inv.rawInvoiceNumber);
    const scopeKey = JSON.stringify([inv.tenantId, inv.supplierId, inv.fiscalYear, norm]);
    const targetSig = JSON.stringify([
      inv.purchaseOrderId,
      inv.poRevisionId,
      [...inv.goodsReceiptIds].sort(cmpAscii),
    ]);
    const existingTarget = invTargetByNorm.get(scopeKey);
    if (existingTarget !== undefined && existingTarget !== targetSig) {
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.InvoiceReuseAcrossPoOrGrn,
          `invoices[${i}].rawInvoiceNumber`,
          `Invoice "${inv.rawInvoiceNumber}" reused across different PO revisions or GRNs.`,
          InvoiceMatchSeverity.Critical,
        ),
      );
    } else {
      invTargetByNorm.set(scopeKey, targetSig);
    }

    for (let j = 0; j < inv.creditNoteDeclarations.length; j++) {
      const cn = inv.creditNoteDeclarations[j];
      const cnNorm = normalizeSupplierInvoiceNumber(cn.rawCreditNoteNumber);
      const cnKey = JSON.stringify([cn.tenantId, cn.supplierId, cnNorm]);
      if (!cnNorm || seenCn.has(cnKey)) {
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.DuplicateCreditNote,
            `invoices[${i}].creditNoteDeclarations[${j}].rawCreditNoteNumber`,
            `Duplicate or malformed credit note "${cn.rawCreditNoteNumber}".`,
          ),
        );
      } else {
        seenCn.add(cnKey);
      }
    }
  }

  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 2. Pure Deterministic Three-Way Matching Engine
// ---------------------------------------------------------------------------

export interface ThreeWayMatchInput {
  readonly matchRunId: InvoiceMatchRunId;
  readonly expectedTenantId: TenantId;
  readonly invoice: SupplierInvoiceEvidenceRecord;
  readonly po: PurchaseOrderRecord | null;
  readonly grn: GoodsReceiptReceivingRecord | null;
  readonly acceptance: GrnAcceptanceDecisionRecord | null;
  readonly policy: InvoiceMatchPolicyRef;
  readonly knownInvoicesForDuplicateCheck?: readonly SupplierInvoiceEvidenceRecord[];
}

export function evaluateThreeWayMatch(
  input: ThreeWayMatchInput,
): InvoiceMatchValidationResult<ThreeWayMatchEvaluationSummary> {
  const hostile = detectInvoiceMatchHostileInput(input.invoice);
  if (!hostile.valid) return makeFailure<ThreeWayMatchEvaluationSummary>(hostile.findings);

  const { invoice, po, grn, acceptance, policy, expectedTenantId } = input;
  const findings: InvoiceMatchFinding[] = [];
  const docClassifications = new Set<InvoiceDiscrepancyClassification>();

  // Non-claim enforcement
  if (
    invoice.isSupplierDeclarationVerified !== false ||
    invoice.isInvoiceApproved !== false ||
    invoice.isFinancialRecognition !== false ||
    invoice.isAccountsPayablePosted !== false ||
    invoice.isSupplierPaymentAuthorized !== false
  ) {
    findings.push(
      makeFinding(
        InvoiceMatchErrorCode.ClaimedAuthorityForbidden,
        'invoice',
        'P4.11 invoice evidence cannot claim verified supplier truth, approval, financial recognition, AP posting, or payment authorization.',
        InvoiceMatchSeverity.Critical,
      ),
    );
  }

  // Strict dates & timestamps
  const invDate = validateIsoDateOnly(invoice.invoiceDate, 'invoice.invoiceDate');
  if (!invDate.valid) {
    findings.push(makeFinding(InvoiceMatchErrorCode.InvalidTimestampOrDate, 'invoice.invoiceDate', invDate.message));
  }
  const subTs = parseStrictIsoTimestamp(invoice.submittedAtIso, 'invoice.submittedAtIso');
  if (!subTs.valid) {
    findings.push(makeFinding(InvoiceMatchErrorCode.InvalidTimestampOrDate, 'invoice.submittedAtIso', subTs.explanation));
  }

  // Tenant & Supplier isolation
  if (invoice.tenantId !== expectedTenantId) {
    findings.push(makeFinding(InvoiceMatchErrorCode.TenantMismatch, 'invoice.tenantId', 'Invoice tenantId mismatches expectedTenantId.'));
  }

  // Duplicate check across caller-supplied invoices (always local-only)
  let duplicateSuspected = false;
  if (input.knownInvoicesForDuplicateCheck && input.knownInvoicesForDuplicateCheck.length > 0) {
    const dupRes = validateInvoiceDuplicatesAndReuse([
      ...input.knownInvoicesForDuplicateCheck,
      invoice,
    ]);
    if (!dupRes.valid) {
      duplicateSuspected = true;
      for (const f of dupRes.findings) {
        findings.push(f);
        if (f.code === InvoiceMatchErrorCode.InvoiceReuseAcrossPoOrGrn) {
          docClassifications.add('INVOICE_REUSE_ACROSS_PO_OR_GRN');
        } else if (f.code === InvoiceMatchErrorCode.DuplicateInvoiceSuspected) {
          docClassifications.add('DUPLICATE_INVOICE_SUSPICION');
        } else if (f.code === InvoiceMatchErrorCode.DuplicateCreditNote) {
          docClassifications.add('CREDIT_NOTE_MISMATCH');
        }
      }
    } else {
      findings.push(...dupRes.findings);
    }
  } else {
    findings.push(
      makeFinding(
        InvoiceMatchErrorCode.DuplicateCheckLocalOnly,
        'knownInvoicesForDuplicateCheck',
        'No prior invoice history supplied for duplicate checking; global uniqueness is NOT guaranteed.',
        InvoiceMatchSeverity.Info,
      ),
    );
  }

  // Missing PO / GRN / acceptance evidence -> explicit BLOCKED_MISSING_EVIDENCE
  let blockedMissingEvidence = false;
  if (!po || !grn || !acceptance) {
    blockedMissingEvidence = true;
    docClassifications.add('MISSING_PO_OR_GRN_EVIDENCE');
    findings.push(
      makeFinding(
        InvoiceMatchErrorCode.MissingPoOrGrnEvidence,
        'evidence',
        `Three-way match requires PO (${po ? 'present' : 'missing'}), GRN (${grn ? 'present' : 'missing'}), and Acceptance (${acceptance ? 'present' : 'missing'}) evidence.`,
        InvoiceMatchSeverity.Warning,
      ),
    );
  }

  // Unresolved policy -> explicit UNRESOLVED_POLICY_REQUIRED
  let unresolvedPolicy = false;
  if (
    policy.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' ||
    !policy.tolerancePolicy ||
    !policy.roundingMode ||
    !policy.expectedCurrency ||
    !policy.signOffEvidenceRef
  ) {
    unresolvedPolicy = true;
    docClassifications.add('UNRESOLVED_POLICY_OR_HISTORY');
    findings.push(
      makeFinding(
        InvoiceMatchErrorCode.PolicyUnresolved,
        'policy',
        'Three-way matching policy/tolerances/roundingMode are unresolved (zero defaults invented).',
        InvoiceMatchSeverity.Warning,
      ),
    );
  }

  // Cross-document scope & identity checks
  if (po) {
    if (po.tenantId !== expectedTenantId) {
      findings.push(makeFinding(InvoiceMatchErrorCode.TenantMismatch, 'po.tenantId', 'PO tenantId mismatch.'));
    }
    if (invoice.supplierId !== po.supplierId) {
      docClassifications.add('SUPPLIER_IDENTITY_MISMATCH');
      findings.push(makeFinding(InvoiceMatchErrorCode.SupplierIdentityMismatch, 'invoice.supplierId', 'Invoice supplierId mismatches PO supplierId.'));
    }
    if (
      invoice.purchaseOrderId !== po.purchaseOrderId ||
      invoice.poRevisionId !== po.currentRevision.revisionId ||
      invoice.poRevisionNumber !== po.currentRevisionNumber
    ) {
      findings.push(makeFinding(InvoiceMatchErrorCode.PoRevisionMismatch, 'invoice.poRevisionId', 'Invoice references a mismatched or superseded PO revision.'));
    }
    if (invoice.currency !== po.currentRevision.commercialTerms.currency) {
      findings.push(makeFinding(InvoiceMatchErrorCode.CurrencyMismatch, 'invoice.currency', `Invoice currency (${invoice.currency}) mismatches PO currency (${po.currentRevision.commercialTerms.currency}).`));
    }
  }
  if (grn) {
    if (grn.tenantId !== expectedTenantId) {
      findings.push(makeFinding(InvoiceMatchErrorCode.TenantMismatch, 'grn.tenantId', 'GRN tenantId mismatch.'));
    }
    if (invoice.supplierId !== grn.supplierId) {
      docClassifications.add('SUPPLIER_IDENTITY_MISMATCH');
      findings.push(makeFinding(InvoiceMatchErrorCode.SupplierIdentityMismatch, 'grn.supplierId', 'Invoice supplierId mismatches GRN supplierId.'));
    }
  }
  if (acceptance) {
    if (acceptance.tenantId !== expectedTenantId) {
      findings.push(makeFinding(InvoiceMatchErrorCode.TenantMismatch, 'acceptance.tenantId', 'Acceptance tenantId mismatch.'));
    }
    if (invoice.supplierId !== acceptance.supplierId) {
      docClassifications.add('SUPPLIER_IDENTITY_MISMATCH');
      findings.push(makeFinding(InvoiceMatchErrorCode.SupplierIdentityMismatch, 'acceptance.supplierId', 'Invoice supplierId mismatches acceptance supplierId.'));
    }
  }
  if (policy.expectedCurrency && invoice.currency !== policy.expectedCurrency) {
    findings.push(makeFinding(InvoiceMatchErrorCode.CurrencyMismatch, 'invoice.currency', `Invoice currency (${invoice.currency}) mismatches policy currency (${policy.expectedCurrency}).`));
  }

  // Document-level monetary conservation (strict BigInt paisa)
  const moneyOk =
    checkPaisaNonNegative(invoice.declaredSubtotalPaisa, 'invoice.declaredSubtotalPaisa', findings) &&
    checkPaisaNonNegative(invoice.declaredDiscountPaisa, 'invoice.declaredDiscountPaisa', findings) &&
    checkPaisaNonNegative(invoice.declaredFreightPaisa, 'invoice.declaredFreightPaisa', findings) &&
    checkPaisaNonNegative(invoice.declaredTaxPaisa, 'invoice.declaredTaxPaisa', findings) &&
    checkPaisaNonNegative(invoice.declaredGrandTotalPaisa, 'invoice.declaredGrandTotalPaisa', findings);
  if (moneyOk) {
    const expectedGrand = addPaisa(
      addPaisa(
        subtractPaisa(invoice.declaredSubtotalPaisa, invoice.declaredDiscountPaisa),
        invoice.declaredFreightPaisa,
      ),
      invoice.declaredTaxPaisa,
    );
    if (expectedGrand !== invoice.declaredGrandTotalPaisa) {
      docClassifications.add('FREIGHT_TAX_DISCREPANCY');
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.MonetaryTotalMismatch,
          'invoice.declaredGrandTotalPaisa',
          `Declared grand total (${invoice.declaredGrandTotalPaisa}) != subtotal - discount + freight + tax (${expectedGrand}).`,
        ),
      );
    }
  }

  // Credit note checks
  let totalCreditNote = asPaisa(0n);
  for (let i = 0; i < invoice.creditNoteDeclarations.length; i++) {
    const cn = invoice.creditNoteDeclarations[i];
    if (cn.isSettled !== false || cn.isSupplierDeclarationVerified !== false) {
      findings.push(makeFinding(InvoiceMatchErrorCode.ClaimedAuthorityForbidden, `creditNoteDeclarations[${i}]`, 'Credit note declaration cannot claim settled or verified state.'));
    }
    if (cn.tenantId !== invoice.tenantId || cn.supplierId !== invoice.supplierId || cn.invoiceId !== invoice.invoiceId) {
      docClassifications.add('CREDIT_NOTE_MISMATCH');
      findings.push(makeFinding(InvoiceMatchErrorCode.CreditNoteMismatch, `creditNoteDeclarations[${i}]`, 'Credit note tenant, supplier, or invoiceId mismatch.'));
    }
    if (cn.currency !== invoice.currency) {
      docClassifications.add('CREDIT_NOTE_MISMATCH');
      findings.push(makeFinding(InvoiceMatchErrorCode.CurrencyMismatch, `creditNoteDeclarations[${i}].currency`, 'Credit note currency mismatches invoice currency.'));
    }
    if (checkPaisaNonNegative(cn.amountPaisa, `creditNoteDeclarations[${i}].amountPaisa`, findings)) {
      totalCreditNote = addPaisa(totalCreditNote, cn.amountPaisa);
    }
  }
  if (moneyOk && totalCreditNote > invoice.declaredGrandTotalPaisa) {
    docClassifications.add('CREDIT_NOTE_MISMATCH');
    findings.push(makeFinding(InvoiceMatchErrorCode.CreditNoteMismatch, 'creditNoteDeclarations', 'Credit notes exceed declared invoice grand total.'));
  }

  // Line-level three-way matching
  const poLineMap = po ? new Map(po.currentRevision.lines.map((l) => [l.lineId, l])) : new Map();
  const accLineMap = new Map<string, { productId: string; baseUnitId: string; acceptedQty: ScaledQuantity }>();
  if (acceptance) {
    for (const al of acceptance.lines) {
      accLineMap.set(al.goodsReceiptLineId, {
        productId: al.productId,
        baseUnitId: al.baseUnitId,
        acceptedQty: al.quantities.acceptedQty,
      });
    }
  }

  const lineResults: ThreeWayMatchLineResult[] = [];
  let totalInvoicedPaid = 0n;
  let hasUnavailableHistory = false;
  let hasDisputed = false;
  let hasDisclosedVariance = false;
  let hasPartial = false;

  for (let i = 0; i < invoice.lines.length; i++) {
    const line = invoice.lines[i];
    const lineClass = new Set<InvoiceDiscrepancyClassification>();

    const qtyOk =
      checkScaledNonNegative(line.invoicedPaidQty, `lines[${i}].invoicedPaidQty`, findings) &&
      checkScaledNonNegative(line.invoicedFreeGoodsQty, `lines[${i}].invoicedFreeGoodsQty`, findings) &&
      (line.previouslyInvoicedPaidQty === null ||
        checkScaledNonNegative(line.previouslyInvoicedPaidQty, `lines[${i}].previouslyInvoicedPaidQty`, findings)) &&
      (line.returnedForCreditQty === null ||
        checkScaledNonNegative(line.returnedForCreditQty, `lines[${i}].returnedForCreditQty`, findings));
    const lMoneyOk =
      checkPaisaNonNegative(line.lineSubtotalPaisa, `lines[${i}].lineSubtotalPaisa`, findings) &&
      checkPaisaNonNegative(line.declaredDiscountPaisa, `lines[${i}].declaredDiscountPaisa`, findings) &&
      checkPaisaNonNegative(line.declaredLineTotalPaisa, `lines[${i}].declaredLineTotalPaisa`, findings);
    if (!qtyOk || !lMoneyOk) continue;

    totalInvoicedPaid += line.invoicedPaidQty;

    const lineFreight = sumPaisa(line.freightCharges.map((f) => f.amountPaisa));
    const lineTax = sumPaisa(line.taxLines.map((t) => t.amountPaisa));
    const expectedLineTotal = addPaisa(
      addPaisa(subtractPaisa(line.lineSubtotalPaisa, line.declaredDiscountPaisa), lineFreight),
      lineTax,
    );
    if (expectedLineTotal !== line.declaredLineTotalPaisa) {
      lineClass.add('FREIGHT_TAX_DISCREPANCY');
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.FreightTaxDiscrepancy,
          `lines[${i}].declaredLineTotalPaisa`,
          `Line total (${line.declaredLineTotalPaisa}) != subtotal - discount + freight + tax (${expectedLineTotal}).`,
          InvoiceMatchSeverity.Warning,
        ),
      );
      hasDisclosedVariance = true;
    }

    if (line.isDisputedLine) {
      hasDisputed = true;
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.DisputedLinePresent,
          `lines[${i}].isDisputedLine`,
          'Invoice line explicitly flagged as disputed.',
          InvoiceMatchSeverity.Warning,
        ),
      );
    }

    if (
      (line.declaredDiscountPaisa > 0n || line.invoicedFreeGoodsQty > 0n) &&
      !line.discountVerifiedByPo
    ) {
      lineClass.add('UNVERIFIED_DISCOUNT_FREE_GOODS_SCHEME');
      hasDisclosedVariance = true;
      findings.push(
        makeFinding(
          InvoiceMatchErrorCode.UnverifiedDiscountFreeGoods,
          `lines[${i}]`,
          'Supplier-declared discount or free goods not verified by PO terms.',
          InvoiceMatchSeverity.Warning,
        ),
      );
    }

    const poLine = poLineMap.get(line.purchaseOrderLineId);
    let acceptedQty: ScaledQuantity | null = null;
    let invoiceableCap: ScaledQuantity | null = null;
    let qtyVariance: ScaledQuantity | null = null;
    let priceVariance: PaisaAmount | null = null;

    if (poLine) {
      if (line.productId !== poLine.productId) {
        lineClass.add('PRODUCT_MISMATCH');
        findings.push(makeFinding(InvoiceMatchErrorCode.ProductMismatch, `lines[${i}].productId`, 'Invoice productId mismatches PO line.'));
      }
      if (line.baseUnitId !== poLine.baseUnitId) {
        lineClass.add('UOM_MISMATCH');
        findings.push(makeFinding(InvoiceMatchErrorCode.UomMismatch, `lines[${i}].baseUnitId`, 'Invoice baseUnitId mismatches PO line.'));
      }

      const invRatePaisa = tryParseExactPaisa(line.declaredUnitRate.canonicalDecimal);
      const poRatePaisa = tryParseExactPaisa(poLine.unitRate.canonicalDecimal);
      if (invRatePaisa === null || poRatePaisa === null) {
        unresolvedPolicy = true;
        lineClass.add('UNRESOLVED_POLICY_OR_HISTORY');
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.PolicyUnresolved,
            `lines[${i}].declaredUnitRate`,
            'Sub-paisa decimal unit rate requires explicit owner precision/rounding policy.',
            InvoiceMatchSeverity.Warning,
          ),
        );
      } else {
        priceVariance = subtractPaisa(invRatePaisa, poRatePaisa);
        const absPriceDiff = priceVariance < 0n ? asPaisa(-priceVariance) : priceVariance;
        const tolPaisa = policy.tolerancePolicy?.priceTolerancePaisa ?? null;
        if (absPriceDiff > 0n) {
          lineClass.add('PRICE_VARIANCE');
          hasDisclosedVariance = true;
          findings.push(
            makeFinding(
              InvoiceMatchErrorCode.PriceVariance,
              `lines[${i}].declaredUnitRate`,
              `Invoice rate (${line.declaredUnitRate.canonicalDecimal}) differs from PO rate (${poLine.unitRate.canonicalDecimal}) by ${priceVariance} paisa.`,
              tolPaisa !== null && absPriceDiff > tolPaisa
                ? InvoiceMatchSeverity.Warning
                : InvoiceMatchSeverity.Info,
            ),
          );
        }

        if (policy.roundingMode) {
          const expectedSub = multiplyPaisaByScaledQuantity(
            invRatePaisa,
            line.invoicedPaidQty,
            policy.roundingMode,
          );
          if (expectedSub !== line.lineSubtotalPaisa) {
            lineClass.add('FREIGHT_TAX_DISCREPANCY');
            hasDisclosedVariance = true;
            findings.push(
              makeFinding(
                InvoiceMatchErrorCode.MonetaryTotalMismatch,
                `lines[${i}].lineSubtotalPaisa`,
                `Line subtotal (${line.lineSubtotalPaisa}) != exact qty * rate (${expectedSub}) under ${policy.roundingMode}.`,
                InvoiceMatchSeverity.Warning,
              ),
            );
          }
        }
      }
    }

    if (acceptance && line.goodsReceiptLineIds.length > 0) {
      let sumAcc = 0n;
      for (const gid of line.goodsReceiptLineIds) {
        const entry = accLineMap.get(gid);
        if (entry) {
          sumAcc += entry.acceptedQty;
          if (entry.productId !== line.productId) {
            lineClass.add('PRODUCT_MISMATCH');
            findings.push(makeFinding(InvoiceMatchErrorCode.ProductMismatch, `lines[${i}].productId`, 'Invoice productId mismatches acceptance line.'));
          }
        }
      }
      acceptedQty = asScaledQuantity(sumAcc);
    }

    if (line.previouslyInvoicedPaidQty === null || line.returnedForCreditQty === null) {
      if (policy.requireAuthoritativeInvoiceHistory) {
        hasUnavailableHistory = true;
        lineClass.add('UNRESOLVED_POLICY_OR_HISTORY');
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.MissingInvoiceHistory,
            `lines[${i}].previouslyInvoicedPaidQty`,
            'Prior authoritative invoice/return history unavailable (never assumed zero).',
            InvoiceMatchSeverity.Warning,
          ),
        );
      }
    } else if (acceptedQty !== null) {
      const rawCap = acceptedQty - line.returnedForCreditQty - line.previouslyInvoicedPaidQty;
      invoiceableCap = asScaledQuantity(rawCap < 0n ? 0n : rawCap);
      qtyVariance = asScaledQuantity(line.invoicedPaidQty - invoiceableCap);

      if (line.invoicedPaidQty > acceptedQty) {
        lineClass.add('UNACCEPTED_OR_UNRECEIVED_GOODS_BILLED');
        hasDisputed = true;
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.UnacceptedGoodsBilled,
            `lines[${i}].invoicedPaidQty`,
            `Invoiced paid qty (${line.invoicedPaidQty}) exceeds accepted GRN qty (${acceptedQty}).`,
            InvoiceMatchSeverity.Warning,
          ),
        );
      } else if (qtyVariance > 0n) {
        lineClass.add('QUANTITY_OVERBILLING');
        hasDisputed = true;
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.QuantityOverbilling,
            `lines[${i}].invoicedPaidQty`,
            `Invoiced paid qty (${line.invoicedPaidQty}) overbills remaining invoiceable cap (${invoiceableCap}) by ${qtyVariance}.`,
            InvoiceMatchSeverity.Warning,
          ),
        );
      } else if (qtyVariance < 0n) {
        lineClass.add('QUANTITY_UNDERBILLING');
        hasPartial = true;
        findings.push(
          makeFinding(
            InvoiceMatchErrorCode.QuantityUnderbilling,
            `lines[${i}].invoicedPaidQty`,
            `Partial billing: invoiced paid qty (${line.invoicedPaidQty}) is below invoiceable cap (${invoiceableCap}).`,
            InvoiceMatchSeverity.Info,
          ),
        );
      }
    }

    if (lineClass.size === 0) {
      lineClass.add('EXACT_MATCH');
    }
    for (const c of lineClass) docClassifications.add(c);

    lineResults.push(
      Object.freeze({
        matchLineId: asInvoiceMatchLineId(`ml-${line.invoiceLineId}`),
        invoiceLineId: line.invoiceLineId,
        purchaseOrderLineId: line.purchaseOrderLineId,
        productId: line.productId,
        invoicedPaidQty: line.invoicedPaidQty,
        acceptedGrnQty: acceptedQty,
        invoiceableCapQty: invoiceableCap,
        qtyVarianceBaseUnits: qtyVariance,
        priceVariancePaisa: priceVariance,
        classifications: Object.freeze([...lineClass].sort(cmpAscii)),
        evidenceState: line.evidenceState,
      }),
    );
  }

  // Hard integrity/security errors fail closed
  const hasError = findings.some(
    (f) =>
      f.severity === InvoiceMatchSeverity.Error ||
      f.severity === InvoiceMatchSeverity.Critical,
  );
  if (hasError && !duplicateSuspected) {
    return makeFailure<ThreeWayMatchEvaluationSummary>(findings);
  }

  let outcome: ThreeWayMatchOutcome;
  if (duplicateSuspected) {
    outcome = 'DUPLICATE_SUSPECTED';
  } else if (blockedMissingEvidence) {
    outcome = 'BLOCKED_MISSING_EVIDENCE';
  } else if (unresolvedPolicy || hasUnavailableHistory) {
    outcome = 'UNRESOLVED_POLICY_REQUIRED';
  } else if (hasDisputed) {
    outcome = 'DISPUTED';
  } else if (hasDisclosedVariance) {
    outcome = 'MATCHED_WITH_DISCLOSED_VARIANCE';
  } else if (hasPartial) {
    outcome = 'PARTIALLY_MATCHED';
  } else {
    outcome = 'MATCHED';
  }

  return makeResult<ThreeWayMatchEvaluationSummary>(
    Object.freeze({
      matchRunId: input.matchRunId,
      invoiceId: invoice.invoiceId,
      tenantId: invoice.tenantId,
      supplierId: invoice.supplierId,
      purchaseOrderId: invoice.purchaseOrderId,
      poRevisionId: invoice.poRevisionId,
      outcome,
      classifications: Object.freeze([...docClassifications].sort(cmpAscii)),
      lineResults: Object.freeze(lineResults),
      totalInvoicedPaidQty: asScaledQuantity(totalInvoicedPaid),
      totalDeclaredGrandTotalPaisa: invoice.declaredGrandTotalPaisa,
      totalCreditNotePaisa: totalCreditNote,
      netAfterCreditNotesPaisa: subtractPaisa(invoice.declaredGrandTotalPaisa, totalCreditNote),
      duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
      isGloballyAuthoritativeDuplicateCheck: false,
      isInvoiceApproved: false,
      isFinancialRecognition: false,
      isAccountsPayablePosted: false,
      isSupplierPaymentAuthorized: false,
      isInventoryPosted: false,
      rolePermissionMatrixVerified: false,
    }),
    findings,
  );
}
