import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  protectedAccountingHandoff,
  type ProtectedAccounting,
} from "@/server/modules/workers/protected-accounting";
import type { InvoiceAccountingIntent } from "@/server/modules/workers/invoice-effects";

it("requires the protected capture receipt, pinned account and exact committed decimal", async () => {
  const workspaceId = randomUUID();
  const intent: InvoiceAccountingIntent = {
    workspaceId,
    invoiceId: randomUUID(),
    ownerId: randomUUID(),
    customerId: randomUUID(),
    approvalId: randomUUID(),
    expectedFacts: "a".repeat(64),
    invoiceNumber: "SYNTH-1",
    amount: "51203.01",
    currency: "INR",
    issueDate: "2026-11-01",
    dueDate: "2026-12-01",
    updatedAt: "2026-11-01T00:00:01.123456Z",
    automationVersion: "9007199254740993",
    hasStructuredAmounts: false,
    binding: {
      workspaceId,
      accountId: "90001",
      epochId: randomUUID(),
      region: "in",
    },
    customer: { name: "Synthetic", email: null, phone: null },
  };
  let captured = false;
  let capturedAmount: number = 51203.01;
  const runNewZohoExportProtocol = vi.fn<
    ProtectedAccounting["runNewZohoExportProtocol"]
  >(async ({ row }) => ({
    originCaptured: captured,
    row: {
      ...row,
      total_amount: capturedAmount,
      external_provider: "zoho_books",
      external_invoice_id: "99001",
    },
    sync: { status: "synced", provider: "zoho_books", externalId: "99001" },
  }));
  const handoff = protectedAccountingHandoff({ runNewZohoExportProtocol });
  await expect(
    handoff({ ...intent, hasStructuredAmounts: true }),
  ).resolves.toBe("review");
  await expect(
    handoff({ ...intent, amount: "9007199254740993.01" }),
  ).resolves.toBe("review");
  expect(runNewZohoExportProtocol).not.toHaveBeenCalled();
  await expect(handoff(intent)).resolves.toBe("review");
  captured = true;
  capturedAmount = 51203.02;
  await expect(handoff(intent)).resolves.toBe("review");
  capturedAmount = 51203.01;
  await expect(handoff(intent)).resolves.toBe("verified");
  expect(runNewZohoExportProtocol).toHaveBeenLastCalledWith(
    expect.objectContaining({
      userId: intent.ownerId,
      workspaceId,
      expectedConnection: {
        accountId: "90001",
        epochId: intent.binding.epochId,
        region: "in",
      },
      row: expect.objectContaining({
        total_amount: "51203.01",
        updated_at: intent.updatedAt,
        automation_version: intent.automationVersion,
      }),
    }),
  );
});
