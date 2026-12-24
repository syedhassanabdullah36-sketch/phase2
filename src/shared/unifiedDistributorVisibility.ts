/**
 * DISTROVA — P3.10.9 Pure, Deterministic, Non-Persistent
 * Distributor-Facing Unified Visibility Design & Presentation-Data Contract.
 *
 * STRICT BOUNDARIES:
 * - Pure presentation-data contract & UX/accessibility specification ONLY.
 * - NOT a dashboard UI implementation, API route, persistence layer, notification
 *   engine, or new business/authorization authority.
 * - Role visibility NEVER trusts role-name strings (`owner`, `manager`, `salesman`,
 *   `delivery_person`); it evaluates strictly from verified `TenantContext`,
 *   `AuthPrincipal`, `PermissionCode`, and `WarehouseAccessGrant` (`MW-GAP-10`).
 * - Because no approved distributor role-to-permission matrix exists in the
 *   repository, `rolePermissionMatrixVerified` is strictly `false`.
 * - Missing, null, undefined, stale, incomplete, unverified, or unavailable
 *   values NEVER coerce to zero (`0`). Explicit zero is preserved distinctly.
 * - No recommendation or insight may become an executable action.
 * - Redacts sensitive identifier/secret values from presentation descriptions.
 * - ZERO React/DOM/UI imports, zero `Date.now()`, zero `new Date()`,
 *   zero `Math.random()`, zero `.localeCompare()`, zero `process.env`,
 *   zero `Number()`/`parseFloat()` on arbitrary business strings,
 *   zero DB/API/network/filesystem access.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  DIAGNOSTICS_CONTRACT_VERSION,
  ExceptionCategory,
  type DiagnosticSeverity,
} from './crossDomainExceptionDiagnostics.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  IntegrationSourceDomain,
  PRESERVED_OPEN_BLOCKERS,
  UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
  type CrossDomainIntegrationNonClaims,
} from './crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  HISTORICAL_OBSERVATIONS,
  type HistoricalObservationRecord,
} from './domainDependencyGraph.ts';
import { INVENTORY_PERMISSIONS } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { INVENTORY_RECONCILIATION_ENVELOPE_VERSION } from './inventoryReconciliationEnvelope.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { TABA_CONTRACT_VERSION } from './tenantAuthorizationBoundaryAssessment.ts';
import { VCEC_CONTRACT_VERSION } from './valuationCostEvidenceConsistency.ts';
import { WAREHOUSE_PERMISSIONS } from './warehouse.ts';
import { WRCC_CONTRACT_VERSION } from './warehouseReservationCustodyConsistency.ts';

// ---------------------------------------------------------------------------
// 1. Version, Bounds & Non-Claims
// ---------------------------------------------------------------------------

export const VISIBILITY_CONTRACT_VERSION = 'p3.10.9.v1' as const;
export const MAX_VISIBILITY_ITEMS_PER_SECTION = 200 as const;
export const MAX_VISIBILITY_NESTING_DEPTH = 10 as const;
export const MAX_VISIBILITY_TOTAL_NODES = 6_000 as const;

export type VisibilityLocale = 'en' | 'ur';
export type TextDirection = 'ltr' | 'rtl';

export const VISIBILITY_LOCALE_DIRECTION: Readonly<Record<VisibilityLocale, TextDirection>> =
  Object.freeze({
    en: 'ltr',
    ur: 'rtl',
  });

export type DistributorRole = 'owner' | 'manager' | 'salesman' | 'delivery_person';

export const DISTRIBUTOR_ROLES: readonly DistributorRole[] = Object.freeze([
  'owner',
  'manager',
  'salesman',
  'delivery_person',
]);

export type VisibilitySectionId =
  | 'INVENTORY_POSITION_AND_RECONCILIATION'
  | 'WAREHOUSE_AND_RESERVATION_CONSISTENCY'
  | 'DISTRIBUTION_AND_CUSTODY_VISIBILITY'
  | 'VALUATION_COVERAGE_AND_UNVALUED_STOCK'
  | 'INVENTORY_INTELLIGENCE_AND_INSIGHTS'
  | 'CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS'
  | 'MISSING_STALE_AND_UNSUPPORTED_EVIDENCE'
  | 'OWNER_DECISIONS_AND_OPEN_BLOCKERS';

export const VISIBILITY_SECTION_ORDER: readonly VisibilitySectionId[] = Object.freeze([
  'INVENTORY_POSITION_AND_RECONCILIATION',
  'WAREHOUSE_AND_RESERVATION_CONSISTENCY',
  'DISTRIBUTION_AND_CUSTODY_VISIBILITY',
  'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
  'INVENTORY_INTELLIGENCE_AND_INSIGHTS',
  'CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS',
  'MISSING_STALE_AND_UNSUPPORTED_EVIDENCE',
  'OWNER_DECISIONS_AND_OPEN_BLOCKERS',
]);

export type SectionRenderState =
  | 'READY'
  | 'EMPTY'
  | 'LOADING'
  | 'INCOMPLETE'
  | 'UNSUPPORTED'
  | 'ERROR';

export type RoleVisibilityStatus =
  | 'VISIBLE_AUTHORIZED'
  | 'RESTRICTED'
  | 'UNVERIFIED'
  | 'UNSUPPORTED'
  | 'DENIED';

export type EpistemicKind =
  | 'VERIFIED_OPERATIONAL_FACT'
  | 'DERIVED_SUMMARY'
  | 'ADVISORY_INSIGHT'
  | 'UNRESOLVED_OWNER_DECISION'
  | 'UNSUPPORTED_OR_UNVERIFIED';

export type EvidenceFreshnessState = 'FRESH' | 'STALE' | 'UNKNOWN' | 'NOT_APPLICABLE';
export type EvidenceCompletenessState = 'COMPLETE' | 'PARTIAL' | 'MISSING' | 'UNAVAILABLE';

export interface VisibilityNonClaims extends CrossDomainIntegrationNonClaims {
  readonly baseIntegrationContractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly baseDependencyGraphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly baseReconciliationEnvelopeVersion: typeof INVENTORY_RECONCILIATION_ENVELOPE_VERSION;
  readonly baseWrccContractVersion: typeof WRCC_CONTRACT_VERSION;
  readonly baseVcecContractVersion: typeof VCEC_CONTRACT_VERSION;
  readonly baseTabaContractVersion: typeof TABA_CONTRACT_VERSION;
  readonly baseDiagnosticsContractVersion: typeof DIAGNOSTICS_CONTRACT_VERSION;
  readonly implementsDashboardUi: false;
  readonly exposesHttpApi: false;
  readonly persistsVisibilityState: false;
  readonly inventsRbacPermissions: false;
  readonly rolePermissionMatrixVerified: false;
  readonly fabricatesKpisOrTotals: false;
  readonly allowsExecutableActions: false;
  readonly claimsRealTimeData: false;
  readonly mwGap10Resolved: false;
  readonly p35High01Resolved: false;
}

export const VISIBILITY_NON_CLAIMS: VisibilityNonClaims = Object.freeze({
  ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  baseIntegrationContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  baseDependencyGraphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
  baseReconciliationEnvelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  baseWrccContractVersion: WRCC_CONTRACT_VERSION,
  baseVcecContractVersion: VCEC_CONTRACT_VERSION,
  baseTabaContractVersion: TABA_CONTRACT_VERSION,
  baseDiagnosticsContractVersion: DIAGNOSTICS_CONTRACT_VERSION,
  implementsDashboardUi: false,
  exposesHttpApi: false,
  persistsVisibilityState: false,
  inventsRbacPermissions: false,
  rolePermissionMatrixVerified: false,
  fabricatesKpisOrTotals: false,
  allowsExecutableActions: false,
  claimsRealTimeData: false,
  mwGap10Resolved: false,
  p35High01Resolved: false,
});

// ---------------------------------------------------------------------------
// 2. Bilingual Localization Contracts (English LTR & Urdu RTL)
// ---------------------------------------------------------------------------

export interface LocalizedText {
  readonly en: string;
  readonly ur: string;
}

export interface VisibilityLocalePack {
  readonly locale: VisibilityLocale;
  readonly dir: TextDirection;
  readonly languageLabel: string;
  readonly readOnlyBanner: string;
  readonly noExecutableActionNotice: string;
  readonly roleLabels: Readonly<Record<DistributorRole, string>>;
  readonly roleVisibilityLabels: Readonly<Record<RoleVisibilityStatus, string>>;
  readonly renderStateLabels: Readonly<Record<SectionRenderState, string>>;
  readonly epistemicLabels: Readonly<Record<EpistemicKind, string>>;
  readonly valueStateLabels: Readonly<Record<DisplayValueKind, string>>;
  readonly sectionTitles: Readonly<Record<VisibilitySectionId, string>>;
  readonly sectionDescriptions: Readonly<Record<VisibilitySectionId, string>>;
  readonly accessibility: {
    readonly liveRegionAnnouncementTemplate: string;
    readonly restrictedSectionAnnouncement: string;
    readonly explicitZeroAnnouncement: string;
    readonly unavailableValueAnnouncement: string;
  };
}

export type DisplayValueKind =
  | 'EXPLICIT_ZERO'
  | 'EXPLICIT_VALUE'
  | 'UNAVAILABLE'
  | 'INCOMPLETE'
  | 'UNVERIFIED';

export const VISIBILITY_I18N: Readonly<Record<VisibilityLocale, VisibilityLocalePack>> =
  Object.freeze({
    en: Object.freeze({
      locale: 'en',
      dir: 'ltr',
      languageLabel: 'English (LTR)',
      readOnlyBanner: 'Read-Only · Non-Persistent · No Live Posting · No Invented KPIs',
      noExecutableActionNotice: 'Advisory visibility only. No action executes from this view.',
      roleLabels: Object.freeze({
        owner: 'Owner',
        manager: 'Manager',
        salesman: 'Salesman',
        delivery_person: 'Delivery Person',
      }),
      roleVisibilityLabels: Object.freeze({
        VISIBLE_AUTHORIZED: 'Authorized (Snapshot)',
        RESTRICTED: 'Restricted',
        UNVERIFIED: 'Unverified Permissions',
        UNSUPPORTED: 'Unsupported Role View',
        DENIED: 'Access Denied',
      }),
      renderStateLabels: Object.freeze({
        READY: 'Evidence Available',
        EMPTY: 'No Evidence Records',
        LOADING: 'Loading Evidence',
        INCOMPLETE: 'Incomplete Evidence',
        UNSUPPORTED: 'Unsupported View',
        ERROR: 'Validation Error',
      }),
      epistemicLabels: Object.freeze({
        VERIFIED_OPERATIONAL_FACT: 'Verified Fact',
        DERIVED_SUMMARY: 'Derived Summary',
        ADVISORY_INSIGHT: 'Advisory Insight',
        UNRESOLVED_OWNER_DECISION: 'Unresolved Owner Decision',
        UNSUPPORTED_OR_UNVERIFIED: 'Unsupported / Unverified',
      }),
      valueStateLabels: Object.freeze({
        EXPLICIT_ZERO: 'Explicit Zero',
        EXPLICIT_VALUE: 'Recorded Value',
        UNAVAILABLE: 'Unavailable',
        INCOMPLETE: 'Incomplete',
        UNVERIFIED: 'Unverified',
      }),
      sectionTitles: Object.freeze({
        INVENTORY_POSITION_AND_RECONCILIATION: 'Inventory Position & Reconciliation',
        WAREHOUSE_AND_RESERVATION_CONSISTENCY: 'Warehouse & Reservation Consistency',
        DISTRIBUTION_AND_CUSTODY_VISIBILITY: 'Distribution & Custody Visibility',
        VALUATION_COVERAGE_AND_UNVALUED_STOCK: 'Valuation Coverage & Unvalued Stock',
        INVENTORY_INTELLIGENCE_AND_INSIGHTS: 'Inventory Intelligence & Insights',
        CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS: 'Cross-Domain Exceptions & Diagnostics',
        MISSING_STALE_AND_UNSUPPORTED_EVIDENCE: 'Missing, Stale & Unsupported Evidence',
        OWNER_DECISIONS_AND_OPEN_BLOCKERS: 'Owner Decisions & Open Blockers',
      }),
      sectionDescriptions: Object.freeze({
        INVENTORY_POSITION_AND_RECONCILIATION:
          'Correlated inventory evidence and reconciliation status across verified domains.',
        WAREHOUSE_AND_RESERVATION_CONSISTENCY:
          'Warehouse scope and reservation consistency; P3.5 reservation warehouse identity remains unsupported.',
        DISTRIBUTION_AND_CUSTODY_VISIBILITY:
          'Transfer, handover, and responsible-custodian evidence; vehicles are locations only.',
        VALUATION_COVERAGE_AND_UNVALUED_STOCK:
          'Valuation coverage and explicit unvalued stock; missing cost never renders as zero.',
        INVENTORY_INTELLIGENCE_AND_INSIGHTS:
          'Advisory operational intelligence insights without automated execution.',
        CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS:
          'Classified and correlated cross-domain findings with preserved source meaning.',
        MISSING_STALE_AND_UNSUPPORTED_EVIDENCE:
          'Explicit register of missing, stale, incomplete, or unsupported evidence.',
        OWNER_DECISIONS_AND_OPEN_BLOCKERS:
          'Unresolved OD-01–OD-10 owner decisions, MW-GAP-10, HIGH-01, and open holds.',
      }),
      accessibility: Object.freeze({
        liveRegionAnnouncementTemplate: '{section}: {state} ({count} items).',
        restrictedSectionAnnouncement: 'Section access restricted or unverified.',
        explicitZeroAnnouncement: 'Explicit recorded zero value.',
        unavailableValueAnnouncement: 'Value unavailable; not equal to zero.',
      }),
    }),
    ur: Object.freeze({
      locale: 'ur',
      dir: 'rtl',
      languageLabel: 'اردو (RTL)',
      readOnlyBanner: 'صرف پڑھنے کے لیے · غیر مستقل · براہِ راست پوسٹنگ نہیں · مصنوعی اشاریے نہیں',
      noExecutableActionNotice: 'صرف مشاورتی منظر۔ اس اسکرین سے کوئی کارروائی خودکار نہیں ہوتی۔',
      roleLabels: Object.freeze({
        owner: 'مالک',
        manager: 'منیجر',
        salesman: 'سیلز مین',
        delivery_person: 'ڈیلیوری پرسن',
      }),
      roleVisibilityLabels: Object.freeze({
        VISIBLE_AUTHORIZED: 'مجاز (سنیپ شاٹ)',
        RESTRICTED: 'محدود',
        UNVERIFIED: 'غیر تصدیق شدہ اجازتیں',
        UNSUPPORTED: 'غیر معاونت یافتہ کردار منظر',
        DENIED: 'رسائی مسترد',
      }),
      renderStateLabels: Object.freeze({
        READY: 'شواہد دستیاب',
        EMPTY: 'کوئی ریکارڈ نہیں',
        LOADING: 'شواہد لوڈ ہو رہے ہیں',
        INCOMPLETE: 'نامکمل شواہد',
        UNSUPPORTED: 'غیر معاونت یافتہ منظر',
        ERROR: 'توثیقی خرابی',
      }),
      epistemicLabels: Object.freeze({
        VERIFIED_OPERATIONAL_FACT: 'تصدیق شدہ حقیقت',
        DERIVED_SUMMARY: 'اخذ شدہ خلاصہ',
        ADVISORY_INSIGHT: 'مشاورتی بصیرت',
        UNRESOLVED_OWNER_DECISION: 'حل طلب مالک فیصلہ',
        UNSUPPORTED_OR_UNVERIFIED: 'غیر معاونت یافتہ / غیر تصدیق شدہ',
      }),
      valueStateLabels: Object.freeze({
        EXPLICIT_ZERO: 'واضح صفر',
        EXPLICIT_VALUE: 'درج شدہ قدر',
        UNAVAILABLE: 'دستیاب نہیں',
        INCOMPLETE: 'نامکمل',
        UNVERIFIED: 'غیر تصدیق شدہ',
      }),
      sectionTitles: Object.freeze({
        INVENTORY_POSITION_AND_RECONCILIATION: 'انوینٹری پوزیشن اور مطابقت',
        WAREHOUSE_AND_RESERVATION_CONSISTENCY: 'گودام اور ریزرویشن کی یکسانیت',
        DISTRIBUTION_AND_CUSTODY_VISIBILITY: 'تقسیم اور تحویل کی مرئیت',
        VALUATION_COVERAGE_AND_UNVALUED_STOCK: 'مالیت کی کوریج اور غیر قیمت شدہ اسٹاک',
        INVENTORY_INTELLIGENCE_AND_INSIGHTS: 'انوینٹری انٹیلی جنس اور بصیرتیں',
        CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS: 'کراس ڈومین استثناء اور تشخیص',
        MISSING_STALE_AND_UNSUPPORTED_EVIDENCE: 'غائب، پرانے اور غیر معاونت یافتہ شواہد',
        OWNER_DECISIONS_AND_OPEN_BLOCKERS: 'مالک کے فیصلے اور کھلی رکاوٹیں',
      }),
      sectionDescriptions: Object.freeze({
        INVENTORY_POSITION_AND_RECONCILIATION:
          'تصدیق شدہ ڈومینز میں انوینٹری شواہد اور مطابقت کی صورتِ حال۔',
        WAREHOUSE_AND_RESERVATION_CONSISTENCY:
          'گودام کا دائرہ کار اور ریزرویشن یکسانیت؛ P3.5 گودام شناخت ابھی غیر معاونت یافتہ ہے۔',
        DISTRIBUTION_AND_CUSTODY_VISIBILITY:
          'ٹرانسفر، حوالگی اور ذمہ دار تحویل دار کے شواہد؛ گاڑیاں صرف مقامات ہیں۔',
        VALUATION_COVERAGE_AND_UNVALUED_STOCK:
          'مالیت کی کوریج اور واضح غیر قیمت شدہ اسٹاک؛ غائب لاگت صفر نہیں دکھائی جاتی۔',
        INVENTORY_INTELLIGENCE_AND_INSIGHTS:
          'خودکار کارروائی کے بغیر مشاورتی عملی بصیرتیں۔',
        CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS:
          'اصل معنی برقرار رکھتے ہوئے درجہ بند اور مربوط کراس ڈومین نتائج۔',
        MISSING_STALE_AND_UNSUPPORTED_EVIDENCE:
          'غائب، پرانے، نامکمل یا غیر معاونت یافتہ شواہد کی واضح فہرست۔',
        OWNER_DECISIONS_AND_OPEN_BLOCKERS:
          'حل طلب OD-01–OD-10 فیصلے، MW-GAP-10، HIGH-01 اور کھلے ہولڈز۔',
      }),
      accessibility: Object.freeze({
        liveRegionAnnouncementTemplate: '{section}: {state} ({count} آئٹمز)۔',
        restrictedSectionAnnouncement: 'اس حصے تک رسائی محدود یا غیر تصدیق شدہ ہے۔',
        explicitZeroAnnouncement: 'واضح درج شدہ صفر قدر۔',
        unavailableValueAnnouncement: 'قدر دستیاب نہیں؛ صفر کے برابر نہیں۔',
      }),
    }),
  });

// ---------------------------------------------------------------------------
// 3. UX, Responsive & Accessibility Design Specifications (No UI Code)
// ---------------------------------------------------------------------------

export interface VisibilityScreenSpec {
  readonly screenId: string;
  readonly title: LocalizedText;
  readonly includedSections: readonly VisibilitySectionId[];
  readonly targetRoles: readonly DistributorRole[];
  readonly landmarkRole: 'main' | 'region';
  readonly ariaLive: 'polite' | 'assertive' | 'off';
  readonly logicalLayoutRules: readonly string[];
  readonly keyboardBehavior: readonly string[];
  readonly responsiveLayout: {
    readonly desktop: string;
    readonly tablet: string;
    readonly mobile: string;
  };
  readonly contrastRequirement: 'WCAG_AA_4_5_1';
}

export const VISIBILITY_UX_SPECS: readonly VisibilityScreenSpec[] = Object.freeze([
  Object.freeze({
    screenId: 'owner-manager-overview',
    title: Object.freeze({ en: 'Owner / Manager Overview', ur: 'مالک / منیجر جائزہ' }),
    includedSections: Object.freeze<VisibilitySectionId[]>([
      'INVENTORY_POSITION_AND_RECONCILIATION',
      'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
      'CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS',
      'OWNER_DECISIONS_AND_OPEN_BLOCKERS',
    ]),
    targetRoles: Object.freeze<DistributorRole[]>(['owner', 'manager']),
    landmarkRole: 'main',
    ariaLive: 'polite',
    logicalLayoutRules: Object.freeze([
      'Use CSS logical properties (margin-inline-start, padding-inline-end, text-align: start).',
      'Mirror directional chevron/arrow icons only in dir="rtl".',
      'Keep numeric codes, identifiers, and timestamps isolated with dir="ltr" / bdi.',
    ]),
    keyboardBehavior: Object.freeze([
      'Tab navigates summary cards, section tabs, and exception rows in visual reading order.',
      'ArrowLeft/ArrowRight flip tab focus directionally according to dir="ltr" vs dir="rtl".',
      'Enter/Space opens read-only provenance detail panels; Escape returns focus.',
    ]),
    responsiveLayout: Object.freeze({
      desktop: '12-column grid with persistent inline-start section rail and 4 summary slots.',
      tablet: '2-column card grid with collapsible top section navigation.',
      mobile: 'Single-column stacked cards with horizontal scrollable tab bar.',
    }),
    contrastRequirement: 'WCAG_AA_4_5_1',
  }),
  Object.freeze({
    screenId: 'warehouse-inventory-health',
    title: Object.freeze({ en: 'Warehouse & Inventory Health', ur: 'گودام اور انوینٹری کی صحت' }),
    includedSections: Object.freeze<VisibilitySectionId[]>([
      'INVENTORY_POSITION_AND_RECONCILIATION',
      'WAREHOUSE_AND_RESERVATION_CONSISTENCY',
      'INVENTORY_INTELLIGENCE_AND_INSIGHTS',
    ]),
    targetRoles: Object.freeze<DistributorRole[]>(['owner', 'manager']),
    landmarkRole: 'region',
    ariaLive: 'polite',
    logicalLayoutRules: Object.freeze([
      'Always display warehouse scope provenance banner (MW-GAP-10).',
      'Render P3.5 missing warehouseId explicitly as UNSUPPORTED rather than blank or zero.',
    ]),
    keyboardBehavior: Object.freeze([
      'Data table rows expose aria-rowindex and keyboard focus on expandable provenance details.',
    ]),
    responsiveLayout: Object.freeze({
      desktop: 'Split view: filter header inline-start, comparison matrix main pane.',
      tablet: 'Stacked filter drawer above scrollable matrix.',
      mobile: 'Card-list representation preserving explicit zero vs unavailable badges.',
    }),
    contrastRequirement: 'WCAG_AA_4_5_1',
  }),
  Object.freeze({
    screenId: 'custody-distribution-status',
    title: Object.freeze({ en: 'Custody & Distribution Status', ur: 'تحویل اور تقسیم کی صورتِ حال' }),
    includedSections: Object.freeze<VisibilitySectionId[]>([
      'DISTRIBUTION_AND_CUSTODY_VISIBILITY',
      'MISSING_STALE_AND_UNSUPPORTED_EVIDENCE',
    ]),
    targetRoles: Object.freeze<DistributorRole[]>(['owner', 'manager', 'delivery_person']),
    landmarkRole: 'region',
    ariaLive: 'polite',
    logicalLayoutRules: Object.freeze([
      'Never label a vehicle as a custodian; visually distinguish physical location vs responsible custodian.',
      'Mark unverified delivery_person role permissions as UNVERIFIED/UNSUPPORTED.',
    ]),
    keyboardBehavior: Object.freeze([
      'Timeline handover entries navigable with Up/Down arrows and Enter to inspect provenance.',
    ]),
    responsiveLayout: Object.freeze({
      desktop: 'Horizontal transfer timeline flowing inline-start to inline-end.',
      tablet: 'Wrapped two-column handover cards.',
      mobile: 'Vertical chronological list with explicit status text (never color-only).',
    }),
    contrastRequirement: 'WCAG_AA_4_5_1',
  }),
  Object.freeze({
    screenId: 'cost-valuation-coverage',
    title: Object.freeze({ en: 'Cost & Valuation Coverage', ur: 'لاگت اور مالیت کی کوریج' }),
    includedSections: Object.freeze<VisibilitySectionId[]>([
      'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
      'MISSING_STALE_AND_UNSUPPORTED_EVIDENCE',
    ]),
    targetRoles: Object.freeze<DistributorRole[]>(['owner', 'manager']),
    landmarkRole: 'region',
    ariaLive: 'polite',
    logicalLayoutRules: Object.freeze([
      'Display BigInt-exact formatted strings verbatim; distinguish Explicit Zero from Unavailable/Incomplete.',
      'Never render FIFO and FEFO interchangeably.',
    ]),
    keyboardBehavior: Object.freeze([
      'Coverage breakdown bars provide keyboard-accessible tabular equivalents.',
    ]),
    responsiveLayout: Object.freeze({
      desktop: 'Summary strip above tabular valuation/coverage matrix.',
      tablet: 'Two-up coverage indicators above horizontal-scroll table.',
      mobile: 'Stacked key-value cards keeping currency codes and explicit states visible.',
    }),
    contrastRequirement: 'WCAG_AA_4_5_1',
  }),
  Object.freeze({
    screenId: 'exception-decision-queues',
    title: Object.freeze({ en: 'Exception & Decision Queues', ur: 'استثناء اور فیصلوں کی قطاریں' }),
    includedSections: Object.freeze<VisibilitySectionId[]>([
      'CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS',
      'OWNER_DECISIONS_AND_OPEN_BLOCKERS',
    ]),
    targetRoles: Object.freeze<DistributorRole[]>(['owner', 'manager']),
    landmarkRole: 'region',
    ariaLive: 'assertive',
    logicalLayoutRules: Object.freeze([
      'Keep root diagnostics visually separated from derived correlation summaries.',
      'Label every correlation group with non-causal disclaimer.',
    ]),
    keyboardBehavior: Object.freeze([
      'Severity filter chips use roving tabindex; Enter expands diagnostic provenance & missing evidence.',
    ]),
    responsiveLayout: Object.freeze({
      desktop: 'Two-pane master/detail queue with inline-end detail inspector.',
      tablet: 'Stacked queue list with expandable inline detail drawer.',
      mobile: 'Single-column accordion list with clear severity text + icon (not color-only).',
    }),
    contrastRequirement: 'WCAG_AA_4_5_1',
  }),
  Object.freeze({
    screenId: 'restricted-unsupported-role-view',
    title: Object.freeze({ en: 'Restricted / Unsupported Role View', ur: 'محدود / غیر معاونت یافتہ کردار منظر' }),
    includedSections: Object.freeze<VisibilitySectionId[]>(['OWNER_DECISIONS_AND_OPEN_BLOCKERS']),
    targetRoles: Object.freeze<DistributorRole[]>(['salesman', 'delivery_person']),
    landmarkRole: 'region',
    ariaLive: 'polite',
    logicalLayoutRules: Object.freeze([
      'Render clear reason explaining missing permission proof or unbacked role contract.',
      'Never leak cross-tenant counts, warehouse IDs, or restricted exception details.',
    ]),
    keyboardBehavior: Object.freeze([
      'Focus lands on the explanatory heading with aria-describedby pointing to missing evidence summary.',
    ]),
    responsiveLayout: Object.freeze({
      desktop: 'Centered status panel within max reading width.',
      tablet: 'Full-width panel with balanced padding.',
      mobile: 'Compact stacked message with bilingual toggle accessible at top.',
    }),
    contrastRequirement: 'WCAG_AA_4_5_1',
  }),
]);

// ---------------------------------------------------------------------------
// 4. Value, Item, Section & Role-Visibility Contracts
// ---------------------------------------------------------------------------

export type DisplayValue =
  | { readonly kind: 'EXPLICIT_ZERO'; readonly raw: string; readonly formatted: string }
  | { readonly kind: 'EXPLICIT_VALUE'; readonly raw: string; readonly formatted: string }
  | { readonly kind: 'UNAVAILABLE'; readonly reason: LocalizedText }
  | { readonly kind: 'INCOMPLETE'; readonly raw: string | null; readonly reason: LocalizedText }
  | { readonly kind: 'UNVERIFIED'; readonly raw: string | null; readonly reason: LocalizedText };

export interface RawVisibilityItemInput {
  readonly itemRefId: string;
  readonly sectionId: VisibilitySectionId | string;
  readonly sourceDomain: IntegrationSourceDomain | string;
  readonly authoritativeModule: string;
  readonly epistemicKind: EpistemicKind | string;
  readonly labelEn: string;
  readonly labelUr: string;
  readonly descriptionEn: string;
  readonly descriptionUr: string;
  readonly rawValue?: string | null;
  readonly valueStatus?: 'EXPLICIT' | 'UNAVAILABLE' | 'INCOMPLETE' | 'UNVERIFIED' | null;
  readonly severity?: DiagnosticSeverity | null;
  readonly sourceStatus?: string | null;
  readonly originalFindingRefId?: string | null;
  readonly diagnosticCategory?: ExceptionCategory | null;
  readonly freshness?: EvidenceFreshnessState | null;
  readonly completeness?: EvidenceCompletenessState | null;
  readonly tenantId?: string | null;
  readonly warehouseId?: string | null;
  readonly missingEvidence?: readonly string[] | null;
}

export interface RawVisibilityModelInput {
  readonly contractVersion: string;
  readonly viewSnapshotId: string;
  readonly requestedRole: DistributorRole | string;
  readonly locale?: VisibilityLocale;
  readonly isLoading?: boolean;
  readonly items: readonly RawVisibilityItemInput[];
}

export interface VisibilityAuthorizationOptions {
  readonly tenantContext?: TenantContext | null;
  readonly principal?: AuthPrincipal | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly sensitiveValues?: readonly string[] | null;
}

export interface NormalizedVisibilityItem {
  readonly itemId: string;
  readonly itemRefId: string;
  readonly sectionId: VisibilitySectionId;
  readonly sourceDomain: IntegrationSourceDomain | null;
  readonly authoritativeModule: string;
  readonly epistemicKind: EpistemicKind;
  readonly label: LocalizedText;
  readonly description: LocalizedText;
  readonly value: DisplayValue;
  readonly severity: DiagnosticSeverity | null;
  readonly sourceStatus: string | null;
  readonly originalFindingRefId: string | null;
  readonly diagnosticCategory: ExceptionCategory | null;
  readonly freshness: EvidenceFreshnessState;
  readonly completeness: EvidenceCompletenessState;
  readonly redactionApplied: boolean;
  readonly missingEvidence: readonly string[];
  readonly executableActionAllowed: false;
}

export interface VisibilitySectionModel {
  readonly sectionId: VisibilitySectionId;
  readonly title: LocalizedText;
  readonly description: LocalizedText;
  readonly renderState: SectionRenderState;
  readonly roleVisibility: RoleVisibilityStatus;
  readonly items: readonly NormalizedVisibilityItem[];
  readonly itemCount: number;
  readonly missingEvidence: readonly string[];
  readonly visibilityReason: string;
}

export interface RoleVisibilityAssessment {
  readonly role: DistributorRole | null;
  readonly rolePermissionMatrixVerified: false;
  readonly overallStatus: RoleVisibilityStatus;
  readonly checkedCanonicalPermissions: readonly PermissionCode[];
  readonly perSectionStatus: Readonly<Record<VisibilitySectionId, RoleVisibilityStatus>>;
  readonly missingProof: readonly string[];
  readonly explanation: string;
}

export interface UnifiedDistributorVisibilityResult {
  readonly ok: boolean;
  readonly status: 'READY' | 'PARTIAL' | 'RESTRICTED' | 'UNVERIFIED' | 'UNSUPPORTED' | 'FAIL_CLOSED';
  readonly contractVersion: typeof VISIBILITY_CONTRACT_VERSION;
  readonly viewSnapshotId: string | null;
  readonly locale: VisibilityLocale;
  readonly dir: TextDirection;
  readonly roleAssessment: RoleVisibilityAssessment;
  readonly sections: readonly VisibilitySectionModel[];
  readonly rejectedItems: readonly string[];
  readonly crossTenantItemsBlocked: number;
  readonly uxSpecs: readonly VisibilityScreenSpec[];
  readonly unsupportedLimitations: readonly string[];
  readonly observations: readonly HistoricalObservationRecord[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: VisibilityNonClaims;
}

// ---------------------------------------------------------------------------
// 5. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare, Number())
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const ZERO_VALUE_RE = /^[+-]?0+(?:\.0+)?$/;
const VALID_ROLES = new Set<string>(DISTRIBUTOR_ROLES);
const VALID_SECTIONS = new Set<string>(VISIBILITY_SECTION_ORDER);
const VALID_DOMAINS = new Set<string>(Object.values(IntegrationSourceDomain));
const VALID_EPISTEMIC = new Set<string>([
  'VERIFIED_OPERATIONAL_FACT',
  'DERIVED_SUMMARY',
  'ADVISORY_INSIGHT',
  'UNRESOLVED_OWNER_DECISION',
  'UNSUPPORTED_OR_UNVERIFIED',
]);

const SECTION_REQUIRED_PERMISSION: Readonly<Record<VisibilitySectionId, PermissionCode | null>> =
  Object.freeze({
    INVENTORY_POSITION_AND_RECONCILIATION: INVENTORY_PERMISSIONS.READ,
    WAREHOUSE_AND_RESERVATION_CONSISTENCY: WAREHOUSE_PERMISSIONS.READ,
    DISTRIBUTION_AND_CUSTODY_VISIBILITY: INVENTORY_PERMISSIONS.READ,
    VALUATION_COVERAGE_AND_UNVALUED_STOCK: INVENTORY_PERMISSIONS.READ,
    INVENTORY_INTELLIGENCE_AND_INSIGHTS: INVENTORY_PERMISSIONS.READ,
    CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS: INVENTORY_PERMISSIONS.READ,
    MISSING_STALE_AND_UNSUPPORTED_EVIDENCE: INVENTORY_PERMISSIONS.READ,
    OWNER_DECISIONS_AND_OPEN_BLOCKERS: null,
  });

const ROLE_SUPPORTED_SECTIONS: Readonly<Record<DistributorRole, readonly VisibilitySectionId[]>> =
  Object.freeze({
    owner: VISIBILITY_SECTION_ORDER,
    manager: VISIBILITY_SECTION_ORDER,
    // Salesman and delivery_person lack approved domain read-model contracts in repo
    salesman: Object.freeze<VisibilitySectionId[]>(['OWNER_DECISIONS_AND_OPEN_BLOCKERS']),
    delivery_person: Object.freeze<VisibilitySectionId[]>([
      'DISTRIBUTION_AND_CUSTODY_VISIBILITY',
      'OWNER_DECISIONS_AND_OPEN_BLOCKERS',
    ]),
  });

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

function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!SAFE_ID_RE.test(raw)) return null;
  return raw;
}

function redactText(
  raw: string,
  extraSecrets: readonly string[],
): { text: string; redacted: boolean } {
  let out = raw.slice(0, 512);
  let changed = false;
  const apply = (re: RegExp, repl: string): void => {
    const next = out.replace(re, repl);
    if (next !== out) changed = true;
    out = next;
  };
  apply(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted:jwt]');
  apply(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, 'Bearer [redacted:token]');
  apply(
    /\b(api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token)\s*[:=]\s*[^\s,;]+/gi,
    '$1=[redacted:secret]',
  );
  const sorted = [...extraSecrets]
    .filter((s) => typeof s === 'string' && s.length >= 3)
    .sort((a, b) => b.length - a.length || compareAscii(a, b));
  for (let i = 0; i < sorted.length; i += 1) {
    if (out.includes(sorted[i])) {
      changed = true;
      out = out.split(sorted[i]).join('[redacted:identifier]');
    }
  }
  return { text: out, redacted: changed };
}

function inspectSafety(root: unknown): { ok: boolean; reason: string | null } {
  let totalNodes = 0;
  const active = new WeakSet<object>();

  const walk = (val: unknown, path: string, depth: number): string | null => {
    totalNodes += 1;
    if (totalNodes > MAX_VISIBILITY_TOTAL_NODES) {
      return `Input exceeds MAX_VISIBILITY_TOTAL_NODES (${MAX_VISIBILITY_TOTAL_NODES}).`;
    }
    if (depth > MAX_VISIBILITY_NESTING_DEPTH) {
      return `Input exceeds MAX_VISIBILITY_NESTING_DEPTH (${MAX_VISIBILITY_NESTING_DEPTH}).`;
    }
    if (val === null || typeof val !== 'object') {
      if (typeof val === 'function' || typeof val === 'symbol' || typeof val === 'bigint') {
        return `Disallowed primitive (${typeof val}) at ${path}.`;
      }
      return null;
    }
    const obj = val as object;
    if (active.has(obj)) return `Circular reference at ${path}.`;
    if (Array.isArray(obj)) {
      if (obj.length > MAX_VISIBILITY_ITEMS_PER_SECTION * VISIBILITY_SECTION_ORDER.length) {
        return `Array exceeds safe bound at ${path}.`;
      }
      active.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          return `Accessor property disallowed at ${path}[${i}].`;
        }
        const err = walk(obj[i], `${path}[${i}]`, depth + 1);
        if (err) return err;
      }
      active.delete(obj);
      return null;
    }
    if (!isPlainObject(obj)) return `Non-plain object rejected at ${path}.`;
    active.add(obj);
    const keys = Object.getOwnPropertyNames(obj).sort(compareAscii);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
        return `Forbidden prototype key "${k}" rejected at ${path}.${k}.`;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        return `Accessor property disallowed at ${path}.${k}.`;
      }
      const err = walk(obj[k], `${path}.${k}`, depth + 1);
      if (err) return err;
    }
    active.delete(obj);
    return null;
  };

  const err = walk(root, '$', 0);
  return { ok: err === null, reason: err };
}

function buildDisplayValue(item: RawVisibilityItemInput): DisplayValue {
  const status = item.valueStatus ?? (item.rawValue !== undefined && item.rawValue !== null ? 'EXPLICIT' : 'UNAVAILABLE');
  if (status === 'UNAVAILABLE' || (status === 'EXPLICIT' && (item.rawValue === undefined || item.rawValue === null || item.rawValue === ''))) {
    return {
      kind: 'UNAVAILABLE',
      reason: {
        en: 'Value unavailable; never coerced to zero.',
        ur: 'قدر دستیاب نہیں؛ صفر کے برابر نہیں۔',
      },
    };
  }
  if (status === 'INCOMPLETE') {
    return {
      kind: 'INCOMPLETE',
      raw: typeof item.rawValue === 'string' ? item.rawValue : null,
      reason: {
        en: 'Incomplete evidence; value may exclude unvalued stock.',
        ur: 'نامکمل شواہد؛ غیر قیمت شدہ اسٹاک شامل نہیں ہو سکتا۔',
      },
    };
  }
  if (status === 'UNVERIFIED') {
    return {
      kind: 'UNVERIFIED',
      raw: typeof item.rawValue === 'string' ? item.rawValue : null,
      reason: {
        en: 'Evidence unverified; cannot be treated as authoritative.',
        ur: 'شواہد غیر تصدیق شدہ ہیں؛ حتمی نہیں سمجھے جا سکتے۔',
      },
    };
  }
  const rawStr = String(item.rawValue);
  if (ZERO_VALUE_RE.test(rawStr.trim())) {
    return { kind: 'EXPLICIT_ZERO', raw: rawStr.trim(), formatted: rawStr.trim() };
  }
  return { kind: 'EXPLICIT_VALUE', raw: rawStr.trim(), formatted: rawStr.trim() };
}

function defaultPerSectionStatus(s: RoleVisibilityStatus): Record<VisibilitySectionId, RoleVisibilityStatus> {
  return {
    INVENTORY_POSITION_AND_RECONCILIATION: s,
    WAREHOUSE_AND_RESERVATION_CONSISTENCY: s,
    DISTRIBUTION_AND_CUSTODY_VISIBILITY: s,
    VALUATION_COVERAGE_AND_UNVALUED_STOCK: s,
    INVENTORY_INTELLIGENCE_AND_INSIGHTS: s,
    CROSS_DOMAIN_EXCEPTIONS_AND_DIAGNOSTICS: s,
    MISSING_STALE_AND_UNSUPPORTED_EVIDENCE: s,
    OWNER_DECISIONS_AND_OPEN_BLOCKERS: s,
  };
}

function failClosed(locale: VisibilityLocale, reason: string): UnifiedDistributorVisibilityResult {
  const dir = VISIBILITY_LOCALE_DIRECTION[locale];
  return deepFreeze({
    ok: false,
    status: 'FAIL_CLOSED',
    contractVersion: VISIBILITY_CONTRACT_VERSION,
    viewSnapshotId: null,
    locale,
    dir,
    roleAssessment: {
      role: null,
      rolePermissionMatrixVerified: false,
      overallStatus: 'DENIED',
      checkedCanonicalPermissions: [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ],
      perSectionStatus: defaultPerSectionStatus('DENIED'),
      missingProof: [],
      explanation: reason,
    },
    sections: [],
    rejectedItems: [reason],
    crossTenantItemsBlocked: 0,
    uxSpecs: VISIBILITY_UX_SPECS,
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: VISIBILITY_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 6. Pure Unified Visibility Model Builder
// ---------------------------------------------------------------------------

export function buildUnifiedDistributorVisibility(
  rawInput: unknown,
  authOptions: VisibilityAuthorizationOptions = {},
): UnifiedDistributorVisibilityResult {
  const localeHint: VisibilityLocale =
    isPlainObject(rawInput) && rawInput.locale === 'ur' ? 'ur' : 'en';

  if (!isPlainObject(rawInput)) {
    return failClosed(localeHint, 'Visibility input must be a plain object.');
  }

  const safety = inspectSafety(rawInput);
  if (!safety.ok) {
    return failClosed(localeHint, safety.reason ?? 'Unsafe input structure rejected.');
  }

  if (rawInput.contractVersion !== VISIBILITY_CONTRACT_VERSION) {
    return failClosed(
      localeHint,
      `Unsupported contractVersion; expected "${VISIBILITY_CONTRACT_VERSION}".`,
    );
  }

  const viewSnapshotId = validateSafeId(rawInput.viewSnapshotId);
  if (!viewSnapshotId) {
    return failClosed(localeHint, 'Invalid or missing viewSnapshotId.');
  }

  if (!Array.isArray(rawInput.items)) {
    return failClosed(localeHint, 'items must be an array.');
  }

  const locale: VisibilityLocale = rawInput.locale === 'ur' ? 'ur' : 'en';
  const dir = VISIBILITY_LOCALE_DIRECTION[locale];
  const i18n = VISIBILITY_I18N[locale];
  const isLoading = rawInput.isLoading === true;

  // Evaluate role visibility strictly from verified auth evidence (NEVER role names)
  const rawRole = rawInput.requestedRole;
  const role: DistributorRole | null =
    typeof rawRole === 'string' && VALID_ROLES.has(rawRole)
      ? (rawRole as DistributorRole)
      : null;

  const tc = authOptions.tenantContext ?? null;
  const principal = authOptions.principal ?? null;
  const grant = authOptions.warehouseAccessGrant ?? null;

  const perSectionStatus = defaultPerSectionStatus('UNVERIFIED');
  const missingProof: string[] = [];
  let overallRoleStatus: RoleVisibilityStatus = 'UNVERIFIED';
  let trustedTenantId: string | null = null;
  let roleExplanation = '';

  if (role === null) {
    overallRoleStatus = 'UNSUPPORTED';
    for (const s of VISIBILITY_SECTION_ORDER) perSectionStatus[s] = 'UNSUPPORTED';
    roleExplanation = 'Requested role is unsupported; visibility is never inferred.';
  } else if (!tc) {
    overallRoleStatus = 'UNVERIFIED';
    missingProof.push('authOptions.tenantContext');
    roleExplanation = 'Missing TenantContext; visibility cannot be verified.';
  } else if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    overallRoleStatus = 'DENIED';
    for (const s of VISIBILITY_SECTION_ORDER) perSectionStatus[s] = 'DENIED';
    roleExplanation = 'TenantContext is untrusted; only server-verified auth_token is accepted.';
  } else {
    trustedTenantId = validateSafeId(tc.tenantId);
    if (!principal) {
      overallRoleStatus = 'UNVERIFIED';
      missingProof.push('authOptions.principal');
      roleExplanation = 'Missing AuthPrincipal; canonical permissions cannot be verified.';
    } else if (principal.tenantId !== trustedTenantId) {
      overallRoleStatus = 'DENIED';
      for (const s of VISIBILITY_SECTION_ORDER) perSectionStatus[s] = 'DENIED';
      roleExplanation = 'Principal tenant conflicts with verified TenantContext.';
    } else if (principal.actorKind === ActorKind.AiAgent) {
      overallRoleStatus = 'DENIED';
      for (const s of VISIBILITY_SECTION_ORDER) perSectionStatus[s] = 'DENIED';
      roleExplanation = 'AI actors cannot hold authoritative distributor visibility scope.';
    } else if (!grant || grant.status !== 'explicit_allowlist' || grant.tenantId !== trustedTenantId) {
      overallRoleStatus = grant && grant.tenantId !== trustedTenantId ? 'DENIED' : 'UNVERIFIED';
      if (overallRoleStatus === 'DENIED') {
        for (const s of VISIBILITY_SECTION_ORDER) perSectionStatus[s] = 'DENIED';
        roleExplanation = 'WarehouseAccessGrant tenant conflicts with verified TenantContext.';
      } else {
        missingProof.push('authOptions.warehouseAccessGrant.explicit_allowlist');
        roleExplanation = 'MW-GAP-10: WarehouseAccessGrant missing or unavailable; warehouse-scoped visibility unverified.';
      }
    } else {
      const supported = ROLE_SUPPORTED_SECTIONS[role];
      let hasAuthorizedSection = false;
      let hasUnsupportedSection = false;
      let hasDeniedSection = false;

      for (const s of VISIBILITY_SECTION_ORDER) {
        if (!supported.includes(s)) {
          perSectionStatus[s] = 'UNSUPPORTED';
          hasUnsupportedSection = true;
          continue;
        }
        const reqPerm = SECTION_REQUIRED_PERMISSION[s];
        if (reqPerm === null || principal.permissions.includes(reqPerm)) {
          perSectionStatus[s] = 'VISIBLE_AUTHORIZED';
          hasAuthorizedSection = true;
        } else {
          perSectionStatus[s] = 'RESTRICTED';
          hasDeniedSection = true;
        }
      }

      if (role === 'salesman' || role === 'delivery_person') {
        overallRoleStatus = hasAuthorizedSection ? 'UNSUPPORTED' : 'RESTRICTED';
        roleExplanation =
          'Distributor role-to-permission matrix is not yet verified in repository; role-specific operational views remain UNSUPPORTED.';
      } else if (hasDeniedSection && !hasAuthorizedSection) {
        overallRoleStatus = 'DENIED';
        roleExplanation = 'Principal lacks required canonical read permissions.';
      } else if (hasUnsupportedSection || hasDeniedSection) {
        overallRoleStatus = 'RESTRICTED';
        roleExplanation = 'Visibility partially restricted by verified canonical permissions.';
      } else {
        overallRoleStatus = 'VISIBLE_AUTHORIZED';
        roleExplanation =
          'Snapshot authorized via verified auth_token TenantContext, canonical permissions, and explicit WarehouseAccessGrant (role matrix itself remains unverified).';
      }
    }
  }

  // Keep owner decisions/open blockers visible only when not DENIED for security violations
  if (
    overallRoleStatus === 'UNVERIFIED' ||
    overallRoleStatus === 'UNSUPPORTED'
  ) {
    perSectionStatus.OWNER_DECISIONS_AND_OPEN_BLOCKERS = 'UNVERIFIED';
  }

  const extraSecrets: string[] = [];
  if (Array.isArray(authOptions.sensitiveValues)) {
    for (let i = 0; i < authOptions.sensitiveValues.length; i += 1) {
      if (typeof authOptions.sensitiveValues[i] === 'string') {
        extraSecrets.push(authOptions.sensitiveValues[i]);
      }
    }
  }

  const sectionBuckets = new Map<VisibilitySectionId, NormalizedVisibilityItem[]>();
  for (const s of VISIBILITY_SECTION_ORDER) sectionBuckets.set(s, []);

  const rejectedItems: string[] = [];
  let crossTenantItemsBlocked = 0;

  for (let i = 0; i < rawInput.items.length; i += 1) {
    const raw = rawInput.items[i];
    if (!isPlainObject(raw)) {
      rejectedItems.push(`items[${i}]: must be a plain object.`);
      continue;
    }
    const refId = validateSafeId(raw.itemRefId);
    const sectionId =
      typeof raw.sectionId === 'string' && VALID_SECTIONS.has(raw.sectionId)
        ? (raw.sectionId as VisibilitySectionId)
        : null;
    const authMod = validateSafeId(raw.authoritativeModule);
    const epistemic =
      typeof raw.epistemicKind === 'string' && VALID_EPISTEMIC.has(raw.epistemicKind)
        ? (raw.epistemicKind as EpistemicKind)
        : null;

    if (
      !refId ||
      !sectionId ||
      !authMod ||
      !epistemic ||
      typeof raw.labelEn !== 'string' ||
      typeof raw.labelUr !== 'string' ||
      typeof raw.descriptionEn !== 'string' ||
      typeof raw.descriptionUr !== 'string'
    ) {
      rejectedItems.push(`items[${i}]: missing or invalid required visibility item fields.`);
      continue;
    }

    // Tenant isolation gate: drop cross-tenant items (never leak across tenants)
    const itemTenant = typeof raw.tenantId === 'string' ? raw.tenantId.trim() : null;
    if (trustedTenantId && itemTenant && itemTenant !== trustedTenantId) {
      crossTenantItemsBlocked += 1;
      rejectedItems.push(`items[${i}]: blocked cross-tenant visibility item.`);
      continue;
    }

    // Warehouse allowlist gate when explicit allowlist exists
    if (
      grant &&
      grant.status === 'explicit_allowlist' &&
      typeof raw.warehouseId === 'string' &&
      raw.warehouseId.trim().length > 0 &&
      !(grant.allowedWarehouseIds as readonly string[]).includes(raw.warehouseId.trim())
    ) {
      rejectedItems.push(`items[${i}]: blocked out-of-scope warehouse item.`);
      continue;
    }

    const secretsForItem = itemTenant ? [...extraSecrets, itemTenant] : extraSecrets;
    const labelEnRed = redactText(raw.labelEn, secretsForItem);
    const labelUrRed = redactText(raw.labelUr, secretsForItem);
    const descEnRed = redactText(raw.descriptionEn, secretsForItem);
    const descUrRed = redactText(raw.descriptionUr, secretsForItem);

    const domain: IntegrationSourceDomain | null =
      typeof raw.sourceDomain === 'string' && VALID_DOMAINS.has(raw.sourceDomain)
        ? (raw.sourceDomain as IntegrationSourceDomain)
        : null;

    const value = buildDisplayValue(raw as unknown as RawVisibilityItemInput);
    const missingEv = Array.isArray(raw.missingEvidence)
      ? [...new Set(raw.missingEvidence.filter((m): m is string => typeof m === 'string' && m.trim().length > 0))]
          .sort(compareAscii)
      : [];

    const itemId = `vis-item-${fnv1a64Hex(`${sectionId}|${refId}|${domain ?? ''}|${authMod}`)}`;
    const normalized: NormalizedVisibilityItem = {
      itemId,
      itemRefId: refId,
      sectionId,
      sourceDomain: domain,
      authoritativeModule: authMod,
      epistemicKind: epistemic,
      label: { en: labelEnRed.text, ur: labelUrRed.text },
      description: { en: descEnRed.text, ur: descUrRed.text },
      value,
      severity: typeof raw.severity === 'string' ? (raw.severity as DiagnosticSeverity) : null,
      sourceStatus: typeof raw.sourceStatus === 'string' ? raw.sourceStatus : null,
      originalFindingRefId: validateSafeId(raw.originalFindingRefId),
      diagnosticCategory:
        typeof raw.diagnosticCategory === 'string'
          ? (raw.diagnosticCategory as ExceptionCategory)
          : null,
      freshness: (raw.freshness as EvidenceFreshnessState) ?? 'UNKNOWN',
      completeness: (raw.completeness as EvidenceCompletenessState) ?? 'MISSING',
      redactionApplied:
        labelEnRed.redacted || labelUrRed.redacted || descEnRed.redacted || descUrRed.redacted,
      missingEvidence: missingEv,
      executableActionAllowed: false,
    };

    const bucket = sectionBuckets.get(sectionId);
    if (bucket && bucket.length < MAX_VISIBILITY_ITEMS_PER_SECTION) {
      bucket.push(normalized);
    }
  }

  const sections: VisibilitySectionModel[] = VISIBILITY_SECTION_ORDER.map((sectionId) => {
    const roleVis = perSectionStatus[sectionId];
    const allowItems = roleVis === 'VISIBLE_AUTHORIZED';
    const items = allowItems
      ? [...(sectionBuckets.get(sectionId) ?? [])].sort((a, b) =>
          compareAscii(a.itemId, b.itemId),
        )
      : [];

    let renderState: SectionRenderState;
    if (isLoading) {
      renderState = 'LOADING';
    } else if (roleVis === 'UNSUPPORTED') {
      renderState = 'UNSUPPORTED';
    } else if (roleVis === 'DENIED' || roleVis === 'RESTRICTED' || roleVis === 'UNVERIFIED') {
      renderState = 'INCOMPLETE';
    } else if (items.length === 0) {
      renderState = 'EMPTY';
    } else if (
      items.some(
        (it) =>
          it.completeness !== 'COMPLETE' ||
          it.value.kind === 'INCOMPLETE' ||
          it.value.kind === 'UNVERIFIED' ||
          it.value.kind === 'UNAVAILABLE',
      )
    ) {
      renderState = 'INCOMPLETE';
    } else {
      renderState = 'READY';
    }

    const sectionMissing = [...new Set(items.flatMap((it) => it.missingEvidence))].sort(compareAscii);
    return {
      sectionId,
      title: { en: VISIBILITY_I18N.en.sectionTitles[sectionId], ur: VISIBILITY_I18N.ur.sectionTitles[sectionId] },
      description: {
        en: VISIBILITY_I18N.en.sectionDescriptions[sectionId],
        ur: VISIBILITY_I18N.ur.sectionDescriptions[sectionId],
      },
      renderState,
      roleVisibility: roleVis,
      items,
      itemCount: items.length,
      missingEvidence: sectionMissing,
      visibilityReason:
        roleVis === 'VISIBLE_AUTHORIZED'
          ? i18n.roleVisibilityLabels.VISIBLE_AUTHORIZED
          : roleVis === 'UNSUPPORTED'
            ? i18n.roleVisibilityLabels.UNSUPPORTED
            : roleVis === 'DENIED'
              ? i18n.roleVisibilityLabels.DENIED
              : roleVis === 'RESTRICTED'
                ? i18n.roleVisibilityLabels.RESTRICTED
                : i18n.roleVisibilityLabels.UNVERIFIED,
    };
  });

  let status: UnifiedDistributorVisibilityResult['status'];
  if (overallRoleStatus === 'DENIED') status = 'RESTRICTED';
  else if (overallRoleStatus === 'UNSUPPORTED') status = 'UNSUPPORTED';
  else if (overallRoleStatus === 'UNVERIFIED') status = 'UNVERIFIED';
  else if (overallRoleStatus === 'RESTRICTED' || rejectedItems.length > 0) status = 'PARTIAL';
  else status = 'READY';

  return deepFreeze({
    ok: status === 'READY',
    status,
    contractVersion: VISIBILITY_CONTRACT_VERSION,
    viewSnapshotId,
    locale,
    dir,
    roleAssessment: {
      role,
      rolePermissionMatrixVerified: false,
      overallStatus: overallRoleStatus,
      checkedCanonicalPermissions: [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ],
      perSectionStatus,
      missingProof: missingProof.sort(compareAscii),
      explanation: roleExplanation,
    },
    sections,
    rejectedItems,
    crossTenantItemsBlocked,
    uxSpecs: VISIBILITY_UX_SPECS,
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: VISIBILITY_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 7. Deterministic JSON Serialization Helper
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

export function serializeVisibilityDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}
