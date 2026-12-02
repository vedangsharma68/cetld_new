export function validateAssistantInvoice(value: unknown): {
  invoiceNumber: string;
  clientName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  clientPhoneRaw: string | null;
  invoiceDate: string;
  dueDate: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number;
  outstanding: number;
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
