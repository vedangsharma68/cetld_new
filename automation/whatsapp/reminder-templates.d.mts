export type ReminderTemplate = {
  readonly name: string;
  readonly language: string;
  readonly body: string;
  readonly revision: string;
  readonly status: "APPROVED";
  readonly category: "UTILITY";
  readonly parameterCount: number;
};
export function selectInvoiceReminderTemplate(preferences?: {
  tone?: "gentle" | "relaxed" | "firm" | "professional";
}): ReminderTemplate | undefined;
export function matchesApprovedReminderTemplate(
  actual: unknown,
  entry: ReminderTemplate,
): boolean;
export function buildReminderTemplate(
  entry: ReminderTemplate,
  parameters: string[],
): {
  body: string;
  template: {
    name: string;
    language: { code: string };
    components: {
      type: "body";
      parameters: { type: "text"; text: string }[];
    }[];
  };
};
