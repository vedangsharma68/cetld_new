import { z } from "zod";
import { SUPPORTED_TWO_DECIMAL_CURRENCIES } from "../../../currency-contract.mjs";
export const businessSettingsQuerySchema = z
  .object({ workspaceId: z.uuid() })
  .strict();
export const businessSettingsFields = z
  .object({
    businessName: z.string().trim().min(1).max(160),
    defaultCurrency: z.enum(SUPPORTED_TWO_DECIMAL_CURRENCIES),
    defaultTimezone: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: value });
          return /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value);
        } catch {
          return false;
        }
      }, "Enter a valid time zone, such as Asia/Kolkata"),
  })
  .strict();
export const updateBusinessSettingsSchema = businessSettingsFields.extend({
  workspaceId: z.uuid(),
});
export type BusinessSettingsFields = z.infer<typeof businessSettingsFields>;
export type UpdateBusinessSettingsInput = z.infer<
  typeof updateBusinessSettingsSchema
>;
export const businessSettingsViewSchema = z.object({
  workspaceId: z.uuid(),
  canEdit: z.boolean(),
  settings: z
    .object({
      businessName: z.string().nullable(),
      defaultCurrency: z.string(),
      defaultTimezone: z.string(),
    })
    .nullable(),
  aiSettings: z
    .object({ primaryModel: z.string(), fallbackModel: z.string().nullable() })
    .nullable(),
});
export type BusinessSettingsView = z.infer<typeof businessSettingsViewSchema>;
