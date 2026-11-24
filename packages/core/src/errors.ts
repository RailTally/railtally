// Errors that business rules raise. Each has a stable `code` that the server maps to an
// HTTP status and the UI maps to a message, so callers never parse error text.

export type CoreErrorCode =
  | 'validation_failed'
  | 'not_found'
  | 'name_taken'
  | 'version_conflict'
  | 'merge_invalid'
  | 'forbidden';

export class CoreError extends Error {
  override name = 'CoreError';
  readonly code: CoreErrorCode;
  /** Extra, safe-to-show detail (field errors, the conflicting row's id…). */
  readonly details: Record<string, unknown> | undefined;

  constructor(code: CoreErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const isCoreError = (err: unknown): err is CoreError => err instanceof CoreError;
