/**
 * DISTROVA — P6.17: Read-Only Sales Command Centre API Router.
 *
 * Mounted at `/api/sales-command-centre` inside `server/app.ts`.
 *
 * SECURITY & FAIL-CLOSED BOUNDARIES:
 * - Zero database/ORM/SQL access; zero writes or financial/inventory posting.
 * - Defaults fail-closed (`401` when `resolvePrincipal` is absent or returns null).
 * - Requires server-verified `auth_token` TenantContext and `ORDER_READ`.
 * - Rejects client-supplied `tenantId` query parameters (`403`).
 * - Rejects all mutating methods (`405` Method Not Allowed).
 * - Live read endpoints return `501` with explicit `UNAVAILABLE` indicators
 *   (never fabricated figures or zeros masquerading as data).
 */

import { Router, type Request, type Response } from 'express';
import { ApiErrorCode } from '../../src/shared/api.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_PROVISIONAL_PERMISSIONS,
  type P6OwnerDecisionId,
} from '../../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
} from '../../src/shared/security.ts';
import { sendError, sendSuccess } from '../middleware/requestContext.ts';
import type { PrincipalResolver } from '../modules/core-distribution/catalogue/router.ts';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  SALES_COMMAND_CENTRE_VERSION,
} from './salesCommandCentre.ts';

export interface SalesCommandCentreRouterOptions {
  readonly resolvePrincipal?: PrincipalResolver;
  readonly resolveTenantContext?: (
    req: Request,
    principal: AuthPrincipal,
  ) => TenantContext | null | Promise<TenantContext | null>;
}

export interface SalesCommandCentreStatusPayload {
  readonly moduleVersion: typeof SALES_COMMAND_CENTRE_VERSION;
  readonly isReadOnly: true;
  readonly liveDatabaseBacked: false;
  readonly realPostgresVerified: false;
  readonly stockAvailabilityAuthority: 'P3.3_STOCK_LEDGER';
  readonly receivablesAuthority: 'ar_ledger_only';
  readonly aiMutationAllowed: false;
  readonly financialPostingEnabled: false;
  readonly inventoryPostingEnabled: false;
  readonly sources: {
    readonly orders: 'UNAVAILABLE';
    readonly credit: 'UNAVAILABLE';
    readonly warehouses: 'UNAVAILABLE';
    readonly invoices: 'UNAVAILABLE';
    readonly offlineSync: 'UNAVAILABLE';
  };
  readonly openPolicyGates: readonly P6OwnerDecisionId[];
  readonly unavailableReason: string;
}

function getOpenGates(): readonly P6OwnerDecisionId[] {
  return (Object.keys(P6_OWNER_DECISION_REGISTER) as P6OwnerDecisionId[])
    .filter((id) => P6_OWNER_DECISION_REGISTER[id]?.status === 'UNRESOLVED_POLICY_REQUIRED')
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const CANONICAL_POSITIVE_INT_PATTERN = /^[1-9][0-9]{0,8}$/;

function parseBoundedPositiveInt(raw: unknown, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !CANONICAL_POSITIVE_INT_PATTERN.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function parseBoundedPagination(req: Request): { readonly ok: true; readonly page: number; readonly pageSize: number } | { readonly ok: false; readonly message: string } {
  const page = parseBoundedPositiveInt(req.query.page, 1);
  const pageSize = parseBoundedPositiveInt(req.query.pageSize, DEFAULT_PAGE_SIZE);
  if (page === null || pageSize === null || pageSize > MAX_PAGE_SIZE) {
    return {
      ok: false,
      message: `Pagination requires canonical positive integer page >= 1 and 1 <= pageSize <= ${MAX_PAGE_SIZE}.`,
    };
  }
  return { ok: true, page, pageSize };
}

export function createSalesCommandCentreRouter(
  options: SalesCommandCentreRouterOptions = {},
): Router {
  const router = Router();

  const authorizeRead = async (
    req: Request,
    res: Response,
  ): Promise<{ readonly principal: AuthPrincipal; readonly tenantContext: TenantContext } | null> => {
    const hasClientTenantParam = Object.keys(req.query).some((key) => {
      const normalized = key.toLowerCase();
      return normalized === 'tenantid' || normalized === 'tenant_id';
    });
    if (hasClientTenantParam) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Client-supplied tenant identifiers are forbidden; tenant scope comes solely from verified server authentication.',
      );
      return null;
    }

    if (!options.resolvePrincipal) {
      sendError(
        req,
        res,
        401,
        ApiErrorCode.Unauthorized,
        'Verified authentication resolver is not configured (fail closed).',
      );
      return null;
    }

    let principal: AuthPrincipal | null = null;
    try {
      principal = await options.resolvePrincipal(req);
    } catch {
      sendError(req, res, 401, ApiErrorCode.Unauthorized, 'Authentication verification failed.');
      return null;
    }

    if (!principal) {
      sendError(req, res, 401, ApiErrorCode.Unauthorized, 'Authentication required.');
      return null;
    }

    const tenantContext: TenantContext | null = options.resolveTenantContext
      ? await options.resolveTenantContext(req, principal)
      : {
          tenantId: principal.tenantId,
          isolationMode: 'strict_row_scoped',
          source: 'auth_token',
        };

    if (
      !tenantContext ||
      tenantContext.source !== 'auth_token' ||
      tenantContext.isolationMode !== 'strict_row_scoped' ||
      tenantContext.tenantId !== principal.tenantId
    ) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
      );
      return null;
    }

    if (principal.actorKind === ActorKind.AiAgent) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'AI actors hold NONE authority on CoreDistribution and cannot access sales command centre endpoints (NO_AI).',
      );
      return null;
    }

    const guard = evaluateGovernanceGuard({
      principal,
      targetTenantId: tenantContext.tenantId,
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_READ,
      isStateMutating: false,
    });

    if (!guard.allowed) {
      sendError(req, res, 403, ApiErrorCode.Forbidden, guard.reason);
      return null;
    }

    return { principal, tenantContext };
  };

  // Block any non-GET mutating request strictly (read-only API boundary)
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(
        req,
        res,
        405,
        ApiErrorCode.BadRequest,
        'Sales command centre endpoints are strictly read-only.',
      );
      return;
    }
    next();
  });

  router.get('/status', async (req, res) => {
    const auth = await authorizeRead(req, res);
    if (!auth) return;

    const payload: SalesCommandCentreStatusPayload = {
      moduleVersion: SALES_COMMAND_CENTRE_VERSION,
      isReadOnly: true,
      liveDatabaseBacked: false,
      realPostgresVerified: false,
      stockAvailabilityAuthority: 'P3.3_STOCK_LEDGER',
      receivablesAuthority: 'ar_ledger_only',
      aiMutationAllowed: false,
      financialPostingEnabled: false,
      inventoryPostingEnabled: false,
      sources: {
        orders: 'UNAVAILABLE',
        credit: 'UNAVAILABLE',
        warehouses: 'UNAVAILABLE',
        invoices: 'UNAVAILABLE',
        offlineSync: 'UNAVAILABLE',
      },
      openPolicyGates: getOpenGates(),
      unavailableReason:
        'Live PostgreSQL read models and durable P6 persistence are not connected (RC-DB-01 / RC-IDEM-01). No fabricated figures are returned.',
    };

    sendSuccess(req, res, payload, 200);
  });

  for (const path of ['/overview', '/orders', '/credit', '/fulfilment', '/exceptions']) {
    router.get(path, async (req, res) => {
      const auth = await authorizeRead(req, res);
      if (!auth) return;

      const pg = parseBoundedPagination(req);
      if (!pg.ok) {
        sendError(req, res, 400, ApiErrorCode.BadRequest, pg.message);
        return;
      }

      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        `Live read-model data for ${path} is UNAVAILABLE until authoritative PostgreSQL persistence is connected (RC-DB-01). Zero values are never substituted for missing data.`,
        {
          availability: 'UNAVAILABLE',
          liveDatabaseBacked: false,
          page: pg.page,
          pageSize: pg.pageSize,
        },
      );
    });
  }

  return router;
}
