import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {documentWithText} from './fixtures/invoice-document.mjs';
import {fixture,imageExtractor,png,pdf} from './fixtures/private-invoice.mjs';
import {extractInvoiceOffline} from '../ai/extraction.mjs';
import {offlineReviewDraft,offlineReviewClarification} from '../ai/offline-invoice-review.mjs';
import {whatsappPrivateAliasAuditSQL} from '../scripts/audit-whatsapp-private-aliases.mjs';
import {dispatchWhatsApp} from '../automation/whatsapp/private-dispatch.mjs';

const gst = `TAX INVOICE
Invoice No: JAR-7481
Invoice Date 28-Dec-2026
Supplier: Vermilion Instruments
Buyer:
Arbor Finch Studio
GSTIN: 29AABCU9603R1ZX
S.No Particulars HSN/SAC Qty Rate Amount
1 Cable assembly 8544 2 pcs Rs. 62,500.25 Rs. 1,25,000.50
2 Terminal block 8536 1 pcs Rs. 30.50 Rs. 30.50
Total Taxable Value Rs. 1,25,031.00
CGST @ 9% Rs. 11,252.79
SGST @ 9% Rs. 11,252.79
Total GST Rs. 22,505.58
Tax Summary
HSN/SAC Taxable Value CGST SGST Total Tax
Total 1,25,031.00 11,252.79 11,252.79 22,505.58
Grand Total Rs. 1,47,536.58
Currency: INR`;
const caption = 'Log this invoice with its due date set to four days from today.';
const timestamp = '2026-12-31T18:31:00.000Z';
const expectedRows = [
  {description:'Cable assembly',quantity:2,unitPrice:62500.25,amount:125000.50},
  {description:'Terminal block',quantity:1,unitPrice:30.50,amount:30.50},
];
const pdfInput = text => ({bytes:documentWithText(text),mimeType:'application/pdf',businessName:'Vermilion Instruments'});

test('locally extracts exact rupee amounts, dates, and GST table rows from PDF text and OCR',async()=>{
  for (const result of [
    await extractInvoiceOffline(pdfInput(gst)),
    await extractInvoiceOffline({bytes:png,mimeType:'image/png',imageExtractor:imageExtractor(gst)}),
  ]) {
    const fields=Object.fromEntries(['invoiceNumber','customerName','invoiceDate','subtotal','tax','total','currency','direction'].map(key=>[key,result[key].value]));
    assert.deepEqual(fields,{invoiceNumber:'JAR-7481',customerName:'Arbor Finch Studio',invoiceDate:'2026-12-28',
      subtotal:125031,tax:22505.58,total:147536.58,currency:'INR',direction:'uncertain'});
    assert.deepEqual(result.lineItems.value.map(({confidence,...row})=>row),expectedRows);
    assert.deepEqual(result.conflictingFields,[]);
    assert.deepEqual(result.unresolvedFields,[]);
  }
});

test('tax summary never becomes grand total and contradictory printed evidence remains unresolved',async()=>{
  const missing=await extractInvoiceOffline(pdfInput(gst.replace(/^Grand Total .*\n/m,'')));
  assert.equal(missing.total.value,null);
  const conflicting=await extractInvoiceOffline(pdfInput(gst+'\nGrand Total Rs. 147537.58\nTotal GST Rs. 22505.59\nInvoice Date 29-Dec-2026\nBill to: Clover Park'));
  assert.deepEqual(new Set(conflicting.conflictingFields),new Set(['total','tax','invoiceDate','customerName']));
  for(const field of conflicting.conflictingFields)assert.equal(conflicting[field].value,null,field);
  assert.deepEqual(conflicting.conflictingValues.total,[147536.58,147537.58]);
  const withoutBuyer=await extractInvoiceOffline(pdfInput(gst.replace(/Buyer:\nArbor Finch Studio\n/,'')));
  assert.equal(withoutBuyer.customerName.value,null);
});

test('reconciled PDF layout preserves the billed party even when it matches the workspace name',async()=>{
  const result=await extractInvoiceOffline(pdfInput(`Invoice No: JAR-7482
Invoice Date 28-Dec-2026
FROM: Cobalt Cargo
BILL TO: Vermilion Instruments
QTY DESCRIPTION UNIT PRICE AMOUNT
2 Transit cases 50.25 100.50
Subtotal 100.50
Tax 18.09
Total 118.59
Currency: INR`));
  assert.equal(result.customerName.value,'Vermilion Instruments');
  assert.equal(result.invoiceDate.value,'2026-12-28');
  assert.equal(result.total.value,118.59);
  assert.equal(result.direction.value,'uncertain');
});

test('caption proposes a business calendar date using event time across midnight and year and month boundaries',()=>{
  const printed={dueDate:{value:'2027-01-10',confidence:.99},printedEvidence:{dueDate:'Due Date: 2027-01-10'}};
  for (const [messageTimestamp,timezone,value] of [
    ['2026-12-31T18:29:00.000Z','Asia/Kolkata','2027-01-04'],
    [timestamp,'Asia/Kolkata','2027-01-05'],
    [timestamp,'America/Los_Angeles','2027-01-04'],
    ['2026-10-30T19:00:00.000Z','Asia/Kolkata','2026-11-04'],
  ]) {
    const options={ownerMessage:caption.replace('today','now'),messageTimestamp,timezone};
    const proposed=offlineReviewDraft(printed,'provider-message',options);
    assert.equal(proposed.invoice.dueDate,value);
    assert.equal(proposed.dueDateSource,'owner caption');
    assert.deepEqual(proposed.dueDateCaptionContext,{messageTimestamp,timezone});
    assert.deepEqual(proposed.ownerProvidedFacts.dueDate,{value,sourceMessageId:'provider-message'});
    assert.equal(proposed.printedEvidence.dueDate.value,'2027-01-10');
    assert.match(offlineReviewClarification(proposed),new RegExp(value+' .*owner caption'));
    assert.deepEqual(offlineReviewDraft(printed,'provider-message',options),proposed);
  }
  for (const messageTimestamp of [undefined,'2026-12-31T18:31:00','invalid']) {
    const proposed=offlineReviewDraft(null,'event',{ownerMessage:caption,messageTimestamp,timezone:'Asia/Kolkata'});
    assert.equal(proposed.invoice.dueDate,null);
    assert.ok(proposed.missingFields.includes('dueDate'));
  }
  const rejected=offlineReviewDraft(printed,'event',{ownerMessage:"Don't "+caption,messageTimestamp:timestamp,timezone:'Asia/Kolkata'});
  assert.equal(rejected.invoice.dueDate,'2027-01-10');
});

async function otherWorkspace(f) {
  await f.db.exec(`set request.jwt.claim.role='authenticated';set request.jwt.claim.sub='${f.scope.ownerId}'`);
  const {id}= (await f.db.query('select (public.create_workspace($1,$2)).id',['Foreign fixture',randomUUID()])).rows[0];
  await f.db.exec("set request.jwt.claim.role='service_role';set request.jwt.claim.sub=''");
  return id;
}

test('GST intake saves pending review and history before admitting the rendered reply, then requires explicit confirmation',async()=>{
  const f=await fixture({navigation:true});
  try{
    const other=await otherWorkspace(f);
    // Previously rendered interface prose in another tenant is not a new
    // source of business values. A real customer called Rose is.
    const qaAnswer=offlineReviewClarification(offlineReviewDraft(null,'qa'));
    await f.db.query("insert into owner_assistant_turns(workspace_id,owner_id,event_key,channel,role,content,pending_action) values($1,$2,'wa:qa:assistant','whatsapp','assistant',$3,$4)",
      [other,f.scope.ownerId,'[cetld:offline-intake]\n'+qaAnswer,{renderedOfflineInvoiceReview:true}]);
    await f.db.query('select app.retain_private_invoice_terms($1,$2)',[other,{customerName:'Rose',invoiceNumber:'CLOVER-2842',total:8432.76,invoiceDate:'2026-07-19'}]);
    const foreign=(await f.db.query('select term from whatsapp_private_invoice_terms where workspace_id=$1',[other])).rows.map(row=>row.term);
    assert.ok(foreign.includes('party:rose'));
    assert.ok(!foreign.some(term=>/^(?:party(?:-inferred)?|identifier):(?:review|invoice|currency|direction|printed|uncertain|example)$/.test(term)));

    f.setPdfText(gst);
    const media={bytes:pdf,mimeType:'application/pdf',fileName:'synthetic-gst.pdf'};
    const opts={media,messageId:'gst-intake',messageTimestamp:timestamp};
    const response=await f.turn(caption,opts);
    const loaded=await f.pending.loadInvoiceReview(f.scope);
    assert.equal(loaded.action.stage,'incomplete');
    assert.deepEqual(loaded.action.missingFields,['direction']);
    assert.equal(loaded.action.invoice.dueDate,'2027-01-05');
    assert.match(response.answer,/due date: 2027-01-05 \(owner caption\)/);
    assert.match(response.answer,/Nothing was saved/);
    assert.equal(await f.count(),0);
    const history=await f.supabase.rpc('owner_assistant_history',{p_workspace_id:f.scope.workspaceId,p_owner_id:f.scope.ownerId});
    assert.ifError(history.error);
    const saved=history.data.find(row=>row.event_key==='wa:gst-intake:assistant');
    assert.equal(saved?.content,'[cetld:offline-intake]\n'+response.answer);
    assert.deepEqual(saved?.pending_action,{renderedOfflineInvoiceReview:true});
    let sends=0;
    const admit=body=>dispatchWhatsApp({supabase:f.supabase,workspaceId:f.scope.workspaceId,audience:'owner',url:'https://graph.facebook.com/v24.0/fixture/messages',
      init:{method:'POST',body:JSON.stringify({to:f.scope.phone.slice(1),type:'text',text:{body}})},
      fetchImpl:async(_url,init)=>{assert.equal(JSON.parse(init.body).text.body,response.answer);sends++;return new Response();}});
    // Reproduce stale learning in an isolated database. The audit cannot
    // remove anything and shows an independent typed witness for Rose.
    const stale='identifier:review';
    const staleHash=(await f.db.query(`insert into whatsapp_private_invoice_terms(workspace_id,term_hash,term)
      values($1,encode(sha256(convert_to($2,'UTF8')),'hex'),$2) returning term_hash`,[other,stale])).rows[0].term_hash;
    await f.db.query("insert into customers(workspace_id,name) values($1,'Rose')",[other]);
    await assert.rejects(admit(response.answer),{code:'PRIVATE_PAYLOAD_BLOCKED'});
    assert.equal(sends,0);
    const audit=async(workspaceId)=>(await f.db.query(whatsappPrivateAliasAuditSQL({workspaceId,aliases:[stale,'party:rose']}))).rows[0].audit;
    assert.deepEqual(await audit(f.scope.workspaceId),[]);
    const findings=await audit(other);
    assert.deepEqual(findings.find(row=>row.termHash===staleHash),{
      workspaceId:other,termHash:staleHash,matchedAliases:[stale],otherProjectedKeys:0,typedWitnesses:[],
    });
    assert.ok(findings.some(row=>row.matchedAliases.includes('party:rose') && row.typedWitnesses.includes('customer')));
    await assert.rejects(admit(response.answer),{code:'PRIVATE_PAYLOAD_BLOCKED'});

    // Emulate the separately reviewed manifest on this disposable fixture.
    // The exact source is removed through the real index maintenance trigger.
    const removed=await f.db.query('delete from whatsapp_private_invoice_terms where workspace_id=$1 and term_hash=$2 returning term_hash',[other,staleHash]);
    assert.deepEqual(removed.rows,[{term_hash:staleHash}]);
    assert.ok(!(await audit(other)).some(row=>row.termHash===staleHash));

    await admit(response.answer);
    for(const leaked of ['Customer: Rose','Invoice number: CLOVER-2842','Total: 8432.76','Invoice date: 2026-07-19'])
      await assert.rejects(admit(response.answer+'\n'+leaked),{code:'PRIVATE_PAYLOAD_BLOCKED'});
    assert.equal(sends,1);
    f.restart();
    const replay=await f.turn(caption,{...opts,replay:true});
    assert.equal(replay.answer,response.answer);
    assert.equal(replay.replayed,true);
    assert.equal((await f.pending.loadInvoiceReview(f.scope)).version,loaded.version);
    await f.turn('yes');
    assert.equal(await f.count(),0);
    const proposed=await f.turn('We issued this invoice');
    assert.match(proposed.answer,/Confirm accepts exactly all the values/);
    assert.equal(await f.count(),0);
    assert.match((await f.turn('yes')).answer,/Saved invoice/i);
    assert.equal(await f.count(),1);
    const [invoice]=(await f.db.query('select total_amount::text,due_date::text from invoices')).rows;
    assert.deepEqual(invoice,{total_amount:'147536.58',due_date:'2027-01-05'});
    await f.turn('yes');
    assert.equal(await f.count(),1);
  }finally{await f.close();}
});

test('owner history preserves the 1000-character cutoff on insert, update, and delete, with user and customer learning intact',async()=>{
  const f=await fixture();
  try{
    // Observe scan invocations without timing-dependent assertions. The real
    // history RPC and triggers operate inside the isolated database.
    await f.db.exec(`create table app.retention_calls(content text);
      create or replace function app.retain_private_origin_terms(p_workspace_id uuid,p_text text) returns void
      language sql set search_path='' as $$insert into app.retention_calls values(p_text)$$`);
    const long='Invoice '+('284.51 '.repeat(277))+'7.82';
    assert.equal(long.length,1951);
    const exactly='Invoice '.padEnd(1000,'x'),over=exactly+'x';
    const append=async (key,role,content)=>{
      const {data,error}=await f.supabase.rpc('owner_assistant_append',{p_workspace_id:f.scope.workspaceId,p_owner_id:f.scope.ownerId,
        p_event_key:'wa:'+key+':'+role,p_channel:'whatsapp',p_role:role,p_content:content});
      assert.ifError(error);
      return data.id;
    };
    const ownerId=await append('assistant','assistant',long);
    const shortId=await append('short','assistant',exactly);
    await append('owner','user',long);
    await f.db.query("insert into whatsapp_conversation_turns(workspace_id,phone,audience,role,content) values($1,$2,'customer','assistant',$3)",
      [f.scope.workspaceId,f.scope.phone,long]);
    await f.db.query('update owner_assistant_turns set content=$2 where id=$1',[ownerId,exactly]);
    await f.db.query('update owner_assistant_turns set content=$2 where id=$1',[shortId,over]);
    await f.db.query('delete from owner_assistant_turns where id=any($1::bigint[])',[[ownerId,shortId]]);
    const seen=(await f.db.query('select content from app.retention_calls')).rows.map(row=>row.content);
    assert.deepEqual(seen,[exactly,long,long,exactly,exactly,exactly]);
  }finally{await f.close();}
});
