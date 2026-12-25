# DISTROVA P5 — Entity and Data Integrity Model

**Date:** 2026-12-24  
**Version:** `p5.model.v1` (contract specification — zero SQL/ORM tables created)

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
  PARTY ||--o{ PARTY_ALIAS : has
  PARTY ||--o{ PARTY_EXTERNAL_ID : maps
  PARTY ||--o{ PARTY_LOCATION : operates
  PARTY ||--o{ PARTY_CONTACT_BINDING : binds
  CONTACT ||--o{ PARTY_CONTACT_BINDING : assigned_via
  PARTY ||--o{ PARTY_TAX_EVIDENCE : declares
  PARTY ||--o{ PARTY_VERIFICATION_RECORD : undergoes
  PARTY ||--o{ PARTY_IDENTITY_LINEAGE : evolves_via
  PARTY ||--o{ SUPPLIER_RELATIONSHIP : holds_role
  PARTY ||--o{ CUSTOMER_RELATIONSHIP : holds_role
  PARTY_LOCATION ||--o{ ADDRESS : locates
  PARTY_LOCATION ||--o{ PARTY_CONTACT_BINDING : scoped_to
  SUPPLIER_RELATIONSHIP ||--o{ RELATIONSHIP_VERSION_SNAPSHOT : records
  CUSTOMER_RELATIONSHIP ||--o{ RELATIONSHIP_VERSION_SNAPSHOT : records
  SUPPLIER_RELATIONSHIP ||--o{ COMMERCIAL_PROFILE_REF : references
  CUSTOMER_RELATIONSHIP ||--o{ COMMERCIAL_PROFILE_REF : references
  SUPPLIER_RELATIONSHIP ||--o| CATALOGUE_SUPPLIER_ID_REF : bridges_p43
  DUPLICATE_CANDIDATE }o--|| PARTY : flags_source
  DUPLICATE_CANDIDATE }o--|| PARTY : flags_target
  MERGE_SPLIT_PROPOSAL ||--o{ PARTY_IDENTITY_LINEAGE : approves_into
```

---

## 2. Canonical Branded Identifiers (Reused vs New)

- **Reused verbatim (zero duplication):** `TenantId`, `ActorId`, `PermissionCode` (`security.ts`), `SupplierId`, `ProductId`, `BrandId`, `CategoryId`, `PrincipalId` (`catalogue.ts`), `UnitId`, `PackagingId` (`catalogueTaxonomy.ts`), `WarehouseId` (`warehouse.ts`), `SupplierOfferId`, `CreditTermsEvidence`, `ApprovalEvidenceRecord`, `UnresolvedPolicyInput` (`procurementContracts.ts`).
- **New P5 branded IDs (to be declared in Session 06–11):** `PartyId`, `PartyLocationId`, `PartyAliasId`, `ExternalIdMappingId`, `SupplierRelationshipId`, `CustomerId`, `CustomerRelationshipId`, `OutletId`, `ContactId`, `PartyContactBindingId`, `AddressId`, `VerificationRecordId`, `DuplicateCandidateId`, `IdentityLineageId`, `MergeSplitProposalId`, `CommercialProfileRefId`, `RelationshipVersionId`, `PartyImportBatchId`, `PartyAuditEventId`.

---

## 3. Complete Entity Specification Table

Every proposed entity defines identity, key fields/concepts, invariants, lifecycle, owning authority, relationships, versioning, validation, and retention.

| Entity | Primary Identity | Core Fields / Concepts | Hard Invariants | Lifecycle | Authority & Relationships | Versioning / Validation / Retention |
|---|---|---|---|---|---|---|
| **`Party`** | `(tenantId, partyId)` | `partyKind` (`legal_entity` \| `sole_proprietor` \| `individual_trader` \| `government_entity` \| `branch_placeholder`), `legalName`, `tradingNameEn`, `tradingNameUr`, `parentPartyId: PartyId \| null`, `status`, `partyHoldStatus`, `effectiveWindow`, `version`, `provenance` | Immutable `partyId`; `parentPartyId !== partyId`; acyclic hierarchy; legal name preserved verbatim; tenant immutable | `unverified_draft → pending_review → active / restricted_hold → merged_superseded / split_superseded / archived` | P5 Party Core; root of all relationships, locations, tax declarations, aliases | Optimistic `version` integer; strict plain-object + PII + `__proto__` guard; never hard-deleted (append-only archival) |
| **`PartyAlias`** | `(tenantId, partyAliasId)` | `partyId`, `aliasType` (`trading_name` \| `former_legal_name` \| `urdu_script` \| `abbreviation`), `value`, `normalizedKey`, `effectiveWindow` | Max `20` active aliases per party (aligned with P4.3 `MAX_SUPPLIER_ALIASES`); non-empty trimmed; no self-duplication | `active → superseded / expired` | P5 Party Core; historical names preserved for invoice/PO lookup | Effective-dated; ASCII/Urdu deterministic folding; retained indefinitely for historical doc tracing |
| **`PartyExternalId`** | `(tenantId, namespace, normalizedCode)` *(local-only until DB)* | `externalIdMappingId`, `partyId`, `namespace`, `rawCode`, `normalizedCode`, `isCanonicalIdentity: false`, `isTrustworthyAuthority: false`, `effectiveWindow`, `provenance` | One canonical `PartyId` per `(tenantId, namespace, normalizedCode)` in active window; rejects conflicting re-binding without lineage approval | `active → superseded / revoked` | P5 External Identity Mapping; extends P4.3 `ExternalSupplierReference` pattern | Never mutates `rawCode`; conflicts escalate to `CONFLICTING_EXTERNAL_REF` |
| **`PartyLocation`** | `(tenantId, partyLocationId)` | `partyId`, `locationKind` (`registered_office` \| `dispatch_depot` \| `warehouse_site` \| `retail_outlet` \| `billing_office` \| `return_depot`), `nameEn`, `nameUr`, `addressId`, `outletId \| null`, `geoRef \| null`, `status`, `effectiveWindow` | Belongs to exactly one `Party` in same `tenantId`; cannot delete location referenced by open PO/GRN/order/invoice | `draft → active → inactive → archived` | P5 Location Boundary; links `Address` and optional `OutletId` | Versioned with effective window; historical orders pin `partyLocationId` + snapshot |
| **`Address`** | `(tenantId, addressId)` | `line1`, `line2`, `cityEn`, `cityUr`, `tehsilDistrict`, `region`, `countryCode`, `postalCode`, `normalizedKey`, `verificationState` (`unverified_evidence` \| `manually_reviewed`), `isPersonalHomeAddress: false`, `provenance` | Rejects `homeAddress` PII markers; explicit `countryCode`; immutable once referenced by finalized transaction (new `addressId` on change) | `active → superseded → archived` | P5 Address Contracts; referenced by `PartyLocation` (1:N or immutable snapshot) | Copy-on-write when changed after transactional reference; retained per legal retention policy (`POLICY_REQUIRED`) |
| **`Contact` & `PartyContactBinding`** | `(tenantId, contactId)` / `(tenantId, partyContactBindingId)` | `Contact`: `displayName`, `businessChannelType` (`business_phone` \| `business_email` \| `whatsapp_business` \| `portal_ref`), `rawValue`, `normalizedValue`, `isRecycledOrSharedRisk`, `isPersonalPii: false`. `Binding`: `partyId`, `partyLocationId \| null`, `roleScope` (`supplier_procurement` \| `customer_sales` \| `finance_billing` \| `dispatch` \| `executive`), `isPrimary`, `effectiveWindow` | **Shared contacts supported cleanly** via `N:M` binding (never forces contact uniqueness globally); phone NEVER acts as sole canonical identity; rejects `DISALLOWED_SUPPLIER_PII_FIELDS` (`cnic`, `dob`, `personalPhone`, `personalEmail`, `bankPassword`, etc.) | `active → ended → archived` | P5 Contact Contracts; extends P4.3 `SupplierContactRef` without duplicating personal PII | Recycled phone flag triggers manual re-verification warning; ended bindings retained for audit |
| **`PartyTaxEvidence`** | `(tenantId, taxEvidenceId)` | `partyId`, `identifierType` (`NTN` \| `STRN` \| `COMPANY_REG` \| `OTHER`), `rawIdentifier`, `normalizedIdentifier`, `jurisdictionCode`, `verificationState` (`UNVERIFIED_EVIDENCE` \| `NOT_PROVIDED` \| `NOT_APPLICABLE`), `taxPolicyRef: UnresolvedPolicyInput` | Never claims external/FBR/legal verification (`isTaxOrLegalVerificationPerformed: false`); non-null raw ID requires `jurisdictionCode` | `submitted → superseded / withdrawn` | P5 Verification; reuses P4.3 `ExternalTaxVerificationState` | Immutable once submitted; corrections append new record linking `supersedesTaxEvidenceId` |
| **`PartyVerificationRecord`** | `(tenantId, verificationRecordId)` | `partyId`, `relationshipId \| null`, `verificationKind` (`manual_profile_review` \| `document_received` \| `phone_callback` \| `site_visit` \| `tax_doc_submitted`), `outcome`, `evidenceDocRef`, `reviewedBy`, `submittedBy`, `reviewedAtIso`, `expiresAtIso \| null`, `isExternalAuthorityVerified: false` | SoD: `reviewedBy !== submittedBy` for approval outcomes; AI actors permanently denied; idempotent replay key required | `submitted → under_review → approved_internal / rejected / expired` | P5 Verification Governance | Append-only; never overwritten; expiry evaluated deterministically against `referenceTimeIso` |
| **`SupplierRelationship`** | `(tenantId, supplierRelationshipId)` | `partyId`, `supplierId` (canonical P4.3 / `catalogue.ts:22`), `classification` (reuses `SupplierClassification`), `warehouseScope` (`WarehouseId[] \| null`), `coveredCategoryIds`, `coveredPrincipalIds`, `coveredBrandIds`, `lifecycleStatus` (reuses `SupplierLifecycleStatus`), `verificationStatus`, `preferredDesignations`, `version`, `effectiveWindow` | **Independent** of `CustomerRelationship`; `supplierId` tenant-consistent; transitions strictly follow P4.3 `SUPPLIER_LIFECYCLE_TRANSITIONS`; `warehouseScope` checked via `WarehouseAccessGrant` (`MW-GAP-10`) | `unverified_draft → pending_review → active ⇄ inactive / suspended ⇄ blocked → archived` | P5 Supplier Relationship; bridges P4.3 without replacing `SupplierId` | Every mutation appends `RelationshipVersionSnapshot`; historical POs/GRNs retain snapshot ref |
| **`CustomerRelationship`** | `(tenantId, customerRelationshipId)` | `partyId`, `customerId`, `customerClass` (`retailer` \| `sub_distributor` \| `wholesaler` \| `modern_trade` \| `institutional` \| `other`), `territoryRef \| null`, `primaryOutletId \| null`, `warehouseScope`, `lifecycleStatus`, `verificationStatus`, `commercialProfileRefId \| null`, `version`, `effectiveWindow` | **Independent** of `SupplierRelationship`; cannot activate without manual review + SoD; **cannot** authorize credit limits or live sales orders in P5 | `unverified_draft → pending_review → active ⇄ inactive / suspended ⇄ blocked → archived` | P5 Customer Relationship; future Sales/AR boundary | Every mutation appends `RelationshipVersionSnapshot`; deactivation checks `openTransactionRefs` policy |
| **`CommercialProfileRef`** | `(tenantId, commercialProfileRefId)` | `relationshipId`, `roleKind` (`supplier` \| `customer`), `creditTermsRef: CreditTermsEvidence \| null`, `offerRefs: SupplierOfferId[]`, `priceListRefs`, `paymentMethodPreferenceRef`, `currency` (`PKR` default; non-PKR `UNRESOLVED_POLICY_REQUIRED`), `policyStatus` (`UNRESOLVED_POLICY_REQUIRED` \| `APPROVED_REF_ONLY`), `effectiveWindow` | **Reference-only**: zero computed credit limits, balances, discounts, or tax rates; approved-term changes append new effective-dated record | `draft → active → superseded / expired` | P5 Commercial Boundary; references P4.2/P4.4/future Sales | Non-overlapping active windows per `(relationshipId, roleKind, scope)` |
| **`DuplicateCandidate`** | `(tenantId, duplicateCandidateId)` | `sourcePartyId`, `candidatePartyId`, `matchSignals[]` (`exact_tax_norm`, `exact_external_ref`, `normalized_legal_name`, `shared_phone_risk`, `address_overlap`), `confidenceBand` (`high` \| `medium` \| `low`), `aiAdvisoryOnly: boolean`, `resolutionStatus` (`open` \| `confirmed_distinct` \| `escalated_merge` \| `dismissed`), `resolvedBy \| null`, `rationale` | `sourcePartyId < candidatePartyId` canonical ASCII order (no mirror duplicates); shared phone alone **never** auto-merges; AI can only flag `open` | `open → confirmed_distinct / dismissed / escalated_merge` | P5 Identity Resolution | Immutable signal snapshot; human actor required to resolve |
| **`MergeSplitProposal` & `PartyIdentityLineage`** | `(tenantId, proposalId)` / `(tenantId, lineageId)` | `operation` (`merge` \| `split`), `sourcePartyIds`, `targetPartyIds`, `fieldResolutionDecisions`, `reparentedRelationshipIds`, `approvalEvidence`, `reason`, `occurredAtIso`, `executedBy`, `isDestructiveDelete: false` | SoD enforced (`approvedBy !== proposedBy`); AI denied; **zero deletion** of source `PartyId`s (redirected via immutable lineage pointer); historical POs/GRNs/invoices keep original `partyId` + lineage resolution | `proposed → under_review → approved_for_execution / rejected → lineage_recorded` | P5 Identity Governance | Append-only DAG (no cycles allowed); reversible only via compensating split/correction proposal |
| **`RelationshipVersionSnapshot`** | `(tenantId, relationshipVersionId)` | `relationshipId`, `roleKind`, `version`, `previousVersionId \| null`, `payloadHash`, `changeSummary[]`, `changedBy`, `approvedBy \| null`, `reason`, `occurredAtIso`, `effectiveWindow`, `isPersistedAuditRecord: false` | Strictly sequential `version = prev + 1`; immutable; `previousVersionId` chain intact | Append-only (no exit state) | P5 Relationship History | Canonical ASCII JSON serialization + hash field for tamper-evidence |
| **`PartyImportBatch` & `SyncEnvelope`** | `(tenantId, importBatchId)` / `(idempotencyKey)` | `sourceSystem`, `idempotencyKey`, `checksum`, `batchStatus`, `rowOutcomes[]` (`accepted` \| `duplicate_skipped` \| `conflict_quarantined` \| `invalid_rejected`), `provenance`, `isPersisted: false` | Checksum mismatch on replayed `idempotencyKey` → hard conflict (`REPLAY_PAYLOAD_MISMATCH`); partial row failures never corrupt valid rows in contract evaluation | `staged → validated → partially_accepted / accepted / quarantined / rejected` | P5 Import & Offline Readiness (`DigitalOperations` pattern) | Replay-safe contract; durable execution blocked on PostgreSQL/SQLite |

---

## 4. Relationship Lifecycle State Machine (Independent for Supplier & Customer)

```mermaid
stateDiagram-v2
  [*] --> unverified_draft
  unverified_draft --> pending_review: submit (WRITE, provenance)
  pending_review --> unverified_draft: return (REVIEW, reason)
  pending_review --> active: activate (ACTIVATE, SoD, manual_review)
  active --> inactive: deactivate (WRITE, reason, open-tx check)
  inactive --> active: reactivate (ACTIVATE, SoD, approval)
  active --> suspended: suspend (SUSPEND, reason)
  suspended --> active: reinstate (ACTIVATE, SoD, clearance)
  suspended --> blocked: escalate (BLOCK, SoD, approval)
  active --> blocked: block (BLOCK, SoD, approval)
  blocked --> suspended: re_evaluate (BLOCK, SoD, review)
  inactive --> archived: archive (ARCHIVE, reason)
  blocked --> archived: archive (ARCHIVE, SoD, approval)
  archived --> [*]
```

- **Terminal Lock:** `archived` has zero outbound transitions.
- **No Direct Unblock-to-Active:** `blocked → suspended → active` only (inherits P4.3 safety invariant).
- **Outstanding-Transaction Gate on Deactivation/Archive:** Contract accepts caller-supplied `openTransactionEvidence` (`openPoCount`, `openGrnCount`, `openOrderCount`, `openClaimCount`, `historyAvailable: boolean`). Missing history (`historyAvailable: false`) returns `UNAVAILABLE_HISTORY` rather than assuming `0` open transactions! Whether open transactions block deactivation vs allow freeze-for-new-business-only is marked `POLICY_REQUIRED` (`P5-OD-03`).

---

## 5. Data Retention & Privacy Principles

- **Zero hard deletes** for any `Party`, `Relationship`, `Address`, `PartyTaxEvidence`, `RelationshipVersionSnapshot`, or `PartyIdentityLineage` referenced by historical documents.
- **PII minimization:** Extends P4.3 `DISALLOWED_SUPPLIER_PII_FIELDS` (`cnic`, `nationalId`, `ssn`, `passportNumber`, `dateOfBirth`, `dob`, `homeAddress`, `personalEmail`, `personalPhone`, `bankPassword`, `bankPin`) across all P5 contracts. Individual-trader exception policy is explicitly `POLICY_REQUIRED` (`P5-OD-02`).
- **Retention periods:** Duration schedules for tax documents, ended contacts, rejected candidates, and archived parties are explicitly `POLICY_REQUIRED` (`P5-OD-06`) — never hardcoded by engineering.

*(End of P5 Entity & Data Integrity Model.)*
