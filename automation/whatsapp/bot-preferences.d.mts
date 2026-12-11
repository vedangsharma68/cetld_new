export const OWNER_BOT_LANGUAGE_OPTIONS: readonly Readonly<{
  value: string;
  label: string;
}>[];
export function normalizeOwnerServiceReplyText(value: unknown): string;
export function normalizeOwnerBotPreferences(value: unknown): {
  assistantName: string;
  tone: string;
  language: string;
  replyLength: string;
  confirmationMode: string;
  serviceReplySignature: string;
  customInstruction: string;
};
