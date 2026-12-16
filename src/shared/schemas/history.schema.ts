import { z } from "zod";

const historyKinds = [
  "invoice_added",
  "payment_recorded",
  "payment_reversed",
  "reminder_approved",
] as const;
const cursorSchema = z.object({
  at: z.iso.datetime(),
  kind: z.enum(historyKinds),
  id: z.uuid(),
});
export const historyFiltersSchema = z
  .object({
    workspaceId: z.uuid(),
    pageSize: z.coerce.number().int().min(1).max(50).default(25),
    before: z
      .string()
      .max(110)
      .transform((value) => {
        const [at, kind, id, extra] = value.split("|");
        return extra === undefined ? { at, kind, id } : {};
      })
      .pipe(cursorSchema)
      .optional(),
  })
  .strict();

export type HistoryFilters = z.infer<typeof historyFiltersSchema>;
export type HistoryKind = (typeof historyKinds)[number];
export type HistoryPage<T> = { entries: T[]; nextCursor: string | null };
export type ActivityEntry = {
  id: string;
  kind: HistoryKind;
  occurredAt: string;
  invoiceNumber: string | null;
  customerName: string | null;
  currency: string | null;
  amount: string | null;
};
export type PaymentEntry = {
  id: string;
  occurredAt: string;
  invoiceNumber: string | null;
  customerName: string | null;
  currency: string;
  amount: string;
  reference: string | null;
  reversedAt: string | null;
  netAmount: string;
};
