export const REMINDER_TOKENS: readonly string[];
export function insertReminderToken(
  textarea: HTMLTextAreaElement | null,
  token: string,
): boolean;
export function mergeFollowUpPreferences(
  current: unknown,
  patch: object,
): Record<string, unknown>;
