import "server-only";
import { z } from "zod";
import { exactMoneySchema } from "@/shared/schemas/exact-money";
import { isSupportedCurrency } from "../../../../currency-contract.mjs";

export type InvoiceRequest =
  | {
      action:
        | "status"
        | "settle"
        | "pause"
        | "reminder"
        | "accounting"
        | "delete"
        | "restore"
        | "reopen";
    }
  | { action: "date"; date: string }
  | { action: "total" | "payment"; amount: string; currency: string };
export type InvoiceCommand =
  | {
      kind: "invoice_command";
      request: InvoiceRequest;
      number?: string;
      contextId?: string;
    }
  | {
      kind: "invoice_decision";
      accepted: boolean;
      contextId: string;
      confirmation: string;
    }
  | {
      kind: "reminder_reply";
      response: "reported_paid" | "need_more_time";
      contextId: string;
    };

const number = "([a-z0-9][a-z0-9/_.-]{0,99})";
const target = `(?:invoice ${number}|this invoice)`;
const patterns = {
  status: new RegExp(
    `^(?:invoice status ${number}|status of this invoice)$`,
    "i",
  ),
  settle: new RegExp(`^mark ${target} paid$`, "i"),
  pause: new RegExp(`^pause reminders for ${target}$`, "i"),
  reminder: new RegExp(`^preview reminder for ${target}$`, "i"),
  accounting: new RegExp(`^prepare accounting export for ${target}$`, "i"),
  delete: new RegExp(`^delete ${target}$`, "i"),
  restore: new RegExp(`^restore ${target}$`, "i"),
  reopen: new RegExp(`^reopen ${target}$`, "i"),
} as const;
const date = new RegExp(
  `^set due date for ${target} to (\\d{4}-\\d{2}-\\d{2})$`,
  "i",
);
const amount = new RegExp(
  `^(set total|record payment) ([0-9.]+) ([A-Z]{3}) for ${target}$`,
  "i",
);

export function fixtureInvoiceCommand(
  text: string,
  contextId?: string,
): InvoiceCommand | null {
  for (const [action, pattern] of Object.entries(patterns)) {
    const match = pattern.exec(text);
    if (match && (match[1] || contextId))
      return {
        kind: "invoice_command",
        request: { action: action as keyof typeof patterns },
        number: match[1],
        contextId,
      };
  }
  const dateMatch = date.exec(text);
  if (
    dateMatch &&
    (dateMatch[1] || contextId) &&
    z.iso.date().safeParse(dateMatch[2]).success
  )
    return {
      kind: "invoice_command",
      request: { action: "date", date: dateMatch[2] },
      number: dateMatch[1],
      contextId,
    };
  const amountMatch = amount.exec(text);
  if (
    !amountMatch ||
    (!amountMatch[4] && !contextId) ||
    !exactMoneySchema.safeParse(amountMatch[2]).success
  )
    return null;
  const currency = amountMatch[3].toUpperCase();
  if (!isSupportedCurrency(currency)) return null;
  return {
    kind: "invoice_command",
    request: {
      action:
        amountMatch[1].toLowerCase() === "set total" ? "total" : "payment",
      amount: amountMatch[2],
      currency,
    },
    number: amountMatch[4],
    contextId,
  };
}

export function fixtureReminderReply(
  text: string,
  contextId: string,
): InvoiceCommand | null {
  if (/^(?:i(?: have|'ve)? paid|already paid)[.!]?$/i.test(text))
    return { kind: "reminder_reply", response: "reported_paid", contextId };
  if (/^(?:i )?need more time[.!]?$/i.test(text))
    return { kind: "reminder_reply", response: "need_more_time", contextId };
  return null;
}

export function fixtureContextId(contextId?: string) {
  return (
    /^fixture-wamid\.([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(
      contextId ?? "",
    )?.[1] ?? null
  );
}
