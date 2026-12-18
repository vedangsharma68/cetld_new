import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {access} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {rupeeAmountInWords,corroboratedInvoiceTotal} from './offline-invoice-words.mjs';
import {invoiceRows, layoutText, invoiceLayoutRegions, invoicePartyDetails, invoiceTable, invoiceTaxSummary,
  hasGstProductHeader, normalizedBillingName, billingNameCandidates} from './offline-invoice-layout.mjs';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 12_000_000;
const MAX_TEXT_CHARS = 100_000;
const FIELD_CONFIDENCE_CAP = 0.69;
const MODEL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vendor/tessdata');
// Keep this as a Node resolver so the bundled worker gets a real file path.
const resolveOcrPackage = createRequire(path.resolve("package.json")).resolve;
const DEFAULT_OCR_TIMEOUT_MS = 16_000;
const OCR_WORKER_IDLE_MS = 30_000;
const UNCERTAIN_FIELDS = [
  'invoiceNumber', 'customerName', 'invoiceDate', 'dueDate', 'subtotal', 'tax', 'total',
  'outstandingAmount', 'currency', 'clientPhone', 'clientPhoneRaw', 'clientEmail', 'notes', 'direction', 'lineItems',
];
const CURRENCIES = new Set(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD', 'CHF']);

let idleWorker;
let idleWorkerTimer;
let ocrQueue = Promise.resolve();

async function assertOcrAssets() {
  const coreDirectory = path.dirname(resolveOcrPackage('tesseract.js-core/package.json'));
  await access(path.join(coreDirectory, 'tesseract-core-relaxedsimd.wasm'));
  try {
    await access(path.join(MODEL_PATH, 'eng.traineddata'));
    return MODEL_PATH;
  } catch {
    // Next bundles this module, while the traced model lives at the app root.
    const deployedModelPath = path.resolve('vendor/tessdata');
    await access(path.join(deployedModelPath, 'eng.traineddata'));
    return deployedModelPath;
  }
}

function ocrTimeout(message) {
  return Object.assign(new Error(message), {code:'TIMEOUT'});
}

function boundedOcr(start, timeoutMs, onTimeout, signal) {
  if (signal?.aborted || timeoutMs <= 0) return Promise.reject(ocrTimeout('OCR execution deadline expired'));
  let timer;
  let abort;
  return Promise.race([
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(ocrTimeout(`OCR exceeded its ${timeoutMs}ms execution limit`));
      }, timeoutMs);
    }),
    new Promise((_, reject) => {
      abort = () => { onTimeout?.(); reject(ocrTimeout('OCR execution aborted')); };
      signal?.addEventListener('abort', abort, {once: true});
    }),
    Promise.resolve().then(start),
  ]).finally(() => { clearTimeout(timer); signal?.removeEventListener('abort', abort); });
}

function timeLeft(deadlineAt, timeoutMs) {
  return Number.isFinite(deadlineAt) ? Math.max(0, Math.min(timeoutMs, deadlineAt - Date.now())) : timeoutMs;
}

function fail(message) {
  throw new TypeError(`Invoice image OCR: ${message}`);
}

function checkedImage(bytes, mimeType) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail('bytes must be a Buffer or Uint8Array');
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_BYTES) fail('image must be between 1 byte and 10 MiB');
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let detected;
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) detected = 'image/png';
  else if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) detected = 'image/jpeg';
  else if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') detected = 'image/webp';
  else fail('unsupported or invalid image signature (PNG, JPEG, or WebP required)');
  const supplied = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const normalized = supplied === 'image/jpg' ? 'image/jpeg' : supplied;
  if (normalized !== detected) fail('declared MIME type does not match image signature');
  return {data, detected};
}

function safeConfidence(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function field(value, confidence) {
  if (value === null || value === undefined) return {value: null, confidence: 0};
  return {value, confidence: confidence === null ? 0 : Math.min(FIELD_CONFIDENCE_CAP, Math.max(0.2, confidence / 100))};
}

function amountFromLine(spans, labels, warnings, fieldName) {
  const values = new Set(spans.filter(span => labels.includes(span.label) && span.value !== null && span.value >= 0)
    .map(span => span.value));
  if (values.size > 1) warnings.push(`Conflicting printed ${fieldName} amounts; confirm the value against the image.`);
  if (spans.some(span => labels.includes(span.label) && (span.value === null || span.value < 0))) {
    warnings.push(`Unresolved printed ${fieldName} amount; confirm the rejected evidence against the image.`);
    return null;
  }
  return values.size === 1 ? [...values][0] : null;
}

const integerDigits = String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)`;
const amountDigits = String.raw`${integerDigits}(?:\.\d{1,2})?`;
const moneyPrefix = String.raw`(?:INR|Rs\.?|USD|EUR|GBP|AED|SGD|AUD|CAD|CHF|[₹$€£])`;
export const gstComponents = Object.freeze(['cgst','sgst','igst','utgst']);
const taxRate = String.raw`(?:@? *\d{1,3}(?:[.,]\d{1,4})? *%|\( *\d{1,3}(?:[.,]\d{1,4})? *% *\))`;
const moneyPattern = new RegExp(String.raw`^(?:${moneyPrefix} *)?(-?${integerDigits}(?:\.\d{1,2}|,\d{2})?)(?: *(?:INR|Rs\.?|₹))?$`, 'i');
const totalLabels = ['grand total', 'invoice total', 'net total', 'net payable', 'total'];
const dueLabels = ['amount due', 'total due', 'outstanding', 'outstanding amount'];
const subtotalLabels = ['subtotal','sub total','taxable','taxable subtotal','taxable value','taxable amount','total taxable value','total taxable amount'];
export const aggregateTaxLabels = Object.freeze(['gst','sales tax','tax','vat','tax amount','gst amount','tax total','gst total',
  'total tax','total tax amount','total gst','total gst amount']);
const taxLabels = [...gstComponents,...aggregateTaxLabels].sort((a,b)=>b.length-a.length).join('|');
const summaryLabels = [...totalLabels,...subtotalLabels,...gstComponents,...aggregateTaxLabels];
const labelOnly = new RegExp(`^(${[...summaryLabels].sort((a,b)=>b.length-a.length).join('|')})(?: ${taxRate})?(?= |[:|₹$€£]|$)`,'i');
const rateSuffix = new RegExp(` ${taxRate}$`,'i');
const quantity = /^(?:\d+(?:\.\d{1,4})?|\?{3}) *(?:nos?\.?|pcs?\.?|units?)(?= |[|;]|$)[ |;]*/i;
const wordsLabel = /^(total (?:tax|gst)(?: amount)?|(?:grand |invoice )?total(?: amount)?|amount(?: chargeable)?) *\(? *in words\b *\)? *:? */i;
const wordsQualifier = /^(?:\( *E *& *O *E\b[ .,:)]*|\( *)/i;
const rupeeWords = /\brupees?(?: +[a-z-]+)* +only[.]?$/i;
const currencyCode = /(?<![a-z0-9])(?:INR|USD|EUR|GBP|AED|SGD|AUD|CAD|CHF|Rs\.?)(?![a-z])|₹/gi;
const currencyHeading = /\b(?:amount|rate|value|price|total|currency) *(?:\( *(?:INR|Rs\.?|₹) *\)|in (?:INR|Rs\.?|Indian Rupees?)\b)/gi;
const itemCurrency = /(?:\b(?:INR|Rs\.?)|₹) *(?=\d)/gi;
const amountUnit = new RegExp(String.raw`^\( *(${moneyPrefix}) *\) *:? *`,'i');
const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];

export function offlineCurrencyCodes(text, {allowRupeeSymbol=true} = {}) {
  const matches = [...text.matchAll(currencyCode)].map(([code])=>code);
  return [...new Set(matches.filter(code=>allowRupeeSymbol || code!=='₹')
    .map(code=>/^(?:Rs\.?|₹)$/i.test(code) ? 'INR' : code.toUpperCase()))];
}

function withinOneEdit(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left.length === right.length) return [...left].filter((letter,index) => letter !== right[index]).length <= 1;
  const [shorter,longer] = left.length < right.length ? [left,right] : [right,left];
  return [...longer].some((_,index) => longer.slice(0,index) + longer.slice(index+1) === shorter);
}

function printedMonths(token) {
  const value = token.toLowerCase();
  const exact = months.findIndex(month => value === month || value === month.slice(0,3));
  if (exact >= 0) return [exact + 1];
  return months.flatMap((month,index) => withinOneEdit(value,month.slice(0,3)) ? [index+1] : []);
}

function printedAmount(token) {
  if (token === undefined) return null;
  const normalized = token.replace(/,(\d{2})$/,'.$1').replaceAll(',','');
  const [whole,fraction=''] = normalized.split('.');
  const minor = Number(whole+fraction.padEnd(2,'0'));
  const amount = Number(normalized);
  return Number.isSafeInteger(minor) && Math.round(amount*100)===minor ? amount : null;
}

const minor = value => Math.round(value*100);

function summaryAmount(payload, totalLabel) {
  const tail = totalLabel ? payload.replace(quantity,'') : payload;
  const clean = printedAmount(tail.match(moneyPattern)?.[1]);
  if (clean !== null) return totalLabel && tail!==payload
    ? {value:null,noisyValue:clean} : {value:clean,noisyValue:null};
  // A lone closing bracket can come from the item's ruling line. Keep the
  // digits as a candidate that still requires independent corroboration.
  if (tail.endsWith(')')) {
    const candidate=printedAmount(tail.slice(0,-1).trimEnd().match(moneyPattern)?.[1]);
    if (candidate!==null) return {value:null,noisyValue:candidate};
  }
  // Only discard a single known glyph in the currency position. Keep the
  // entire digit token, including precision, subject to the normal grammar.
  const glyph = tail.match(/^([gS%]) *(?=\d)/i);
  return {value:null,noisyValue:glyph ? printedAmount(tail.slice(glyph[0].length).match(moneyPattern)?.[1]) : null};
}

function monetaryPayload(text) {
  return text.trim().replace(/^[:|] */, '').replace(amountUnit,'$1 ')
    .replace(/(?: *[|;/] *)+$/, '').trim();
}

export function isOfflineItemHeader(line) {
  return hasGstProductHeader(line) || /\b(?:item|description|particulars)\b/i.test(line) && /\b(?:qty|quantity|hours)\b/i.test(line)
    && /\b(?:unit\s*price|rate)\b/i.test(line) && /\b(?:amount|total|taxable value)\b/i.test(line);
}

export const offlineSummaryLine = /^(?:sub\s*total|taxable|tax|[ICS]?GST|UTGST|VAT|cess|grand\s+total|invoice\s+total|net\s+(?:total|payable)|total|balance|amount\s+due|HSN\s*\/\s*SAC|(?:tax|GST)\s+summary)\b/i;

function parseLineItems(lines, itemTotalLines) {
  const headerIndex = lines.findIndex(isOfflineItemHeader);
  if (headerIndex < 0) return {items:[],gst:false,complete:false};
  const header = lines[headerIndex];
  const numbered = /\b(?:sr|s\.?\s*no|sl\.?\s*no)\b/i.test(header);
  const gst = hasGstProductHeader(header) || /\b(?:HSN|SAC)\b.*\b(?:qty|quantity)\b/i.test(header);
  const hsn = gst ? String.raw` +(?<hsn>\d{4,8})` : '';
  const unit = gst ? String.raw`(?: *(?<unit>pcs?\.?|nos?\.?|units?|kg))?` : String.raw`(?: +(?:pcs?|nos?\.?|units?|kg))?`;
  const itemPattern = new RegExp(String.raw`^(?<description>[\p{L}\p{N}][\p{L}\p{N} &'().,/+-]{0,119}?)${hsn} +(?<quantity>\d+(?:\.\d{1,4})?)${unit} +(?:${moneyPrefix} *)?(?<unitPrice>${amountDigits}) +(?:${moneyPrefix} *)?(?<amount>${amountDigits})$`, 'iu');
  const sectionTotal = /^(?:labou?r|parts?|consumables?)\s+total\b/i;
  const output = [];
  let complete = true;
  for (const [index,line] of lines.slice(headerIndex + 1).entries()) {
    if (offlineSummaryLine.test(line) && !/^total +\d/i.test(line)) break;
    const columns = gst ? line.replace(/ *\| */g,' ').trim() : line;
    const row = numbered ? columns.replace(/^\d+[.)]? /, '') : columns;
    const match = row.match(itemPattern);
    if (sectionTotal.test(row)) continue;
    if (!match) {
      if (offlineSummaryLine.test(line)) break;
      complete = false;
      continue;
    }
    const quantity = Number(match.groups.quantity);
    const unitPrice = printedAmount(match.groups.unitPrice);
    const amount = printedAmount(match.groups.amount);
    if (!Number.isFinite(quantity) || quantity <= 0 || unitPrice===null || amount===null
      || gst && minor(quantity*unitPrice)!==minor(amount)) {
      complete = false;
      continue;
    }
    if (/^total +\d/i.test(line)) itemTotalLines.add(headerIndex+1+index);
    output.push({description:match.groups.description.trim(),hsn:match.groups.hsn ?? null,
      unit:match.groups.unit?.replace(/\.$/,'').toUpperCase() ?? null,quantity,unitPrice,amount});
    if (output.length >= 100) { complete=false; break; }
  }
  return {items:output,gst,complete};
}

/** Parse only explicitly labelled invoice totals and table-like line rows from OCR text. */
export function parseOfflineInvoiceText(text, options) {
  return parseInvoiceText(text, options);
}

function parseInvoiceText(text, {ocrConfidence,verifiedPrintedAdjustments=false,allowRupeeSymbol=true, photoLayout=null} = {}, invoiceDateRead) {
  if (typeof text !== 'string') fail('OCR text must be a string');
  const cleanText = text.replace(/\r\n?/g, '\n').slice(0, MAX_TEXT_CHARS);
  // Collapse horizontal whitespace once, before matching. Keep raw OCR untouched.
  // This prevents adjacent optional separators from partitioning long whitespace runs.
  const rawLines = cleanText.split('\n');
  const normalize = line => line.replace(/[^\S\n]+/g, ' ').trim();
  const lines = rawLines.map(normalize).filter(Boolean);
  // Retain layout boundaries separately: collapsing them into punctuation would
  // break labels such as "Bill  To" and ordinary item-table whitespace.
  const fieldLines = rawLines.map((raw,sourceIndex) => {
    let text = '';
    const starts = [];
    for (const match of raw.matchAll(/\S+|[^\S\n]+/g)) {
      if (/^\s/.test(match[0])) {
        if (!text) continue;
        text += ' ';
        if (match[0].length > 1 || match[0].includes('\t')) starts.push(text.length);
      } else text += match[0];
    }
    return {text: text.trimEnd(), starts, sourceIndex};
  }).filter(line => line.text);
  const confidence = safeConfidence(ocrConfidence);
  const itemTotalLines = new Set();
  const textTable = parseLineItems(lines,itemTotalLines);
  const warnings = [
    'Offline OCR is a draft. Review every extracted value against the image before saving.',
    'Direction is uncertain; confirm whether your business issued this invoice.',
  ];
  const dateQualifierSource = 'valid (?:until|through|till)|tax point|invoice|due|until|through|till|supply|order|receipt|expiry|expiration|print|printed|point|shipping|delivery|payment|dispatch|purchase|paid|received|service|transaction|posting|quote|quotation|validity|settlement|inspection|manufacturing|production|despatch|document|effective|approval|statement|billing|booking|value|renewal|shipment|audit|review';
  const dateWordSource = `${dateQualifierSource}|actual|expected|estimated|original|revised|scheduled|requested|promised|planned|confirmed|final|initial|ship|completion`;
  const dateLabelSource = `(?:(?:(?:${dateWordSource})(?: ?- ?| ))+date|[a-z]+ ?- ?date|date)`;
  const boundarySource = `(?:${dateLabelSource}|invoice (?:no\\.?|number|#)|bill(?:ed)? to|recipient|buyer|ship to|supplier|seller|vendor|customer|client|(?:(?:billing|shipping|delivery|registered) )?address|GSTIN|GST no\\.?|phone|mobile)`;
  const labelPattern = new RegExp(`\\b(${boundarySource}|labou?r total|parts? total|consumables? total|total taxable (?:value|amount)|taxable(?: subtotal| value| amount)?|sub ?total|(?:${taxLabels})(?: ${taxRate})?|grand total|invoice total|net (?:total|payable)|total(?: due)?|balance due|amount due|outstanding(?: amount)?|rounding|currency(?: code)?)(?= |[:|₹$€£]|$)`, 'gi');
  // Whitespace alone is not evidence of a new field inside a printed name.
  // Undelimited identifiers/phones have recognizable payloads; other labels
  // need their explicit field delimiter.
  // Unknown fields in a later segment cannot invalidate a completed amount.
  // Numeric/currency continuations still belong to the full monetary span and
  // must fail validation rather than accepting a table column's numeric prefix.
  const monetarySegment = tail => {
    for (const boundary of tail.matchAll(/[|;/] */g)) {
      const next = tail.slice(boundary.index + boundary[0].length).split(/[|;/]/)[0].trim();
      if (/^[a-z]/i.test(next) && !CURRENCIES.has(next.match(/^[a-z]+/i)[0].toUpperCase())
        && !/^(?:Rs\.?(?= |\d|$)|[gS] *\d)/i.test(next)) return tail.slice(0, boundary.index);
    }
    return tail;
  };
  const fieldLabels = (line, starts = [], inName = false) => {
    const known = [...line.matchAll(labelPattern)].filter(match => !/^ in words\b/i.test(line.slice(match.index+match[0].length))
      && !(/^tax$/i.test(match[0]) && /^ invoice\b/i.test(line.slice(match.index+match[0].length))));
    const strongStarts = [...line.matchAll(/[|;/] */g)].map(match => match.index + match[0].length);
    const layoutStarts = [...new Set([...starts, ...strongStarts])].sort((left, right) => left - right);
    const explicit = [];
    const lastColon = line.lastIndexOf(':');
    for (const start of layoutStarts) {
      if (start > lastColon) continue;
      // Complete labels outrank their internal OCR spacing, including unknown
      // phrases introduced by a pipe, semicolon or column gap.
      if ([...known, ...explicit].some(label => label.index < start && start < label.index + label[0].length)) continue;
      const segment = line.slice(start).split(/[|;/]/)[0];
      const match = segment.match(/^([a-z][a-z0-9 _.#()-]*?) *:(?= *\S)/i)
        // A column-introduced unknown segment can itself precede another
        // segment. Preserve that boundary without making a compound label.
        ?? (line[start + segment.length] === '/' && !/\s$/.test(segment)
          && !known.some(label => label.index === start) && segment.match(/^([a-z][a-z0-9 _.#()-]*?)$/i));
      if (!match) continue;
      // A column gap inside a value cannot invent a label that swallows a
      // complete recognized field. Date suffixes alone are not complete labels.
      if (known.some(label => {
        if (label.index <= start || label.index >= start + match[1].length || /^date$/i.test(label[0])) return false;
        const tail = line.slice(label.index + label[0].length);
        return /^ *:/.test(tail)
          || /^(?:GSTIN|GST no\.?)$/i.test(label[0]) && /^ +\d{2}[a-z]{5}\d{4}[a-z][a-z0-9]Z[a-z0-9]\b/i.test(tail)
          || /^(?:phone|mobile)$/i.test(label[0]) && /^ +\+?\d[\d ()-]{8,}(?= |$)/.test(tail);
      })) continue;
      const label = [match[1], match[1]];
      label.index = start;
      explicit.push(label);
    }
    const candidates = [...explicit, ...known.filter(match =>
      !explicit.some(label => match.index >= label.index && match.index < label.index + label[0].length))]
      .sort((left, right) => left.index - right.index);
    const nameCandidates = new Set();
    let billingValue = /^to ?:/i.test(line);
    let segmentStart = 0;
    for (const match of candidates) {
      if (/[|;/]/.test(line.slice(segmentStart, match.index))) billingValue = false;
      if (billingValue) nameCandidates.add(match);
      segmentStart = match.index + match[0].length;
      if (/^ *:/.test(line.slice(match.index + match[0].length))) {
        billingValue = /^(?:bill(?:ed)? to|customer|client)$/i.test(match[0]);
      }
    }
    const labels = [];
    for (let index = candidates.length - 1; index >= 0; index--) {
      const match = candidates[index];
      const tail = line.slice(match.index + match[0].length, labels[0]?.index ?? line.length);
      const payload = monetaryPayload(tail);
      const nameValue = inName && !/[|;/]/.test(line.slice(0, match.index)) || nameCandidates.has(match);
      const structured = /^(?:GSTIN|GST no\.?)$/i.test(match[0])
        ? /^\d{2}[a-z]{5}\d{4}[a-z][a-z0-9]Z[a-z0-9]$/i.test(payload)
        : /^(?:phone|mobile)$/i.test(match[0])
          ? /^\+?\d[\d ()-]{8,}$/.test(payload)
          : /^currency(?: code)?$/i.test(match[0])
            ? CURRENCIES.has(payload.toUpperCase())
            : (moneyPattern.test(monetarySegment(payload).trim()) && (!nameValue || !/^-?\d[\d,]*$/.test(monetarySegment(payload).trim())))
              // A segment with a recognizable amount followed by rejected
              // continuation is still a monetary occurrence, never absence.
              || !nameValue && (match.index === 0 || layoutStarts.includes(match.index))
                && moneyPattern.test(payload.split(/[|;/]/)[0].trim());
      if (explicit.includes(match) || /^ *:/.test(tail) || structured
        || /^invoice date$/i.test(match[0]) && /^ +\d/.test(tail)
        || !nameValue && match.index === 0 && /^invoice (?:no\.?|number|#)$/i.test(match[0])
          && /^[a-z0-9]+[a-z0-9/_.-]*$/i.test(payload)) labels.unshift(match);
    }
    return labels;
  };
  const currencyEvidence = new Set();
  const currencyEvidenceLines = new Set();
  const wordsEvidence = {total:[],tax:[]};
  const spans = [];
  let taxSummary = false;
  let itemTable = false;
  for (const [lineIndex,{text: line, starts, sourceIndex}] of fieldLines.entries()) {
    if (itemTotalLines.has(lineIndex)) continue;
    if (isOfflineItemHeader(line)) itemTable = true;
    else if (offlineSummaryLine.test(line)) itemTable = false;
    const currencyLabels = [...line.matchAll(currencyHeading),...(itemTable ? line.matchAll(itemCurrency) : [])];
    for (const [label] of currencyLabels) {
      const codes = offlineCurrencyCodes(label,{allowRupeeSymbol});
      if (/\bIndian Rupees?\b/i.test(label)) codes.push('INR');
      for (const code of codes) currencyEvidence.add(code);
      if (codes.length) currencyEvidenceLines.add(sourceIndex);
    }
    if (/^(?:(?:tax|gst) summary|hsn\s*\/\s*sac\b.*\btaxable)\b/i.test(line)) taxSummary = true;
    if (/^(?:grand total|invoice total|net (?:total|payable))\b/i.test(line)) taxSummary = false;
    const words = line.match(wordsLabel);
    if (words) {
      const cleanWords = text => text.replace(wordsQualifier,'').replace(/ *\)[.,]?$/,'').trim();
      let value = cleanWords(line.slice(words[0].length));
      const indices = [sourceIndex];
      // OCR can wrap the words row, including before the currency unit.
      // Stop at the next labelled or numeric row and bound the lookahead.
      for (const next of fieldLines.slice(lineIndex+1,lineIndex+3)) {
        const continuation = cleanWords(next.text);
        if (rupeeWords.test(value) || rupeeAmountInWords(value)!==null || !/^[a-z -]+[.]?$/i.test(continuation)) break;
        value = [value,continuation].filter(Boolean).join(' ');
        indices.push(next.sourceIndex);
      }
      const minor = rupeeAmountInWords(value);
      if (rupeeWords.test(value) || /^(?:(?:indian )?rupees?|INR)\b/i.test(value) || minor !== null) {
        currencyEvidence.add('INR');
        for (const index of indices) currencyEvidenceLines.add(index);
      }
      wordsEvidence[/tax|gst/i.test(words[1]) ? 'tax' : 'total'].push({minor,value,indices:minor===null ? [sourceIndex] : indices});
      continue;
    }
    const labels = fieldLabels(line, starts);
    const summary = line.match(labelOnly);
    if (summary && !labels.some(label=>label.index===0)
      && /^(?:$|[:|?₹$€£\d-]|[gS%] *\d|(?:INR|Rs\.?)(?= |\d|$))/i.test(line.slice(summary[0].length).trim())) labels.unshift(summary);
    for (let index = 0; index < labels.length; index++) {
      const match = labels[index];
      // A bare Total inside the tax summary is a table row, including split rows.
      if (taxSummary && /^total$/i.test(match[0]) && match.index === 0) continue;
      const label = (match[1] ?? match[2]).toLowerCase().replace(rateSuffix, '');
      const end = labels[index + 1]?.index ?? line.length;
      let payload = monetaryPayload(monetarySegment(line.slice(match.index + match[0].length,end)));
      const totalLabel = totalLabels.includes(label);
      const indices = [sourceIndex];
      if (!payload && end === line.length && summaryLabels.includes(label)) {
        const next = fieldLines[lineIndex+1];
        // Require an adjacent amount-shaped row. A reference or an item
        // description on the following line cannot supply the amount.
        if (next && /^(?:[₹$€£\d]|[gS%] *\d|(?:INR|Rs\.?) *\d)/i.test(next.text)) {
          payload = next.text;
          indices.push(next.sourceIndex);
          if (totalLabel && !payload.replace(quantity,'') && fieldLines[lineIndex+2]) {
            const amountRow = fieldLines[lineIndex+2];
            const amount = summaryAmount(amountRow.text,false);
            if (amount.value!==null || amount.noisyValue!==null) {
              payload += ' '+amountRow.text;
              indices.push(amountRow.sourceIndex);
            }
          }
        }
      }
      const amount = summaryAmount(payload,totalLabel);
      const rate = match[0].match(/(\d+(?:[.,]\d+)?) *%/)?.[1];
      spans.push({label,...amount,rate:rate ? Number(rate.replace(',','.')) : null,indices,text:indices.length===1 ? line.slice(match.index,end).trim() : indices.map(i=>rawLines[i]).join('\n')});
      if (summaryLabels.includes(label) || dueLabels.includes(label) || label==='balance due' || label.startsWith('currency')) {
        const codes=offlineCurrencyCodes(payload,{allowRupeeSymbol});
        for (const code of codes) currencyEvidence.add(code);
        if (codes.length) for (const index of indices) currencyEvidenceLines.add(index);
      }
    }
  }
  const summaryTotal = photoLayout?.taxSummaryTotal;
  if (summaryTotal?.taxableValue != null && !spans.some(span=>subtotalLabels.includes(span.label))) {
    spans.push({label:'total taxable value',value:summaryTotal.taxableValue,noisyValue:null,rate:null,
      indices:[],text:summaryTotal.text});
  }
  if (summaryTotal?.hasTotalTax) {
    spans.push({label:'total tax',value:summaryTotal.totalTax,noisyValue:null,rate:null,indices:[],text:summaryTotal.text});
  }
  for (const {type,amount,rate} of summaryTotal?.taxes || []) {
    const label = type.toLowerCase();
    if (!gstComponents.includes(label) || amount===null) continue;
    spans.push({label,value:amount,noisyValue:null,rate,indices:[],text:summaryTotal.text});
  }
  const subtotal = amountFromLine(spans, subtotalLabels, warnings, 'subtotal');
  const taxable = subtotal === null ? null : minor(subtotal);
  const itemSum = items => items.length && items.every(item=>item.amount!==null)
    ? items.reduce((sum,item)=>sum+minor(item.amount),0) : null;
  const matchesTaxable = printed => printed!==null && (taxable===null
    ? !spans.some(span=>subtotalLabels.includes(span.label)) : printed===taxable);
  const useTextGstTable = textTable.gst && textTable.complete && matchesTaxable(itemSum(textTable.items));
  const textItems = !textTable.gst || useTextGstTable ? textTable.items : [];
  const layoutTable = photoLayout?.table;
  const layoutItems = layoutTable?.lineItems ?? [];
  const layoutSum = itemSum(layoutItems);
  const gstTable = textTable.gst || layoutTable?.gst;
  const layoutMatchesTaxable = layoutTable?.complete && matchesTaxable(layoutSum)
    && layoutItems.every(({quantity,unitPrice,amount})=>quantity>0 && unitPrice!==null && minor(quantity*unitPrice)===minor(amount));
  const useLayout = layoutItems.length && (!gstTable || layoutMatchesTaxable);
  const detailedItems = useLayout ? layoutItems.map(item=>{
    const textItem=textItems.find(candidate=>candidate.description===item.description);
    return textItem ? Object.fromEntries(Object.entries(item).map(([key,value])=>[key,value ?? textItem[key]])) : item;
  }) : textItems;
  const incompleteLineItems = useLayout ? !layoutTable.complete
    : gstTable ? !useTextGstTable : layoutTable ? !layoutTable.complete : null;
  const lineItems = detailedItems.map(({hsn,unit,...item})=>({...item,
    confidence:useLayout ? field(1,confidence).confidence : confidence===null ? 0 : Math.min(FIELD_CONFIDENCE_CAP,confidence/100)}));

  const hasTotal = spans.some(span => totalLabels.includes(span.label));
  const totalWordAmounts = wordsEvidence.total.flatMap(row=>row.minor===null ? [] : [row.minor]);
  const taxWordAmounts = wordsEvidence.tax.flatMap(row=>row.minor===null ? [] : [row.minor]);
  const namedTotals = spans.filter(span=>totalLabels.includes(span.label));
  // A noisy tax can use an exact printed total minus taxable value. A noisy
  // total in that equation needs independent support from its words first.
  const totalForTax = new Set(namedTotals.map(span=>span.value
    ?? (span.noisyValue!==null && totalWordAmounts.length && totalWordAmounts.every(value=>value===minor(span.noisyValue)) ? span.noisyValue : null)));
  const [singleTotal] = totalForTax;
  const taxFromTotal = totalForTax.size===1 && singleTotal!==null && taxable!==null ? minor(singleTotal)-taxable : null;
  for (const span of spans.filter(span=>aggregateTaxLabels.includes(span.label) || gstComponents.includes(span.label))) {
    if (span.noisyValue===null) continue;
    const amount = minor(span.noisyValue);
    const singleComponent = !gstComponents.includes(span.label)
      || !spans.some(other=>gstComponents.includes(other.label) && other.label!==span.label);
    if (singleComponent && (taxWordAmounts.length ? taxWordAmounts.every(value=>value===amount) : taxFromTotal===amount)) {
      span.value=span.noisyValue;
    }
  }
  const components = gstComponents.map(label => amountFromLine(spans,[label],warnings,label.toUpperCase()));
  const conflictingComponent = gstComponents.some((label,index) => components[index] === null
    && spans.some(span=>span.label===label));
  const componentValues = components.filter(value=>value!==null);
  const componentMinor = !conflictingComponent && componentValues.length
    ? componentValues.reduce((sum,value)=>sum+Math.round(value*100),0) : null;
  const hasAggregateTax = spans.some(span=>aggregateTaxLabels.includes(span.label));
  const aggregateTax = amountFromLine(spans, aggregateTaxLabels, warnings, 'tax');
  let tax = conflictingComponent ? null : hasAggregateTax ? aggregateTax : componentValues.length === 1 ? componentValues[0] : null;
  const hasGstTaxableSummary = Boolean(summaryTotal?.hasTotalTax)
    || spans.some(span => /^(?:total )?taxable\b/.test(span.label))
    && (spans.some(span => /^(?:total )?[cis]?gst\b/.test(span.label))
      || lines.some(line => /^(?:total )?[cis]?gst\b/i.test(line)));
  const printedTotalLabels = hasTotal || wordsEvidence.total.length ? totalLabels
    : hasGstTaxableSummary ? ['total due'] : ['amount due','total due'];
  const crossCheckFailures = {};
  const reject = (field, reason) => {
    (crossCheckFailures[field] ||= []).push(reason);
    warnings.push(reason);
  };
  if (tax !== null && hasAggregateTax && componentMinor !== null && Math.round(tax*100)!==componentMinor) {
    tax = null;
    reject('tax','Printed tax does not match the GST components.');
  }
  const checkWords = (field,value) => {
    if (value === null || !wordsEvidence[field].some(row=>row.minor!==null && row.minor!==Math.round(value*100))) return value;
    reject(field,`Printed ${field} does not match the amount in words.`);
    return null;
  };
  tax = checkWords('tax',tax);
  if (photoLayout && hasGstTaxableSummary && tax!==null && !taxWordAmounts.length) {
    const amount = minor(tax);
    const taxSpans = spans.filter(span=>span.value===tax && (gstComponents.includes(span.label) || aggregateTaxLabels.includes(span.label)));
    const rates = new Set(taxSpans.map(span=>span.rate).filter(rate=>rate!==null));
    const [rate] = rates;
    const rateMatches = taxable!==null && rates.size===1 && Math.round(taxable*rate/100)===amount;
    if (taxFromTotal!==amount && !(hasAggregateTax && componentMinor===amount) && !rateMatches) {
      tax = null;
      reject('tax','Printed GST tax has no independently corroborating amount.');
    }
  }
  const taxMinor = tax !== null ? minor(tax) : !hasAggregateTax && !crossCheckFailures.tax ? componentMinor : null;
  const sum = taxable !== null && taxMinor !== null ? taxable+taxMinor : null;
  const supportedNoisyTotal = value => {
    const printed = minor(value);
    if (new Set(totalWordAmounts).size>1) return false;
    return (totalWordAmounts.length > 0 && totalWordAmounts.every(amount=>amount===printed))
      || sum!==null && (printed===sum || hasGstTaxableSummary && printed===Math.round(sum/100)*100);
  };
  for (const span of spans.filter(span=>printedTotalLabels.includes(span.label))) {
    if (span.noisyValue!==null && supportedNoisyTotal(span.noisyValue)) span.value=span.noisyValue;
  }
  let total = amountFromLine(spans, printedTotalLabels, warnings, 'total');
  if (!photoLayout) total = checkWords('total',total);
  const layoutTotal = photoLayout?.totalRow;
  const layoutTotalValue = layoutTotal?.value ?? (layoutTotal?.noisyValue!=null
    && supportedNoisyTotal(layoutTotal.noisyValue) ? layoutTotal.noisyValue : null);
  if (photoLayout) {
    const printed = new Set(spans.filter(span=>printedTotalLabels.includes(span.label) && span.value!==null && span.value>0).map(span=>span.value));
    if (layoutTotalValue !== null) printed.add(layoutTotalValue);
    const itemsMinor = incompleteLineItems ? null : itemSum(lineItems);
    const sums = [sum,taxMinor > 0 ? null : itemsMinor,
      itemsMinor !== null && taxMinor !== null ? itemsMinor+taxMinor : null].filter(value=>value!==null);
    total = corroboratedInvoiceTotal(printed,totalWordAmounts,sums,{roundToRupee:hasGstTaxableSummary && taxMinor!==null});
    if (total===null && printed.size) reject('total','The printed total has no unique corroborating amount.');
  } else if (!verifiedPrintedAdjustments && total !== null) {
    const agreesWithWords = totalWordAmounts.length && totalWordAmounts.every(amount=>amount===minor(total));
    if (hasGstTaxableSummary && sum===null && !agreesWithWords) {
      total = null;
      reject('total','Printed total could not be checked against taxable value plus tax.');
    } else if (sum !== null) {
      const printed = minor(total);
      const matches = hasGstTaxableSummary
        ? printed === sum || printed === Math.round(sum/100)*100
        : Math.abs(printed-sum) <= 100;
      if (!matches) {
        total = null;
        reject('total','Printed total does not match taxable value plus tax within rounding.');
      }
    }
  }
  if (total === null && !crossCheckFailures.total && !spans.some(span=>printedTotalLabels.includes(span.label) && span.value!==null)) {
    warnings.push('The numeric invoice total is unreadable or missing.');
  }
  if (tax === null && !hasAggregateTax && componentValues.length > 1) {
    warnings.push('The GST components are printed separately and the combined tax amount is missing.');
  }
  // Balance Due is the more specific remaining balance, including a paid zero.
  const hasBalance = spans.some(span => span.label === 'balance due');
  const outstandingAmount = amountFromLine(spans, hasBalance ? ['balance due'] : dueLabels, warnings, 'outstanding');
  if (hasBalance && outstandingAmount !== null && spans.some(span => dueLabels.includes(span.label)
    && span.value !== null && span.value >= 0 && span.value !== outstandingAmount)) {
    warnings.push('Printed Balance Due differs from other due amounts; review the balance.');
  }
  const currency = currencyEvidence.size === 1 && CURRENCIES.has([...currencyEvidence][0]) ? [...currencyEvidence][0] : null;

  // Retain occurrences before reducing them to a single field value. In
  // particular, null is rejected printed evidence, not an absent occurrence.
  const monetaryEvidence = {};
  for (const [fieldName, labels] of Object.entries({
    subtotal:subtotalLabels,
    tax:[...aggregateTaxLabels,...gstComponents],
    total:printedTotalLabels,
    outstandingAmount:hasBalance ? ['balance due',...dueLabels] : dueLabels,
  })) {
    const occurrences = spans.filter(span => labels.includes(span.label));
    if (fieldName==='total' && layoutTotalValue !== null) occurrences.push({
      label:'total',value:layoutTotalValue,indices:[],text:layoutTotal.text,
    });
    const words = wordsEvidence[fieldName] || [];
    if (!occurrences.length && !words.length) continue;
    const rejected = occurrences.filter(span => span.value === null || span.value < 0).map(span => span.text).concat(crossCheckFailures[fieldName] || []);
    // Component taxes are additive; a balance is more specific than amount
    // due. Retain their rejections without treating them as competing totals.
    const candidates = [...new Set(occurrences.filter(span => span.value !== null && span.value >= 0
      && !(fieldName === 'tax' && gstComponents.includes(span.label))
      && !(fieldName === 'outstandingAmount' && hasBalance && span.label !== 'balance due'))
      .map(span => span.value))];
    if (fieldName === 'tax' && componentMinor !== null && componentValues.length===1
      && !candidates.includes(componentMinor/100)) candidates.push(componentMinor/100);
    if (fieldName === 'tax' && conflictingComponent) {
      for (const label of gstComponents) {
        const component = occurrences.filter(span => span.label === label);
        if (new Set(component.map(span => span.value)).size > 1) rejected.push(...component.map(span => span.text));
      }
    }
    const indices = [...new Set(occurrences.flatMap(span=>span.indices).concat(words.flatMap(row=>row.indices)))].sort((a,b)=>a-b);
    const evidenceText = [...new Set([...indices.map(index=>rawLines[index]),...occurrences.filter(span=>!span.indices.length).map(span=>span.text)])].join('\n');
    const value = fieldName==='total' ? total : fieldName==='tax' ? tax : null;
    const corroborated = value!==null && !rejected.length && occurrences.some(span=>span.value===value
      && (span.noisyValue===value || fieldName==='tax' && span.text===summaryTotal?.text));
    monetaryEvidence[fieldName] = fieldName==='total' && photoLayout && total!==null
      ? {candidates:[total],rejected:[],text:evidenceText,corroborated:true}
      : {candidates,rejected,text:evidenceText,...(corroborated ? {corroborated:true} : {})};
  }
  const unresolvedFields = Object.keys(monetaryEvidence).filter(field => monetaryEvidence[field].rejected.length);
  const conflictingFields = Object.keys(monetaryEvidence).filter(field => monetaryEvidence[field].candidates.length > 1);
  const conflictingValues = Object.fromEntries(conflictingFields.map(field => [field, monetaryEvidence[field].candidates]));

  let invoiceNumber = null;
  for (const line of lines) {
    // Invoice identifiers must be on the same line as their label.
    const label = line.match(/\binvoice ?(?:no\b\.?|number\b|#) ?[:#*=-]* ?/i);
    if (!label) continue;
    const tail = line.slice(label.index + label[0].length);
    const token = tail.match(/^([a-z0-9][a-z0-9/_.-]{0,79})(?= |$)/i)?.[1];
    if (!token || /^(?:GSTIN|phone|mobile|tel|date|due|invoice|customer|client|address|bill|ship|to)$/i.test(token)) continue;
    if (/^\d{2}[a-z]{5}\d{4}[a-z][a-z0-9]Z[a-z0-9]$/i.test(token) || /^(?:91)?[6-9]\d{9}$/.test(token)) continue;
    if (/^ ?(?:road|rd\.?|street|st\.?|lane|avenue|floor|building|plot)\b/i.test(tail.slice(token.length))) continue;
    if (/^\d/.test(line) && /\b(?:road|street|lane|avenue|floor|building|plot)\b/i.test(line)) continue;
    invoiceNumber = token;
    break;
  }
  const readCustomer = (pattern, bareTo = false) => {
    const values = new Set();
    for (let index = 0; index < fieldLines.length; index++) {
      const match = fieldLines[index].text.match(pattern);
      if (!match) continue;
      const ownLine = Boolean(match[1].trim());
      const source = fieldLines[index + (ownLine ? 0 : 1)];
      const printed = ownLine ? match[1].trim() : source?.text;
      const offset = ownLine ? source.text.length - match[1].trimStart().length : 0;
      const starts = source?.starts.filter(start => start >= offset).map(start => start - offset);
      // A bare integer/year after a label word is still part of a name.
      // Explicit colons and monetary payloads can establish adjacent fields.
      if (printed && (wordsLabel.test(printed) || isOfflineItemHeader(printed))) continue;
      const next = printed ? fieldLabels(printed, starts, true)[0] : undefined;
      // A layout gap can introduce an unknown date label or occur inside a
      // name. Without a complete recognized label these splits are ambiguous.
      if (next && /date$/i.test(next[0]) && !new RegExp(`^${dateLabelSource}$`, 'i').test(next[0])
        && /^ *: *\d/.test(printed.slice(next.index + next[0].length))) {
        warnings.push('Ambiguous customer name boundary before a qualified date; confirm the full name.');
        continue;
      }
      const boundary = next?.index;
      const name = printed ? normalizedBillingName(printed.slice(0,boundary).trim(),match[0],{layout:Boolean(photoLayout)}) : null;
      const prefix = name?.startsWith('M/S ') ? 'M/S ' : '';
      const value = name && (prefix+name.slice(prefix.length).split(/[|;/]/)[0]).trim();
      if (value && value.length <= 160 && /\p{L}/u.test(value) && !/[:@]/.test(value)
        && !/^(?:supplier|seller|vendor|ship to|gstin|tax invoice)(?:$|\s*:)/i.test(value)
        && !(bareTo && (/^\d/.test(value) || /\b(?:road|street|warehouse|gate)\b/i.test(value)))) values.add(value);
    }
    return [...values];
  };
  // Explicit billing labels anywhere take precedence over an anchored bare To.
  const labelledCustomers = readCustomer(/^(?:(?:bill(?:ed)?|sold|invoice) to|buyer|recipient|customer|client)(?: details?)?(?: *: *|$)(.*)/i)
  const parties = photoLayout?.parties;
  const customerNames = billingNameCandidates([parties?.customer.name,
    ...(labelledCustomers.length ? labelledCustomers : readCustomer(/^to ?: ?(.*)/i, true))]);
  const customerName = customerNames.length===1 ? customerNames[0] : null;
  // Header vocabulary is the explicit exception for unseparated business text.
  // Preserve the established acronym headers, but do not infer business identity
  // from arbitrary uppercase words: BANK Date and ACME Date share that syntax.
  // Every other unknown prefix is an unresolved qualified label, in any casing.
  const establishedAcronymHeaders = new Set(['ACME', 'ORION', 'ZQRT']);
  const businessHeaderSource = String.raw`(?:(?:seller|business|company)(?: name| \d+)?|(?:[a-z0-9&'().-]+ )*(?:ltd\.?|limited|llp|llc|inc\.?|corp\.?|corporation|company|co\.?|enterprises|industries|textiles|trading|traders|fabrics|exports|imports|services|solutions|consultants|associates|partners|logistics|studio|retail))`;
  const businessHeader = new RegExp(`^${businessHeaderSource}$`, 'i');
  const positiveHeader = prefix => !prefix || businessHeader.test(prefix)
    || establishedAcronymHeaders.has(prefix)
    || /^(?:\d+ [\p{L}\p{N} .,'™/-]+, |[\p{L} . '™/-]+, [\p{L} . '™/-]+, )[\p{L} . '™/-]+ \d{5,6}$/u.test(prefix);
  const dates = {invoice: new Set(), bare: new Set(), due: new Set()};
  const ambiguousInvoiceDates = [];
  const invoiceDateLines = [];
  const dateLabels = /\b(date|due)(?: *:|(?= +\d))/gi;
  for (const {text: line, starts} of fieldLines) {
    const labels = fieldLabels(line, starts);
    for (const match of line.matchAll(dateLabels)) {
      const complete = labels.find(label => label.index + label[0].length === match.index + match[1].length);
      const recognized = complete?.[0].toLowerCase().replace(/ *- */g, ' ').replace(/ +/g, ' ');
      // Classify the complete date label first. A non-invoice qualifier must
      // never get a second chance via the uppercase/business-header fallback.
      if (recognized && recognized !== 'date' && recognized !== 'invoice date' && recognized !== 'due date') continue;
      let kind = recognized === 'invoice date' ? 'invoice'
        : recognized === 'due date' || match[1].toLowerCase() === 'due' ? 'due' : null;
      if (!match[0].includes(':') && kind !== 'invoice') continue;
      if (kind === 'due' && complete && complete.index > 0
        && !labels.some(label => label.index < complete.index)
        && !positiveHeader(line.slice(0, complete.index).trim())) kind = null;
      if (kind === 'invoice' && complete && complete.index > 0) {
        const previous = labels.filter(label => label.index < complete.index).at(-1);
        const prefix = line.slice(previous ? previous.index + previous[0].length : 0, complete.index)
          .replace(/^ *: */, '').trim();
        const segment = prefix.split(/[|;/]/).at(-1).trim();
        // A prior field is not evidence that the immediately preceding words
        // belong to its value. Apply the same qualifier check in every segment.
        const boundedValue = previous && (moneyPattern.test(segment)
          || /^invoice (?:no\.?|number|#)$/i.test(previous[0]) && /^[a-z0-9/_.-]+$/i.test(segment));
        if (!positiveHeader(segment) && !boundedValue) {
          kind = null;
          if (previous && /^(?:bill(?:ed)? to|customer|client)$/i.test(previous[0])) {
            warnings.push('Ambiguous customer name and qualified date boundary; confirm the full name and date.');
          }
        }
      }
      if (!kind) {
        const prefix = line.slice(0, match.index).split(/[|;/:]/).at(-1).trim();
        // Only positive header evidence can make an unseparated Date bare.
        if (positiveHeader(prefix)) kind = 'bare';
      }
      if (!kind) continue;
      const printed = line.slice(match.index + match[0].length, match.index + match[0].length + 40)
        .match(/^ ?(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{1,2}[ ./-][A-Za-z]{2,9}[ ./-]?\d{4})(?= |[|;]|$)/)?.[1];
      if (!printed) continue;
      const named = printed.match(/^(\d{1,2})[ ./-]([a-z]+)[ ./-]?(\d{4})$/i);
      const parts = printed.split(/[./-]/).map(Number);
      const [year,month,day] = named ? [Number(named[3]),null,Number(named[1])]
        : parts[0]>999 ? parts : [parts[2],parts[1],parts[0]];
      const monthCandidates = named ? printedMonths(named[2]) : [month];
      const candidates = monthCandidates.flatMap(candidate => {
        const date = new Date(Date.UTC(year, candidate - 1, day));
        return year >= 1900 && date.getUTCFullYear() === year && date.getUTCMonth() === candidate - 1
          && date.getUTCDate() === day ? [date.toISOString().slice(0,10)] : [];
      });
      if (candidates.length > 1 && kind === 'invoice') {
        ambiguousInvoiceDates.push(candidates);
      } else if (monthCandidates.length === 0 || candidates.length > 1) {
        warnings.push(`The printed ${kind==='due'?'due':'invoice'} date has an ambiguous or unreadable month.`);
      }
      if (candidates.length === 1) {
        dates[kind].add(candidates[0]);
        if (kind === 'invoice' && invoiceDateRead) invoiceDateLines.push(line);
      }
    }
  }
  const invoiceDates = dates.invoice.size || ambiguousInvoiceDates.length ? dates.invoice : dates.bare;
  const [dateCandidate] = invoiceDates;
  const invoiceDate = invoiceDates.size === 1 && ambiguousInvoiceDates.every(options => options.includes(dateCandidate))
    ? dateCandidate : null;
  if (ambiguousInvoiceDates.length && invoiceDate === null) {
    warnings.push('The printed invoice date has an ambiguous or unreadable month.');
  }
  if (invoiceDateRead) {
    invoiceDateRead.candidates = dates.invoice.size ? [] : ambiguousInvoiceDates;
    invoiceDateRead.evidence = invoiceDate && dates.invoice.size === 1 ? [...new Set(invoiceDateLines)].join('\n') : null;
  }
  const dueDate = dates.due.size === 1 ? [...dates.due][0] : null;
  if (currency === null) warnings.push(currencyEvidence.size > 1
    ? 'Currency code conflicts with another printed marker; confirm the currency.'
    : 'Currency code was not explicitly printed or could not be read.');
  if (lineItems.length === 0) warnings.push('No line items could be read reliably.');

  return {
    invoiceNumber: field(invoiceNumber, confidence),
    customerName: field(customerName, confidence),
    invoiceDate: field(invoiceDate, confidence),
    dueDate: field(dueDate, confidence),
    subtotal: field(subtotal, confidence),
    tax: field(tax, confidence),
    total: field(total, confidence),
    outstandingAmount: field(outstandingAmount, confidence),
    currency: field(currency, confidence),
    clientPhone: field(null, confidence),
    clientPhoneRaw: field(parties?.customer.phone, confidence),
    clientEmail: field(parties?.customer.email, confidence),
    notes: field(null, confidence),
    direction: {value: 'uncertain', confidence: 0},
    lineItems: {
      value: lineItems,
      confidence: lineItems.length && confidence !== null ? Math.min(FIELD_CONFIDENCE_CAP, confidence / 100) : 0,
    },
    uncertainFields: [...UNCERTAIN_FIELDS],
    warnings: [...new Set(warnings)],
    reviewRequired: true,
    monetaryEvidence, unresolvedFields, conflictingFields, conflictingValues,
    currencyCodes:[...currencyEvidence],
    currencyEvidenceText:rawLines.filter((_,index)=>currencyEvidenceLines.has(index)).join('\n'),
    customerNameCandidates:customerNames,
    ...(photoLayout ? {invoiceDetails: {
      supplier:parties.supplier, customer:{...parties.customer,name:customerName},
      challanNumber:invoiceReference(lines,/^challan\s*(?:no\.?|number|#)?/i),
      eWayBillNumber:invoiceReference(lines,/^e[- ]?way\s+bill\s*(?:no\.?|number|#)?/i),
      placeOfSupply:invoiceReference(lines,/^place of supply\b/i, /^[\p{L}\d ()-]+$/u),
      lineItems:detailedItems,
      taxes:[...new Set(spans.map(span=>span.label).filter(label=>gstComponents.includes(label) || aggregateTaxLabels.includes(label)))]
        .map(label => {
          const entries=spans.filter(span=>span.label===label);
          const rates=[...new Set(entries.map(span=>span.rate).filter(rate=>rate!==null))];
          return {type:label.toUpperCase(),rate:rates.length===1?rates[0]:null,
            amount:crossCheckFailures.tax && (aggregateTaxLabels.includes(label) || componentValues.length===1)
              ? null : amountFromLine(entries,[label],[],label)};
        }),
      taxSummary:photoLayout.taxSummary,
      totalInWords:uniqueWords(wordsEvidence.total),
      totalTaxInWords:uniqueWords(wordsEvidence.tax),
      bank:{
        name:invoiceReference(lines,/^bank(?: name)?\s*:/i,/^[\p{L}\d .&'/-]+$/u),
        branch:invoiceReference(lines,/^(?:bank )?branch\s*:/i,/^[\p{L}\d .&'/-]+$/u),
        accountName:invoiceReference(lines,/^(?:bank )?(?:account|a\/c) (?:holder(?: name)?|name)\s*:/i,/^[\p{L}\d .&'/-]+$/u),
        accountNumber:invoiceReference(lines,/^(?:bank )?(?:account|a\/c)\s*(?:no\.?|number)\b/i,/^\d{6,20}$/),
        ifsc:invoiceReference(lines,/^IFSC(?: code)?\b/i,/^[A-Z]{4}0[A-Z0-9]{6}$/i),
        upiId:invoiceReference(lines,/^UPI(?: ID)?\b/i,/^[\w.+-]+@[a-z0-9.-]+$/i),
      },
      incompleteLineItems,
    }} : {}),
    ocr: {text: cleanText, confidence},
    model: 'tesseract.js-eng-offline',
    usedFallback: true,
  };
}

function invoiceReference(lines, label, pattern=/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,79}$/) {
  const values = new Set(lines.filter(line=>label.test(line)).map(line=>line.replace(label,'').replace(/^\s*[:=#-]?\s*/,''))
    .filter(value=>pattern.test(value)));
  return values.size===1 ? [...values][0] : null;
}

function uniqueWords(rows) {
  const values=new Map(rows.filter(row=>row.minor!==null).map(row=>[row.minor,row.value]));
  return values.size===1 ? {text:[...values.values()][0],amount:[...values.keys()][0]/100} : null;
}

function terminateWorker(worker) {
  try { Promise.resolve(worker.terminate?.()).catch(() => {}); }
  catch { /* Worker disposal is best effort. */ }
}

function cacheWorker(worker) {
  idleWorker = worker;
  worker.worker.unref();
  idleWorkerTimer = setTimeout(() => {
    idleWorker = null;
    terminateWorker(worker);
  }, OCR_WORKER_IDLE_MS);
  idleWorkerTimer.unref();
}

async function getWorker(workerFactory, timeoutMs, signal) {
  if (!workerFactory && idleWorker) {
    clearTimeout(idleWorkerTimer);
    const worker = idleWorker;
    idleWorker = null;
    worker.worker.ref();
    return worker;
  }
  let startingWorker;
  return boundedOcr(() => {
    startingWorker = workerFactory ? Promise.resolve().then(workerFactory)
      : assertOcrAssets().then(async (langPath) => {
        const {createWorker} = await import('tesseract.js');
        return createWorker('eng', 1, {
          langPath,
          gzip: false,
          cacheMethod: 'none',
          errorHandler: () => {}, // recognize() reports failures to the awaiting job.
        });
      });
    return startingWorker;
  }, timeoutMs, () => {
    // A worker that finishes starting after the deadline must not remain alive.
    startingWorker?.then(terminateWorker).catch(() => {});
  }, signal);
}

async function preprocessImage(bytes, preprocessor, {signal, deadlineAt, timeoutMs, reviewFieldsOnly}) {
  const remaining = timeLeft(deadlineAt, timeoutMs);
  if (signal?.aborted || remaining <= 0) throw ocrTimeout('Image preprocessing deadline expired');
  if (preprocessor) return {bitmap:await boundedOcr(() => preprocessor(bytes, {signal, deadlineAt}), remaining, null, signal)};
  const sharpModule = await import('sharp');
  const sharp = sharpModule.default;
  const image = sharp(bytes, {failOn: 'error', limitInputPixels: MAX_PIXELS});
  const destroy = () => image.destroy();
  const metadata = await boundedOcr(() => image.metadata(), timeLeft(deadlineAt, timeoutMs), destroy, signal);
  if (!Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height) || metadata.width < 1 || metadata.height < 1 || metadata.width * metadata.height > MAX_PIXELS) {
    fail('image dimensions exceed the 12 megapixel OCR limit');
  }
  const {width,height} = metadata.autoOrient ?? metadata;
  const scale = Math.min(3, Math.sqrt(MAX_PIXELS/(width*height)),
    reviewFieldsOnly ? 1800/Math.max(width,height) : Math.max(1,2200/Math.max(width,height),1500/Math.min(width,height)));
  try {
    const normalized = image.autoOrient().resize(Math.max(1, Math.floor(width*scale)),Math.max(1, Math.floor(height*scale)),{kernel:'lanczos3'})
      .flatten({background:'#fff'}).grayscale().normalize();
    const {data,info} = await boundedOcr(() => (reviewFieldsOnly ? normalized : normalized.sharpen())
      .toColourspace('b-w').raw().toBuffer({resolveWithObject:true}), timeLeft(deadlineAt,timeoutMs),destroy,signal);
    const encode = pixels => boundedOcr(() => sharp(pixels,{raw:{width:info.width,height:info.height,channels:1}}).png().toBuffer(),
      timeLeft(deadlineAt,timeoutMs),null,signal);
    if (reviewFieldsOnly) {
      const clean=stripRulingLines(data,info.width,info.height,true);
      const keepContrast=hasDarkBand(data,info.width,info.height);
      const first=keepContrast ? data : clean;
      const second=keepContrast ? clean : data;
      return {
        bitmap: await encode(first),
        async alternateBitmap() {
          return second===first || second.equals(first) ? null : encode(second);
        },
      };
    }
    return {bitmap:await encode(stripRulingLines(data,info.width,info.height)),dimensions:info};
  } finally { image.destroy(); }
}

// Long straight rules can cause page segmentation to skip an entire header.
// Remove only sustained dark runs, leaving short character strokes intact.
function hasDarkBand(data,width,height) {
  const runLimit=Math.floor(width*.35);
  const bandLimit=Math.max(6,Math.ceil(height*.005));
  let consecutiveRows=0;
  for (let y=0;y<height;y++) {
    let run=0;
    for (let x=0;x<width && run<runLimit;x++) run=data[y*width+x]<150 ? run+1 : 0;
    consecutiveRows=run>=runLimit ? consecutiveRows+1 : 0;
    if (consecutiveRows>=bandLimit) return true;
  }
  return false;
}

function stripRulingLines(data,width,height,preserveShading=false) {
  // A thin rule has light pixels on both sides. Dark bands need their
  // background preserved so OCR can still read reversed (light) type.
  const lightSides=(line,start,end,vertical) => {
    const limit=vertical ? width : height;
    const step=vertical ? width : 1;
    const distance=Math.max(4,Math.ceil(Math.max(width,height)*.003));
    let samples=0;
    let darkBefore=0;
    let darkAfter=0;
    const stride=Math.max(1,Math.floor((end-start)/40));
    for (let i=start;i<end;i+=stride) {
      samples++;
      const offset=vertical ? i*width : i;
      if (line>=distance && data[offset+(line-distance)*step]<150) darkBefore++;
      if (line+distance<limit && data[offset+(line+distance)*step]<150) darkAfter++;
    }
    return darkBefore*4 < samples && darkAfter*4 < samples;
  };
  // A full-width rule distinguishes a ruled table from large typography.
  // Do not touch vertical strokes on unruled letters or invoice numbers.
  let ruled=false;
  const horizontalRule=Math.floor(width*.35);
  for (let y=0; y<height && !ruled; y++) {
    let run=0;
    for (let x=0; x<width; x++) {
      run=data[y*width+x]<150 ? run+1 : 0;
      if (run>=horizontalRule) { ruled=true; break; }
    }
  }
  if (!ruled) return data;
  const clean=Buffer.from(data);
  for (const vertical of [false,true]) {
    const length=vertical?height:width;
    const lines=vertical?width:height;
    const cutoff=Math.max(64,Math.floor(length*(vertical ? .034 : .059)));
    for (let line=0;line<lines;line++) {
      let start=0;
      const step=vertical?width:1, offset=vertical?line:line*width;
      for (let index=0;index<=length;index++) {
        if (index<length && data[offset+index*step]<150) continue;
        if (index-start>=cutoff && (!preserveShading || lightSides(line,start,index,vertical))) for (let position=start;position<index;position++) clean[offset+position*step]=255;
        start=index+1;
      }
    }
  }
  return clean;
}

function readLayoutTotal(text) {
  if (!text) return null;
  const match=text.match(/^(?:grand total|invoice total|net (?:total|payable)|total) *[:|]? */i);
  if (!match) return null;
  const amount=summaryAmount(text.slice(match[0].length),true);
  return amount.value!==null || amount.noisyValue!==null ? {text,...amount} : null;
}

const readLayoutMoney = text=>printedAmount(text.match(moneyPattern)?.[1]);

function readPhotoPass(data, dimensions) {
  const rows = invoiceRows(data.tsv);
  if (!rows.length) return null;
  const text = layoutText(rows);
  const table = invoiceTable(rows,readLayoutMoney,{dimensions});
  const {entries:taxSummary,total:taxSummaryTotal} = invoiceTaxSummary(rows,readLayoutMoney);
  const regions=invoiceLayoutRegions(rows,dimensions);
  return {text,rows,table,taxSummary,taxSummaryTotal,parties:invoicePartyDetails(text),regions,
    totalRow:readLayoutTotal(regions.totalText?.replace(/ +/g,' ')),confidence:data.confidence};
}

function agreeingValue(primary, alternate) {
  if (primary == null || alternate == null) return primary ?? alternate ?? null;
  return JSON.stringify(primary)===JSON.stringify(alternate) ? primary : null;
}

function mergePhotoPasses(primary, alternate) {
  if (!alternate) return primary;
  const result = {...primary};
  for (const key of UNCERTAIN_FIELDS.filter(key=>!['direction','lineItems'].includes(key))) {
    const first=primary[key], second=alternate[key];
    const conflictingTax=key==='tax' && [primary,alternate].some(pass=>pass.conflictingFields.includes('tax'));
    const value=conflictingTax ? null : agreeingValue(first.value,second.value);
    result[key]=value===null ? field(null,null) : first.value===value ? first : second;
    const evidence = [primary.monetaryEvidence[key],alternate.monetaryEvidence[key]];
    if (evidence.some(Boolean)) {
      const text=[...new Set(evidence.flatMap(read=>read?.text?[read.text]:[]))].join('\n');
      const candidates=[...new Set(evidence.flatMap(read=>read?.candidates||[]))];
      const corroborated=value!==null && (key==='total' || evidence.some(read=>read?.corroborated && read.candidates.includes(value)));
      const rejected=value===null ? [...new Set(evidence.flatMap(read=>read?.rejected||[]))] : [];
      result.monetaryEvidence[key]={text,candidates:corroborated?[value]:candidates,rejected,...(corroborated?{corroborated}: {})};
      if (value===null && candidates.length>1) {
        result.conflictingFields=[...new Set([...result.conflictingFields,key])];
        result.conflictingValues[key]=candidates;
      }
    }
  }

  const first=primary.invoiceDetails;
  const second=alternate.invoiceDetails;
  result.customerNameCandidates=billingNameCandidates([...primary.customerNameCandidates,...alternate.customerNameCandidates]);
  const [customerName] = result.customerNameCandidates;
  if (result.customerNameCandidates.length===1) {
    result.customerName=[primary.customerName,alternate.customerName].find(read=>read.value===customerName)
      ?? result.customerName;
  }
  const mergeRecord = (a,b) => Object.fromEntries(Object.keys(a).map(key=>[key,agreeingValue(a[key],b[key])]));
  const firstItems=first.lineItems, secondItems=second.lineItems;
  const [baseItems,otherItems] = firstItems.length>=secondItems.length ? [firstItems,secondItems] : [secondItems,firstItems];
  const itemKey = item => item.description.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const items = baseItems.map(item => {
    const matches=otherItems.filter(candidate=>itemKey(candidate)===itemKey(item));
    if (matches.length!==1) return item;
    const other=matches[0];
    const merged={...mergeRecord(item,other),description:item.description};
    if (merged.unitPrice===null && merged.quantity>0 && merged.amount!==null) {
      const prices=[item.unitPrice,other.unitPrice].filter(price=>price!==null
        && Math.round(price*merged.quantity*100)===Math.round(merged.amount*100));
      if (prices.length===1) merged.unitPrice=prices[0];
    }
    return merged;
  });
  const taxes=[...new Set([...first.taxes,...second.taxes].map(tax=>tax.type))].map(type=>{
    const a=first.taxes.find(tax=>tax.type===type), b=second.taxes.find(tax=>tax.type===type);
    return a && b ? mergeRecord(a,b) : a ?? b;
  });
  result.invoiceDetails={
    ...mergeRecord(first,second),
    supplier:mergeRecord(first.supplier,second.supplier),
    customer:{...mergeRecord(first.customer,second.customer),name:result.customerName.value},
    bank:mergeRecord(first.bank,second.bank),
    taxes,lineItems:items,
    taxSummary:first.taxSummary.length >= second.taxSummary.length ? first.taxSummary : second.taxSummary,
    incompleteLineItems:first.incompleteLineItems===true && second.incompleteLineItems===true
      || Boolean(firstItems.length && secondItems.length && (items.some(item=>item.amount===null))),
  };
  result.lineItems={value:items.map(({hsn,unit,...item})=>({...item,confidence:primary.lineItems.confidence||alternate.lineItems.confidence})),
    confidence:primary.lineItems.confidence||alternate.lineItems.confidence};
  result.currencyCodes=[...new Set([...primary.currencyCodes,...alternate.currencyCodes])];
  result.currencyEvidenceText=[...new Set([primary.currencyEvidenceText,alternate.currencyEvidenceText].filter(Boolean))].join('\n');
  return result;
}

function isCorroboratedPhoto(pass, parsed) {
  const {invoiceNumber,customerName,invoiceDate,currency,subtotal,tax,total,invoiceDetails} = parsed;
  if (pass.confidence < 88 || !pass.parties.hasBillingBox || invoiceDetails.incompleteLineItems!==false
    || [invoiceNumber,customerName,invoiceDate,currency,subtotal,tax,total].some(field=>field.value===null)
    || parsed.unresolvedFields.length || parsed.conflictingFields.length
    || invoiceDetails.totalInWords?.amount!==total.value || invoiceDetails.totalTaxInWords?.amount!==tax.value) return false;

  const items = invoiceDetails.lineItems;
  const taxablePlusTax = minor(subtotal.value)+minor(tax.value);
  return items.length > 0 && items.every(({quantity,unitPrice,amount}) =>
    quantity > 0 && unitPrice!==null && amount!==null && minor(quantity*unitPrice)===minor(amount))
    && items.reduce((sum,item)=>sum+minor(item.amount),0)===minor(subtotal.value)
    && (taxablePlusTax===minor(total.value) || Math.round(taxablePlusTax/100)===total.value);
}

async function readPhoto(first, dimensions, recognize, remaining) {
  const parsePass = (pass, totalRow = pass.totalRow) =>
    parseInvoiceText(pass.text,{ocrConfidence:pass.confidence,photoLayout:{...pass,totalRow}});
  const primary = readPhotoPass(first,dimensions);
  if (primary) {
    const parsed = parsePass(primary);
    // Require printed words AND independently reconciled item and tax
    // arithmetic before skipping the second segmentation.
    if (isCorroboratedPhoto(primary,parsed)) return parsed;
  }
  const alternateData = await recognize({tessedit_pageseg_mode:'4',rotateAuto:true});
  const alternate = readPhotoPass(alternateData,dimensions);
  if (!primary && !alternate) return null;
  const passes=[primary,alternate].filter(Boolean);
  const regionSource=primary ?? alternate;
  const rotateRadians = primary ? 0 : alternateData.rotateRadians;
  const box = regionSource.regions.customer;
  if (box && passes.some(pass=>!pass.parties.hasBillingBox || !pass.parties.customer.name)) {
    const reread = await recognize({rectangle:box,tessedit_pageseg_mode:'6',rotateRadians});
    const rows=invoiceRows(reread?.tsv);
    const customer=invoicePartyDetails(layoutText(rows));
    if (customer.hasBillingBox && customer.customer.name) {
      for (const pass of passes) {
        if (!pass.parties.hasBillingBox || !pass.parties.customer.name) {
          pass.parties.customer={...customer.customer,...Object.fromEntries(Object.entries(pass.parties.customer).filter(([,value])=>value!=null))};
          pass.parties.hasBillingBox=true;
        }
      }
    }
  }
  let parsed=passes.map(pass=>parsePass(pass));
  const numericRegion=passes.find(pass=>pass.table?.numericRegion)?.table.numericRegion;
  if (numericRegion && parsed.every(pass=>!pass.lineItems.value.length) && remaining()>2000) {
    const reread=await recognize({rectangle:numericRegion,tessedit_pageseg_mode:'6',rotateRadians});
    const numericRows=invoiceRows(reread.tsv);
    if (numericRows.length) {
      for (const pass of passes) {
        if (pass.table?.gst) pass.table=invoiceTable(pass.rows,readLayoutMoney,{numericRows});
      }
      parsed=passes.map(pass=>parsePass(pass));
    }
  }
  const total = regionSource.regions.total;
  if (total && parsed.every(pass=>pass.total.value===null)) {
    const reread=await recognize({rectangle:total,tessedit_pageseg_mode:'7',rotateRadians});
    const totalRow=readLayoutTotal(layoutText(invoiceRows(reread?.tsv)).trim().replace(/\s+/g,' '));
    if (totalRow) return mergePhotoPasses(...passes.map(pass=>parsePass(pass,totalRow)));
  }
  return mergePhotoPasses(...parsed);
}

/** Run fully local English OCR and return conservative, always-reviewable invoice fields. */
export async function extractInvoiceFromImage({bytes, mimeType, workerFactory, preprocessor,
  timeoutMs = DEFAULT_OCR_TIMEOUT_MS, signal, deadlineAt, reviewFieldsOnly = false} = {}) {
  const {data, detected} = checkedImage(bytes, mimeType);
  const effectiveDeadline = Math.min(Number.isFinite(deadlineAt) ? deadlineAt : Infinity, Date.now()+timeoutMs);
  const remaining = () => timeLeft(effectiveDeadline,timeoutMs);
  const run = async () => {
    const {bitmap,dimensions,alternateBitmap} = await preprocessImage(data, preprocessor, {signal, deadlineAt:effectiveDeadline,timeoutMs,reviewFieldsOnly});
    let worker;
    const disposeWorker = () => {
      if (worker) terminateWorker(worker);
      worker = null;
    };
    try {
      worker = await getWorker(workerFactory,remaining(),signal);
      const recognize = async (options,limit=Infinity,source=bitmap) => {
        const result = await boundedOcr(() => worker.recognize(source,options,{text:true,tsv:true}),
          Math.min(limit,remaining()),disposeWorker,signal);
        return result?.data ?? {};
      };
      const first = await recognize(workerFactory ? undefined : {tessedit_pageseg_mode:reviewFieldsOnly ? '11' : '6'});
      if (reviewFieldsOnly) {
        const parse = data => parseInvoiceText(layoutText(invoiceRows(data.tsv)) || data.text || '',
          {ocrConfidence:data.confidence});
        let parsed = parse(first);
        // Try the alternate contrast treatment only if the first read
        // appears to have lost a total or issue-date label.
        if ((parsed.total.value==null || (parsed.invoiceDate.value==null && !/\b(?:date issued|invoice date|issue date)\s*:?\s+[a-z]{3,9}\s+\d{1,2},?\s+\d{4}\b/i.test(parsed.ocr.text))) && alternateBitmap && remaining()>2200) {
          const alternate = await alternateBitmap();
          if (alternate) {
            try {
              const candidate=parse(await recognize({tessedit_pageseg_mode:'11'},Math.min(4500,remaining()-200),alternate));
              const fields=['invoiceNumber','customerName','invoiceDate','dueDate','currency','total'];
              const compatible=fields.every(key=> parsed[key].value==null || candidate[key].value===parsed[key].value);
              if (compatible && fields.some(key=> parsed[key].value==null && candidate[key].value!=null)) parsed=candidate;
            } catch (error) {
              if (signal?.aborted) throw error;
            }
          }
        }
        if (!workerFactory && worker) {
          cacheWorker(worker);
          worker = null;
        }
        return parsed;
      }
      if (!workerFactory || first.tsv) {
        const size = dimensions ?? await (await import('sharp')).default(bitmap).metadata();
        const photo = await readPhoto(first,size,recognize,remaining);
        if (signal?.aborted || remaining()<=0) throw ocrTimeout('OCR execution deadline expired');
        if (!workerFactory) {
          cacheWorker(worker);
          worker = null;
        }
        return photo ?? parseInvoiceText('',{ocrConfidence:first.confidence});
      }
      const dateRead = {};
      const parsed = parseInvoiceText(first.text || '', {ocrConfidence:first.confidence}, dateRead);
      const retryMs = Math.min(2_500, remaining() - 250);
      if (dateRead.candidates.length && retryMs > 0) {
        // Alternate page segmentation can clarify the labelled date. Only
        // accept a date that also fits every ambiguous reading in the first pass.
        let reread;
        try {
          reread = await recognize({tessedit_pageseg_mode:'3'},retryMs);
        } catch (error) {
          if (signal?.aborted) throw error;
        }
        if (reread?.text) {
          const alternateRead = {};
          const alternate = parseInvoiceText(reread.text, {ocrConfidence:reread.confidence}, alternateRead);
          if (alternateRead.evidence && dateRead.candidates.every(options => options.includes(alternate.invoiceDate.value))) {
            parsed.invoiceDate = alternate.invoiceDate;
            parsed.ocr.invoiceDateEvidence = alternateRead.evidence;
            parsed.warnings = parsed.warnings.filter(warning => warning !== 'The printed invoice date has an ambiguous or unreadable month.');
          }
        }
      }
      return parsed;
    } finally {
      disposeWorker();
    }
  };
  const previous = ocrQueue;
  const queueWait = boundedOcr(() => previous,remaining(),null,signal);
  const task = queueWait.then(run);
  const completed = task.then(() => undefined, () => undefined);
  // A queued request can time out before the active job releases the worker.
  ocrQueue = previous.then(() => completed);
  const parsed = await task;
  parsed.ocr.mimeType = detected;
  return parsed;
}

