import {exactInvoiceMoneyUnits, validateAssistantInvoice} from './invoice-ops.mjs';
import {ownerCalendar} from '../automation/whatsapp/workspace-records.mjs';
import {isSupportedCurrency} from '../currency-contract.mjs';
import {parseOfflineInvoiceText} from './image-text.mjs';

import {
  OFFLINE_REVIEW_HEADER, OFFLINE_LEGACY_REVIEW_HEADER, OFFLINE_REVIEW_LABELS as labels, OFFLINE_DIRECTION_PROMPT,
  OFFLINE_LINE_ITEMS_PROMPT, OFFLINE_ASSUMPTIONS, OFFLINE_CONFIRM_PROMPT, OFFLINE_BLOCKED_PROMPT, OFFLINE_NOT_SAVED,
  OFFLINE_SUMMARY_LABELS, OFFLINE_CAPTION_NOTE, OFFLINE_REVIEW_READY, offlineReviewTextFallback,
  OFFLINE_REVIEW_TOO_LONG, OFFLINE_MISSING_VALUE, OFFLINE_DRAFT_DETAIL_PROMPTS, OFFLINE_VALIDATION_PROMPTS,
} from '../automation/whatsapp/public-reply-copy.mjs';
export {OFFLINE_REVIEW_HEADER};

const keys = {invoiceNumber:'invoiceNumber', customerName:'clientName', invoiceDate:'invoiceDate', dueDate:'dueDate',
  subtotal:'subtotal', tax:'tax', total:'total', outstandingAmount:'outstanding', currency:'currency',
  clientEmail:'clientEmail', clientPhone:'clientPhone', clientPhoneRaw:'clientPhoneRaw', notes:'notes', direction:'direction', lineItems:'lineItems'};
const mandatory = ['invoiceNumber','customerName','invoiceDate','total','currency','direction'];
export const OFFLINE_CONFIRMATION_REPLY = /^\s*(?:yes|y|ok|okay|confirm|confirmed|do it|go ahead|proceed|approve|send it|create it)\s*[.!]?\s*$/i;
export const OFFLINE_SUPPLIER_REPLY_INPUT = /^\s*(?:(?:i|we) (?:have )?)?received(?: (?:it|this invoice|the invoice)(?: from (?:a|our|my|the) supplier)?| from (?:a|our|my|the) supplier)[.!]?\s*$/i;
export const OFFLINE_CANCEL_REPLY = /^\s*(?:no|cancel|never mind|nevermind|discard|stop)\s*[.!]?\s*$/i;

// Deliberately narrower than conversational inference. A question, negation or
// conditional is never evidence that the business issued this invoice.
export function offlineDirectionEvidence(message) {
  // Accept a complete closed assertion, optionally followed by a closed intake
  // request. Unconsumed prefix/interposed/suffix prose cannot authorize saving.
  return /^\s*(?:(?:we|i|our business|my business)\s+(?:have\s+)?(?:issued|sent|created|made)\s+(?:it|(?:(?:this|that|the)\s+)?invoice)|(?:i|we)\s+issued\s+this|issued by (?:us|me|our business))[.!]?\s*(?:(?:please )?(?:log|save|record) (?:it|this invoice)[.!]?)?\s*$/i.test(message);
}

function offlineDirectionWithdrawal(message) {
  if (offlineDirectionEvidence(message)) return false;
  // A disputed issuance statement can appear inside an edit. Field names
  // such as "issue date" and unrelated review requests preserve the answer.
  return /\b(?:issu(?:e|ed)|sen(?:d|t)|creat(?:e|ed)|ma(?:ke|de))\s+(?:(?:this|that|the) invoice|invoice|it|this|by (?:us|me|our business))\b/i.test(message)
    || /\b(?:retract(?:ed)?|(?:statement|claim) (?:is|was) (?:untrue|false|incorrect))\b/i.test(message);
}

export function resolveOfflineReview(action) {
  const invoice = action.invoice;
  const missingFields = mandatory.filter(field => {
    const value = invoice[keys[field]];
    return value == null || value === '' || field === 'currency' && !isSupportedCurrency(value)
      || field === 'direction' && value !== 'receivable' || field === 'total' && !(value > 0);
  });
  for (const field of action.conflictingFields || []) if (!action.ownerProvidedFacts?.[field] && !missingFields.includes(field)) missingFields.push(field);
  for (const field of action.unresolvedFields || []) if (!action.ownerProvidedFacts?.[field] && !missingFields.includes(field)) missingFields.push(field);
  const validationIssues = [];
  if (typeof invoice.notes === 'string' && invoice.notes.length > 2000) validationIssues.push('NOTES_TOO_LONG');
  if (action.paymentEvidence && action.paymentEvidence.status !== 'unpaid') validationIssues.push('PAYMENT_RECORD_REQUIRES_REVIEW');
  if (invoice.subtotal != null && invoice.lineItems?.length && invoice.lineItems.every(item=>item.amount != null)) {
    if (action.exactMoney) {
      try {
        const delta = invoice.lineItems.reduce((sum,item)=>sum+exactInvoiceMoneyUnits(item.amount),0n)-exactInvoiceMoneyUnits(invoice.subtotal);
        if (delta < -1n || delta > 1n) validationIssues.push('LINE_ITEMS_DO_NOT_MATCH_SUBTOTAL');
      } catch { validationIssues.push('INVALID_INVOICE_AMOUNT'); }
    } else if (Math.abs(Math.round(invoice.lineItems.reduce((sum,item)=>sum+item.amount,0)*100)-Math.round(invoice.subtotal*100)) > 1)
      validationIssues.push('LINE_ITEMS_DO_NOT_MATCH_SUBTOTAL');
  }
  // Validate structural and monetary rules even while direction is unresolved.
  // The candidate itself remains uncertain and cannot enter proposal.
  try { validateAssistantInvoice({...invoice, direction:'receivable'}, {exact:action.exactMoney === true}); }
  catch (error) {
    if (error.status !== 422 && error.status !== 409) throw error;
    const field = {INVOICE_NUMBER_REQUIRED:'invoiceNumber', CLIENT_REQUIRED:'customerName', INVOICE_DATE_REQUIRED:'invoiceDate',
      INVALID_DUE_DATE:'dueDate', CURRENCY_REQUIRED:'currency', UNSUPPORTED_CURRENCY:'currency',
      INVOICE_TOTAL_REQUIRED:'total', INVOICE_TOTAL_MUST_BE_POSITIVE:'total'}[error.code];
    if (field) { if (!missingFields.includes(field)) missingFields.push(field); }
    else validationIssues.push(error.code);
  }
  const next = {...action, stage:missingFields.length || validationIssues.length ? 'incomplete' : 'proposal', missingFields, validationIssues};
  // Keep the original size guard based on all retained evidence. The
  // short WhatsApp display does not make an oversized proposal confirmable.
  if (legacyReviewLength(next) > 3790) {
    next.validationIssues.push('OFFLINE_REVIEW_TOO_LONG'); next.stage='incomplete';
  }
  return next;
}

// Match a complete caption instruction. Extra prose, negation, or a second
// date cannot silently override a printed due date.
function captionDueDate(message, {messageTimestamp, timezone}) {
  const match = String(message ?? '').trim().match(/^(?:(?:please )?(?:log|save|record) (?:it|(?:(?:this|the) )?invoice)(?:[,.] ?(?:and )?| (?:and |with )?))?(?:(?:set |setting )?(?:the |its )?due date (?:set )?(?:to |as )?|due )(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten) days? from (?:today|now)[.!]?$/i);
  if (!match) return null;
  const days = /^\d/.test(match[1]) ? Number(match[1]) : ['one','two','three','four','five','six','seven','eight','nine','ten'].indexOf(match[1].toLowerCase()) + 1;
  // Cloud inbound supplies a stored, offset-bearing provider or receipt timestamp.
  if (!timezone || typeof messageTimestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(messageTimestamp)) return {unresolved:true};
  const instant = new Date(messageTimestamp);
  if (!Number.isFinite(instant.valueOf())) return {unresolved:true};
  try {
    const {currentDate} = ownerCalendar(() => instant, timezone);
    const date = new Date(currentDate + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + days);
    return {value:date.toISOString().slice(0,10),messageTimestamp,timezone};
  } catch { return {unresolved:true}; }
}

export function offlineReviewDraft(extracted, sourceMessageId, {ownerMessage, messageTimestamp, timezone, exactMoney} = {}) {
  const invoice = Object.fromEntries(Object.entries(keys).map(([field,key]) => [key, extracted?.[field]?.value ?? null]));
  invoice.lineItems ||= [];
  invoice.alreadyPaid = false;
  // Printed seller names do not establish the owner's relationship to it.
  invoice.direction = offlineDirectionEvidence(ownerMessage || '') ? 'receivable' : 'uncertain';
  const dueDateFact = captionDueDate(ownerMessage, {messageTimestamp,timezone});
  const ownerProvidedFacts = invoice.direction === 'receivable' ? {direction:{value:'receivable',sourceMessageId}} : {};
  if (dueDateFact?.value) {
    invoice.dueDate = dueDateFact.value;
    ownerProvidedFacts.dueDate = {value:dueDateFact.value,sourceMessageId};
  }
  const assumptions = [];
  if (invoice.outstanding == null && !extracted?.unresolvedFields?.includes('outstandingAmount')) {
    invoice.outstanding = invoice.total;
    assumptions.push(OFFLINE_ASSUMPTIONS.balance);
  }
  if (!dueDateFact && invoice.dueDate == null && !extracted?.unresolvedFields?.includes('dueDate')) assumptions.push(OFFLINE_ASSUMPTIONS.dueDate);
  if (!invoice.lineItems.length && !extracted?.unresolvedFields?.includes('lineItems')) assumptions.push(OFFLINE_ASSUMPTIONS.lineItems);
  const printedEvidence = Object.fromEntries(Object.entries(keys).filter(([field]) => (extracted?.[field]?.value != null || extracted?.printedEvidence?.[field])
    && field !== 'direction' && (field !== 'lineItems' || extracted[field].value.length || extracted?.printedEvidence?.lineItems)).map(([field]) => [field,
    {value:structuredClone(extracted[field].value), confidence:extracted[field].confidence,
      ...(extracted.printedEvidence?.[field] ? {text:extracted.printedEvidence[field]} : {}),
      ...(extracted.monetaryEvidence?.[field]?.corroborated===true && extracted[field].value!=null ? {corroborated:true} : {}),
      ...(extracted.conflictingValues?.[field] ? {candidates:extracted.conflictingValues[field]} : {})}]));
  return resolveOfflineReview({type:'invoice_review_draft', extractionRoute:'offline', sourceMessageId, invoice, ...(exactMoney ? {exactMoney:true} : {}),
    printedEvidence, ...(extracted?.invoiceDetails ? {invoiceDetails:structuredClone(extracted.invoiceDetails)} : {}), confirmationFields:Object.keys(keys).filter(field => (extracted?.[field]?.confidence ?? 0) < .75),
    conflictingFields:extracted?.conflictingFields || [],
    unresolvedFields:[...new Set([...(extracted?.unresolvedFields || []), ...(dueDateFact?.unresolved ? ['dueDate'] : [])])],
    ownerProvidedFacts, assumptions,
    // Direction is rendered from the current review state, including when
    // the owner supplies it after the photo. Extraction cannot know it.
    warnings:(extracted?.warnings || []).filter(warning=>warning!=='Direction is uncertain; confirm whether your business issued this invoice.'
      && warning!=='Confirm whether your business issued this invoice before adding it to receivables.'),
    currencySource:isSupportedCurrency(invoice.currency) ? 'photo' : null,
    ...(dueDateFact?.value ? {dueDateCaptionContext:{messageTimestamp:dueDateFact.messageTimestamp,timezone:dueDateFact.timezone}} : {}),
    dueDateSource:ownerProvidedFacts.dueDate ? 'owner caption' : dueDateFact?.unresolved ? 'unresolved caption' : invoice.dueDate ? 'printed' : extracted?.unresolvedFields?.includes('dueDate') ? 'unresolved printed' : 'not shown',
    ...(extracted?.paymentStatus?.value ? {paymentEvidence:{status:extracted.paymentStatus.value,
      text:extracted.paymentStatusEvidence?.value ?? null, confidence:extracted.paymentStatus.confidence}} : {})});
}

function display(value) {
  if (Array.isArray(value)) return value.length ? value.map(item => `${item.description}: quantity ${item.quantity ?? '?'}, rate ${item.unitPrice ?? '?'}, amount ${item.amount ?? '?'}`).join('; ') : 'none';
  return value == null ? 'not shown' : String(value);
}

function legacyReviewLength(action) {
  const lines = [OFFLINE_LEGACY_REVIEW_HEADER];
  for (const [field,key] of Object.entries(keys)) {
    if (action.invoice?.[key] == null && !action.printedEvidence?.[field] && !mandatory.includes(field) && field !== 'dueDate') continue;
    const printed = action.printedEvidence?.[field];
    const corrected = action.ownerProvidedFacts?.[field];
    let provenance = printed ? JSON.stringify(printed.value) === JSON.stringify(action.invoice?.[key])
      ? printed.value == null && printed.text ? ` (printed: ${printed.text.replace(/\n/g,'; ')})` : ' (printed)'
      : ` (printed: ${printed.value == null && printed.text ? printed.text.replace(/\n/g,'; ') : display(printed.value)})` : '';
    if (action.unresolvedFields?.includes(field) && !corrected && printed?.text) provenance += `; unresolved printed evidence: ${printed.text.replace(/\n/g,'; ')}`;
    if (corrected) {
      const fromCaption = field === 'dueDate' && action.dueDateSource === 'owner caption'
        && corrected.sourceMessageId === action.sourceMessageId;
      provenance += fromCaption ? ' (owner caption)' : ' (owner supplied)';
    }
    if (printed?.candidates?.length > 1) provenance += `; conflicting printed values: ${printed.candidates.join(', ')}`;
    if (field === 'currency' && printed?.value == null && printed?.text) provenance += `; printed evidence: ${printed.text.replace(/\n/g,'; ')}`;
    lines.push(`${labels[field]}: ${display(action.invoice?.[key])}${provenance}.`);
  }
  if (action.paymentEvidence) lines.push(`Printed payment evidence: ${action.paymentEvidence.text || action.paymentEvidence.status}. No payment is recorded.`);
  lines.push(`Assumptions: ${action.assumptions?.join('; ') || 'none'}.`);
  if (action.missingFields?.includes('direction')) lines.push(OFFLINE_DIRECTION_PROMPT);
  if (action.missingFields?.includes('lineItems')) lines.push(OFFLINE_LINE_ITEMS_PROMPT);
  const missing = (action.missingFields || []).filter(field => !['direction','lineItems'].includes(field));
  if (missing.length) lines.push(`Send the missing or ambiguous ${missing.map(field => labels[field] || field).join(', ')} using a correction, for example "set invoice date to 2026-10-20".`);
  if (action.validationIssues?.length) {
    const explanations = {PAYMENT_RECORD_REQUIRES_REVIEW:'printed payment status needs review; no payment can be inferred',
      PARTIAL_BALANCE_REQUIRES_PAYMENT_RECORD:'printed balance differs from the total and needs payment review',
      INVOICE_TOTAL_DOES_NOT_MATCH_SUBTOTAL_AND_TAX:'subtotal plus tax does not match the total',
      LINE_ITEMS_DO_NOT_MATCH_SUBTOTAL:'line items do not match the subtotal'};
    lines.push(`Check the original: ${action.validationIssues.map(code=>explanations[code] || code.replaceAll('_',' ').toLowerCase()).join('; ')}. Send a corrected invoice or clearer photo.`);
  }
  lines.push(action.stage === 'proposal'
    ? `${OFFLINE_CONFIRM_PROMPT} Reply yes to confirm, or cancel.`
    : OFFLINE_BLOCKED_PROMPT);
  lines.push(OFFLINE_NOT_SAVED);
  return lines.join('\n').length;
}

function displayMoney(value,currency) {
  return isSupportedCurrency(currency) ? `${currency} ${value}` : String(value);
}

function displayedAmount(action, field) {
  const value = action.invoice?.[field];
  if (value == null) return OFFLINE_MISSING_VALUE;
  const evidence = action.printedEvidence?.[field]?.text;
  // Older retained drafts can contain a sum of component taxes with no
  // printed aggregate. Recheck support across the whole row, including wraps.
  if (evidence && !(action.exactMoney && typeof value === 'string') && !action.ownerProvidedFacts?.[field] && !action.printedEvidence[field].corroborated && parseOfflineInvoiceText(evidence)[field]?.value!==value)
    return OFFLINE_MISSING_VALUE;
  return displayMoney(value,action.invoice?.currency);
}

function displayedTax(action) {
  const aggregate = displayedAmount(action,'tax');
  if (aggregate!==OFFLINE_MISSING_VALUE || action.invoice?.tax!=null || action.conflictingFields?.includes('tax')) return aggregate;
  const components = (action.invoiceDetails?.taxes || []).filter(({type})=>/^(?:[ICS]GST|UTGST)$/.test(type));
  const {subtotal,total,currency} = action.invoice || {};
  // A component breakdown can be shown when its printed amounts reconcile.
  // It never fills the aggregate tax field in the draft.
  if (subtotal==null || total==null || components.length<2
    || components.some(({amount})=>!Number.isFinite(amount) || amount<0)) return aggregate;
  if (action.exactMoney) {
    try {
      if (components.reduce((sum,{amount})=>sum+exactInvoiceMoneyUnits(amount),exactInvoiceMoneyUnits(subtotal))!==exactInvoiceMoneyUnits(total)) return aggregate;
    } catch { return aggregate; }
  } else {
    const minor = amount=>Math.round(amount*100);
    if (components.reduce((sum,{amount})=>sum+minor(amount),minor(subtotal))!==minor(total)) return aggregate;
  }
  return components.map(({type,amount})=>`${type} ${displayMoney(amount,currency)}`).join(' · ');
}

export function offlineReviewClarification(action, {buttonsAvailable=false,maxLength=3790} = {}) {
  if (action.stage === 'saved') return `Invoice ${action.invoice?.invoiceNumber} was already saved. Send a new photo to start another review.`;
  if (action.stage === 'canceled') return 'That review was canceled. Send a new photo to start again.';
  const invoice = action.invoice || {};
  const fromCaption = invoice.dueDate && action.dueDateSource==='owner caption'
    && action.ownerProvidedFacts?.dueDate?.sourceMessageId===action.sourceMessageId;
  const shown = value=>{
    if(value==null||value==='')return OFFLINE_MISSING_VALUE;
    const text=String(value).replace(/\s*\r?\n\s*/gu,' ');
    return text===OFFLINE_MISSING_VALUE?`“${text}”`:text;
  };
  const lines = [
    OFFLINE_REVIEW_HEADER,
    OFFLINE_SUMMARY_LABELS.invoiceNumber+shown(invoice.invoiceNumber),
    OFFLINE_SUMMARY_LABELS.customerName+shown(invoice.clientName),
    // Keep currency before the dates. Currency following a date can make
    // the final date component look like an amount across the line break.
    OFFLINE_SUMMARY_LABELS.currency+shown(invoice.currency),
    OFFLINE_SUMMARY_LABELS.tax+displayedTax(action),
    OFFLINE_SUMMARY_LABELS.total+displayedAmount(action,'total'),
    OFFLINE_SUMMARY_LABELS.invoiceDate+shown(invoice.invoiceDate),
    OFFLINE_SUMMARY_LABELS.dueDate+shown(invoice.dueDate)+(fromCaption?OFFLINE_CAPTION_NOTE:''),
  ];
  const items = invoice.lineItems || [];
  if (items.length) lines.push(OFFLINE_SUMMARY_LABELS.lineItems+items.length);
  const itemPosition = lines.length;
  const missing = action.missingFields || [];
  const issues = action.validationIssues || [];
  if (issues.includes('OFFLINE_REVIEW_TOO_LONG')) {
    if (!buttonsAvailable) return OFFLINE_REVIEW_TOO_LONG;
    lines.push(OFFLINE_REVIEW_TOO_LONG);
  }
  if (missing.includes('direction')) lines.push(OFFLINE_DRAFT_DETAIL_PROMPTS.direction);
  if (missing.includes('lineItems')) lines.push(OFFLINE_LINE_ITEMS_PROMPT);
  if (missing.some(field=>field!=='direction'&&field!=='lineItems')) lines.push(OFFLINE_DRAFT_DETAIL_PROMPTS.details);
  if (issues.includes('PAYMENT_RECORD_REQUIRES_REVIEW')) lines.push(OFFLINE_DRAFT_DETAIL_PROMPTS.payment);
  if (issues.some(code=>code!=='PAYMENT_RECORD_REQUIRES_REVIEW')) lines.push(OFFLINE_VALIDATION_PROMPTS.review);
  lines.push(OFFLINE_NOT_SAVED);
  if (action.stage==='proposal') {
    lines.push(OFFLINE_REVIEW_READY);
  } else lines.push(OFFLINE_DRAFT_DETAIL_PROMPTS.cancel);
  const render = () => {
    const summary = lines.join('\n');
    return buttonsAvailable ? summary : offlineReviewTextFallback(summary);
  };
  // Keep all required fields and action prompts in the WhatsApp list body.
  // Include whole item rows as space allows so a price is never cut in half.
  for (const [index,item] of items.entries()) {
    const details = [
      item.quantity == null ? null : `qty ${item.quantity}`,
      item.unitPrice == null ? null : `rate ${item.unitPrice}`,
      item.amount == null ? null : `amount ${item.amount}`,
    ].filter(Boolean);
    const row = `• ${shown(item.description)}${details.length ? ' · '+details.join(' · ') : ''}`;
    lines.splice(itemPosition+index,0,row);
    if (render().length>maxLength) {
      lines.splice(itemPosition+index,1,`+${items.length-index} more line items`);
      if (render().length>maxLength) lines.splice(itemPosition+index,1);
      break;
    }
  }
  const rendered = render();
  return rendered.length>maxLength ? OFFLINE_REVIEW_TOO_LONG : rendered;
}

export function offlineCorrectionInputIssue(message, {parseCorrection,clock}={}) {
  if(offlineDirectionWithdrawal(message))return null;
  const changes=parseCorrection(message,clock)?.changes;
  if(!changes)return null;
  const text=String(message).trim();
  for(const key of Object.keys(changes)) {
    const patterns={
      total:/^(?:change|make|set|update|edit|modify|fix) (?:the )?(?:total|amount|amt|price|value) (?:to )?[0-9][0-9,]*(?:[.][0-9]{1,2})?(?: [A-Za-z]{3})?[.!]?$/i,
      dueDate:/^(?:change|make|set) (?:the )?due date (?:to )?[0-9]{4}-[0-9]{2}-[0-9]{2}$/i,
      invoiceDate:/^(?:change|make|set) (?:the )?(?:invoice|issue) date (?:to )?[0-9]{4}-[0-9]{2}-[0-9]{2}$/i,
      clientName:/^(?:change|set) (?:the )?customer (?:to )?.+$/i,
      notes:/^(?:change|set) (?:the )?notes? (?:to )?.+$/i,
      currency:/^(?:currency (?:should be|to|is) )?[A-Za-z]{3}[.!]?$/i,
    };
    if(key==='currency' && changes.total!=null && patterns.total.test(text))continue;
    if(!patterns[key]?.test(text))return key==='dueDate'||key==='invoiceDate'
      ? 'Use a full date in YYYY-MM-DD format, for example "set due date to 2026-11-10". Nothing was changed.'
      : 'Use a complete correction such as "set total to 100 INR", "set customer to Acme", or "set notes to reviewed". Nothing was changed.';
  }
  return null;
}

// parseCorrection is the established closed grammar, passed in to avoid a
// dependency cycle with the handler. No model or inferred edit is accepted.
export function correctOfflineReview(action, message, {parseCorrection, clock, messageId} = {}) {
  if (!['incomplete','proposal'].includes(action.stage) || /\b(?:sql|run|execute|select|delete|drop|table|script)\b/i.test(message)) return null;
  if(offlineCorrectionInputIssue(message,{parseCorrection,clock}))return null;
  let changes = offlineDirectionWithdrawal(message)
    ? action.invoice.direction==='receivable' ? {direction:'uncertain'} : null
    : parseCorrection(message, clock)?.changes;
  const currency = String(message).trim().toUpperCase().replace(/[.!]$/, '');
  if (!changes && isSupportedCurrency(currency)) changes = {currency};
  if (!changes && /^(?:set|change) invoice number (?:to )?[A-Za-z0-9][A-Za-z0-9/_.-]{0,99}$/i.test(message))
    changes = {invoiceNumber:message.trim().split(/\s+/).at(-1)};
  if (action.invoice.direction!=='receivable' && offlineDirectionEvidence(message)) changes = {...changes, direction:'receivable'};
  if (!changes || Object.keys(changes).some(key => !Object.values(keys).includes(key))
    || Object.values(changes).some(value => value == null || value === '')) return null;
  const invoice = {...action.invoice, ...changes};
  const ownerProvidedFacts = {...action.ownerProvidedFacts};

  for (const [key,value] of Object.entries(changes)) {
    const field = Object.keys(keys).find(field => keys[field] === key);
    ownerProvidedFacts[field] = {value, sourceMessageId:messageId};
  }
  if (changes.total != null && !action.printedEvidence?.outstandingAmount && !ownerProvidedFacts.outstandingAmount) invoice.outstanding = changes.total;
  return resolveOfflineReview({...action, invoice, ownerProvidedFacts,
    currencySource:changes.currency ? 'user' : action.currencySource});
}

