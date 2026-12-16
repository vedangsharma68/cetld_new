export function sanitizeReminderTemplate(value: string): string;
export function normalizeFollowUpPreferences(
  raw?: unknown,
  timezone?: string,
): {
  tone: string;
  templateButtons: boolean;
  firstReminderDays: number;
  cadenceDays: number;
  maxReminders: number;
  weekdays: number[];
  hoursStart: string;
  hoursEnd: string;
  escalation: string;
  pauseOnReply: boolean;
  stopOnPayment: true;
  reminderTemplate: string;
  dailySummary: boolean;
};
