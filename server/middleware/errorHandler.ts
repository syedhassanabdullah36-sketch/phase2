/**
 * Centralized Express error and 404 handlers matching shared ApiError contract.
 * Never exposes stack traces or internal infrastructure details to clients.
 */

import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ApiErrorCode } from '../../src/shared/api.ts';
import { sendError } from './requestContext.ts';

export const apiNotFoundHandler: RequestHandler = (req, res) => {
  sendError(req, res, 404, ApiErrorCode.NotFound, `API route not found: ${req.method} ${req.path}`);
};

export const globalErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const isSyntaxError =
    err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400;

  if (isSyntaxError) {
    sendError(req, res, 400, ApiErrorCode.BadRequest, 'Malformed JSON request body.');
    return;
  }

  const isPayloadTooLarge =
    typeof err === 'object' &&
    err !== null &&
    ((err as { type?: string }).type === 'entity.too.large' ||
      (err as { status?: number }).status === 413);

  if (isPayloadTooLarge) {
    sendError(req, res, 413, ApiErrorCode.BadRequest, 'Request payload exceeds maximum allowed size.');
    return;
  }

  console.error('[DISTROVA] Unhandled request error:', {
    requestId: req.distrovaContext?.requestId,
    method: req.method,
    path: req.path,
    errorName: err instanceof Error ? err.name : 'UnknownError',
  });

  sendError(
    req,
    res,
    500,
    ApiErrorCode.InternalError,
    'An unexpected server error occurred.',
  );
};
