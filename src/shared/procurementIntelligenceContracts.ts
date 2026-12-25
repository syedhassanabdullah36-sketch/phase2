/**
 * DISTROVA — P4.13: Pure, Deterministic, Read-Only Procurement Management
 * Intelligence & Reporting Contracts.
 *
 * Schema Version: `p4.13.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `BatchId` (`./batchInventory.ts`)
 * - `PaisaAmount` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `SUPPORTED_COST_CURRENCY`, `MAX_COST_PAISA`, `NeutralExactDecimalRate`,
 *   `SupportedCostCurrency` (`./costEvidenceContracts.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY` (`./inventory.ts`)
 * - `PROCUREMENT_PERMISSIONS`, `PROCUREMENT_INHERITED_OWNER_DECISIONS`,
 *   `PurchaseOrderId`, `PurchaseOrderRevisionId`, `PurchaseOrderLineId`,
 *   `AsnId`, `GoodsReceiptId`, `GoodsReceiptLineId`, `InspectionId`,
 *   `AcceptanceDecisionId`, `SupplierInvoiceId`, `SupplierInvoiceLineId`,
 *   `CreditNoteId`, `SupplierOfferId`, `DiscrepancyId` (`./procurementContracts.ts`)
 * - `PriceListId`, `PriceListRevisionId` (`./supplierCommercialOfferContracts.ts`)
 * - `SuppliedEvidenceProvenance` (`./supplierIdentityContracts.ts`)
 * - `ThreeWayMatchOutcome`, `InvoiceDiscrepancyClassification`,
 *   `InvoiceEvidenceState`, `InvoiceMatchRunId` (`./supplierInvoiceMatchingContracts.ts`)
 * - `ProcurementCostEvidenceId`, `CostBridgeEligibilityOutcome`,
 *   `ProcurementCostComponentClass`, `ProcurementEvidenceOriginTier`
 *   (`./procurementCostEvidenceContracts.ts`)
 * - `ActorId`, `AuthPrincipal`, `PermissionCode`, `TenantContext`, `TenantId`
 *   (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `VisibilityLocale`, `TextDirection`, `VISIBILITY_LOCALE_DIRECTION`,
 *   `EpistemicKind`, `EvidenceFreshnessState`, `EvidenceCompletenessState`
 *   (`./unifiedDistributorVisibility.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.13):
 * - Pure read-only advisory & presentation-data contracts ONLY.
 * - ZERO database, SQL, ORM, repositories, HTTP APIs, UI/React/DOM, or config edits.
 * - ZERO changes to P3.3–P3.10 or P4.2–P4.12.
 * - ZERO invented baselines, live telemetry, supplier performance, rankings, or selections.
 * - ZERO autonomous purchasing, approvals, inventory postings, valuation, or communications.
 * - `OD-01`–`OD-10` remain `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 * - `rolePermissionMatrixVerified` remains strictly `false`.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  NeutralExactDecimalRate,
  SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type { PaisaAmount } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type AcceptanceDecisionId,
  type AsnId,
  type CreditNoteId,
  type DiscrepancyId,
  type GoodsReceiptId,
  type GoodsReceiptLineId,
  type InspectionId,
  type PurchaseOrderId,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
  type SupplierInvoiceId,
  type SupplierInvoiceLineId,
  type SupplierOfferId,
} from './procurementContracts.ts';
import type {
  CostBridgeEligibilityOutcome,
  ProcurementCostEvidenceId,
  ProcurementEvidenceOriginTier,
} from './procurementCostEvidenceContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  ActorId,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type {
  PriceListId,
  PriceListRevisionId,
} from './supplierCommercialOfferContracts.ts';
import type { SuppliedEvidenceProvenance } from './supplierIdentityContracts.ts';
import type {
  InvoiceDiscrepancyClassification,
  InvoiceEvidenceState,
  InvoiceMatchRunId,
  ThreeWayMatchOutcome,
} from './supplierInvoiceMatchingContracts.ts';
import {
  VISIBILITY_LOCALE_DIRECTION,
  type EpistemicKind,
  type EvidenceCompletenessState,
  type EvidenceFreshnessState,
  type TextDirection,
  type VisibilityLocale,
} from './unifiedDistributorVisibility.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION = 'p4.13.v1' as const;
export const MAX_INTELLIGENCE_COLLECTION_SIZE = 500 as const;

export interface ProcurementIntelligenceNonClaims {
  readonly isReadOnlyAdvisoryOnly: true;
  readonly isPersisted: false;
  readonly isRealTimeData: false;
  readonly isLiveTelemetry: false;
  readonly isBaselineFabricated: false;
  readonly isSupplierRankingAutomated: false;
  readonly isSupplierSelectionAutomated: false;
  readonly isAutonomousPurchaseCommitment: false;
  readonly isAutonomousApproval: false;
  readonly isAutonomousSupplierCommunication: false;
  readonly isProcurementAuthority: false;
  readonly isSupplierMasterAuthority: false;
  readonly isInventoryOrLedgerAuthority: false;
  readonly isValuationAuthority: false;
  readonly isFinancialOrAccountingAuthority: false;
  readonly isAccountsPayableOrGl: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isCostLayerCreated: false;
  readonly invokesStockLedgerService: false;
  readonly modifiesPriorPhaseAuthorities: false;
  readonly implementsDashboardUi: false;
  readonly exposesHttpApi: false;
  readonly isAuditSinkPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const PROCUREMENT_INTELLIGENCE_NON_CLAIMS: ProcurementIntelligenceNonClaims =
  Object.freeze({
    isReadOnlyAdvisoryOnly: true,
    isPersisted: false,
    isRealTimeData: false,
    isLiveTelemetry: false,
    isBaselineFabricated: false,
    isSupplierRankingAutomated: false,
    isSupplierSelectionAutomated: false,
    isAutonomousPurchaseCommitment: false,
    isAutonomousApproval: false,
    isAutonomousSupplierCommunication: false,
    isProcurementAuthority: false,
    isSupplierMasterAuthority: false,
    isInventoryOrLedgerAuthority: false,
    isValuationAuthority: false,
    isFinancialOrAccountingAuthority: false,
    isAccountsPayableOrGl: false,
    isTaxDeterminationOrAdvice: false,
    isCostLayerCreated: false,
    invokesStockLedgerService: false,
    modifiesPriorPhaseAuthorities: false,
    implementsDashboardUi: false,
    exposesHttpApi: false,
    isAuditSinkPersisted: false,
    warehousePostingEnabled: false,
    rolePermissionMatrixVerified: false,
    isProductionReady: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

export const PROCUREMENT_INTELLIGENCE_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const PROCUREMENT_INTELLIGENCE_OPEN_BLOCKERS = Object.freeze([
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P3_5_HIGH_01_UNRESOLVED',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'MASTER_INTEGRATION_I1_I14_HOLD',
  'OD_01_TO_OD_10_UNRESOLVED',
  'ROLE_PERMISSION_MATRIX_UNVERIFIED',
  'NO_PERSISTED_AUDIT_SINK',
  'SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO',
  'NO_INVOICE_PERSISTENCE_SCHEMA',
  'NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY',
  'NO_COST_EVIDENCE_PERSISTENCE_SCHEMA',
  'NO_RATIFIED_COSTING_METHOD_OR_PRECISION_POLICY',
  'NO_SUPPLIER_RANKING_OR_SCORING_POLICY',
  'NO_PROCUREMENT_SLA_OR_CONCENTRATION_POLICY',
  'NO_LIVE_PROCUREMENT_FEED_OR_PERSISTED_HISTORY',
  'NO_TAX_DETERMINATION_ENGINE',
  'NO_ACCOUNTS_PAYABLE_OR_GL',
  'NO_SUPPLIER_PAYMENT_AUTHORIZATION',
] as const);

// ---------------------------------------------------------------------------
// 2. Branded P4.13 Identifiers
// ---------------------------------------------------------------------------

declare const procurementReportIdBrand: unique symbol;
declare const procurementAlertIdBrand: unique symbol;
declare const procurementDecisionSummaryIdBrand: unique symbol;

export type ProcurementReportId = string & { readonly [procurementReportIdBrand]: true };
export type ProcurementAlertId = string & { readonly [procurementAlertIdBrand]: true };
export type ProcurementDecisionSummaryId = string & {
  readonly [procurementDecisionSummaryIdBrand]: true;
};

export const asProcurementReportId = (v: string): ProcurementReportId => v as ProcurementReportId;
export const asProcurementAlertId = (v: string): ProcurementAlertId => v as ProcurementAlertId;
export const asProcurementDecisionSummaryId = (v: string): ProcurementDecisionSummaryId =>
  v as ProcurementDecisionSummaryId;

// ---------------------------------------------------------------------------
// 3. Localization, Presentation & Accessibility Contracts (EN LTR / UR RTL)
// ---------------------------------------------------------------------------

export interface LocalizedText {
  readonly en: string;
  readonly ur: string;
}

export interface LocalizedPresentationMeta {
  readonly locale: VisibilityLocale;
  readonly dir: TextDirection;
  readonly label: LocalizedText;
  readonly ariaRole: 'status' | 'region' | 'alert' | 'figure' | 'list';
  readonly ariaLabel: string;
  readonly announceState: 'polite' | 'assertive' | 'off';
}

export const PROCUREMENT_LOCALE_DIRECTIONS = VISIBILITY_LOCALE_DIRECTION;

export type ProcurementKpiId =
  | 'PO_FULFILMENT_RATE'
  | 'ACCEPTED_VS_ORDERED_QUANTITY'
  | 'SUPPLIER_DELIVERY_RELIABILITY'
  | 'ON_TIME_DELIVERY_RATE'
  | 'PARTIAL_DELIVERY_FREQUENCY'
  | 'REJECTION_DAMAGE_DISCREPANCY_RATE'
  | 'INVOICE_MATCHING_DISCREPANCY_RATE'
  | 'COMPARABLE_PRICE_VARIANCE'
  | 'PENDING_INSPECTION_ACCEPTANCE_QTY'
  | 'OUTSTANDING_SUPPLIER_CLAIMS'
  | 'PROCUREMENT_CYCLE_TIME'
  | 'SUPPLIER_CONCENTRATION_EXPOSURE';

export type ProcurementAlertCode =
  | 'OVERDUE_OR_DELAYED_COMMITMENT'
  | 'PARTIAL_OR_SHORT_DELIVERY'
  | 'PENDING_INSPECTION_OR_ACCEPTANCE'
  | 'EXCESS_DAMAGED_OR_REJECTED_GOODS'
  | 'INVOICE_QTY_OR_PRICE_DISCREPANCY'
  | 'DUPLICATE_INVOICE_SUSPICION'
  | 'UNRESOLVED_SUPPLIER_CLAIM'
  | 'EXPIRING_COMMERCIAL_OFFER'
  | 'MISSING_OR_CONTRADICTORY_EVIDENCE'
  | 'UNAVAILABLE_HISTORY_OR_STALE_EVIDENCE';

export type ProcurementAlertSeverity = 'info' | 'warning' | 'error' | 'critical';

export type ProcurementKpiValueState =
  | 'COMPUTED'
  | 'EXPLICIT_ZERO'
  | 'UNAVAILABLE_MISSING_HISTORY'
  | 'INSUFFICIENT_EVIDENCE'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'STALE_EVIDENCE'
  | 'BLOCKED_UNAUTHORIZED';

export const PROCUREMENT_KPI_LABELS: Readonly<Record<ProcurementKpiId, LocalizedText>> =
  Object.freeze({
    PO_FULFILMENT_RATE: Object.freeze({
      en: 'PO Fulfilment Rate',
      ur: 'خریداری آرڈر تکمیل کی شرح',
    }),
    ACCEPTED_VS_ORDERED_QUANTITY: Object.freeze({
      en: 'Accepted vs Ordered Quantity',
      ur: 'منظور شدہ بمقابلہ آرڈر شدہ مقدار',
    }),
    SUPPLIER_DELIVERY_RELIABILITY: Object.freeze({
      en: 'Supplier Delivery Reliability',
      ur: 'سپلائر ترسیل کی اعتباریت',
    }),
    ON_TIME_DELIVERY_RATE: Object.freeze({
      en: 'On-Time Delivery Rate',
      ur: 'وقت پر ترسیل کی شرح',
    }),
    PARTIAL_DELIVERY_FREQUENCY: Object.freeze({
      en: 'Partial Delivery Frequency',
      ur: 'جزوی ترسیل کا تناسب',
    }),
    REJECTION_DAMAGE_DISCREPANCY_RATE: Object.freeze({
      en: 'Rejection, Damage & Discrepancy Rate',
      ur: 'مسترد، خراب اور تضاد کی شرح',
    }),
    INVOICE_MATCHING_DISCREPANCY_RATE: Object.freeze({
      en: 'Invoice Matching & Discrepancy Rate',
      ur: 'انوائس مطابقت اور تضاد کی شرح',
    }),
    COMPARABLE_PRICE_VARIANCE: Object.freeze({
      en: 'Comparable Price Variance',
      ur: 'قابل موازنہ قیمت کا فرق',
    }),
    PENDING_INSPECTION_ACCEPTANCE_QTY: Object.freeze({
      en: 'Pending Inspection & Acceptance Quantity',
      ur: 'معائنہ اور منظوری کے منتظر مقدار',
    }),
    OUTSTANDING_SUPPLIER_CLAIMS: Object.freeze({
      en: 'Outstanding Supplier Claims',
      ur: 'بقایا سپلائر دعوے',
    }),
    PROCUREMENT_CYCLE_TIME: Object.freeze({
      en: 'Procurement Cycle Time',
      ur: 'خریداری کے عمل کا دورانیہ',
    }),
    SUPPLIER_CONCENTRATION_EXPOSURE: Object.freeze({
      en: 'Supplier Concentration & Exposure',
      ur: 'سپلائر ارتکاز اور انحصار',
    }),
  });

export const PROCUREMENT_ALERT_LABELS: Readonly<Record<ProcurementAlertCode, LocalizedText>> =
  Object.freeze({
    OVERDUE_OR_DELAYED_COMMITMENT: Object.freeze({
      en: 'Overdue or Delayed Supplier Commitment',
      ur: 'سپلائر کی تاخیر شدہ یا مقررہ وقت سے گزری ترسیل',
    }),
    PARTIAL_OR_SHORT_DELIVERY: Object.freeze({
      en: 'Partial or Short Delivery',
      ur: 'جزوی یا کم ترسیل',
    }),
    PENDING_INSPECTION_OR_ACCEPTANCE: Object.freeze({
      en: 'Pending Inspection & Acceptance',
      ur: 'معائنہ اور منظوری التوا میں',
    }),
    EXCESS_DAMAGED_OR_REJECTED_GOODS: Object.freeze({
      en: 'Excess, Damaged or Rejected Goods',
      ur: 'اضافی، خراب یا مسترد شدہ مال',
    }),
    INVOICE_QTY_OR_PRICE_DISCREPANCY: Object.freeze({
      en: 'Invoice Quantity or Price Discrepancy',
      ur: 'انوائس مقدار یا قیمت میں تضاد',
    }),
    DUPLICATE_INVOICE_SUSPICION: Object.freeze({
      en: 'Duplicate Invoice Suspicion',
      ur: 'ڈپلیکیٹ انوائس کا شبہ',
    }),
    UNRESOLVED_SUPPLIER_CLAIM: Object.freeze({
      en: 'Unresolved Supplier Claim',
      ur: 'غیر حل شدہ سپلائر دعویٰ',
    }),
    EXPIRING_COMMERCIAL_OFFER: Object.freeze({
      en: 'Expiring Commercial Offer',
      ur: 'ختم ہونے والی تجارتی پیشکش',
    }),
    MISSING_OR_CONTRADICTORY_EVIDENCE: Object.freeze({
      en: 'Missing or Contradictory Procurement Evidence',
      ur: 'غائب یا متضاد خریداری ثبوت',
    }),
    UNAVAILABLE_HISTORY_OR_STALE_EVIDENCE: Object.freeze({
      en: 'Unavailable History or Stale Evidence',
      ur: 'تاریخچہ دستیاب نہیں یا پرانا ثبوت',
    }),
  });

export const PROCUREMENT_VALUE_STATE_LABELS: Readonly<
  Record<ProcurementKpiValueState, LocalizedText>
> = Object.freeze({
  COMPUTED: Object.freeze({
    en: 'Computed from Supplied Evidence',
    ur: 'فراہم کردہ ثبوت سے اخذ شدہ',
  }),
  EXPLICIT_ZERO: Object.freeze({
    en: 'Explicit Zero',
    ur: 'واضح صفر',
  }),
  UNAVAILABLE_MISSING_HISTORY: Object.freeze({
    en: 'Unavailable (Missing History)',
    ur: 'دستیاب نہیں (تاریخچہ غائب)',
  }),
  INSUFFICIENT_EVIDENCE: Object.freeze({
    en: 'Insufficient Evidence',
    ur: 'ناکافی ثبوت',
  }),
  UNRESOLVED_POLICY_REQUIRED: Object.freeze({
    en: 'Unresolved Policy Required',
    ur: 'غیر حل شدہ پالیسی درکار ہے',
  }),
  STALE_EVIDENCE: Object.freeze({
    en: 'Stale Evidence',
    ur: 'پرانا ثبوت',
  }),
  BLOCKED_UNAUTHORIZED: Object.freeze({
    en: 'Restricted / Unauthorized',
    ur: 'محدود / غیر مجاز',
  }),
});

// ---------------------------------------------------------------------------
// 4. Error Codes, Governance & Price Visibility Contracts
// ---------------------------------------------------------------------------

export enum ProcurementIntelligenceErrorCode {
  MalformedInput = 'P413_MALFORMED_INPUT',
  PrototypePollutionKey = 'P413_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'P413_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'P413_COLLECTION_LIMIT_EXCEEDED',
  UntrustedTenantContext = 'P413_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'P413_TENANT_MISMATCH',
  WarehouseAccessDenied = 'P413_WAREHOUSE_ACCESS_DENIED',
  WarehouseMismatch = 'P413_WAREHOUSE_MISMATCH',
  SupplierMismatch = 'P413_SUPPLIER_MISMATCH',
  ProductMismatch = 'P413_PRODUCT_MISMATCH',
  UnitMismatch = 'P413_UNIT_MISMATCH',
  CrossDomainReferenceSpoofing = 'P413_CROSS_DOMAIN_REF_SPOOFING',
  DuplicateSourceEvidence = 'P413_DUPLICATE_SOURCE_EVIDENCE',
  SupersededOrStaleRecord = 'P413_SUPERSEDED_OR_STALE_RECORD',
  ContradictoryTimestamp = 'P413_CONTRADICTORY_TIMESTAMP',
  InvalidTimestamp = 'P413_INVALID_TIMESTAMP',
  InvalidQuantityOrOverflow = 'P413_INVALID_QTY_OR_OVERFLOW',
  InvalidMoneyOrOverflow = 'P413_INVALID_MONEY_OR_OVERFLOW',
  UnsupportedCurrency = 'P413_UNSUPPORTED_CURRENCY',
  ClaimedAuthorityForbidden = 'P413_CLAIMED_AUTHORITY_FORBIDDEN',
  InvalidPeriodWindow = 'P413_INVALID_PERIOD_WINDOW',
}

export interface ProcurementIntelligenceFinding {
  readonly code: ProcurementIntelligenceErrorCode;
  readonly severity: ProcurementAlertSeverity;
  readonly field: string;
  readonly message: string;
}

export type ProcurementIntelligenceStatus =
  | 'VALID_ADVISORY_ONLY'
  | 'PARTIAL_WITH_WARNINGS'
  | 'BLOCKED'
  | 'INVALID';

export type ProcurementPriceVisibilityStatus =
  | 'VISIBLE_AUTHORIZED_PROVISIONAL'
  | 'REDACTED_MISSING_PERMISSION'
  | 'REDACTED_UNTRUSTED_TENANT'
  | 'REDACTED_PERMISSION_DENIED';

export interface ProcurementPriceVisibilityAssessment {
  readonly status: ProcurementPriceVisibilityStatus;
  readonly priceFieldsVisible: boolean;
  readonly evaluatedPermission: PermissionCode;
  readonly rolePermissionMatrixVerified: false;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// 5. KPI Specification Catalog (All 12 KPIs)
// ---------------------------------------------------------------------------

export interface ProcurementKpiDefinition {
  readonly kpiId: ProcurementKpiId;
  readonly label: LocalizedText;
  readonly formula: string;
  readonly numeratorDescription: string;
  readonly denominatorDescription: string;
  readonly unit: 'RATIO_EXACT' | 'SCALED_QTY_1000' | 'PAISA_PKR' | 'COUNT' | 'HOURS_EXACT';
  readonly requiredSourceDomains: readonly string[];
  readonly periodRequirement: string;
  readonly comparisonBasis: string;
  readonly completenessRequirement: string;
  readonly missingHistoryRule: string;
  readonly zeroVsUnavailableRule: string;
  readonly policyDependencies: readonly string[];
  readonly requiresPriceVisibility: boolean;
}

export const PROCUREMENT_KPI_DEFINITIONS: Readonly<
  Record<ProcurementKpiId, ProcurementKpiDefinition>
> = Object.freeze({
  PO_FULFILMENT_RATE: Object.freeze({
    kpiId: 'PO_FULFILMENT_RATE',
    label: PROCUREMENT_KPI_LABELS.PO_FULFILMENT_RATE,
    formula: 'acceptedQty / orderedQty',
    numeratorDescription: 'Sum of verified acceptedQty across active approved PO lines.',
    denominatorDescription: 'Sum of approved orderedQty across the same PO lines.',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.6_PO_REVISION', 'P4.10_GRN_ACCEPTANCE']),
    periodRequirement: 'Explicit caller-supplied reporting period [periodStartIso, periodEndIso].',
    comparisonBasis: 'Approved PO revision ordered quantities vs accepted GRN decisions (same unit).',
    completenessRequirement: 'historyAvailable=true and at least one approved PO line with orderedQty > 0.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when historyAvailable=false or orderedQty absent.',
    zeroVsUnavailableRule: 'acceptedQty=0 with orderedQty>0 yields EXPLICIT_ZERO; missing acceptance yields UNAVAILABLE_MISSING_HISTORY.',
    policyDependencies: Object.freeze(['OD-01', 'OD-02']),
    requiresPriceVisibility: false,
  }),
  ACCEPTED_VS_ORDERED_QUANTITY: Object.freeze({
    kpiId: 'ACCEPTED_VS_ORDERED_QUANTITY',
    label: PROCUREMENT_KPI_LABELS.ACCEPTED_VS_ORDERED_QUANTITY,
    formula: 'acceptedQty - orderedQty (absolute scaled delta, with numerator=accepted, denominator=ordered)',
    numeratorDescription: 'Sum of verified acceptedQty (QUANTITY_SCALE=1000).',
    denominatorDescription: 'Sum of approved orderedQty (QUANTITY_SCALE=1000).',
    unit: 'SCALED_QTY_1000',
    requiredSourceDomains: Object.freeze(['P4.6_PO_REVISION', 'P4.10_GRN_ACCEPTANCE']),
    periodRequirement: 'Explicit reporting period [periodStartIso, periodEndIso].',
    comparisonBasis: 'Single canonical base unit per line (never sums incompatible UOMs).',
    completenessRequirement: 'historyAvailable=true and consistent unitId per PO line.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when PO or GRN acceptance history unavailable.',
    zeroVsUnavailableRule: 'Exact match (accepted=ordered) returns EXPLICIT_ZERO delta; absent data returns UNAVAILABLE_MISSING_HISTORY.',
    policyDependencies: Object.freeze(['OD-01']),
    requiresPriceVisibility: false,
  }),
  SUPPLIER_DELIVERY_RELIABILITY: Object.freeze({
    kpiId: 'SUPPLIER_DELIVERY_RELIABILITY',
    label: PROCUREMENT_KPI_LABELS.SUPPLIER_DELIVERY_RELIABILITY,
    formula: 'completeOnTimeDeliveries / totalCommittedDeliveries',
    numeratorDescription: 'Count of deliveries both on-time and with acceptedQty >= orderedQty.',
    denominatorDescription: 'Count of PO lines with verified committedDeliveryAtIso and delivery outcome.',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.6_PO_REVISION', 'P4.7_ASN', 'P4.8_GRN_RECEIPT', 'P4.10_GRN_ACCEPTANCE']),
    periodRequirement: 'Explicit reporting period with historical delivery coverage.',
    comparisonBasis: 'Verified PO delivery commitments vs observed receipts and accepted quantities.',
    completenessRequirement: 'At least one committed delivery with verified timestamp and acceptance status.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when delivery or commitment history is missing.',
    zeroVsUnavailableRule: '0 complete on-time out of N>0 returns EXPLICIT_ZERO; N=0 returns INSUFFICIENT_EVIDENCE.',
    policyDependencies: Object.freeze(['NO_PROCUREMENT_SLA_OR_CONCENTRATION_POLICY']),
    requiresPriceVisibility: false,
  }),
  ON_TIME_DELIVERY_RATE: Object.freeze({
    kpiId: 'ON_TIME_DELIVERY_RATE',
    label: PROCUREMENT_KPI_LABELS.ON_TIME_DELIVERY_RATE,
    formula: 'onTimeReceipts / totalDatedDeliveries',
    numeratorDescription: 'Count of receipts where physicalReceivedAtIso <= committedDeliveryAtIso.',
    denominatorDescription: 'Count of receipts with both verified physicalReceivedAtIso and committedDeliveryAtIso.',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.6_PO_REVISION', 'P4.8_GRN_RECEIPT']),
    periodRequirement: 'Explicit reporting period; timestamps must be strict ISO-8601 UTC.',
    comparisonBasis: 'Physical arrival timestamp vs approved PO commitment timestamp (zero grace tolerance invented).',
    completenessRequirement: 'Both timestamps present and non-contradictory.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when commitment or receipt timestamps absent.',
    zeroVsUnavailableRule: '0 on-time out of N>0 yields EXPLICIT_ZERO; N=0 yields INSUFFICIENT_EVIDENCE.',
    policyDependencies: Object.freeze(['NO_PROCUREMENT_SLA_OR_CONCENTRATION_POLICY']),
    requiresPriceVisibility: false,
  }),
  PARTIAL_DELIVERY_FREQUENCY: Object.freeze({
    kpiId: 'PARTIAL_DELIVERY_FREQUENCY',
    label: PROCUREMENT_KPI_LABELS.PARTIAL_DELIVERY_FREQUENCY,
    formula: 'partialDeliveries / totalReceivedLines',
    numeratorDescription: 'Count of PO lines flagged partial delivery (isPartialGrn or 0 < receivedQty < orderedQty).',
    denominatorDescription: 'Total count of received PO lines with orderedQty > 0.',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.6_PO_REVISION', 'P4.8_GRN_RECEIPT']),
    periodRequirement: 'Explicit reporting period.',
    comparisonBasis: 'Observed receipt quantities against approved PO line orderedQty.',
    completenessRequirement: 'At least one received line with verified orderedQty.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when receipt history is absent.',
    zeroVsUnavailableRule: '0 partial deliveries out of N>0 yields EXPLICIT_ZERO.',
    policyDependencies: Object.freeze([]),
    requiresPriceVisibility: false,
  }),
  REJECTION_DAMAGE_DISCREPANCY_RATE: Object.freeze({
    kpiId: 'REJECTION_DAMAGE_DISCREPANCY_RATE',
    label: PROCUREMENT_KPI_LABELS.REJECTION_DAMAGE_DISCREPANCY_RATE,
    formula: '(rejectedQty + damagedQty) / inspectedQty',
    numeratorDescription: 'Sum of rejectedQty and damagedQty from P4.9/P4.10 evidence.',
    denominatorDescription: 'Sum of physically received/inspected quantities (accepted + rejected + damaged).',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.8_GRN_RECEIPT', 'P4.9_INSPECTION', 'P4.10_GRN_ACCEPTANCE']),
    periodRequirement: 'Explicit reporting period.',
    comparisonBasis: 'Physically inspected goods only; pending inspection excluded from denominator.',
    completenessRequirement: 'At least one inspected line with inspectedQty > 0.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when inspection history missing.',
    zeroVsUnavailableRule: '0 rejected/damaged out of inspectedQty>0 yields EXPLICIT_ZERO.',
    policyDependencies: Object.freeze(['OD-07']),
    requiresPriceVisibility: false,
  }),
  INVOICE_MATCHING_DISCREPANCY_RATE: Object.freeze({
    kpiId: 'INVOICE_MATCHING_DISCREPANCY_RATE',
    label: PROCUREMENT_KPI_LABELS.INVOICE_MATCHING_DISCREPANCY_RATE,
    formula: 'discrepantInvoices / totalEvaluatedInvoices',
    numeratorDescription: 'Count of invoices with DISPUTED, MATCHED_WITH_DISCLOSED_VARIANCE, DUPLICATE_SUSPECTED, or qty/price discrepancy.',
    denominatorDescription: 'Count of supplier invoices evaluated by P4.11 three-way matching.',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.11_INVOICE_MATCHING']),
    periodRequirement: 'Explicit reporting period.',
    comparisonBasis: 'P4.11 evaluated match runs only; un-evaluated drafts excluded.',
    completenessRequirement: 'At least one evaluated supplier invoice record.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when invoice match history missing.',
    zeroVsUnavailableRule: '0 discrepant out of N>0 yields EXPLICIT_ZERO.',
    policyDependencies: Object.freeze(['NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY']),
    requiresPriceVisibility: false,
  }),
  COMPARABLE_PRICE_VARIANCE: Object.freeze({
    kpiId: 'COMPARABLE_PRICE_VARIANCE',
    label: PROCUREMENT_KPI_LABELS.COMPARABLE_PRICE_VARIANCE,
    formula: 'sum(invoiceLineAmountPaisa - approvedPoComparableAmountPaisa)',
    numeratorDescription: 'Exact BigInt paisa variance across strictly comparable (same product, unit, PKR currency) matched lines.',
    denominatorDescription: 'Sum of approved PO comparable line amounts in PKR paisa.',
    unit: 'PAISA_PKR',
    requiredSourceDomains: Object.freeze(['P4.4_COMMERCIAL_OFFER', 'P4.6_PO_REVISION', 'P4.11_INVOICE_MATCHING', 'P4.12_COST_EVIDENCE']),
    periodRequirement: 'Explicit reporting period; requires active comparable PO revision price.',
    comparisonBasis: 'Strictly comparable productId + unitId + PKR currency only; excludes disputed or unmatched lines.',
    completenessRequirement: 'Authorized price visibility AND at least one comparable PKR pair.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when comparable PO price baseline missing; BLOCKED_UNAUTHORIZED when price visibility denied.',
    zeroVsUnavailableRule: '0 paisa difference yields EXPLICIT_ZERO; missing baseline yields UNAVAILABLE_MISSING_HISTORY.',
    policyDependencies: Object.freeze(['OD-01', 'OD-02', 'OD-03', 'OD-04', 'OD-06']),
    requiresPriceVisibility: true,
  }),
  PENDING_INSPECTION_ACCEPTANCE_QTY: Object.freeze({
    kpiId: 'PENDING_INSPECTION_ACCEPTANCE_QTY',
    label: PROCUREMENT_KPI_LABELS.PENDING_INSPECTION_ACCEPTANCE_QTY,
    formula: 'sum(pendingInspectionQty + pendingAcceptanceQty)',
    numeratorDescription: 'Sum of received quantities awaiting P4.9 inspection or P4.10 acceptance decision.',
    denominatorDescription: 'Not applicable (point-in-period backlog count in scaled units).',
    unit: 'SCALED_QTY_1000',
    requiredSourceDomains: Object.freeze(['P4.8_GRN_RECEIPT', 'P4.9_INSPECTION', 'P4.10_GRN_ACCEPTANCE']),
    periodRequirement: 'Evaluated as of explicit referenceTimeIso.',
    comparisonBasis: 'Pending physical quantities only (never mixed with accepted/posted stock).',
    completenessRequirement: 'historyAvailable=true and receipt records present.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when receipt/inspection state unavailable.',
    zeroVsUnavailableRule: '0 pending across supplied receipts returns EXPLICIT_ZERO.',
    policyDependencies: Object.freeze([]),
    requiresPriceVisibility: false,
  }),
  OUTSTANDING_SUPPLIER_CLAIMS: Object.freeze({
    kpiId: 'OUTSTANDING_SUPPLIER_CLAIMS',
    label: PROCUREMENT_KPI_LABELS.OUTSTANDING_SUPPLIER_CLAIMS,
    formula: 'count(claims where status = OPEN | DISPUTED | PENDING_SUPPLIER_RESPONSE)',
    numeratorDescription: 'Count of unresolved supplier claims/credit-note disputes.',
    denominatorDescription: 'Total count of recorded claims (denominator=null when 0 claims exist).',
    unit: 'COUNT',
    requiredSourceDomains: Object.freeze(['P4.9_INSPECTION', 'P4.11_INVOICE_MATCHING', 'P4.12_COST_EVIDENCE']),
    periodRequirement: 'Evaluated as of explicit referenceTimeIso.',
    comparisonBasis: 'Explicitly open/disputed claim evidence references only.',
    completenessRequirement: 'claimsHistoryAvailable=true.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when claimsHistoryAvailable=false.',
    zeroVsUnavailableRule: '0 open claims with claimsHistoryAvailable=true returns EXPLICIT_ZERO.',
    policyDependencies: Object.freeze(['OD-07', 'OD-09']),
    requiresPriceVisibility: false,
  }),
  PROCUREMENT_CYCLE_TIME: Object.freeze({
    kpiId: 'PROCUREMENT_CYCLE_TIME',
    label: PROCUREMENT_KPI_LABELS.PROCUREMENT_CYCLE_TIME,
    formula: 'sum(acceptedAtIso - poApprovedAtIso in exact whole hours) / completedCycles',
    numeratorDescription: 'Total elapsed hours (floor integer) from PO approval to GRN acceptance across completed cycles.',
    denominatorDescription: 'Count of cycles with both non-contradictory poApprovedAtIso and acceptedAtIso.',
    unit: 'HOURS_EXACT',
    requiredSourceDomains: Object.freeze(['P4.6_PO_REVISION', 'P4.10_GRN_ACCEPTANCE']),
    periodRequirement: 'Explicit reporting period; both timestamps required per cycle.',
    comparisonBasis: 'Elapsed wall-clock hours derived strictly from ISO-8601 UTC timestamps (zero Date.now()).',
    completenessRequirement: 'At least one completed cycle with valid non-negative duration.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when approval or acceptance timestamps missing.',
    zeroVsUnavailableRule: '0 hours (<1h floor) with valid timestamps yields EXPLICIT_ZERO.',
    policyDependencies: Object.freeze([]),
    requiresPriceVisibility: false,
  }),
  SUPPLIER_CONCENTRATION_EXPOSURE: Object.freeze({
    kpiId: 'SUPPLIER_CONCENTRATION_EXPOSURE',
    label: PROCUREMENT_KPI_LABELS.SUPPLIER_CONCENTRATION_EXPOSURE,
    formula: 'maxSupplierComparableMatchedPaisa / totalComparableMatchedPaisa',
    numeratorDescription: 'Highest single-supplier matched PKR paisa exposure in reporting period.',
    denominatorDescription: 'Total matched PKR paisa exposure across all suppliers in period.',
    unit: 'RATIO_EXACT',
    requiredSourceDomains: Object.freeze(['P4.3_SUPPLIER_IDENTITY', 'P4.11_INVOICE_MATCHING', 'P4.12_COST_EVIDENCE']),
    periodRequirement: 'Requires explicit sufficientHistoryConfirmed=true and authorized price visibility.',
    comparisonBasis: 'Financially matched PKR paisa totals only (never unverified supplier quotes).',
    completenessRequirement: 'sufficientHistoryConfirmed=true, price visibility authorized, >= 2 comparable supplier records or explicit single-supplier flag.',
    missingHistoryRule: 'Returns UNAVAILABLE_MISSING_HISTORY when history incomplete or policy missing; BLOCKED_UNAUTHORIZED when price visibility denied.',
    zeroVsUnavailableRule: 'Never emits 0% concentration when history is missing or unauthorized.',
    policyDependencies: Object.freeze(['NO_PROCUREMENT_SLA_OR_CONCENTRATION_POLICY']),
    requiresPriceVisibility: true,
  }),
});

export interface ProcurementKpiResult {
  readonly kpiId: ProcurementKpiId;
  readonly label: LocalizedText;
  readonly presentation: LocalizedPresentationMeta;
  readonly valueState: ProcurementKpiValueState;
  readonly unit: ProcurementKpiDefinition['unit'];
  readonly exactNumerator: string | null;
  readonly exactDenominator: string | null;
  /** Integer truncated basis points (numerator * 10000 / denominator) for display ONLY. */
  readonly displayBasisPointsTrunc: string | null;
  readonly isExplicitZero: boolean;
  readonly isZeroCoercedFromMissing: false;
  readonly epistemicKind: EpistemicKind;
  readonly completeness: EvidenceCompletenessState;
  readonly freshness: EvidenceFreshnessState;
  readonly periodStartIso: string;
  readonly periodEndIso: string;
  readonly sourceRefs: readonly string[];
  readonly policyDependencies: readonly string[];
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// 6. Input Evidence Contracts (Read-Only Consolidated Snapshot)
// ---------------------------------------------------------------------------

export interface ReportingPeriodWindow {
  readonly periodStartIso: string;
  readonly periodEndIso: string;
  readonly referenceTimeIso: string;
  readonly maxEvidenceAgeMs: number | null;
}

export interface ProcurementEvidenceLineInput {
  readonly recordId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly currency: SupportedCostCurrency | string;
  readonly isSuperseded: boolean;
  readonly historyAvailable: boolean;
  readonly originTier: ProcurementEvidenceOriginTier;
  // Cross-domain traceability references
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionId: PurchaseOrderRevisionId;
  readonly poLineId: PurchaseOrderLineId;
  readonly offerRef: SupplierOfferId | null;
  readonly priceListId: PriceListId | null;
  readonly priceListRevisionId: PriceListRevisionId | null;
  readonly asnId: AsnId | null;
  readonly goodsReceiptId: GoodsReceiptId | null;
  readonly goodsReceiptLineId: GoodsReceiptLineId | null;
  readonly inspectionId: InspectionId | null;
  readonly acceptanceDecisionId: AcceptanceDecisionId | null;
  readonly supplierInvoiceId: SupplierInvoiceId | null;
  readonly supplierInvoiceLineId: SupplierInvoiceLineId | null;
  readonly matchRunId: InvoiceMatchRunId | null;
  readonly costEvidenceId: ProcurementCostEvidenceId | null;
  // Timestamps (strict ISO-8601 UTC; null = missing, never fabricated)
  readonly poApprovedAtIso: string | null;
  readonly committedDeliveryAtIso: string | null;
  readonly dispatchedAtIso: string | null;
  readonly physicalReceivedAtIso: string | null;
  readonly acceptedAtIso: string | null;
  readonly recordedAtIso: string;
  readonly offerExpiresAtIso: string | null;
  // Declared / Observed / Accepted quantities (canonical ScaledQuantity)
  readonly orderedQty: ScaledQuantity;
  readonly dispatchedQty: ScaledQuantity | null;
  readonly receivedQty: ScaledQuantity | null;
  readonly pendingInspectionQty: ScaledQuantity | null;
  readonly pendingAcceptanceQty: ScaledQuantity | null;
  readonly acceptedQty: ScaledQuantity | null;
  readonly rejectedQty: ScaledQuantity | null;
  readonly damagedQty: ScaledQuantity | null;
  readonly isPartialGrn: boolean;
  // Monetary & matching evidence (nullable when absent; never coerced to 0n)
  readonly poComparableLineAmountPaisa: PaisaAmount | null;
  readonly invoiceLineAmountPaisa: PaisaAmount | null;
  readonly declaredUnitRate: NeutralExactDecimalRate | null;
  readonly invoiceMatchOutcome: ThreeWayMatchOutcome | null;
  readonly invoiceDiscrepancies: readonly InvoiceDiscrepancyClassification[];
  readonly invoiceEvidenceState: InvoiceEvidenceState | null;
  readonly costBridgeOutcome: CostBridgeEligibilityOutcome | null;
  readonly hasUnresolvedCostPolicy: boolean;
  readonly provenance: SuppliedEvidenceProvenance;
}

export type SupplierClaimStatus =
  | 'OPEN'
  | 'DISPUTED'
  | 'PENDING_SUPPLIER_RESPONSE'
  | 'RESOLVED_WITH_CREDIT'
  | 'CLOSED_REJECTED';

export interface SupplierClaimEvidenceInput {
  readonly claimId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly status: SupplierClaimStatus;
  readonly discrepancyId: DiscrepancyId | null;
  readonly creditNoteId: CreditNoteId | null;
  readonly currency: SupportedCostCurrency | string;
  readonly claimedAmountPaisa: PaisaAmount | null;
  readonly openedAtIso: string;
  readonly resolvedAtIso: string | null;
  readonly isSuperseded: boolean;
}

export interface ProcurementIntelligenceRequest {
  readonly reportId: ProcurementReportId;
  readonly locale: VisibilityLocale;
  readonly trustedTenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly period: ReportingPeriodWindow;
  readonly evidenceLines: readonly ProcurementEvidenceLineInput[];
  readonly claims: readonly SupplierClaimEvidenceInput[];
  readonly claimsHistoryAvailable: boolean;
  readonly sufficientConcentrationHistory: boolean;
  readonly expiringOfferThresholdDays: number | null;
  readonly requestedBy: ActorId;
  /** Optional explicit expected supplier per PO/invoice to detect spoofing. */
  readonly expectedSupplierByPo: Readonly<Record<string, SupplierId>>;
}

// ---------------------------------------------------------------------------
// 7. Supplier Intelligence Contracts (Zero Auto-Ranking / Zero Auto-Selection)
// ---------------------------------------------------------------------------

export interface SupplierEvidenceSummary {
  readonly supplierId: SupplierId;
  readonly declaredEvidence: {
    readonly lineCount: number;
    readonly dispatchedLineCount: number;
    readonly totalDispatchedQty: string | null;
    readonly comparableOfferRefCount: number;
  };
  readonly observedEvidence: {
    readonly receivedLineCount: number;
    readonly totalReceivedQty: string | null;
    readonly onTimeReceiptCount: number;
    readonly lateReceiptCount: number;
    readonly partialDeliveryCount: number;
    readonly leadTimeSampleCount: number;
    readonly leadTimeMinHours: string | null;
    readonly leadTimeMaxHours: string | null;
  };
  readonly acceptedEvidence: {
    readonly acceptedLineCount: number;
    readonly totalAcceptedQty: string | null;
    readonly totalRejectedQty: string | null;
    readonly totalDamagedQty: string | null;
    readonly inspectionEvidenceCompleteness: EvidenceCompletenessState;
    readonly pendingInspectionAcceptanceQty: string | null;
    readonly pendingEvidenceCompleteness: EvidenceCompletenessState;
  };
  readonly financiallyMatchedEvidence: {
    readonly evaluatedInvoiceCount: number;
    readonly matchedCount: number;
    readonly discrepancyCount: number;
    readonly duplicateSuspectedCount: number;
    readonly priceVisibility: ProcurementPriceVisibilityStatus;
    readonly comparableMatchedAmountPaisa: string | null;
    readonly comparablePriceVariancePaisa: string | null;
  };
  readonly claimsSummary: {
    readonly claimsHistoryAvailable: boolean;
    readonly openOrDisputedClaimCount: number | null;
    readonly resolvedClaimCount: number | null;
  };
  readonly isAutomaticRanking: false;
  readonly isAutomaticSupplierSelection: false;
  readonly rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
}

// ---------------------------------------------------------------------------
// 8. Operational Alerts, Decision-Support Summaries & Final Report
// ---------------------------------------------------------------------------

export interface ProcurementOperationalAlert {
  readonly alertId: ProcurementAlertId;
  readonly code: ProcurementAlertCode;
  readonly severity: ProcurementAlertSeverity;
  readonly label: LocalizedText;
  readonly presentation: LocalizedPresentationMeta;
  readonly severityRationale: string;
  readonly sourceRefs: readonly string[];
  readonly completeness: EvidenceCompletenessState;
  readonly freshness: EvidenceFreshnessState;
  readonly epistemicKind: EpistemicKind;
  readonly recommendedHumanReview: LocalizedText;
  readonly triggersMutation: false;
  readonly triggersSupplierCommunication: false;
}

export interface ComparableSupplierComparisonRow {
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly currency: SupportedCostCurrency;
  readonly comparableLineCount: number;
  readonly priceVisibility: ProcurementPriceVisibilityStatus;
  readonly poComparableTotalPaisa: string | null;
  readonly invoiceMatchedTotalPaisa: string | null;
  readonly variancePaisa: string | null;
  readonly isRankedOrSelected: false;
}

export interface ProcurementDecisionSupportSummary {
  readonly summaryId: ProcurementDecisionSummaryId;
  readonly pipelineVisibility: {
    readonly activePoLineCount: number;
    readonly dispatchedLineCount: number;
    readonly receivedLineCount: number;
    readonly pendingInspectionLineCount: number;
    readonly acceptedLineCount: number;
    readonly invoiceMatchedLineCount: number;
    readonly costBridgedLineCount: number;
  };
  readonly comparableSupplierComparisons: readonly ComparableSupplierComparisonRow[];
  readonly incomparableExcludedCount: number;
  readonly prioritizedAlertIds: readonly ProcurementAlertId[];
  readonly costEvidenceCompleteness: {
    readonly eligibleCount: number;
    readonly partialOrExcludedCount: number;
    readonly unresolvedPolicyCount: number;
    readonly unavailableHistoryCount: number;
    readonly missingBridgeEvidenceCount: number;
  };
  readonly pendingOwnerDecisions: readonly UnresolvedOwnerDecision[];
  readonly verifiedFacts: readonly string[];
  readonly derivedCalculations: readonly string[];
  readonly assumptions: readonly string[];
  readonly unavailableEvidence: readonly string[];
  readonly generatesAutonomousCommitment: false;
}

export interface ProcurementIntelligenceReport {
  readonly reportId: ProcurementReportId;
  readonly contractVersion: typeof PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly locale: VisibilityLocale;
  readonly dir: TextDirection;
  readonly period: ReportingPeriodWindow;
  readonly priceVisibility: ProcurementPriceVisibilityAssessment;
  readonly kpis: readonly ProcurementKpiResult[];
  readonly supplierSummaries: readonly SupplierEvidenceSummary[];
  readonly alerts: readonly ProcurementOperationalAlert[];
  readonly decisionSupport: ProcurementDecisionSupportSummary;
  readonly openBlockers: readonly string[];
  readonly nonClaims: ProcurementIntelligenceNonClaims;
  readonly duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isGloballyAuthoritativeDuplicateCheck: false;
  readonly isReadOnlyAdvisoryOnly: true;
  readonly rolePermissionMatrixVerified: false;
}

export interface ProcurementIntelligenceResult {
  readonly valid: boolean;
  readonly status: ProcurementIntelligenceStatus;
  readonly report: ProcurementIntelligenceReport | null;
  readonly findings: readonly ProcurementIntelligenceFinding[];
  readonly contractVersion: typeof PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION;
  readonly nonClaims: ProcurementIntelligenceNonClaims;
}
