import type { ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import type { ApiErrorEnvelope } from '../lib/dto.js';
import { AppError, TooManyRequestsError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { AppEnv } from '../types/hono.js';

/**
 * Global Zero-Leak error handler.
 * - Operational AppErrors return structured error codes & safe messages.
 * - Zod validation errors return clean field-level messages.
 * - Unexpected / database errors are logged internally and masked as 500 INTERNAL_ERROR
 *   so SQL queries, schema names, or stack traces never leak to clients.
 */
export const globalErrorHandler: ErrorHandler<AppEnv> = (err, c) => {
  const requestId = c.get('requestId');

  if (err instanceof AppError) {
    if (err instanceof TooManyRequestsError) {
      c.header('Retry-After', String(err.retryAfterSeconds));
    }

    const body: ApiErrorEnvelope = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        requestId,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    return c.json(body, err.statusCode);
  }

  if (err instanceof ZodError) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of err.issues) {
      const path = issue.path.join('.') || '_root';
      if (!fieldErrors[path]) {
        fieldErrors[path] = [];
      }
      fieldErrors[path].push(issue.message);
    }

    const body: ApiErrorEnvelope = {
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        requestId,
        details: { fields: fieldErrors },
      },
    };
    return c.json(body, 400);
  }

  if (err instanceof HTTPException) {
    const body: ApiErrorEnvelope = {
      success: false,
      error: {
        code: 'HTTP_ERROR',
        message: err.message || 'Request error',
        requestId,
      },
    };
    return c.json(body, err.status);
  }

  // Unexpected internal error: log full context server-side, return generic masked error to client
  logger.error(
    {
      err,
      requestId,
      method: c.req.method,
      path: c.req.path,
    },
    'Unhandled application error',
  );

  const body: ApiErrorEnvelope = {
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
      requestId,
    },
  };
  return c.json(body, 500);
};

export const notFoundHandler: NotFoundHandler<AppEnv> = (c) => {
  const body: ApiErrorEnvelope = {
    success: false,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `Route ${c.req.method} ${c.req.path} not found`,
      requestId: c.get('requestId'),
    },
  };
  return c.json(body, 404);
};
