import { sanitizeString } from './sanitize.util';

/**
 * Sanitizes user-provided text and enforces a maximum length.
 * Used for review comments and vendor replies.
 */
export function sanitizeText(text: string, maxLength: number): string {
  const sanitized = sanitizeString(text.trim());
  return sanitized.slice(0, maxLength);
}
