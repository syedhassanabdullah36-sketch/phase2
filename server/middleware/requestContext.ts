/**
 * Request correlation, tenant-context, idempotency, and CORS helpers.
 */

import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { API_VERSION, HTTP_HEADERS } from '../../src/shared/constants.ts';
import { ApiErrorCode, type ApiError, type ApiMeta, type ApiSuccess } from '../../src/shared/api.ts';
import type { TenantContext } from '../../src/shared/security.ts';

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

export interface RequestContext {
  readonly requestId: string;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
  readonly tenant?: TenantContext;
}

declare module 'express-serve-static-core' {
  interface Request {
    distrovaContext?: RequestContext;
  }
}

function sanitizeHeaderToken(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function buildApiMeta(req: Request): ApiMeta {
  const ctx = req.distrovaContext;
  return {
    requestId: ctx?.requestId ?? 'unknown',
    timestamp: new Date().toISOString(),
    apiVersion: API_VERSION,
    ...(ctx?.tenant ? { tenantId: ctx.tenant.tenantId } : {}),
  };
}

export function sendSuccess<TData>(
  req: Request,
  res: Response,
  data: TData,
  statusCode = 200,
): void {
  const body: ApiSuccess<TData> = {
    ok: true,
    data,
    meta: buildApiMeta(req),
  };
  res.status(statusCode).json(body);
}

export function sendError(
  req: Request,
  res: Response,
  statusCode: number,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): void {
  const body: ApiError = {
    ok: false,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
    meta: buildApiMeta(req),
  };
  res.status(statusCode).json(body);
}

export const attachRequestContext: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const requestId =
    sanitizeHeaderToken(req.header(HTTP_HEADERS.REQUEST_ID)) ?? crypto.randomUUID();
  const correlationId =
    sanitizeHeaderToken(req.header(HTTP_HEADERS.CORRELATION_ID)) ?? requestId;
  const idempotencyKey = sanitizeHeaderToken(req.header(HTTP_HEADERS.IDEMPOTENCY_KEY));
  const tenantId = sanitizeHeaderToken(req.header(HTTP_HEADERS.TENANT_ID));

  req.distrovaContext = {
    requestId,
    correlationId,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(tenantId
      ? {
          tenant: {
            tenantId,
            isolationMode: 'strict_row_scoped',
            source: 'header_unverified',
          },
        }
      : {}),
  };

  res.setHeader(HTTP_HEADERS.REQUEST_ID, requestId);
  res.setHeader(HTTP_HEADERS.CORRELATION_ID, correlationId);
  next();
};

/**
 * Strict allowlist-based CORS middleware. Never emits wildcard origin headers.
 */
export function createCorsMiddleware(allowedOrigins: readonly string[]): RequestHandler {
  const allowSet = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('origin');
    if (origin && allowSet.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        `Content-Type, Authorization, ${HTTP_HEADERS.REQUEST_ID}, ${HTTP_HEADERS.TENANT_ID}, ${HTTP_HEADERS.IDEMPOTENCY_KEY}, ${HTTP_HEADERS.CORRELATION_ID}`,
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

/**
 * Fail-closed tenant boundary check for future domain endpoints.
 * NOTE: Header values are marked unverified until auth middleware is wired.
 */
export const requireTenantContext: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!req.distrovaContext?.tenant?.tenantId) {
    sendError(
      req,
      res,
      400,
      ApiErrorCode.TenantRequired,
      `Missing or invalid ${HTTP_HEADERS.TENANT_ID} header.`,
    );
    return;
  }
  next();
};

/**
 * Fail-closed idempotency key check for future mutating endpoints.
 */
export const requireIdempotencyKey: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!req.distrovaContext?.idempotencyKey) {
    sendError(
      req,
      res,
      400,
      ApiErrorCode.IdempotencyRequired,
      `Missing or invalid ${HTTP_HEADERS.IDEMPOTENCY_KEY} header for state-mutating request.`,
    );
    return;
  }
  next();
};
