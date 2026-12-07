// These strings are compiled into messages by CETLD. A retained alias from
// another workspace is not evidence that this fixed copy is a disclosure.
export const OFFLINE_LEGACY_REVIEW_HEADER = 'Local invoice review. Check every value against the original:';
export const OFFLINE_REVIEW_HEADER = 'Invoice review';
export const OFFLINE_DIRECTION_PROMPT = 'Tell me explicitly that your business issued this invoice, for example "We issued this invoice".';
export const OFFLINE_LINE_ITEMS_PROMPT = 'Some printed line items could not be read. Send a clearer photo or corrected invoice.';
export const OFFLINE_CONFIRM_PROMPT = 'Confirm accepts exactly all the values shown above.';
export const OFFLINE_BLOCKED_PROMPT = 'Confirmation is unavailable until the missing or ambiguous details are resolved. Reply cancel to discard.';
export const OFFLINE_ASSUMPTIONS = {
  balance:'balance was not shown, so the total is used as outstanding',
  dueDate:'due date was not shown; no due date is set',
  lineItems:'no readable line items; the line item list is empty',
};
export const OFFLINE_NOT_SAVED = 'Nothing was saved.';
export const OWNER_ACTION_CHOICES_UNAVAILABLE_REPLY = 'I couldn’t restore those approval choices. Please send the change again and I’ll check the current details.';
export const SAFE_GUARD_REPLY = 'I couldn’t prepare a safe reply. Check cetld for details.';
export const OFFLINE_REVIEW_LABELS = {
  invoiceNumber:'invoice number', customerName:'customer', invoiceDate:'invoice date', dueDate:'due date',
  subtotal:'subtotal', tax:'tax', total:'total', outstandingAmount:'balance', currency:'currency', direction:'direction',
  clientEmail:'email', clientPhone:'phone', clientPhoneRaw:'local phone', notes:'notes', lineItems:'line items',
};

export const OFFLINE_SUMMARY_LABELS = {
  invoiceNumber:'🧾 Invoice no.: ', customerName:'👤 Customer: ', invoiceDate:'🗓️ Invoice date: ',
  dueDate:'⏳ Due date: ', currency:'Currency: ', tax:'💰 Tax: ', total:'💰 Total: ', lineItems:'Line items: ',
};
export const OFFLINE_CAPTION_NOTE = ' (from your caption)';
export const OFFLINE_MISSING_VALUE = 'not found';
export const OFFLINE_REVIEW_READY = 'Check these details before confirming.';
export const OFFLINE_TYPED_CHOICES = 'Reply yes to confirm, cancel to discard, or send a correction.';
export const OFFLINE_REVIEW_TOO_LONG = 'This invoice has too much printed detail for one WhatsApp review. Nothing was saved. Send an invoice with fewer line items or review it in cetld.';
export const OFFLINE_DRAFT_DETAIL_PROMPTS = {
  direction:'Did you issue this invoice or receive it from a supplier?',
  details:'Send the missing or corrected details. Use YYYY-MM-DD for dates.',
  payment:'The printed payment status needs review.',
  cancel:'Reply cancel to discard.',
};
export const OFFLINE_VALIDATION_PROMPTS = {review:'Check the original and send a corrected invoice or clearer photo.'};
export const OFFLINE_EDIT_PROMPTS = {
  edit_customer:'Reply “set customer to” followed by the customer name.',
  edit_date:'Reply “set invoice date to” or “set due date to” followed by the date in YYYY-MM-DD.',
  edit_amount:'Reply “set total to” followed by the exact amount and its currency code.',
};
export const OFFLINE_DIRECTION_TEXT_FALLBACK = 'Reply “Issued by me” or “Received from a supplier”.';
export const OFFLINE_SUPPLIER_REPLY = 'This review is for issued invoices. Nothing was saved for the supplier invoice.';
export const OFFLINE_REVIEW_CHOICE_TITLES = {
  confirm:'Confirm', edit_customer:'Edit customer', edit_date:'Edit date', edit_amount:'Edit amount',
  issued_by_me:'Issued by me', received_from_supplier:'Received from a supplier',
};
export const OFFLINE_REVIEW_LIST_LABEL = 'Review actions';

export function hasOfflineReviewHeader(body) {
  return body.startsWith(OFFLINE_REVIEW_HEADER+'\n') || body.startsWith(OFFLINE_LEGACY_REVIEW_HEADER+'\n');
}

export function isOfflineReviewListBody(body) {
  return hasOfflineReviewHeader(body) && (body.endsWith('\n'+OFFLINE_REVIEW_READY)
    || body.endsWith('\n'+OFFLINE_DRAFT_DETAIL_PROMPTS.cancel));
}

export function offlineReviewTextFallback(body) {
  if (!isOfflineReviewListBody(body)) return body;
  if (body.endsWith('\n'+OFFLINE_REVIEW_READY)) return body+'\n'+OFFLINE_TYPED_CHOICES;
  return body.includes('\n'+OFFLINE_DRAFT_DETAIL_PROMPTS.direction+'\n')
    ? body+'\n'+OFFLINE_DIRECTION_TEXT_FALLBACK : body;
}

const wholeReviewLines = new Set([
  OFFLINE_REVIEW_HEADER, OFFLINE_LEGACY_REVIEW_HEADER, OFFLINE_DIRECTION_PROMPT, OFFLINE_LINE_ITEMS_PROMPT,
  OFFLINE_DIRECTION_TEXT_FALLBACK, 'If your business issued this invoice, reply “We issued this invoice”.',
  OFFLINE_BLOCKED_PROMPT, OFFLINE_NOT_SAVED, OFFLINE_REVIEW_READY, OFFLINE_TYPED_CHOICES, OFFLINE_REVIEW_TOO_LONG,
  ...Object.values(OFFLINE_DRAFT_DETAIL_PROMPTS), ...Object.values(OFFLINE_VALIDATION_PROMPTS),
  OFFLINE_CONFIRM_PROMPT+' Tap Confirm or Cancel.',
  OFFLINE_CONFIRM_PROMPT+' Reply yes to confirm, or cancel.',
]);
const assumptionValues = Object.values(OFFLINE_ASSUMPTIONS);
const assumptionLines = new Set(Array.from({length:2**assumptionValues.length},(_,mask)=>{
  const parts=assumptionValues.filter((_,index)=>mask & (1<<index));
  return 'Assumptions: '+(parts.join('; ') || 'none')+'.';
}));
const wholeReplies = new Set([
  OWNER_ACTION_CHOICES_UNAVAILABLE_REPLY, SAFE_GUARD_REPLY, OFFLINE_REVIEW_TOO_LONG, OFFLINE_SUPPLIER_REPLY,
  ...Object.values(OFFLINE_EDIT_PROMPTS),
  'Connected. Ask me about your invoices, balances, or files.',
  'I couldn’t link this number. Get a new code in cetld Settings and send it here.',
  'Contact the business that issued your invoice to verify your WhatsApp number.',
  'You can receive WhatsApp updates again. Reply STOP to opt out.',
  'WhatsApp updates are off. We won’t message you again.',
]);

// Match only public copy at its renderer's structural position. An invoice
// number, a customer name, a raw evidence string, or even a longer match
// crossing into a field value cannot become public through this function.
export function publicReplySpans(body) {
  if (wholeReplies.has(body)) return [[0,body.length]];
  const branding = body.lastIndexOf('\n\n- ');
  if (branding >= 0 && wholeReplies.has(body.slice(0,branding))) return [[0,branding]];
  if (!hasOfflineReviewHeader(body)) return [];
  const spans = [];
  for (const {0: line,index} of body.matchAll(/[^\n]+/g)) {
    if (wholeReviewLines.has(line)) {
      spans.push([index,index+line.length]);
      continue;
    }
    if (assumptionLines.has(line)) {
      spans.push([index,index+line.length]);
      continue;
    }
    const summaryLabel = [...Object.values(OFFLINE_SUMMARY_LABELS),'📅 Invoice date: '].find(value=>line.startsWith(value));
    if (summaryLabel) {
      const end=line.slice(summaryLabel.length)===OFFLINE_MISSING_VALUE?line.length:summaryLabel.length;
      spans.push([index,index+end]);
      // The date remains visible to the private-value scanner.
      if (summaryLabel===OFFLINE_SUMMARY_LABELS.dueDate && /^\d{4}-\d{2}-\d{2} \(from your caption\)$/u.test(line.slice(summaryLabel.length)))
        spans.push([index+line.length-OFFLINE_CAPTION_NOTE.length,index+line.length]);
      continue;
    }
    const caption = /^due date: \d{4}-\d{2}-\d{2}( \(owner caption\)\.)$/u.exec(line);
    if(caption)spans.push([index+line.length-caption[1].length,index+line.length]);
    const label = Object.values(OFFLINE_REVIEW_LABELS).find(value=>line.startsWith(value+': '));
    if (label) spans.push([index,index+label.length+1]);
  }
  return spans;
}
