import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class AppError extends Error {
  public readonly statusCode: ContentfulStatusCode;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly isOperational: boolean;

  constructor(params: {
    message: string;
    statusCode: ContentfulStatusCode;
    code: string;
    details?: Record<string, unknown>;
    isOperational?: boolean;
  }) {
    super(params.message);
    this.name = this.constructor.name;
    this.statusCode = params.statusCode;
    this.code = params.code;
    this.details = params.details;
    this.isOperational = params.isOperational ?? true;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', details?: Record<string, unknown>) {
    super({ message, statusCode: 400, code: 'BAD_REQUEST', details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super({ message, statusCode: 401, code: 'UNAUTHORIZED' });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to access this resource') {
    super({ message, statusCode: 403, code: 'FORBIDDEN' });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super({ message, statusCode: 404, code: 'NOT_FOUND' });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource already exists') {
    super({ message, statusCode: 409, code: 'CONFLICT' });
  }
}

export class TenantSuspendedError extends AppError {
  constructor(message = 'School workspace is currently suspended. Please contact support.') {
    super({ message, statusCode: 403, code: 'TENANT_SUSPENDED' });
  }
}

export class FeatureDisabledError extends AppError {
  constructor(featureKey: string) {
    super({
      message: `Feature '${featureKey}' is not enabled for this school`,
      statusCode: 403,
      code: 'FEATURE_DISABLED',
    });
  }
}

export class TooManyRequestsError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message = 'Too many requests. Please slow down.') {
    super({ message, statusCode: 429, code: 'TOO_MANY_REQUESTS' });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service is not configured or temporarily unavailable') {
    super({ message, statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
  }
}
