/**
 * Minimal Deterministic Warehouse Registry Service (P3.6.3).
 *
 * SCOPE BOUNDARIES:
 * - Coordinates tenant-scoped warehouse creation, retrieval, listing, and
 *   fail-closed lifecycle safety boundaries through `WarehouseRepository`.
 * - Reuses P3.6.2 canonical contracts and structural validators verbatim.
 * - Reuses existing `evaluateGovernanceGuard` (`src/shared/security.ts`) for
 *   tenant isolation, AI mutation denial, and provisional RBAC checks.
 * - TRUST BOUNDARY NOTE: `ctx.principal` MUST originate from verified
 *   server-side authentication middleware. This workspace does NOT yet wire
 *   authenticated HTTP middleware or warehouse-level RBAC allowlists; those
 *   remain explicit upstream dependencies. Never treat a request-body
 *   `tenantId` as authorization evidence.
 * - LIFECYCLE SAFETY:
 *   - NO hard delete.
 *   - NO automatic deactivation.
 *   - NO caller-trusted stock/reservation clearance evidence.
 *   - `active -> inactive` fails closed (`DEACTIVATION_CLEARANCE_UNAVAILABLE`)
 *     until authoritative inventory/reservation/pending-operation clearance
 *     and owner-approved deactivation policy exist.
 *   - `inactive -> active` fails closed (`REACTIVATION_POLICY_UNAPPROVED`).
 * - NO silent initial lifecycle default: `initialStatus` must be explicitly
 *   supplied and structurally valid.
 * - NO stock ledger postings, balances, availability calculations, FEFO,
 *   reservations, code normalization, or code uniqueness enforcement.
 */

import { validateBatchIdentifierStrict } from '../../../../src/shared/batchInventory.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  validateCreateWarehouseRequestDto,
  validateWarehouseId,
  validateWarehouseLifecycleStatus,
  validateWarehouseRecord,
  WAREHOUSE_PERMISSIONS,
  WarehouseErrorCode,
  WarehouseLifecycleStatus,
  type CreateWarehouseRequestDto,
  type WarehouseId,
  type WarehouseRecord,
} from '../../../../src/shared/warehouse.ts';
import type { WarehouseRepository } from './warehouseRepository.ts';

export interface WarehouseRequestContext {
  /**
   * Verified server-side principal. Must come from trusted authentication —
   * never synthesized from untrusted request-body fields.
   */
  readonly principal: AuthPrincipal | null | undefined;
  /** Explicit tenant scope derived from trusted server context. */
  readonly targetTenantId: TenantId;
}

export interface CreateWarehouseInput {
  readonly warehouseId: WarehouseId;
  /** Client-facing DTO (rejects server-controlled fields like tenantId/id/status). */
  readonly dto: CreateWarehouseRequestDto;
  /** Explicit initial lifecycle status — NO hidden default is invented here. */
  readonly initialStatus: WarehouseLifecycleStatus;
  readonly statusReason?: string | null;
  /** Explicit ISO-8601 UTC/offset timestamp supplied by caller (no Date.now()). */
  readonly occurredAt: string;
}

export interface RequestWarehouseLifecycleTransitionInput {
  readonly warehouseId: WarehouseId;
  readonly targetStatus: WarehouseLifecycleStatus;
  readonly expectedVersion: number;
  readonly reason: string | null;
  /**
   * Deliberately ignored/untrusted: caller-supplied clearance claims can NEVER
   * authorize `active -> inactive` transitions.
   */
  readonly callerSuppliedClearance?: unknown;
}

export type WarehouseServiceFailure =
  | {
      readonly ok: false;
      readonly status: 'unauthorized';
      readonly code: 'AUTHENTICATION_REQUIRED' | 'AUTHORIZATION_DENIED';
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    }
  | {
      readonly ok: false;
      readonly status: 'not_found';
      readonly code: 'WAREHOUSE_NOT_FOUND';
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 'conflict';
      readonly code: string;
      readonly message: string;
    };

export type CreateWarehouseResult =
  | {
      readonly ok: true;
      readonly status: 'created';
      readonly warehouse: WarehouseRecord;
    }
  | WarehouseServiceFailure;

export type GetWarehouseResult =
  | {
      readonly ok: true;
      readonly status: 'found';
      readonly warehouse: WarehouseRecord;
    }
  | WarehouseServiceFailure;

export type ListWarehousesResult =
  | {
      readonly ok: true;
      readonly status: 'ok';
      readonly items: readonly WarehouseRecord[];
    }
  | WarehouseServiceFailure;

export type WarehouseLifecycleTransitionResult =
  | {
      readonly ok: false;
      readonly status: 'blocked';
      readonly code: 'DEACTIVATION_CLEARANCE_UNAVAILABLE';
      readonly message: string;
      readonly persisted: false;
      readonly currentStatus: WarehouseLifecycleStatus;
      readonly requestedStatus: WarehouseLifecycleStatus;
    }
  | {
      readonly ok: false;
      readonly status: 'unsupported_transition';
      readonly code: 'REACTIVATION_POLICY_UNAPPROVED' | 'WAREHOUSE_NOOP_TRANSITION';
      readonly message: string;
      readonly persisted: false;
      readonly currentStatus: WarehouseLifecycleStatus;
      readonly requestedStatus: WarehouseLifecycleStatus;
    }
  | (WarehouseServiceFailure & { readonly persisted: false });

export class WarehouseRegistryService {
  private readonly repository: WarehouseRepository;

  constructor(repository: WarehouseRepository) {
    this.repository = repository;
  }

  private authorize(
    ctx: WarehouseRequestContext,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ):
    | { readonly ok: true; readonly tenantId: TenantId; readonly actorId: string }
    | {
        readonly ok: false;
        readonly status: 'unauthorized';
        readonly code: 'AUTHENTICATION_REQUIRED' | 'AUTHORIZATION_DENIED';
        readonly message: string;
      } {
    if (!ctx?.principal) {
      return Object.freeze({
        ok: false,
        status: 'unauthorized',
        code: 'AUTHENTICATION_REQUIRED',
        message: 'An authenticated server-side principal is required.',
      });
    }

    const tenantRes = validateBatchIdentifierStrict(ctx.targetTenantId, 'targetTenantId');
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'unauthorized',
        code: 'AUTHORIZATION_DENIED',
        message: tenantRes.message,
      });
    }

    const guard = evaluateGovernanceGuard({
      principal: ctx.principal,
      targetTenantId: tenantRes.value as TenantId,
      requiredPermission,
      isStateMutating,
    });
    if (!guard.allowed) {
      return Object.freeze({
        ok: false,
        status: 'unauthorized',
        code: 'AUTHORIZATION_DENIED',
        message: guard.reason,
      });
    }

    return {
      ok: true,
      tenantId: tenantRes.value as TenantId,
      actorId: ctx.principal.actorId,
    };
  }

  async createWarehouse(
    ctx: WarehouseRequestContext,
    input: CreateWarehouseInput,
  ): Promise<CreateWarehouseResult> {
    const auth = this.authorize(ctx, WAREHOUSE_PERMISSIONS.CREATE, true);
    if (!auth.ok) return auth;

    const dtoRes = validateCreateWarehouseRequestDto(input.dto);
    if (!dtoRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: dtoRes.code,
        message: dtoRes.message,
        ...(dtoRes.details ? { details: dtoRes.details } : {}),
      });
    }

    const idRes = validateWarehouseId(input.warehouseId, 'warehouseId');
    if (!idRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: idRes.code,
        message: idRes.message,
      });
    }

    const statusRes = validateWarehouseLifecycleStatus(input.initialStatus, 'initialStatus');
    if (!statusRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: statusRes.code,
        message: statusRes.message,
      });
    }

    const candidate: WarehouseRecord = {
      identity: {
        id: idRes.value,
        tenantId: auth.tenantId,
        code: dtoRes.value.code,
        nameEn: dtoRes.value.nameEn,
        nameUr: dtoRes.value.nameUr ?? null,
      },
      lifecycle: {
        status: statusRes.value,
        statusReason: input.statusReason ?? null,
        version: 1,
        updatedAt: input.occurredAt,
        updatedBy: auth.actorId,
      },
      createdAt: input.occurredAt,
      createdBy: auth.actorId,
    };

    const recordRes = validateWarehouseRecord(candidate);
    if (!recordRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: recordRes.code,
        message: recordRes.message,
        ...(recordRes.details ? { details: recordRes.details } : {}),
      });
    }

    const saved = await this.repository.createWarehouse(auth.tenantId, recordRes.value);
    if (!saved.ok) {
      if (saved.status === 'conflict') {
        return Object.freeze({
          ok: false,
          status: 'conflict',
          code: saved.code,
          message: saved.message,
        });
      }
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: saved.code,
        message: saved.message,
        ...(saved.details ? { details: saved.details } : {}),
      });
    }

    return Object.freeze({
      ok: true,
      status: 'created',
      warehouse: saved.record,
    });
  }

  async getWarehouse(
    ctx: WarehouseRequestContext,
    warehouseId: WarehouseId,
  ): Promise<GetWarehouseResult> {
    const auth = this.authorize(ctx, WAREHOUSE_PERMISSIONS.READ, false);
    if (!auth.ok) return auth;

    const res = await this.repository.getWarehouseById(auth.tenantId, warehouseId);
    if (!res.ok) {
      if (res.status === 'not_found') {
        return Object.freeze({
          ok: false,
          status: 'not_found',
          code: res.code,
          message: res.message,
        });
      }
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: res.code,
        message: res.message,
      });
    }

    return Object.freeze({
      ok: true,
      status: 'found',
      warehouse: res.data,
    });
  }

  async listWarehouses(ctx: WarehouseRequestContext): Promise<ListWarehousesResult> {
    const auth = this.authorize(ctx, WAREHOUSE_PERMISSIONS.READ, false);
    if (!auth.ok) return auth;

    const res = await this.repository.listWarehousesByTenant(auth.tenantId);
    if (!res.ok) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: res.code,
        message: res.message,
      });
    }

    return Object.freeze({
      ok: true,
      status: 'ok',
      items: res.items,
    });
  }

  /**
   * Fail-closed lifecycle transition boundary.
   * Rejects invalid states, ignores caller-supplied clearance claims, and
   * NEVER mutates persisted warehouse records in P3.6.3.
   */
  async requestLifecycleTransition(
    ctx: WarehouseRequestContext,
    input: RequestWarehouseLifecycleTransitionInput,
  ): Promise<WarehouseLifecycleTransitionResult> {
    const targetRes = validateWarehouseLifecycleStatus(input.targetStatus, 'targetStatus');
    const requiredPermission =
      targetRes.valid && targetRes.value === WarehouseLifecycleStatus.Inactive
        ? WAREHOUSE_PERMISSIONS.DEACTIVATE
        : WAREHOUSE_PERMISSIONS.UPDATE;

    const auth = this.authorize(ctx, requiredPermission, true);
    if (!auth.ok) return Object.freeze({ ...auth, persisted: false as const });

    if (!targetRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: targetRes.code,
        message: targetRes.message,
        persisted: false,
      });
    }

    if (
      typeof input.expectedVersion !== 'number' ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1
    ) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: WarehouseErrorCode.ValidationError,
        message: 'expectedVersion must be a positive integer (>= 1).',
        persisted: false,
      });
    }

    const existing = await this.repository.getWarehouseById(auth.tenantId, input.warehouseId);
    if (!existing.ok) {
      if (existing.status === 'not_found') {
        return Object.freeze({
          ok: false,
          status: 'not_found',
          code: existing.code,
          message: existing.message,
          persisted: false,
        });
      }
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: existing.code,
        message: existing.message,
        persisted: false,
      });
    }

    const currentStatus = existing.data.lifecycle.status;
    if (existing.data.lifecycle.version !== input.expectedVersion) {
      return Object.freeze({
        ok: false,
        status: 'conflict',
        code: 'VERSION_CONFLICT',
        message: `Expected warehouse version ${input.expectedVersion}, found ${existing.data.lifecycle.version}.`,
        persisted: false,
      });
    }

    if (currentStatus === targetRes.value) {
      return Object.freeze({
        ok: false,
        status: 'unsupported_transition',
        code: 'WAREHOUSE_NOOP_TRANSITION',
        message: `Warehouse "${input.warehouseId}" is already in status "${currentStatus}".`,
        persisted: false,
        currentStatus,
        requestedStatus: targetRes.value,
      });
    }

    if (
      currentStatus === WarehouseLifecycleStatus.Active &&
      targetRes.value === WarehouseLifecycleStatus.Inactive
    ) {
      return Object.freeze({
        ok: false,
        status: 'blocked',
        code: 'DEACTIVATION_CLEARANCE_UNAVAILABLE',
        message:
          'Warehouse deactivation is blocked: authoritative inventory, reservation, and pending-operation clearance is unavailable. Caller-supplied clearance evidence is ignored.',
        persisted: false,
        currentStatus,
        requestedStatus: targetRes.value,
      });
    }

    return Object.freeze({
      ok: false,
      status: 'unsupported_transition',
      code: 'REACTIVATION_POLICY_UNAPPROVED',
      message:
        'Warehouse reactivation (inactive -> active) is not permitted without an approved owner policy.',
      persisted: false,
      currentStatus,
      requestedStatus: targetRes.value,
    });
  }
}
