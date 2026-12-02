// Tesseract may segment adjacent table columns into separate text blocks.
// Rebuild visual rows from their word coordinates before interpreting fields.
export function invoiceRows(tsv) {
  const words = String(tsv || '').split('\n').slice(1).flatMap(line => {
    const [level,,,,,,x,y,width,height,confidence,text] = line.split('\t');
    if (level !== '5' || !text?.trim() || /^[|_]+$/.test(text)) return [];
    const box = {x:Number(x),y:Number(y),width:Number(width),height:Number(height),confidence:Number(confidence),text};
    return box.width > 0 && box.height > 0 ? [box] : [];
  }).sort((a,b) => center(a) - center(b));
  const rows = [];
  for (const word of words) {
    const row = rows.at(-1);
    if (row && Math.abs(center(word)-center(row[0])) <= 0.52*Math.max(word.height,row[0].height)) row.push(word);
    else rows.push([word]);
  }
  return rows.map(row => row.sort((a,b) => a.x-b.x));
}

const center = word => word.y + word.height/2;
const right = word => word.x + word.width;
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
const billingLabel = /^(?:(?:customer|buyer|client|recipient)(?:\s+details?)?|bill(?:ed|ing)?\s+to|sold\s+to|invoice\s+to|to(?=\s*:))\s*(?::\s*|$)/i;
const supplierLabel = /^(?:supplier|seller|vendor|from)(?:\s+(?:name|details?))?\s*:\s*/i;
const referenceLabel = /^(?:invoice (?:no\.?|number|date)|due date|challan|e[- ]?way|place of supply|ship to|currency)\b/i;
// The product heading and the four distinct GST columns make the OCR
// variant "aty" identifiable without treating it as quantity in other prose.
export const hasGstProductHeader = line => /\bname\s+of\s+(?:product|goods)\b/i.test(line)
  && /\bHSN\s*\/\s*SAC\b/i.test(line) && /\b(?:qty|aty|quantity)\b/i.test(line)
  && /\brate\b/i.test(line) && /\btaxable\s+(?:value|amount)\b/i.test(line);
const hasTableHeader = line => hasGstProductHeader(line) || /\b(?:qty|quantity|hours)\b/i.test(line)
  && /\b(?:rate|price)\b/i.test(line) && /\b(?:amount|total|taxable value)\b/i.test(line)
  && /\b(?:description|particulars|items?|HSN|SAC)\b/i.test(line);
const tableStop = /^(?:taxable|sub\s*total|grand total|invoice total|net payable|total|[ICS]?GST|VAT|tax)\b/i;
const gstin = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/i;
const pan = /^[A-Z]{5}\d{4}[A-Z]$/i;
const footerStart = /^(?:bank|upi|tax summary|[ICS]?GST summary|total(?: tax)? in words)\b/i;
const dataLabel = /^(?:GSTIN|GST\s*(?:no\.?|number)|PAN|(?:contact |mobile |telephone )?phone|mobile|tel\.?|email|address|place of supply)\s*:?\s*/i;
const taxTypeHeading = /^(?:IGST|CGST|SGST|UTGST|GST|VAT|CESS)$/i;

export const stripTradingPrefix = name => name.replace(/^M\s*\/\s*S\.?\s+/i,'').trim();
const customerDetail = /^customer details?\b/i;
const tradingName = /^M(?:\s*\/\s*S|is)\.?\s+(?=\p{L})/iu;

export function normalizedBillingName(name, heading, {layout=false}={}) {
  const detail = customerDetail.test(heading);
  if (billingLabel.test(name) || detail && referenceLabel.test(name)) return null;
  // Preserve the trading prefix in a Customer Detail block. Other billing
  // formats retain their existing canonical name.
  if (detail && tradingName.test(name)) return name.replace(tradingName,'M/S ');
  return stripTradingPrefix(detail || layout ? name.replace(/^M(?:[SW]?S) +(?=\p{L})/u,'') : name);
}

export function billingNameCandidates(candidates) {
  const names = [...new Set(candidates.filter(Boolean))];
  return names.filter(name => !names.some(full => {
    if (!full.startsWith('M/S ') || full === name || name.startsWith('M/S ')) return false;
    const business = full.slice(4).toLowerCase();
    const fragment = name.toLowerCase();
    const beforeFragment = business[business.length-fragment.length-1];
    return fragment === business || /^[\p{L}]{4,}$/u.test(fragment) && business.endsWith(fragment)
      && beforeFragment!==undefined && /\p{L}/u.test(beforeFragment);
  }));
}

function wordText(word) {
  // A rejected token remains visible as a gap in the evidence. Never repair
  // OCR digits by interpreting similar-looking characters as numbers.
  return word.confidence < 65 && /\d/.test(word.text) ? '???' : word.text;
}

function textOf(row) {
  return row.map((word,index) => {
    const gap = index && word.x - right(row[index-1]);
    return (gap > Math.max(word.height,row[index-1]?.height ?? 0)*1.45 ? '   ' : index ? ' ' : '') + wordText(word);
  }).join('');
}

export function layoutText(rows) {
  const table = rows.findIndex(row => hasTableHeader(textOf(row)));
  return rows.map((row,index) => {
    const text = textOf(row);
    // Keep the item and tax tables aligned. A distant invoice metadata label
    // beside a party box belongs to its own field, even on the same baseline.
    return table < 0 || index < table
      ? text.replace(/ {3}(?=(?:invoice (?:no\.?|number|date)|challan|e[- ]?way|due date|customer details?|bill(?:ed)? to|GSTIN|PAN|phone|mobile|address)\b)/gi,'\n')
      : text;
  }).join('\n');
}

function readParty(lines, name) {
  const addressLines = [];
  const party = {name:name || null,address:null,gstin:null,pan:null,phone:null,email:null};
  for (const line of lines) {
    const label = line.match(dataLabel)?.[0];
    if (!label && gstin.test(line) && line.match(gstin)[0]===line) {
      party.gstin ??= line.toUpperCase();
      continue;
    }
    if (label && /^GST/i.test(label)) party.gstin ??= line.match(gstin)?.[0]?.toUpperCase() ?? null;
    else if (label && /^PAN/i.test(label)) {
      const printed = line.slice(label.length).trim();
      // Preserve a clearly labelled identifier even when a supplier's print
      // format includes a non-standard suffix.
      if (pan.test(printed) || /^[A-Z0-9]{10,15}$/i.test(printed)) party.pan ??= printed.toUpperCase();
    } else if (label && /phone|mobile|tel/i.test(label)) {
      const phone = line.slice(label.length).trim();
      if (/^\+?\d[\d ()-]{7,17}$/.test(phone)) party.phone ??= phone;
    } else if (label && /^email/i.test(label)) {
      party.email ??= line.match(/[\w.+-]+@[\w.-]+\.\w{2,}/)?.[0] ?? null;
    } else if (!label || /^address/i.test(label)) {
      const address = (label ? line.slice(label.length) : line).replace(/\?{3}/g,'').trim();
      if (address) addressLines.push(address);
    }
  }
  party.address = addressLines.join(', ') || null;
  return party;
}

function partyLines(lines) {
  return lines.filter(line => !referenceLabel.test(line) && !/^(?:tax invoice|original for|duplicate for|GST tax invoice)\b/i.test(line));
}

export function invoicePartyDetails(text) {
  const lines = text.split('\n').map(line => line.trim().replace(/\s+/g,' ')).filter(Boolean);
  const headerAt = lines.findIndex(line => hasTableHeader(line) || tableStop.test(line) && !/^tax invoice\b/i.test(line) || footerStart.test(line));
  const header = lines.slice(0,headerAt < 0 ? lines.length : headerAt);
  const billAt = header.findIndex(line => billingLabel.test(line));
  const billHeading = header[billAt]?.match(billingLabel)?.[0];
  const inline = billHeading && header[billAt].slice(billHeading.length);
  const billLines = billAt < 0 ? [] : partyLines(header.slice(billAt+1));
  const nameLine = inline || billLines[0];
  const name = nameLine && !dataLabel.test(nameLine) && /\p{L}/u.test(nameLine)
    && !/[:,@?]|\b\d{5,6}\b|^\d/.test(nameLine)
    ? normalizedBillingName(nameLine,billHeading,{layout:true})
    : null;
  const customer = readParty(inline || !name ? billLines : billLines.slice(1),name);
  const supplierLines = partyLines(header.slice(0,billAt < 0 ? header.length : billAt));
  const supplierAt = supplierLines.findIndex(line => supplierLabel.test(line));
  const seller = supplierAt >= 0 ? supplierLines[supplierAt].replace(supplierLabel,'') || supplierLines[supplierAt+1] : supplierLines[0];
  const supplierName = seller && !dataLabel.test(seller) && /\p{L}/u.test(seller) && !/[:@?]/.test(seller) ? stripTradingPrefix(seller) : null;
  const supplier = readParty(supplierLines.filter((line,index) => index>(supplierAt<0 ? 0 : supplierAt) && line!==seller && !supplierLabel.test(line)),supplierName);
  return {customer,supplier,hasBillingBox:billAt >= 0};
}

const totalLabel = /^(?:grand total|invoice total|net (?:total|payable)|total)(?=\s*[:|₹]|\s+(?:[\d?]|₹|Rs\.?\b|(?:[A-Z]{3}|[gS%])\s*\d)|\s*$)/i;

export function invoiceLayoutRegions(rows, dimensions) {
  if (!rows.length) return {};
  const pad = Math.max(8,Math.ceil(median(rows.flat().map(word => word.height))*0.55));
  const table = rows.findIndex(row => {
    const line=textOf(row);
    return hasTableHeader(line) || tableStop.test(line) && !/^tax invoice\b/i.test(line) || footerStart.test(line);
  });
  const header = rows.slice(0,table < 0 ? rows.length : table);
  const billAt = header.findIndex(row => billingLabel.test(textOf(row).split(/ {3}/)[0]));
  const rectangle = (left,top,end,bottom) => {
    const x = Math.max(0,Math.floor(left-pad)), y = Math.max(0,Math.floor(top-pad));
    const width = Math.min(dimensions.width,Math.ceil(end+pad))-x;
    const height = Math.min(dimensions.height,Math.ceil(bottom+pad))-y;
    return width > 0 && height > 0 ? {left:x,top:y,width,height} : null;
  };
  let customer;
  if (billAt >= 0) {
    const following = header.slice(billAt);
    const metadata = following.flatMap(row => row.filter((_,index) =>
      referenceLabel.test(row.slice(index).map(word=>word.text).join(' '))));
    const first = following[0][0];
    const rightColumn = Math.min(dimensions.width,...metadata.filter(word => word.x > first.x+6*pad).map(word=>word.x-pad));
    const end = Math.max(...following.flat().filter(word=>word.x<rightColumn).map(right));
    const bottom = Math.max(...following.flat().map(word=>word.y+word.height));
    customer = rectangle(first.x,first.y,Math.min(end,rightColumn),bottom);
  }
  // Walk upward past the tax summary and the amount-in-words rows. A tax
  // summary Total has no authority over the invoice's labelled total.
  const summary = rows.findIndex(row => /^(?:tax summary|GST summary|total(?: amount)? in words|HSN\s*\/\s*SAC\b.*taxable)\b/i.test(textOf(row)));
  const totals = rows.slice(0,summary < 0 ? rows.length : summary).reverse();
  const total = totals.find(row => totalLabel.test(textOf(row)));
  const totalRow = total && rectangle(total[0].x,Math.min(...total.map(word=>word.y)),
    dimensions.width-pad,Math.max(...total.map(word=>word.y+word.height)));
  return {customer,total:totalRow,totalText:total ? textOf(total) : null};
}

function tableCells(row, columns) {
  const cells = {};
  for (const word of row) {
    // Right-aligned values can start to the left of their column heading.
    const column = columns.findLast(({x})=>word.x+word.height*1.7>=x) ?? columns[0];
    (cells[column.key] ||= []).push(word);
  }
  return cells;
}

const cellText = words => (words || []).map(wordText).join(' ');
const quantityPattern = /^(\d+(?:\.\d{1,4})?)(?:\s*([A-Za-z.]+))?$/;
const amountsAgree = ({qty,unitPrice,amount})=>Boolean(qty && unitPrice!==null && amount!==null
  && Math.round(Number(qty[1])*unitPrice*100)===Math.round(amount*100));

function itemAmounts(cells, readMoney) {
  const unitPrice = readMoney(cellText(cells.unitPrice));
  const amount = readMoney(cellText(cells.amount));
  let qty = cellText(cells.quantity).match(quantityPattern);
  const rawQty = (cells.quantity || []).map(word=>word.text).join(' ').match(quantityPattern);
  if (!qty && unitPrice>0 && amountsAgree({qty:rawQty,unitPrice,amount})) qty=rawQty;
  return {qty,unitPrice,amount};
}

function itemNumericRegion(body, quantityHeading, dimensions) {
  if (!body.length || !dimensions || !quantityHeading) return null;
  const words=body.flat();
  const pad=Math.max(6,Math.ceil(median(words.map(word=>word.height))*0.75));
  const left=Math.max(0,quantityHeading.x-Math.max(2*pad,Math.ceil(quantityHeading.height*1.45)));
  const top=Math.max(0,quantityHeading.y+quantityHeading.height-4,Math.min(...words.map(word=>word.y))-pad);
  const rightEdge=Math.min(dimensions.width,Math.max(...words.map(right))+pad);
  const bottom=Math.min(dimensions.height,Math.max(...words.map(word=>word.y+word.height))+pad);
  return rightEdge>left && bottom>top ? {left,top,width:rightEdge-left,height:bottom-top} : null;
}

export function invoiceTable(rows, readMoney, {dimensions,numericRows=[]}={}) {
  const headerIndex = rows.findIndex(row => hasTableHeader(textOf(row)));
  if (headerIndex < 0) return null;
  const header = rows[headerIndex];
  const namedGst = hasGstProductHeader(textOf(header));
  const headings = header.map(word=>word.text.replace(/^[‘'|]+|[:|]+$/g,''));
  const taxableIndex = headings.findIndex((word,index)=>/^taxable$/i.test(word) && /^(?:value|amount)$/i.test(headings[index+1]));
  const columns = Object.entries({
    rowNumber:/^(?:sr\.?|sl\.?|s\.no|no\.)$/i,
    description:/^(?:description|particulars|item)s?$/i,
    hsn:/^(?:HSN|SAC)(?:\/SAC)?$/i, quantity:namedGst ? /^(?:qty\.?|aty|quantity)$/i : /^(?:qty\.?|quantity|hours)$/i,
    unit:/^(?:unit|uom|per)$/i, unitPrice:/^(?:rate|price)$/i, amount:/^(?:amount|total)$/i,
  }).flatMap(([key,pattern]) => {
    const index = key==='amount' && taxableIndex>=0 ? taxableIndex : headings.findIndex(heading=>pattern.test(heading));
    const word = header[index];
    // "Unit price" is a single column.
    if (!word || key==='unit' && /^price$/i.test(headings[index+1])) return [];
    return [{key,x:word.x}];
  }).sort((a,b) => a.x-b.x);
  if (!columns.some(column=>column.key==='description') && columns.some(column=>column.key==='hsn')) {
    const start = columns.find(column=>column.key==='rowNumber');
    const word = start ? header.find(word=>word.x===start.x) : null;
    columns.push({key:'description',x:word ? right(word)+word.height : header[0].x});
    columns.sort((a,b)=>a.x-b.x);
  }
  if (!['description','quantity','unitPrice','amount'].every(key=>columns.some(column=>column.key===key))) return null;
  const gst=columns.some(column=>column.key==='hsn');
  const quantityHeading=header.find(word=>word.x===columns.find(column=>column.key==='quantity').x);
  const items = [];
  const body = [];
  let complete = true;
  let continuation = [];
  for (const [index,row] of rows.slice(headerIndex+1).entries()) {
    const line = textOf(row);
    if (tableStop.test(line)) break;
    const cells = tableCells(row,columns);
    const cell = key => cellText(cells[key]);
    const next = rows[headerIndex+index+2];
    // This unlabelled amount can delimit the item table at the start of the
    // tax section. It supplies no invoice subtotal.
    if (gst && items.length && Object.keys(cells).length===1 && cells.amount && readMoney(cell('amount'))!==null
      && next && tableStop.test(textOf(next))) break;
    const description = cell('description').replace(/^(?:\d+[.)]?|\?{3}) /,'').trim();
    if (!columns.some(({key})=>!['description','rowNumber'].includes(key) && cell(key)) && description) {
      if (items.length && !continuation.length && row[0].y-items.at(-1).bottom < row[0].height*1.15)
        items.at(-1).description += ' '+description;
      else continuation.push(description);
      continue;
    }
    const fullDescription = [...continuation,description].filter(Boolean).join(' ');
    continuation = [];
    if (!fullDescription || !/\p{L}/u.test(fullDescription) || fullDescription.length>500) {
      complete = false;
      continue;
    }
    body.push([...(cells.quantity || []),...(cells.unitPrice || []),...(cells.amount || [])]);
    let amounts = itemAmounts(cells,readMoney);
    if (gst && !amountsAgree(amounts) && amounts.amount!==null) {
      const matches=numericRows.filter(candidate=>Math.abs(center(candidate[0])-center(row[0]))<=0.6*Math.max(candidate[0].height,row[0].height));
      if (matches.length===1) {
        const reread=itemAmounts(tableCells(matches[0],columns),readMoney);
        // The crop must agree with the extended amount on the full page and
        // with any other readable cells. Arithmetic verifies printed values.
        if (reread.amount===amounts.amount && amountsAgree(reread)
          && (amounts.qty===null || Number(amounts.qty[1])===Number(reread.qty[1]))
          && (amounts.unitPrice===null || amounts.unitPrice===reread.unitPrice)) amounts=reread;
      }
    }
    const {qty,unitPrice,amount} = amounts;
    items.push({description:fullDescription, hsn:/^\d{4,8}$/.test(cell('hsn'))?cell('hsn'):null,
      quantity:qty && Number.isFinite(Number(qty[1])) ? Number(qty[1]) : null,
      unit:/^[a-z.]{1,12}$/i.test(cell('unit'))?cell('unit'):qty?.[2] || null,
      unitPrice,amount,bottom:Math.max(...row.map(word=>word.y+word.height))});
    if (items.length >= 100) { complete=false; break; }
  }
  complete = complete && continuation.length===0;
  const needsReread = gst && complete && items.some(({amount,quantity,unitPrice})=>
    amount!==null && (quantity===null || unitPrice===null));
  const lineItems = items.map(({bottom,description,...item})=>{
    // OCR can attach the table border to the first word. Preserve bracketed
    // product codes and check the entire description, including wrapped text.
    const stripped = description.includes(']') ? description : description.replace(/^\[\s*(?=\p{L})/u,'');
    return {description:stripped,...item};
  });
  return {lineItems,complete,gst,
    numericRegion:needsReread ? itemNumericRegion(body.filter(row=>row.length),quantityHeading,dimensions) : null};
}

export function invoiceTaxSummary(rows, readMoney) {
  const headerIndex=rows.findIndex(row=>/^[_|]*(?:HSN(?: *\/ *SAC)?|SAC)\b/i.test(textOf(row)) && /\btaxable\b/i.test(textOf(row)));
  if (headerIndex<0) return {entries:[],total:null};
  const header=rows[headerIndex];
  const columns=[];
  const groups=[];
  for (const [index,word] of header.entries()) {
    const following=header.slice(index,index+3).map(word=>word.text).join(' ');
    const taxType=following.match(/^(IGST|CGST|SGST|UTGST|GST|VAT|CESS) (rate\b|amount\b|tax\b|%)/i);
    if (index===0) columns.push({key:'hsn',x:word.x});
    else if (/^taxable\b/i.test(word.text)) columns.push({key:'taxableValue',x:word.x});
    else if (taxType) columns.push({key:taxType[0].toUpperCase(),x:word.x});
    else if (taxTypeHeading.test(word.text)) groups.push(word);
    else if (/^total tax\b/i.test(following) || /^tax (?:amount|total)\b/i.test(following)
      && !taxTypeHeading.test(header[index-1]?.text) && !/^total$/i.test(header[index-1]?.text))
      columns.push({key:'totalTax',x:word.x});
  }
  const subheadings=rows[headerIndex+1] || [];
  const grouped=groups.length>0 && subheadings.length===groups.length*2 && groups.every((group,index)=>{
    const [rate,amount]=subheadings.slice(index*2,index*2+2);
    return /^rate$/i.test(rate.text) && /^amount$/i.test(amount.text) && rate.x<=right(group) && right(amount)>=group.x;
  });
  if (grouped) {
    for (const [index,group] of groups.entries()) {
      const [rate,amount]=subheadings.slice(index*2,index*2+2);
      const name=group.text.toUpperCase();
      columns.push({key:name+' RATE',x:rate.x},{key:name+' AMOUNT',x:amount.x});
    }
    columns.sort((a,b)=>a.x-b.x);
  }
  const entries=[];
  let total=null;
  const dataStart=headerIndex+(grouped ? 2 : 1);
  for (const row of rows.slice(dataStart,dataStart+100)) {
    const lead=wordText(row[0]);
    const isTotal=/^Total:?$/i.test(lead);
    if (!isTotal && !/^\d{4,8}$/.test(lead)) break;
    const cells={};
    for (const word of row) {
      const column=columns.findLast(({x})=>word.x+word.height>=x) ?? columns[0];
      (cells[column.key] ||= []).push(wordText(word));
    }
    const ratePattern=/^(\d{1,3}(?:\.\d{1,4})?)\s*%?$/;
    const taxes=new Map();
    for(const {key} of columns) {
      const match=key.match(/^(IGST|CGST|SGST|UTGST|GST|VAT|CESS) (.+)$/);
      if(!match) continue;
      const [,type,label]=match;
      const tax=taxes.get(type) ?? {type,rate:null,amount:null};
      const value=(cells[key] || []).join(' ');
      if(label==='RATE'||label==='%') tax.rate=value.match(ratePattern) ? Number(value.match(ratePattern)[1]) : null;
      else tax.amount=readMoney(value);
      taxes.set(type,tax);
    }
    const taxable=readMoney((cells.taxableValue || []).join(' '));
    const totalTax=readMoney((cells.totalTax || []).join(' '));
    const entry={hsn:isTotal?null:lead,total:isTotal,taxableValue:taxable,taxes:[...taxes.values()],totalTax};
    if (!isTotal || taxable!==null || totalTax!==null || [...taxes.values()].some(tax=>tax.amount!==null)) {
      entries.push(entry);
    }
    if (isTotal) {
      total={...entry,text:[textOf(header),...(grouped ? [textOf(subheadings)] : []),textOf(row)].join('\n'),
        hasTotalTax:columns.some(column=>column.key==='totalTax')};
      break;
    }
  }
  return {entries,total};
}
