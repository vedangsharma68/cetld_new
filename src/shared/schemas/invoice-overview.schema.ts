import { z } from "zod";

export const invoiceOverviewInput = z.object({ workspaceId: z.uuid() });

const total = z.string().regex(/^\d+(\.\d{1,2})?$/);
export const invoiceOverviewSchema = z.object({
  defaultCurrency: z.string().regex(/^[A-Z]{3}$/),
  timezone: z.string(),
  openBalanceCount: z.number().int().nonnegative(),
  currencies: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      outstanding: total,
      outstandingCount: z.number().int(),
      overdue: total,
      overdueCount: z.number().int(),
      drafts: total,
      dueSoon: total,
      collected: total,
      collectedThisMonth: total,
    }),
  ),
});
export type InvoiceOverview = z.infer<typeof invoiceOverviewSchema>;
