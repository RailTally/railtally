// Errors that business rules raise. Each has a stable `code` that the server maps to an
// HTTP status and the UI maps to a message, so callers never parse error text.

import type { Message, MessageKey, MessageParams } from './messages.ts';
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
  /** The message's key in locales/<language>/core.json, so a screen can show it in its own language. */
  readonly messageKey: MessageKey | undefined;
  readonly params: MessageParams | undefined;

  /** `message` is a `msg(...)` (translatable); a plain string only for developer-facing errors. */
  constructor(code: CoreErrorCode, message: Message | string, details?: Record<string, unknown>) {
    super(typeof message === 'string' ? message : message.text);
    this.code = code;
    this.details = details;
    this.messageKey = typeof message === 'string' ? undefined : message.key;
    this.params = typeof message === 'string' ? undefined : message.params;
  }
}

export const isCoreError = (err: unknown): err is CoreError => err instanceof CoreError;
