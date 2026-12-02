import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {extractInvoiceFromImage} from '../ai/image-text.mjs';
import {extractInvoiceOffline} from '../ai/extraction.mjs';
import {offlineReviewDraft,offlineReviewClarification} from '../ai/offline-invoice-review.mjs';
import {rupeeAmountInWords,corroboratedInvoiceTotal} from '../ai/offline-invoice-words.mjs';
import {smartGstInvoice,softSmartGstInvoice} from './fixtures/smart-gst-invoice.mjs';

const fields={customerName:'Shiv Engineering',invoiceNumber:'GST-3425-26',invoiceDate:'2025-07-23',
  currency:'INR',subtotal:3805,tax:684.9,total:4490,clientPhoneRaw:'9878789878'};
const items=[
  {description:'Bosch All-in-One Metal Hand Tool Kit',hsn:'8302',quantity:1,unit:'NOS',unitPrice:2535,amount:2535},
  {description:'Taparia Universal Tool Kit',hsn:'8302',quantity:1,unit:'NOS',unitPrice:1270,amount:1270},
];
const extract=bytes=>extractInvoiceOffline({bytes,mimeType:'image/png',imageExtractor:input=>extractInvoiceFromImage({...input,timeoutMs:35_000})});

test('offline OCR reads the ruled GST invoice at phone resolution',async()=>{
  const read=await extract(smartGstInvoice());
  for (const [name,value] of Object.entries(fields)) assert.equal(read[name].value,value,name);
  const details=read.invoiceDetails;
  assert.deepEqual(details.lineItems,items);
  assert.deepEqual(details.taxes,[{type:'IGST',rate:18,amount:684.9}]);
  assert.deepEqual(details.taxSummary[0],{hsn:'8302',total:false,taxableValue:3805,taxes:[{type:'IGST',rate:18,amount:684.9}],totalTax:null});
  assert.equal(details.totalInWords.amount,4490);
  assert.equal(details.totalTaxInWords.amount,684.9);
  assert.equal(details.supplier.name,'Gujarat Freight Tools');
  assert.equal(details.supplier.address,'Mumbai, Maharashtra');
  assert.equal(details.supplier.pan,'26CORPP3939N1');
  assert.equal(details.customer.gstin,'32AABBA7890B1ZB');
  assert.equal(details.customer.phone,'9878789878');
  assert.equal(details.customer.address,'Sumel Business Park 7, Kochi, Kerala - 380023');
  assert.equal(details.placeOfSupply,'Kerala (32)');
  assert.equal(details.challanNumber,'33');
  assert.equal(details.eWayBillNumber,'78456378');
  assert.equal(details.bank.name,'ICICI Surate');
  assert.equal(details.bank.upiId,'ifox@icici');
  assert.deepEqual(read.unresolvedFields,[]);
});

test('offline OCR reads a printed GST summary total and itemized taxable values',async()=>{
  const lines=[
    'TAX INVOICE',
    'Invoice No: GST-QA-92',
    'Invoice Date: 2026-10-21',
    'Bill To: Juniper Tools',
    '',
    'No.   Description          HSN/SAC    Qty     Rate (Rs.)    Taxable Value',
    '1     Bench Clamp          8205       2       250.25        500.50',
    '2     Driver Set           8207       1       504.50        504.50',
    '',
    'Invoice Total: 1,185.90',
    '',
    'HSN/SAC     Taxable Value    CGST Amount    SGST Amount    Total Tax Amount',
    '8205        500.50           45.05          45.05          90.10',
    '8207        504.50           45.40          45.40          90.80',
    'Total       1,005.00         90.45          90.45          180.90',
  ];
  const photo = async lines => {
    const text = lines.map((line,index)=>`<text x="25" y="${30+index*32}">${line}</text>`).join('');
    return sharp(Buffer.from(`<svg width="1180" height="540" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="white"/>
      <g font-family="monospace" font-size="23" xml:space="preserve">${text}</g>
    </svg>`)).png().toBuffer();
  };
  const result=await extract(await photo(lines));
  for (const [key,value] of Object.entries({currency:'INR',subtotal:1005,tax:180.9,total:1185.9}))
    assert.equal(result[key].value,value,key);
  assert.deepEqual(result.lineItems.value.map(({description,quantity,unitPrice,amount})=>[description,quantity,unitPrice,amount]),[
    ['Bench Clamp',2,250.25,500.5],['Driver Set',1,504.5,504.5],
  ]);
  assert.match(result.printedEvidence.tax,/Total Tax Amount[\s\S]*180\.90/);
  assert.deepEqual(result.unresolvedFields,[]);
  const reply=offlineReviewClarification(offlineReviewDraft(result,'photo-with-tax-summary'));
  assert.match(reply,/Currency: INR\n💰 Tax: INR 180\.9\n💰 Total: INR 1185\.9/);
  assert.match(reply,/Bench Clamp · qty 2 · rate 250\.25 · amount 500\.5/);

  const taxHeaderIndex=lines.length-4;
  const taxColumn=lines[taxHeaderIndex].indexOf('Total Tax Amount');
  const withoutAggregate=lines.map((line,index)=>index<taxHeaderIndex ? line : line.slice(0,taxColumn).trimEnd());
  const missingTax=await extract(await photo(withoutAggregate));
  assert.equal(missingTax.total.value,1185.9);
  assert.equal(missingTax.tax.value,null,'component amounts do not supply an unprinted aggregate');
  assert.match(offlineReviewClarification(offlineReviewDraft(missingTax,'photo-with-split-tax')),
    /Tax: CGST INR 90\.45 · SGST INR 90\.45/);
});

test('blur and washed-out print leave conflicting or unreadable numbers blank',async()=>{
  const read=await extract(await softSmartGstInvoice());
  for(const [key,value] of Object.entries(fields)) assert.ok([null,value].includes(read[key].value),key);
  assert.ok(Object.keys(fields).some(key=>read[key].value!==null),'readable fields survive');
  assert.ok(Object.keys(fields).some(key=>read[key].value===null),'unreadable fields stay blank');
  for(const item of read.invoiceDetails?.lineItems||[]){
    const expected=items.find(entry=>entry.description===item.description);
    for(const key of ['hsn','quantity','unitPrice','amount']) assert.ok([null,expected?.[key]].includes(item[key]),key);
  }
  assert.ok([null,'33'].includes(read.invoiceDetails?.challanNumber??null));
  assert.ok([null,'78456378'].includes(read.invoiceDetails?.eWayBillNumber??null));
  for(const tax of read.invoiceDetails?.taxes||[]){
    assert.ok([null,18].includes(tax.rate));
    assert.ok([null,684.9].includes(tax.amount));
  }
});

test('amount words support Indian and international scales with paise',()=>{
  assert.equal(rupeeAmountInWords('FOUR THOUSAND FOUR HUNDRED AND NINETY RUPEES ONLY'),449000);
  assert.equal(rupeeAmountInWords('SIX HUNDRED AND EIGHTY-FOUR RUPEES AND NINETY PAISA ONLY'),68490);
  assert.equal(rupeeAmountInWords('One crore two lakh three thousand and four rupees and five paise'),1020300405);
  assert.equal(rupeeAmountInWords('Two million nine hundred thousand rupees and twenty-one paise'),290000021);
  assert.equal(rupeeAmountInWords('Four thousand seventy hundred rupees'),null);
  assert.equal(rupeeAmountInWords('Four rupees and one hundred paise'),null);
  assert.equal(rupeeAmountInWords('INR One thousand one hundred and eighty only'),118000);
});

test('only a uniquely corroborated printed total is accepted',()=>{
  const words=[rupeeAmountInWords('Four thousand four hundred and ninety rupees only')];
  assert.equal(corroboratedInvoiceTotal([4490],words,[448990],{roundToRupee:true}),4490);
  assert.equal(corroboratedInvoiceTotal([4490],words,[452200]),4490,'printed total and words agree');
  assert.equal(corroboratedInvoiceTotal([4490],[449500],[448990],{roundToRupee:true}),4490,'printed total and arithmetic agree');
  assert.equal(corroboratedInvoiceTotal([4490],words,[]),4490,'the words can corroborate an otherwise readable total');
  assert.equal(corroboratedInvoiceTotal([],words,[449000]),null,'words and arithmetic cannot supply unreadable digits');
  assert.equal(corroboratedInvoiceTotal([4498],words,[448990],{roundToRupee:true}),null);
  assert.equal(corroboratedInvoiceTotal([4490,4495],words,[449500]),null,'two supported printed candidates are ambiguous');
});
