import { z } from "zod";
import { createInvoiceSchema } from "./invoices.schema";

export const assistantDraftFields = createInvoiceSchema
  .omit({ workspaceId: true, customerId: true, issueDate: true })
  .extend({
    amount: createInvoiceSchema.shape.amount.refine(
      (amount) => !/^0(?:\.0{1,2})?$/.test(amount),
      "Enter a positive amount",
    ),
  });

export const assistantProposalInput = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("prepare"),
      workspaceId: z.uuid(),
      requestId: z.uuid(),
      draft: assistantDraftFields,
    })
    .strict(),
  z
    .object({
      action: z.literal("plan"),
      workspaceId: z.uuid(),
      requestId: z.uuid(),
      message: z.string().trim().min(1).max(1000),
    })
    .strict(),
  z
    .object({
      action: z.literal("confirm"),
      workspaceId: z.uuid(),
      proposalId: z.uuid(),
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancel"),
      workspaceId: z.uuid(),
      proposalId: z.uuid(),
    })
    .strict(),
]);
export type AssistantDraft = z.infer<typeof assistantDraftFields>;
export type AssistantProposalInput = z.infer<typeof assistantProposalInput>;
export type AssistantProposal = {
  id: string;
  draft: AssistantDraft;
  source: "form" | "model";
  state: "pending" | "confirmed" | "cancelled" | "expired";
  invoiceId: string | null;
  createdAt: string;
  expiresAt: string;
};
