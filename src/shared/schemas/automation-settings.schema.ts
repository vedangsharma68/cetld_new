import { z } from "zod";
import { sanitizeReminderTemplate } from "../../../automation/preferences.mjs";
import {
  OWNER_BOT_LANGUAGE_OPTIONS,
  normalizeOwnerServiceReplyText,
} from "../../../automation/whatsapp/bot-preferences.mjs";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const text = (max: number, multiline = false) =>
  z
    .string()
    .max(max)
    .refine(
      (value) =>
        !Array.from(value).some((char) => {
          const code = char.charCodeAt(0);
          return (
            code === 127 ||
            (code < 32 && !(multiline && "\n\r\t".includes(char)))
          );
        }),
      "Unsupported control character",
    )
    .transform((value) => value.trim().replace(/\s+/g, " "));

export const followUpSettingsSchema = z
  .object({
    tone: z.enum(["professional", "gentle", "relaxed", "firm"]),
    templateButtons: z.boolean(),
    firstReminderDays: z.number().int().min(0).max(90),
    cadenceDays: z.number().int().min(1).max(90),
    maxReminders: z.number().int().min(1).max(20),
    allowedWeekdays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
    contactStart: clock,
    contactEnd: clock,
    escalation: z.enum(["manual_review", "pause"]),
    pauseOnReply: z.boolean(),
    stopOnPayment: z.literal(true),
    dailySummary: z.boolean(),
    reminderTemplate: z
      .string()
      .max(1000)
      .transform((value, context) => {
        try {
          return sanitizeReminderTemplate(value);
        } catch {
          context.addIssue({
            code: "custom",
            message:
              "Enter valid reminder text and use only the listed tokens.",
          });
          return z.NEVER;
        }
      }),
  })
  .strict()
  .refine(({ contactStart, contactEnd }) => contactStart < contactEnd, {
    message: "Contact end must be after contact start on the same day.",
    path: ["contactEnd"],
  });

export const ownerReplySettingsSchema = z
  .object({
    assistantName: text(50).pipe(z.string().min(1)),
    tone: z.enum(["concise", "friendly", "formal"]),
    language: z
      .string()
      .refine(
        (value) =>
          OWNER_BOT_LANGUAGE_OPTIONS.some((option) => option.value === value),
        "Choose a supported reply language",
      ),
    replyLength: z.enum(["short", "balanced", "detailed"]),
    confirmationMode: z.enum(["direct", "buttons"]),
    serviceReplySignature: text(120).transform((value) =>
      normalizeOwnerServiceReplyText(value).slice(0, 120),
    ),
    customInstruction: text(500, true),
  })
  .strict();

export const updateAutomationSettingsSchema = z.discriminatedUnion("kind", [
  z
    .object({
      workspaceId: z.uuid(),
      kind: z.literal("followUp"),
      settings: followUpSettingsSchema,
    })
    .strict(),
  z
    .object({
      workspaceId: z.uuid(),
      kind: z.literal("ownerReply"),
      settings: ownerReplySettingsSchema,
    })
    .strict(),
]);
export type FollowUpSettings = z.infer<typeof followUpSettingsSchema>;
export type OwnerReplySettings = z.infer<typeof ownerReplySettingsSchema>;
export type AutomationSettingsUpdate = z.infer<
  typeof updateAutomationSettingsSchema
>;
export type AutomationSettingsView = {
  followUp: FollowUpSettings | null;
  ownerReply: OwnerReplySettings;
  timezone: string;
  businessNamed: boolean;
  ownerNumberOnFile: boolean;
};
export type AutomationSettingsResult = {
  settings: AutomationSettingsView;
  mayStillArrive: boolean;
};
