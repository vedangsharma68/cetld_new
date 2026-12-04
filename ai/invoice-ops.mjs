import {APIError, object, uuid} from './http.mjs';
import {syncInvoiceRow,assertInvoiceSyncScope,syncEligibility} from '../automation/invoice-sync.mjs';
import {isTestInvoice} from '../automation/test-invoice.mjs';
import {AMOUNT_PRECISION_MESSAGE,CURRENCY_SUPPORT_MESSAGE,isSupportedCurrency} from '../currency-contract.mjs';

const INPUT_FIELDS = ['invoiceNumber', 'clientName', 'clientEmail', 'clientPhone', 'clientPhoneRaw', 'invoiceDate', 'dueDate', 'subtotal', 'tax', 'total', 'outstanding', 'currency', 'notes', 'alreadyPaid', 'direction', 'lineItems'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LINE_ITEM_FIELDS = ['description', 'quantity', 'unitPrice', 'amount', 'confidence'];

function dateValue(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function amount(value, required = false) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new APIError(422, 'INVOICE_TOTAL_REQUIRED');
    return null;
  }
  if (typeof value !== 'number' && typeof value !== 'string') throw new APIError(422, 'INVALID_INVOICE_AMOUNT');
  const text=String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new APIError(422, 'INVALID_INVOICE_AMOUNT');
  if (/\.\d{3,}$/.test(text)) throw new APIError(422, 'AMOUNT_PRECISION_UNSUPPORTED', AMOUNT_PRECISION_MESSAGE);
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(Math.round(n * 100))) throw new APIError(422, 'INVALID_INVOICE_AMOUNT');
  return n;
}

// Convert the accepted decimal spelling directly to minor units. The
// legacy API still returns numbers through amount() below.
// At this boundary, adjacent whole-cent values can decode to the same Number.
export const INVOICE_MONEY_NUMBER_LIMIT = 2 ** 46;

export function exactInvoiceMoneyUnits(value, required = false) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new APIError(422, 'INVOICE_TOTAL_REQUIRED');
    return null;
  }
  const text = typeof value === 'string' || typeof value === 'number' && value < INVOICE_MONEY_NUMBER_LIMIT ? String(value).trim() : '';
  if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(text)) throw new APIError(422, 'INVALID_INVOICE_AMOUNT');
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

const exactDecimal = units => units === null ? null : `${units / 100n}.${String(units % 100n).padStart(2, '0')}`;

function lineItems(value, exact) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100) throw new APIError(422, 'INVALID_INVOICE_LINE_ITEMS');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !LINE_ITEM_FIELDS.includes(key))) throw new APIError(422, 'INVALID_INVOICE_LINE_ITEMS');
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    if (!description || description.length > 500) throw new APIError(422, 'INVALID_INVOICE_LINE_ITEMS');
    const numeric = (key, monetary = false) => {
      const entry = item[key];
      if (entry === null || entry === undefined) return null;
      if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0 || monetary && (!Number.isSafeInteger(Math.round(entry * 100)) || Math.abs(entry * 100 - Math.round(entry * 100)) > 1e-7)) throw new APIError(422, 'INVALID_INVOICE_LINE_ITEMS');
      if (exact && monetary) exactInvoiceMoneyUnits(entry);
      return entry;
    };
    const confidence = item.confidence === null || item.confidence === undefined ? null : item.confidence;
    if (confidence !== null && (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)) throw new APIError(422, 'INVALID_INVOICE_LINE_ITEMS');
    return {description, quantity: numeric('quantity'), unitPrice: numeric('unitPrice', true), amount: numeric('amount', true), confidence};
  });
}

export function validateAssistantInvoice(value, {exact = false} = {}) {
  object(value, INPUT_FIELDS);
  if (!['receivable', 'payable'].includes(value.direction)) throw new APIError(422, 'INVOICE_DIRECTION_REVIEW_REQUIRED');
  const invoiceNumber = String(value.invoiceNumber || '').trim();
  const clientName = String(value.clientName || '').trim();
  if (!invoiceNumber || invoiceNumber.length > 100) throw new APIError(422, 'INVOICE_NUMBER_REQUIRED');
  if (invoiceNumber.startsWith('CETLD-TEST-')) throw new APIError(409, 'TEST_INVOICE_CREATION_REQUIRED');
  if (!clientName || clientName.length > 255) throw new APIError(422, 'CLIENT_REQUIRED');
  if (!dateValue(value.invoiceDate)) throw new APIError(422, 'INVOICE_DATE_REQUIRED');
  const missingDueDate = value.dueDate === null || value.dueDate === undefined || value.dueDate === '';
  if (!missingDueDate && !dateValue(value.dueDate)) throw new APIError(422, 'INVALID_DUE_DATE');
  if (!missingDueDate && value.dueDate < value.invoiceDate) throw new APIError(422, 'INVALID_DUE_DATE');
  const currency = String(value.currency || '').trim().toUpperCase();
  if (!currency) throw new APIError(422, 'CURRENCY_REQUIRED');
  if (!isSupportedCurrency(currency)) throw new APIError(422, 'UNSUPPORTED_CURRENCY', CURRENCY_SUPPORT_MESSAGE);
  const parseMoney = exact ? exactInvoiceMoneyUnits : amount;
  const zero = exact ? 0n : 0;
  const total = parseMoney(value.total, true);
  if (total === zero) throw new APIError(422, 'INVOICE_TOTAL_MUST_BE_POSITIVE');
  const subtotal = parseMoney(value.subtotal);
  const tax = parseMoney(value.tax);
  const outstanding = value.outstanding === null || value.outstanding === undefined ? null : parseMoney(value.outstanding, true);
  if (outstanding !== null && outstanding > total) throw new APIError(422, 'INVALID_OUTSTANDING_AMOUNT');
  if (subtotal !== null && subtotal > total) throw new APIError(422, 'INVALID_SUBTOTAL');
  if (tax !== null && tax > total) throw new APIError(422, 'INVALID_TAX');
  if (subtotal !== null && tax !== null) {
    const adjustmentMinor = exact ? total - subtotal - tax
      : Math.round(total * 100) - (Math.round(subtotal * 100) + Math.round(tax * 100));
    if (exact ? adjustmentMinor < -100n || adjustmentMinor > 100n
      : !Number.isSafeInteger(Math.round(subtotal * 100) + Math.round(tax * 100)) || Math.abs(adjustmentMinor) > 100)
      throw new APIError(422, 'INVOICE_TOTAL_DOES_NOT_MATCH_SUBTOTAL_AND_TAX');
  }
  const email = value.clientEmail == null ? null : String(value.clientEmail).trim();
  if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320)) throw new APIError(422, 'INVALID_CLIENT_EMAIL');
  const phone = value.clientPhone == null ? null : String(value.clientPhone).trim();
  if (phone && phone.length > 40) throw new APIError(422, 'INVALID_CLIENT_PHONE');
  const phoneRaw = value.clientPhoneRaw == null ? null : String(value.clientPhoneRaw).trim();
  if (phoneRaw && phoneRaw.length > 80) throw new APIError(422, 'INVALID_CLIENT_PHONE');
  const notes = value.notes == null ? null : String(value.notes).trim().slice(0, 2000) || null;
  const items = lineItems(value.lineItems, exact);
  if (value.alreadyPaid !== undefined && typeof value.alreadyPaid !== 'boolean') throw new APIError(422, 'INVALID_PAID_STATE');
  const alreadyPaid = value.alreadyPaid === true;
  if (alreadyPaid && outstanding !== null && outstanding !== zero) throw new APIError(422, 'PAID_INVOICE_HAS_OUTSTANDING_BALANCE');
  if (!alreadyPaid && outstanding !== null && outstanding !== total) throw new APIError(422, 'PARTIAL_BALANCE_REQUIRES_PAYMENT_RECORD');
  const render = exact ? exactDecimal : value => value;
  return {invoiceNumber, clientName, clientEmail: email || null, clientPhone: phone || null, clientPhoneRaw: phoneRaw || null, invoiceDate: value.invoiceDate, dueDate: missingDueDate ? null : value.dueDate, subtotal:render(subtotal), tax:render(tax), total:render(total), outstanding:render(alreadyPaid ? zero : total), currency, notes, lineItems: items, alreadyPaid, direction: value.direction, missingDueDate};
}

function responseInvoice(row) {
  return {id: row.id, invoiceNumber: row.invoice_number, clientName: row.customer_name || null, invoiceDate: row.issue_date, dueDate: row.due_date, currency: row.currency, total: Number(row.total_amount), amountPaid: Number(row.amount_paid || 0), status: row.status, metadata: row.metadata || {}};
}

async function syncSavedInvoice(options) {
  return syncInvoiceRow(options);
}

export async function saveAssistantInvoice({store, invoice: input, confirmed, idempotencyKey, accounting, allowMissingDueDate = false} = {}) {
  const invoice = validateAssistantInvoice(input);
  if (invoice.missingDueDate && !allowMissingDueDate) return {needsInput: true, question: 'What is the due date for this invoice?'};
  if (confirmed !== true) throw new APIError(409, 'CONFIRMATION_REQUIRED');
  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{12,100}$/.test(idempotencyKey)) throw new APIError(400, 'INVALID_IDEMPOTENCY_KEY');
  invoice.idempotencyKey = idempotencyKey;
  let row = await store.findAssistantInvoice({invoiceNumber: invoice.invoiceNumber, idempotencyKey});
  let idempotent = Boolean(row);
  if (invoice.alreadyPaid) {
    let customerId = row?.customer_id;
    if (!customerId) {
      let customer = await store.findCustomer({email: invoice.clientEmail, name: invoice.clientName});
      if (!customer) customer = await store.createCustomer({name: invoice.clientName, email: invoice.clientEmail, phone: invoice.clientPhone});
      customerId = customer.id;
    }
    // Always call the atomic RPC, including on retries of a previously saved row.
    // The RPC repairs a legacy fully-paid row only when payment history is absent.
    row = await store.createPaidAssistantInvoice({customerId, invoice});
    if (!row) {
      row = await store.findAssistantInvoice({invoiceNumber: invoice.invoiceNumber, idempotencyKey});
      if (!row) throw new APIError(409, 'INVOICE_ALREADY_EXISTS');
      idempotent = true;
    }
  } else if (!row) {
    let customer = await store.findCustomer({email: invoice.clientEmail, name: invoice.clientName});
    if (!customer) customer = await store.createCustomer({name: invoice.clientName, email: invoice.clientEmail, phone: invoice.clientPhone});
    row = await store.createAssistantInvoice({customerId: customer.id, invoice});
    if (!row) {
      row = await store.findAssistantInvoice({invoiceNumber: invoice.invoiceNumber, idempotencyKey});
      if (!row) throw new APIError(409, 'INVOICE_ALREADY_EXISTS');
      idempotent = true;
    }
  }
  assertInvoiceSyncScope(store,row);
  if (isTestInvoice(row)) throw new APIError(409, 'INVOICE_NOT_EXPORTABLE');
  if (row.metadata?.bookkeeping_sync_status === 'synced' && row.metadata?.bookkeeping_record_id) return {saved: true, invoice: responseInvoice(row), sync: {status: 'synced', provider: row.metadata.bookkeeping_provider || null, externalId: row.metadata.bookkeeping_record_id, retryable: false}, idempotent};
  if (idempotent && store.getAssistantInvoice && store.query) return {...await retryAssistantInvoiceSync({store,invoiceId:row.id,accounting,manualRetry:false}),idempotent:true};
  invoice.invoiceNumber = row.invoice_number;
  const synced = await syncSavedInvoice({store, invoice, row, accounting});
  return {saved: true, invoice: responseInvoice(synced.row), sync: synced.sync, idempotent};
}

export async function retryAssistantInvoiceSync({store, invoiceId, accounting, clock, manualRetry = true} = {}) {
  const id = uuid(invoiceId);
  const row = await store.getAssistantInvoice(id);
  if (!row) throw new APIError(404, 'INVOICE_NOT_FOUND');
  assertInvoiceSyncScope(store,row);
  if (row.id!==id) throw new APIError(502,'WORKSPACE_SCOPE_VIOLATION');
  if (isTestInvoice(row)) throw new APIError(409, 'INVOICE_NOT_EXPORTABLE');
  const metadata = row.metadata || {};
  if (metadata.bookkeeping_record_id && metadata.bookkeeping_sync_status === 'synced') return {saved: true, invoice: responseInvoice(row), sync: {status: 'synced', provider: metadata.bookkeeping_provider || null, externalId: metadata.bookkeeping_record_id, retryable: false}, idempotent: true};
  const eligibility=syncEligibility(row,clock?clock().getTime():Date.now());
  const needsCustomer=eligibility==='ready' || eligibility==='exhausted' && manualRetry;
  const customer = needsCustomer && row.customer_id ? (await store.query('customers', {select: 'id,workspace_id,name,company_name,email,phone', filters: {id: `eq.${row.customer_id}`}, limit: 1}))[0] : null;
  if (customer && (customer.workspace_id!==store.workspaceId || customer.id!==row.customer_id)) throw new APIError(502,'WORKSPACE_SCOPE_VIOLATION');
  const invoice = {direction: metadata.invoice_direction || 'receivable', invoiceNumber: row.invoice_number, clientName: customer?.name?.trim() || customer?.company_name?.trim() || '', clientEmail: customer?.email || null, clientPhone: customer?.phone || null, invoiceDate: row.issue_date, dueDate: row.due_date, currency: row.currency, total: Number(row.total_amount), subtotal: metadata.subtotal ?? null, tax: metadata.tax ?? null, outstanding: Number(row.total_amount) - Number(row.amount_paid || 0), notes: row.notes || null, lineItems: Array.isArray(metadata.line_items) ? metadata.line_items : [], alreadyPaid: row.status === 'paid'};
  const synced = await syncSavedInvoice({store, invoice, row, accounting, clock, manualRetry});
  return {saved: true, invoice: responseInvoice(synced.row), sync: synced.sync, idempotent: true};
}

export async function updateAssistantInvoice({store, invoiceId, changes, confirmed, idempotencyKey} = {}) {
  if (confirmed !== true) throw new APIError(409, 'CONFIRMATION_REQUIRED');
  const id = uuid(invoiceId);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new APIError(400, 'INVALID_INVOICE_CHANGES');
  const allowed = ['total','dueDate','status','clientName','currency'];
  const keys = Object.keys(changes);
  if (!keys.length || keys.some(key => !allowed.includes(key))) throw new APIError(400, 'INVALID_INVOICE_CHANGES');
  const patch = {};
  if (Object.hasOwn(changes, 'total')) {
    const total = Number(changes.total);
    if (!Number.isFinite(total) || total <= 0 || Math.abs(total * 100 - Math.round(total * 100)) > 1e-7) throw new APIError(400, 'INVALID_INVOICE_AMOUNT');
    patch.total_amount = total;
  }
  if (Object.hasOwn(changes, 'dueDate')) {
    const date = String(changes.dueDate);
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10) !== date) throw new APIError(400, 'INVALID_DUE_DATE');
    patch.due_date = date;
  }
  if (Object.hasOwn(changes, 'currency')) {
    const currency = String(changes.currency).toUpperCase();
    if (!isSupportedCurrency(currency)) throw new APIError(400, 'UNSUPPORTED_CURRENCY');
    patch.currency = currency;
  }
  if (Object.hasOwn(changes, 'status')) {
    if (!['draft','sent','overdue','paid','void','cancelled'].includes(changes.status)) throw new APIError(400, 'INVALID_INVOICE_STATUS');
    if (changes.status === 'paid') {
      if (keys.length !== 1) throw new APIError(400, 'PAID_STATUS_MUST_BE_SEPARATE');
      if (typeof idempotencyKey !== 'string' || !/^assistant_payment_[a-f0-9]{32}$/.test(idempotencyKey)) throw new APIError(400, 'INVALID_IDEMPOTENCY_KEY');
      const row = await store.settleAssistantInvoice(id, idempotencyKey);
      return {updated:true, invoice:responseInvoice(row)};
    }
    patch.status = changes.status;
  }
  if (Object.hasOwn(changes, 'clientName')) {
    if (typeof changes.clientName !== 'string' || !changes.clientName.trim() || changes.clientName.length > 255) throw new APIError(400, 'INVALID_CLIENT_NAME');
    let customer = await store.findCustomer({name:changes.clientName.trim()});
    if (!customer) customer = await store.createCustomer({name:changes.clientName.trim()});
    patch.customer_id = customer.id;
  }
  const row = await store.updateAssistantInvoice(id, patch);
  return {updated:true, invoice:responseInvoice(row)};
}
