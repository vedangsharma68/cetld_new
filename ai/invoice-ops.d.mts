type ValidatedInvoice<Amount> = {
  invoiceNumber: string;
  clientName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  clientPhoneRaw: string | null;
  invoiceDate: string;
  dueDate: string | null;
  subtotal: Amount | null;
  tax: Amount | null;
  total: Amount;
  outstanding: Amount;
  currency: string;
  notes: string | null;
  lineItems: {
    description: string;
    quantity: number | null;
    unitPrice: number | null;
    amount: number | null;
  }[];
  alreadyPaid: boolean;
  direction: "receivable" | "payable";
};

export const INVOICE_MONEY_NUMBER_LIMIT: number;

export function validateAssistantInvoice(value: unknown): ValidatedInvoice<number>;
export function validateAssistantInvoice(value: unknown, options: { exact: true }): ValidatedInvoice<string>;
