import assert from 'node:assert/strict';
import test from 'node:test';
import {createCanvas} from '@napi-rs/canvas';
import {extractInvoiceOffline} from '../ai/extraction.mjs';
import {extractInvoiceFromImage,parseOfflineInvoiceText} from '../ai/image-text.mjs';
import {offlineReviewClarification,offlineReviewDraft} from '../ai/offline-invoice-review.mjs';
import {alternate,numericCrop,page} from './fixtures/retained-gst-ocr.mjs';

// Verbatim field evidence from the pending review. The first tax observation
// ended with a stray parenthesis. Another pass read the same digits without it.
const taxWords = 'Total Tax in words: SIX HUNDRED AND EIGHTY-FOUR RUPEES AND NINETY PAISA ONLY';
const taxText = ['IGST (18.00 %)   684,90)',taxWords,'IGST (18.00 %)   684,90',taxWords].join('\n');
const currencyText = [
  'Total in words   (E&OE,',
  'FOUR THOUSAND FOUR HUNDRED AND NINETY RUPEES ONLY',
  taxWords,
  'Cad once sbi lnittaies bees',
].join('\n');

test('WhatsApp shows the tax already stored in the pending GST review', () => {
  const reply = offlineReviewClarification({
    stage:'incomplete',
    invoice:{tax:684.90,total:4490,currency:null,lineItems:[]},
    printedEvidence:{tax:{value:684.90,confidence:0.69,text:taxText}},
    missingFields:['currency','direction'],
  });
  assert.match(reply,/^💰 Tax: 684\.9$/m);
});

const fromEvidence = text => extractInvoiceOffline({
  bytes:Buffer.from([137,80,78,71,13,10,26,10,0]),
  mimeType:'image/png',
  imageExtractor:async()=>parseOfflineInvoiceText(text,{ocrConfidence:85}),
});

test('the retained footer noise does not override INR in the printed amount words', async () => {
  const result = await fromEvidence(currencyText);
  assert.equal(result.currency.value,'INR');
  assert.deepEqual(result.conflictingFields,[]);
  assert.match(result.printedEvidence.currency,/RUPEES ONLY/);
  assert.doesNotMatch(result.printedEvidence.currency,/Cad once/);
});

test('punctuation in a tax amount requires matching printed corroboration', async () => {
  for (const text of [
    'IGST (18.00 %)   684,90)',
    `IGST (18.00 %)   684,91)\n${taxWords}`,
    `IGST (18.00 %)   (684,90)\n${taxWords}`,
  ]) {
    assert.equal((await fromEvidence(text)).tax.value,null,text);
  }
});

test('a currency field and a currency on a printed monetary amount still conflict with rupee words', async () => {
  for (const line of ['Currency: CAD','Invoice Total: CAD 4,490.00']) {
    const result = await fromEvidence(`${currencyText}\n${line}`);
    assert.equal(result.currency.value,null,line);
    assert.deepEqual(new Set(result.conflictingValues.currency),new Set(['CAD','INR']),line);
  }
});

async function readRetainedPhoto(crop, readPage = result=>result) {
  const bytes=createCanvas(1500,3265).toBuffer('image/png');
  let itemRereads=0;
  const result=await extractInvoiceOffline({bytes,mimeType:'image/png',imageExtractor:input=>extractInvoiceFromImage({
    ...input,preprocessor:async bytes=>bytes,workerFactory:async()=>({
      async recognize(_bitmap,options) {
        if (options?.rectangle && options.tessedit_pageseg_mode==='6') {
          itemRereads++;
          return {data:crop};
        }
        return {data:readPage(options?.tessedit_pageseg_mode==='4' ? alternate : page)};
      },
      async terminate() {},
    }),
  })});
  return {result,itemRereads};
}

test('the retained photo layout reads both printed item rows with their exact amounts', async () => {
  const {result,itemRereads}=await readRetainedPhoto(numericCrop);
  assert.deepEqual(result.lineItems.value.map(({description,quantity,unitPrice,amount})=>[description,quantity,unitPrice,amount]),[
    ['Bosch All-in-One Metal Hand Tool Kit',1,2535,2535],
    ['Taparia Universal Tool Kit',1,1270,1270],
  ]);
  const reply=offlineReviewClarification(offlineReviewDraft(result,'retained-photo'));
  assert.match(reply,/^• Bosch All-in-One Metal Hand Tool Kit · qty 1 · rate 2535 · amount 2535$/m);
  assert.equal(itemRereads,1);
  assert.equal(result.tax.value,684.90);
  assert.equal(result.currency.value,'INR');
  assert.equal(result.total.value,4490);
  assert.equal(result.subtotal.value,null,'the unlabelled figure does not supply a subtotal');
});

test('the layout preserves a bracketed item code', async () => {
  const {result}=await readRetainedPhoto(numericCrop,data=>({...data,tsv:data.tsv.replaceAll('[Bosch','[Bosch]')}));
  assert.equal(result.lineItems.value[0].description,'[Bosch] All-in-One Metal Hand Tool Kit');
});

test('an internally consistent crop cannot replace an extended amount read on the full page', async () => {
  const disagreeingCrop={...numericCrop,tsv:numericCrop.tsv.replaceAll('2,535.00','2,535.10')};
  const {result,itemRereads}=await readRetainedPhoto(disagreeingCrop);
  assert.equal(itemRereads,1);
  assert.deepEqual(result.lineItems.value,[]);
  assert.ok(result.unresolvedFields.includes('lineItems'));
});
