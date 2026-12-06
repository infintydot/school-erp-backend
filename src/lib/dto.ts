import type { z } from 'zod';

/**
 * Zero-Leak DTO serializer.
 * Parses arbitrary database rows through a strict Zod output schema,
 * automatically stripping any unexpected/internal/sensitive columns
 * (e.g., passwordHash, internal flags, fee balances) before serialization.
 */
export function toDto<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  data: unknown,
): z.output<TSchema> {
  return schema.parse(data);
}

/**
 * Serializes an array of database records through a strict DTO schema.
 */
export function toDtoList<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  rows: readonly unknown[],
): Array<z.output<TSchema>> {
  return rows.map((row) => schema.parse(row));
}

export interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: Record<string, unknown>;
  };
}

export function okResponse<T>(
  data: T,
  meta?: Record<string, unknown>,
): ApiSuccessEnvelope<T> {
  return meta ? { success: true, data, meta } : { success: true, data };
}
