import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  DeliveryWorkflowErrorCode,
} from '../src/shared/deliveryWorkflowContracts.ts';
import {
  DeliveryEngineErrorCode,
  isUnavailableDependencyCategory,
} from '../src/shared/deliveryWorkflowErrors.ts';
import {
  validateAuthorityBoundariesInvariant,
  validateCashIntegrityInvariant,
  validateIdentityAndUpstreamReferences,
  validateManifestAmendmentInvariant,
  validatePodEvidenceIntegrityInvariant,
  validateQuantityConservationInvariant,
  validateReturnSeparationInvariant,
} from '../src/shared/deliveryWorkflowInvariants.ts';
import type { TenantId } from '../src/shared/security.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const SHA256_OK = 'd'.repeat(64);
const SHA256_BAD = 'e'.repeat(64);

describe('P8.06 — Composable Delivery Workflow Invariants', () => {
  it('validates upstream P5/P6/P7/P3.3/P3.5 references, cross-tenant scope, duplicates, conflicts, and unavailable dependencies', () => {
    const ok = validateIdentityAndUpstreamReferences({
      domain: 'delivery_trip',
      expectedTenantId: TENANT,
      entityRef: 'trip-001',
      operationId: 'op-id-001',
      upstreamRefs: [
        { authority: 'P5', refName: 'outletId', refId: 'out-1', refTenantId: TENANT, required: true, availability: 'verified_available' },
        { authority: 'P6', refName: 'salesOrderId', refId: 'so-1', refTenantId: TENANT, required: true, availability: 'verified_available' },
        { authority: 'P7', refName: 'packStagingId', refId: 'ps-1', refTenantId: TENANT, required: true, availability: 'verified_available' },
      ],
      uniqueIdentifiers: [{ label: 'stopIds', values: ['stop-1', 'stop-2'] }],
      conflictingPairs: [{ leftLabel: 'vehicleRefId', leftValue: 'veh-1', rightLabel: 'custodianRefId', rightValue: 'cust-1' }],
    });
    assert.equal(ok.length, 0);

    const bad = validateIdentityAndUpstreamReferences({
      domain: 'delivery_trip',
      expectedTenantId: TENANT,
      upstreamRefs: [
        { authority: 'P3.3', refName: 'ledgerRef', refId: 'tx-1', refTenantId: TENANT, required: true, availability: 'unavailable' },
        { authority: 'P3.5', refName: 'reservationId', refId: null, refTenantId: null, required: true, availability: 'verified_available' },
        { authority: 'P5', refName: 'customerId', refId: 'cust-2', refTenantId: OTHER_TENANT, required: true, availability: 'verified_available' },
      ],
      uniqueIdentifiers: [{ label: 'manifestIds', values: ['man-1', 'man-1'] }],
      conflictingPairs: [{ leftLabel: 'issuer', leftValue: 'actor-1', rightLabel: 'driver', rightValue: 'actor-1' }],
    });
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.AuthorityDependencyUnavailable && isUnavailableDependencyCategory(d.category)));
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.UpstreamReferenceMissing));
    assert.ok(bad.some((d) => d.code === DeliveryWorkflowErrorCode.CrossTenantMismatch));
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.DuplicateIdentifier));
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.ConflictingIdentifier));
  });

  it('enforces exact BigInt quantity conservation including > MAX_SAFE_INTEGER and rejects floats/negatives/over-allocation/duplicates', () => {
    const bigDispatched = 9_007_199_254_740_993_000n;
    const bigDelivered = 9_007_199_254_740_990_000n;
    const ok = validateQuantityConservationInvariant({
      domain: 'delivery_reconciliation',
      lines: [
        {
          lineKey: 'ml-big',
          productId: 'prod-1',
          baseUnitId: 'unit-1',
          batchId: 'b-1',
          dispatchedQtyScaled: bigDispatched,
          deliveredQtyScaled: bigDelivered,
          returnedQtyScaled: 2_000n,
          unresolvedQtyScaled: 1_000n,
        },
      ],
    });
    assert.equal(ok.length, 0);

    const bad = validateQuantityConservationInvariant({
      domain: 'delivery_reconciliation',
      lines: [
        { lineKey: 'ml-float', productId: 'p1', baseUnitId: 'u1', batchId: null, dispatchedQtyScaled: 10.5, deliveredQtyScaled: 10n, returnedQtyScaled: 0n, unresolvedQtyScaled: 0n },
        { lineKey: 'ml-neg', productId: 'p2', baseUnitId: 'u1', batchId: null, dispatchedQtyScaled: 10n, deliveredQtyScaled: -1n, returnedQtyScaled: 11n, unresolvedQtyScaled: 0n },
        { lineKey: 'ml-over', productId: 'p3', baseUnitId: 'u1', batchId: null, dispatchedQtyScaled: 10n, deliveredQtyScaled: 6n, returnedQtyScaled: 3n, unresolvedQtyScaled: 2n },
        { lineKey: 'ml-gap', productId: 'p4', baseUnitId: 'u1', batchId: null, dispatchedQtyScaled: 10n, deliveredQtyScaled: 6n, returnedQtyScaled: 2n, unresolvedQtyScaled: 0n },
        { lineKey: 'ml-dup', productId: 'p4', baseUnitId: 'u1', batchId: null, dispatchedQtyScaled: 10n, deliveredQtyScaled: 10n, returnedQtyScaled: 0n, unresolvedQtyScaled: 0n },
      ],
    });
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.QuantityPrecisionInvalid));
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.QuantityOverAllocated));
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.QuantityConservationFailed));
    assert.ok(bad.some((d) => d.code === DeliveryEngineErrorCode.DuplicateIdentifier));
  });

  it('enforces BigInt paisa integrity, blocks cash spoofing, rejects float money, and blocks receipt authority claims', () => {
    const ok = validateCashIntegrityInvariant({
      domain: 'collection_evidence',
      currency: 'PKR',
      expectedAmountPaisa: 500_000n,
      declaredAmountPaisa: 500_000n,
      verifiedAmountPaisa: 500_000n,
      variancePaisa: 0n,
      varianceReason: null,
      varianceApproved: false,
      hasIndependentVerification: true,
      driverActorId: 'driver-1',
      verifierActorId: 'cashier-1',
      claimsAuthoritativeReceipt: false,
    });
    assert.equal(ok.length, 0);

    const floatAndReceiptSpoof = validateCashIntegrityInvariant({
      domain: 'collection_evidence',
      currency: 'USD',
      expectedAmountPaisa: 500.5,
      declaredAmountPaisa: 500_000n,
      verifiedAmountPaisa: null,
      variancePaisa: 0n,
      varianceReason: null,
      varianceApproved: false,
      hasIndependentVerification: true,
      driverActorId: 'driver-1',
      verifierActorId: 'driver-1',
      claimsAuthoritativeReceipt: true,
    });
    assert.ok(floatAndReceiptSpoof.some((d) => d.code === DeliveryEngineErrorCode.MoneyPrecisionInvalid));
    assert.ok(floatAndReceiptSpoof.some((d) => d.code === DeliveryEngineErrorCode.NonClaimBoundaryBreach));
    assert.ok(floatAndReceiptSpoof.some((d) => d.code === DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden));

    const selfAndUnapprovedVar = validateCashIntegrityInvariant({
      domain: 'collection_evidence',
      currency: 'PKR',
      expectedAmountPaisa: 500_000n,
      declaredAmountPaisa: 500_000n,
      verifiedAmountPaisa: 470_000n,
      variancePaisa: -30_000n,
      varianceReason: 'Short cash',
      varianceApproved: false,
      hasIndependentVerification: true,
      driverActorId: 'driver-1',
      verifierActorId: 'driver-1',
      claimsAuthoritativeReceipt: false,
    });
    assert.ok(selfAndUnapprovedVar.some((d) => d.code === DeliveryWorkflowErrorCode.SodViolation));
    assert.ok(selfAndUnapprovedVar.some((d) => d.code === DeliveryWorkflowErrorCode.CashVarianceUnresolved));
  });

  it('blocks manifest amendment attacks, POD tampering/overwrite, return/commercial confusion, and authority breaches', () => {
    const manAttack = validateManifestAmendmentInvariant({
      previousStatus: 'handed_over',
      previousManifestId: 'man-1',
      previousVersion: 1,
      nextManifestVersion: 3,
      supersedesManifestId: 'man-other',
      amendmentReason: '   ',
    });
    assert.equal(manAttack.length, 4);
    assert.ok(manAttack.some((d) => d.code === DeliveryWorkflowErrorCode.ManifestImmutable));
    assert.ok(manAttack.some((d) => d.code === DeliveryWorkflowErrorCode.VersionConflict));
    assert.ok(manAttack.some((d) => d.code === DeliveryWorkflowErrorCode.MissingReference));
    assert.ok(manAttack.some((d) => d.code === DeliveryWorkflowErrorCode.MissingReason));

    const podTampered = validatePodEvidenceIntegrityInvariant({
      expectedTenantId: TENANT,
      podTenantId: OTHER_TENANT,
      objectKey: 'tenant/tenant-a/pod/1',
      byteLength: 1000,
      sha256Digest: SHA256_BAD,
      expectedSha256Digest: SHA256_OK,
      writeOnce: false,
      storageConfirmed: false,
      integrityVerified: false,
      alreadyVerified: true,
      capturedByActorId: 'driver-1',
      verifierActorId: 'driver-1',
      claimVerified: true,
    });
    assert.ok(podTampered.some((d) => d.code === DeliveryWorkflowErrorCode.CrossTenantMismatch));
    assert.ok(podTampered.some((d) => d.code === DeliveryWorkflowErrorCode.PodOverwriteForbidden));
    assert.ok(podTampered.some((d) => d.code === DeliveryWorkflowErrorCode.PodPersistenceRequired));
    assert.ok(podTampered.some((d) => d.code === DeliveryWorkflowErrorCode.SodViolation));

    const returnBreach = validateReturnSeparationInvariant({
      domain: 'warehouse_return_handover',
      driverActorId: 'driver-1',
      warehouseReceiverActorId: 'driver-1',
      declaredQtyScaled: 5_000n,
      physicallyReceivedQtyScaled: 4_000n,
      isWarehouseVerifiedClaim: true,
      isCommercialReturnClaim: true,
      issuesCreditNoteClaim: false,
      issuesRefundClaim: true,
      makesStockPickableClaim: true,
      postsStockReceiptClaim: false,
      statusClaim: 'handed_over_uninspected',
    });
    assert.ok(returnBreach.some((d) => d.code === DeliveryWorkflowErrorCode.ReturnBoundaryViolation));
    assert.ok(returnBreach.some((d) => d.code === DeliveryWorkflowErrorCode.SodViolation));
    assert.ok(returnBreach.some((d) => d.code === DeliveryWorkflowErrorCode.ReturnDiscrepancyRequired));

    const authBreach = validateAuthorityBoundariesInvariant('delivery_trip', {
      postsInventory: true,
      mutatesReservations: true,
      issuesInvoice: true,
      postsPaymentReceipt: true,
      issuesRefund: true,
      postsLedgerEntry: true,
      acceptsCommercialReturn: true,
      enablesWarehousePosting: true,
    });
    assert.equal(authBreach.length, 8);
    assert.ok(authBreach.every((d) => d.code === DeliveryEngineErrorCode.NonClaimBoundaryBreach));
  });

  it('passes static purity & authority hygiene scan across all three P8.06 modules', () => {
    const forbidden = [
      'process.env',
      'localStorage',
      'sessionStorage',
      'eval(',
      'new Function',
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
      'console.log',
    ];
    for (const file of [
      'src/shared/deliveryWorkflowErrors.ts',
      'src/shared/deliveryWorkflowInvariants.ts',
      'src/shared/deliveryWorkflowEngine.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
