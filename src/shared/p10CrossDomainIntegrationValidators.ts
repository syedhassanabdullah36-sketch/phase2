/**
 * P10.18 — Pure, Deterministic Cross-Domain Integration Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators enforcing domain ownership,
 * tenant isolation, version compatibility, event provenance, idempotency, and
 * duplicate external-fact rejection between P10 and P5/P6/P8/P9/P11.
 *
 * Zero wall-clock access, random values, float string parsing, storage I/O,
 * event transport, adapters, background jobs, transaction posting, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import {
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import {
  P10_CROSS_DOMAIN_CONTRACT_VERSION,
  P10_CROSS_DOMAIN_MAX_TEXT_LENGTH,
  P10_DOMAIN_OWNERSHIP_MATRIX,
  P10_INTEGRATION_DOMAINS,
  P10_INTEGRATION_EVENT_ID_PREFIX,
  P10_INTEGRATION_LINK_ID_PREFIX,
  P10_INTEGRATION_PAYLOAD_FP_PREFIX,
  P10_SALES_ATTRIBUTION_REF_ID_PREFIX,
  P10CrossDomainErrorCode,
  asP10IntegrationPayloadFingerprint,
  type P10CrossDomainError,
  type P10CrossDomainResult,
  type P10IntegrationDomainId,
  type P10IntegrationEventEnvelope,
  type P10IntegrationIdempotencyResult,
  type P10IntegrationPayloadFingerprint,
  type P10P11WorkforceIntegrationRef,
  type P10P5CustomerIntegrationRef,
  type P10P6SalesAttributionRef,
  type P10P8DeliveryIntegrationRef,
  type P10P9VanSalesIntegrationRef,
} from './p10CrossDomainIntegrationContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import { ActorKind } from './security.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const FP_REGEX = /^ifp_[a-f0-9]{16}$/;

const VALID_DOMAINS: ReadonlySet<string> = new Set(P10_INTEGRATION_DOMAINS);
const VALID_DIRECTIONS: ReadonlySet<string> = new Set(['INBOUND_TO_P10', 'OUTBOUND_FROM_P10']);
const VALID_PROCESSING_STATUSES: ReadonlySet<string> = new Set([
  'OCCURRED_UNPROCESSED',
  'PROCESSED',
  'RETRYABLE_FAILURE',
  'TERMINAL_FAILURE',
  'RECONCILIATION_REQUIRED',
]);
const FAILURE_STATUS_TO_KIND: Readonly<Record<string, string>> = Object.freeze({
  RETRYABLE_FAILURE: 'RETRYABLE',
  TERMINAL_FAILURE: 'TERMINAL',
  RECONCILIATION_REQUIRED: 'RECONCILIATION_REQUIRED',
});

function pushError(
  errors: P10CrossDomainError[],
  code: P10CrossDomainErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10CrossDomainError[]): P10CrossDomainResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false as const, errors: Object.freeze([...errors]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, errors: empty });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrefixedId(value: unknown, prefix: string): boolean {
  if (typeof value !== 'string' || CONTROL_CHAR_REGEX.test(value) || value.trim() !== value) {
    return false;
  }
  if (!value.startsWith(prefix)) return false;
  return SAFE_ID_BODY_REGEX.test(value.slice(prefix.length));
}

function isSafeText(value: unknown, minLen: number, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= minLen &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P10CrossDomainError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10CrossDomainErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10CrossDomainErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(
        errors,
        P10CrossDomainErrorCode.HostileInput,
        path,
        'Circular reference detected.',
      );
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10CrossDomainErrorCode.HostileInput,
        path,
        'Max scan node count exceeded.',
      );
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10CrossDomainErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10CrossDomainErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        pushError(
          errors,
          P10CrossDomainErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden.`,
        );
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

/** Pure isomorphic dual-lane 32-bit FNV-1a hex digest (no Node runtime APIs). */
function fnv1aHex64(canonical: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function computeIntegrationEventFingerprint(
  event: Pick<
    P10IntegrationEventEnvelope,
    | 'tenantId'
    | 'direction'
    | 'sourceDomain'
    | 'targetDomain'
    | 'sourceContractVersion'
    | 'eventType'
    | 'occurredAtUtc'
    | 'payloadSummary'
    | 'provenanceSourceRef'
    | 'actorId'
  >,
): P10IntegrationPayloadFingerprint {
  const canonical = [
    P10_CROSS_DOMAIN_CONTRACT_VERSION,
    event.tenantId,
    event.direction,
    event.sourceDomain,
    event.targetDomain,
    event.sourceContractVersion ?? 'null',
    event.eventType,
    event.occurredAtUtc,
    event.payloadSummary,
    event.provenanceSourceRef,
    event.actorId,
  ].join('||');
  return asP10IntegrationPayloadFingerprint(
    `${P10_INTEGRATION_PAYLOAD_FP_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

// ---------------------------------------------------------------------------
// 1. Domain Ownership Matrix Enforcement
// ---------------------------------------------------------------------------

export function assertDomainOwnership(
  domain: P10IntegrationDomainId,
  entityType: string,
  requestedMutationByP10: boolean,
): P10CrossDomainResult<true> {
  const errors: P10CrossDomainError[] = [];
  if (!VALID_DOMAINS.has(domain)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.WrongSourceDomain,
      'domain',
      `Unknown domain '${String(domain)}'.`,
    );
    return finalize(true, errors);
  }
  const entry = P10_DOMAIN_OWNERSHIP_MATRIX[domain];
  if (!entry.authoritativeEntities.includes(entityType)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.OwnershipViolation,
      'entityType',
      `Entity '${entityType}' is not authoritatively owned by domain '${domain}'.`,
    );
  }
  if (requestedMutationByP10 && !entry.p10MayMutate) {
    pushError(
      errors,
      P10CrossDomainErrorCode.OwnershipViolation,
      'requestedMutationByP10',
      `P10 is forbidden from mutating '${entityType}' owned authoritatively by '${domain}'.`,
    );
  }
  return finalize(true, errors);
}

// ---------------------------------------------------------------------------
// 2. P5 / P6 / P8 / P9 / P11 Integration Reference Validators
// ---------------------------------------------------------------------------

export function validateP5CustomerIntegrationRef(
  ref: unknown,
  expectedTenantId: string,
): P10CrossDomainResult<P10P5CustomerIntegrationRef> {
  const errors: P10CrossDomainError[] = [];
  if (!scanHostileInput(ref, 'p5Ref', errors)) {
    return finalize(null as unknown as P10P5CustomerIntegrationRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'p5Ref', 'Object required.');
    return finalize(null as unknown as P10P5CustomerIntegrationRef, errors);
  }
  if (!isPrefixedId(ref.linkId, P10_INTEGRATION_LINK_ID_PREFIX)) {
    pushError(errors, P10CrossDomainErrorCode.InvalidIdentifier, 'p5Ref.linkId', 'Invalid linkId.');
  }
  if (
    ref.tenantId !== expectedTenantId ||
    (isRecord(ref.customerRef) && ref.customerRef.tenantId !== expectedTenantId)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.CrossTenantReference,
      'p5Ref.tenantId',
      'Cross-tenant P5 customer integration reference rejected.',
    );
  }
  if (ref.p5PartyContractVersion !== PARTY_IDENTITY_CONTRACT_VERSION) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedContractVersion,
      'p5Ref.p5PartyContractVersion',
      `Expected P5 party version '${PARTY_IDENTITY_CONTRACT_VERSION}'.`,
    );
  }
  if (
    ref.p5OutletContractVersion !== null &&
    ref.p5OutletContractVersion !== OUTLET_IDENTITY_CONTRACT_VERSION
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedContractVersion,
      'p5Ref.p5OutletContractVersion',
      `Expected null or P5 outlet version '${OUTLET_IDENTITY_CONTRACT_VERSION}'.`,
    );
  }
  if (
    ref.p5IsSoleCustomerAuthority !== true ||
    ref.p10CreatesOrModifiesCustomer !== false
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.OwnershipViolation,
      'p5Ref',
      'P5 must remain the sole authority for customer identity.',
    );
  }
  if (
    ref.referenceState === 'STALE' ||
    ref.referenceState === 'RETIRED' ||
    ref.referenceState === 'MISSING' ||
    ref.referenceState === 'UNSUPPORTED'
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.StaleOrRetiredReference,
      'p5Ref.referenceState',
      `P5 customer reference state '${ref.referenceState}' cannot be treated as active.`,
    );
  }
  return finalize(ref as unknown as P10P5CustomerIntegrationRef, errors);
}

export function validateP6SalesAttributionRef(
  ref: unknown,
  expectedTenantId: string,
): P10CrossDomainResult<P10P6SalesAttributionRef> {
  const errors: P10CrossDomainError[] = [];
  if (!scanHostileInput(ref, 'p6Ref', errors)) {
    return finalize(null as unknown as P10P6SalesAttributionRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'p6Ref', 'Object required.');
    return finalize(null as unknown as P10P6SalesAttributionRef, errors);
  }
  if (!isPrefixedId(ref.attributionRefId, P10_SALES_ATTRIBUTION_REF_ID_PREFIX)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.InvalidIdentifier,
      'p6Ref.attributionRefId',
      'Invalid attributionRefId.',
    );
  }
  if (
    ref.tenantId !== expectedTenantId ||
    (isRecord(ref.customerRef) && ref.customerRef.tenantId !== expectedTenantId)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.CrossTenantReference,
      'p6Ref.tenantId',
      'Cross-tenant P6 sales attribution rejected.',
    );
  }
  if (ref.p6ContractVersion !== SALES_ORDER_CONTRACT_VERSION) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedContractVersion,
      'p6Ref.p6ContractVersion',
      `Expected P6 contract version '${SALES_ORDER_CONTRACT_VERSION}'.`,
    );
  }
  if (
    ref.p6Authoritative !== true ||
    ref.p10CreatesOrPostsP6Transaction !== false ||
    ref.visitImpliesOrderOrSale !== false
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.OwnershipViolation,
      'p6Ref',
      'P6 must remain authoritative for sales and order records.',
    );
  }
  if (
    ref.fieldActivityKind === 'PLANNED_VISIT' &&
    ref.commercialOutcomeKind !== 'NONE'
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.FalseSalesAttribution,
      'p6Ref.commercialOutcomeKind',
      'A PLANNED_VISIT cannot be attributed as an ORDER, SALE, INVOICE, or RETURN.',
    );
  }
  if (
    (ref.commercialOutcomeKind === 'ORDER' && !ref.salesOrderId) ||
    (ref.commercialOutcomeKind === 'SALE' && !ref.saleId) ||
    (ref.commercialOutcomeKind === 'INVOICE' && !ref.invoiceId) ||
    (ref.commercialOutcomeKind === 'RETURN' && !ref.salesReturnId)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.FalseSalesAttribution,
      'p6Ref',
      `commercialOutcomeKind '${String(ref.commercialOutcomeKind)}' requires matching P6 transaction identifier.`,
    );
  }
  return finalize(ref as unknown as P10P6SalesAttributionRef, errors);
}

export function validateP8DeliveryIntegrationRef(
  ref: unknown,
  expectedTenantId: string,
): P10CrossDomainResult<P10P8DeliveryIntegrationRef> {
  const errors: P10CrossDomainError[] = [];
  if (!scanHostileInput(ref, 'p8Ref', errors)) {
    return finalize(null as unknown as P10P8DeliveryIntegrationRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'p8Ref', 'Object required.');
    return finalize(null as unknown as P10P8DeliveryIntegrationRef, errors);
  }
  if (!isPrefixedId(ref.linkId, P10_INTEGRATION_LINK_ID_PREFIX)) {
    pushError(errors, P10CrossDomainErrorCode.InvalidIdentifier, 'p8Ref.linkId', 'Invalid linkId.');
  }
  if (
    ref.tenantId !== expectedTenantId ||
    (isRecord(ref.customerRef) && ref.customerRef.tenantId !== expectedTenantId)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.CrossTenantReference,
      'p8Ref.tenantId',
      'Cross-tenant P8 delivery reference rejected.',
    );
  }
  if (
    ref.p8ContractVersion !== DELIVERY_CONTRACT_VERSION ||
    ref.preservedLockSubTier !== DELIVERY_LOCK_SUB_TIER
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedContractVersion,
      'p8Ref.p8ContractVersion',
      `Expected P8 version '${DELIVERY_CONTRACT_VERSION}' and lock sub-tier '${DELIVERY_LOCK_SUB_TIER}'.`,
    );
  }
  if (
    ref.p8Authoritative !== true ||
    ref.p10CreatesOrModifiesDeliveryOrReturn !== false ||
    ref.fieldVisitEqualsDeliveryProof !== false
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.DeliveryVisitConfusion,
      'p8Ref',
      'Field visit evidence must remain distinct from P8 delivery proof.',
    );
  }
  if (ref.evidenceDistinction === 'DELIVERY_PROOF' && !ref.deliveryOutcomeRef) {
    pushError(
      errors,
      P10CrossDomainErrorCode.DeliveryVisitConfusion,
      'p8Ref.deliveryOutcomeRef',
      'DELIVERY_PROOF requires an explicit P8 deliveryOutcomeRef.',
    );
  }
  return finalize(ref as unknown as P10P8DeliveryIntegrationRef, errors);
}

export function validateP9VanSalesIntegrationRef(
  ref: unknown,
  expectedTenantId: string,
): P10CrossDomainResult<P10P9VanSalesIntegrationRef> {
  const errors: P10CrossDomainError[] = [];
  if (!scanHostileInput(ref, 'p9Ref', errors)) {
    return finalize(null as unknown as P10P9VanSalesIntegrationRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'p9Ref', 'Object required.');
    return finalize(null as unknown as P10P9VanSalesIntegrationRef, errors);
  }
  if (!isPrefixedId(ref.linkId, P10_INTEGRATION_LINK_ID_PREFIX)) {
    pushError(errors, P10CrossDomainErrorCode.InvalidIdentifier, 'p9Ref.linkId', 'Invalid linkId.');
  }
  if (
    ref.tenantId !== expectedTenantId ||
    (isRecord(ref.customerRef) && ref.customerRef.tenantId !== expectedTenantId)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.CrossTenantReference,
      'p9Ref.tenantId',
      'Cross-tenant P9 van-sales reference rejected.',
    );
  }
  if (ref.p9ContractVersion !== VAN_SALES_CONTRACT_VERSION) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedContractVersion,
      'p9Ref.p9ContractVersion',
      `Expected P9 contract version '${VAN_SALES_CONTRACT_VERSION}'.`,
    );
  }
  if (
    ref.p9Authoritative !== true ||
    ref.p10CreatesVanTransactionOrInventoryFact !== false ||
    ref.membershipImpliesVanService !== false
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.OwnershipViolation,
      'p9Ref',
      'P9 must remain authoritative for van-sales transactions and inventory facts.',
    );
  }
  if (
    ref.distinction === 'SERVICING_MEMBERSHIP_ONLY' &&
    (ref.vanSaleRequestId !== null || ref.vanReturnRequestId !== null)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.VanMembershipConfusion,
      'p9Ref.distinction',
      'SERVICING_MEMBERSHIP_ONLY cannot carry van sale or return transaction references.',
    );
  }
  return finalize(ref as unknown as P10P9VanSalesIntegrationRef, errors);
}

export function validateP11WorkforceIntegrationRef(
  ref: unknown,
  expectedTenantId: string,
): P10CrossDomainResult<P10P11WorkforceIntegrationRef> {
  const errors: P10CrossDomainError[] = [];
  if (!scanHostileInput(ref, 'p11Ref', errors)) {
    return finalize(null as unknown as P10P11WorkforceIntegrationRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'p11Ref', 'Object required.');
    return finalize(null as unknown as P10P11WorkforceIntegrationRef, errors);
  }
  if (!isPrefixedId(ref.linkId, P10_INTEGRATION_LINK_ID_PREFIX)) {
    pushError(errors, P10CrossDomainErrorCode.InvalidIdentifier, 'p11Ref.linkId', 'Invalid linkId.');
  }
  if (
    ref.tenantId !== expectedTenantId ||
    (isRecord(ref.employeeRef) && ref.employeeRef.tenantId !== expectedTenantId)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.CrossTenantReference,
      'p11Ref.tenantId',
      'Cross-tenant P11 workforce reference rejected.',
    );
  }
  if (
    ref.p11Authoritative !== true ||
    ref.hasCanonicalP11ContractInRepo !== false ||
    ref.hasCanonicalP5EmployeeId !== false ||
    ref.p10InventsEmployeeAttributes !== false
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedP11Contract,
      'p11Ref',
      'No canonical P11 contract or P5 EmployeeId exists in this repo; P10 cannot claim or invent them.',
    );
  }
  if (
    ref.referenceState === 'STALE' ||
    ref.referenceState === 'RETIRED' ||
    ref.referenceState === 'MISSING'
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.StaleOrRetiredReference,
      'p11Ref.referenceState',
      `P11 workforce reference state '${ref.referenceState}' requires reconciliation.`,
    );
  }
  return finalize(ref as unknown as P10P11WorkforceIntegrationRef, errors);
}

// ---------------------------------------------------------------------------
// 3. Versioned Integration Event Envelope & Idempotency
// ---------------------------------------------------------------------------

export function validateIntegrationEventEnvelope(
  event: unknown,
  expectedTenantId: string,
): P10CrossDomainResult<P10IntegrationEventEnvelope> {
  const errors: P10CrossDomainError[] = [];
  if (!scanHostileInput(event, 'event', errors)) {
    return finalize(null as unknown as P10IntegrationEventEnvelope, errors);
  }
  if (!isRecord(event)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'event', 'Object required.');
    return finalize(null as unknown as P10IntegrationEventEnvelope, errors);
  }
  if (
    event.contractVersion !== P10_CROSS_DOMAIN_CONTRACT_VERSION ||
    event.schemaVersion !== P10_CROSS_DOMAIN_CONTRACT_VERSION
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.UnsupportedContractVersion,
      'event.contractVersion',
      `contractVersion/schemaVersion must equal '${P10_CROSS_DOMAIN_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(event.eventId, P10_INTEGRATION_EVENT_ID_PREFIX)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.InvalidIdentifier,
      'event.eventId',
      `eventId must start with '${P10_INTEGRATION_EVENT_ID_PREFIX}'.`,
    );
  }
  if (event.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10CrossDomainErrorCode.CrossTenantReference,
      'event.tenantId',
      'Cross-tenant integration event rejected.',
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: event.tenantId,
    isolationMode: 'strict_row_scoped',
    source: event.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10CrossDomainErrorCode.FoundationValidationFailed,
      'event.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (typeof event.direction !== 'string' || !VALID_DIRECTIONS.has(event.direction)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.InvalidDirection,
      'event.direction',
      `Invalid direction '${String(event.direction)}'.`,
    );
  }
  if (typeof event.sourceDomain !== 'string' || !VALID_DOMAINS.has(event.sourceDomain)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.WrongSourceDomain,
      'event.sourceDomain',
      `Invalid sourceDomain '${String(event.sourceDomain)}'.`,
    );
  }
  if (typeof event.targetDomain !== 'string' || !VALID_DOMAINS.has(event.targetDomain)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.WrongSourceDomain,
      'event.targetDomain',
      `Invalid targetDomain '${String(event.targetDomain)}'.`,
    );
  }
  if (event.sourceDomain === event.targetDomain) {
    pushError(
      errors,
      P10CrossDomainErrorCode.InvalidDirection,
      'event.targetDomain',
      'Integration event sourceDomain and targetDomain cannot be identical.',
    );
  } else if (event.direction === 'INBOUND_TO_P10' && event.targetDomain !== 'P10') {
    pushError(
      errors,
      P10CrossDomainErrorCode.InvalidDirection,
      'event.targetDomain',
      'INBOUND_TO_P10 event must target domain P10.',
    );
  } else if (event.direction === 'OUTBOUND_FROM_P10' && event.sourceDomain !== 'P10') {
    pushError(
      errors,
      P10CrossDomainErrorCode.WrongSourceDomain,
      'event.sourceDomain',
      'OUTBOUND_FROM_P10 event must originate from domain P10.',
    );
  }

  // Source contract version compatibility
  if (typeof event.sourceDomain === 'string' && VALID_DOMAINS.has(event.sourceDomain)) {
    const entry = P10_DOMAIN_OWNERSHIP_MATRIX[event.sourceDomain as P10IntegrationDomainId];
    if (event.sourceDomain === 'P11') {
      if (event.sourceContractVersion !== null) {
        pushError(
          errors,
          P10CrossDomainErrorCode.UnsupportedP11Contract,
          'event.sourceContractVersion',
          'P11 has no canonical contract version in this repo; sourceContractVersion must be null.',
        );
      }
    } else if (
      typeof event.sourceContractVersion !== 'string' ||
      !entry.supportedContractVersions.includes(event.sourceContractVersion)
    ) {
      pushError(
        errors,
        P10CrossDomainErrorCode.UnsupportedContractVersion,
        'event.sourceContractVersion',
        `Unsupported sourceContractVersion '${String(event.sourceContractVersion)}' for domain '${event.sourceDomain}'.`,
      );
    }
  }

  if (!isSafeText(event.eventType, 3, 120)) {
    pushError(errors, P10CrossDomainErrorCode.MalformedInput, 'event.eventType', 'Invalid eventType.');
  }
  if (!isSafeText(event.payloadSummary, 2, P10_CROSS_DOMAIN_MAX_TEXT_LENGTH)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.MalformedInput,
      'event.payloadSummary',
      'Invalid payloadSummary.',
    );
  }
  if (!isSafeText(event.provenanceSourceRef, 2, 160)) {
    pushError(
      errors,
      P10CrossDomainErrorCode.MissingProvenance,
      'event.provenanceSourceRef',
      'Valid provenanceSourceRef required.',
    );
  }
  if (event.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10CrossDomainErrorCode.AiActorForbidden,
      'event.actorKind',
      'AI agents cannot emit authoritative cross-domain integration events.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(String(event.actorId))) {
    pushError(errors, P10CrossDomainErrorCode.MissingProvenance, 'event.actorId', 'Invalid actorId.');
  }

  // Timestamps: occurredAtUtc <= recordedAtUtc <= processedAtUtc
  if (
    !isValidIsoUtcTimestamp(event.occurredAtUtc) ||
    !isValidIsoUtcTimestamp(event.recordedAtUtc)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.TimestampContradiction,
      'event.occurredAtUtc',
      'Valid ISO UTC occurredAtUtc and recordedAtUtc are required.',
    );
  } else if (event.recordedAtUtc < event.occurredAtUtc) {
    pushError(
      errors,
      P10CrossDomainErrorCode.TimestampContradiction,
      'event.recordedAtUtc',
      'recordedAtUtc cannot precede occurredAtUtc.',
    );
  }

  // Processing state vs processedAtUtc & failure details
  if (
    typeof event.processingStatus !== 'string' ||
    !VALID_PROCESSING_STATUSES.has(event.processingStatus)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.InvalidProcessingState,
      'event.processingStatus',
      `Invalid processingStatus '${String(event.processingStatus)}'.`,
    );
  } else {
    if (event.processingStatus === 'OCCURRED_UNPROCESSED' && event.processedAtUtc !== null) {
      pushError(
        errors,
        P10CrossDomainErrorCode.InvalidProcessingState,
        'event.processedAtUtc',
        'OCCURRED_UNPROCESSED event must have processedAtUtc === null.',
      );
    }
    if (event.processingStatus === 'PROCESSED') {
      if (!isValidIsoUtcTimestamp(event.processedAtUtc)) {
        pushError(
          errors,
          P10CrossDomainErrorCode.InvalidProcessingState,
          'event.processedAtUtc',
          'PROCESSED event requires a valid processedAtUtc timestamp.',
        );
      } else if (
        isValidIsoUtcTimestamp(event.recordedAtUtc) &&
        event.processedAtUtc < event.recordedAtUtc
      ) {
        pushError(
          errors,
          P10CrossDomainErrorCode.TimestampContradiction,
          'event.processedAtUtc',
          'processedAtUtc cannot precede recordedAtUtc.',
        );
      }
    }
    const expectedFailureKind = FAILURE_STATUS_TO_KIND[event.processingStatus];
    if (expectedFailureKind) {
      if (
        event.failureKind !== expectedFailureKind ||
        !isSafeText(event.failureReason, 3, P10_CROSS_DOMAIN_MAX_TEXT_LENGTH)
      ) {
        pushError(
          errors,
          P10CrossDomainErrorCode.MissingFailureDetails,
          'event.failureKind',
          `Status '${event.processingStatus}' requires failureKind '${expectedFailureKind}' and explicit failureReason.`,
        );
      }
    }
  }

  if (
    event.mutatesSourceDomainAuthority !== false ||
    event.silentlyDropped !== false
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.AuthorityBoundaryViolation,
      'event',
      'Integration event boundary flags tampered.',
    );
  }

  const traceRes = validateP10TraceContext(event.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10CrossDomainErrorCode.FoundationValidationFailed,
      'event.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (
    typeof event.payloadFingerprint !== 'string' ||
    !FP_REGEX.test(event.payloadFingerprint)
  ) {
    pushError(
      errors,
      P10CrossDomainErrorCode.PayloadFingerprintMismatch,
      'event.payloadFingerprint',
      'Invalid payloadFingerprint format.',
    );
  } else if (errors.length === 0) {
    const computed = computeIntegrationEventFingerprint(
      event as unknown as P10IntegrationEventEnvelope,
    );
    if (event.payloadFingerprint !== computed) {
      pushError(
        errors,
        P10CrossDomainErrorCode.PayloadFingerprintMismatch,
        'event.payloadFingerprint',
        'payloadFingerprint does not match canonical integration event payload.',
      );
    }
  }

  return finalize(event as unknown as P10IntegrationEventEnvelope, errors);
}

export function evaluateIntegrationEventIdempotency(
  incoming: P10IntegrationEventEnvelope,
  existing: readonly P10IntegrationEventEnvelope[],
  expectedTenantId: string,
): P10CrossDomainResult<P10IntegrationIdempotencyResult> {
  const errors: P10CrossDomainError[] = [];
  const check = validateIntegrationEventEnvelope(incoming, expectedTenantId);
  if (!check.ok) {
    return finalize(null as unknown as P10IntegrationIdempotencyResult, [...check.errors]);
  }

  for (const prev of existing) {
    if (prev.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10CrossDomainErrorCode.CrossTenantReference,
        'existing',
        'Cross-tenant event found in integration ledger.',
      );
      return finalize(null as unknown as P10IntegrationIdempotencyResult, errors);
    }
    if (prev.eventId === incoming.eventId) {
      if (prev.payloadFingerprint === incoming.payloadFingerprint) {
        return finalize(
          Object.freeze({
            outcome: 'EXACT_DUPLICATE_NOOP' as const,
            shouldApply: false,
            eventId: incoming.eventId,
            matchedId: prev.eventId,
            reason: 'Exact duplicate integration event detected.',
          }),
          errors,
        );
      }
      return finalize(
        Object.freeze({
          outcome: 'CONFLICTING_PAYLOAD_REUSE' as const,
          shouldApply: false,
          eventId: incoming.eventId,
          matchedId: prev.eventId,
          reason: 'eventId reused with a conflicting payloadFingerprint.',
        }),
        errors,
      );
    }
  }

  return finalize(
    Object.freeze({
      outcome: 'ACCEPTED_NEW' as const,
      shouldApply: true,
      eventId: incoming.eventId,
      matchedId: null,
      reason: 'New unique integration event accepted.',
    }),
    errors,
  );
}

export function checkDuplicateExternalFact(
  factKind: 'P8_DELIVERY_OR_RETURN' | 'P9_VAN_SALES',
  externalFactId: string,
  existingFactIds: readonly string[],
): P10IntegrationIdempotencyResult {
  const found = existingFactIds.includes(externalFactId);
  if (found) {
    return Object.freeze({
      outcome:
        factKind === 'P8_DELIVERY_OR_RETURN'
          ? ('DUPLICATE_DELIVERY_OR_RETURN_FACT' as const)
          : ('DUPLICATE_VAN_SALES_FACT' as const),
      shouldApply: false,
      eventId: externalFactId,
      matchedId: externalFactId,
      reason: `Duplicate ${factKind} fact '${externalFactId}' rejected.`,
    });
  }
  return Object.freeze({
    outcome: 'ACCEPTED_NEW' as const,
    shouldApply: true,
    eventId: externalFactId,
    matchedId: null,
    reason: `Unique ${factKind} fact accepted for read-only correlation.`,
  });
}
