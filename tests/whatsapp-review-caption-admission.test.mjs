import assert from 'node:assert/strict';
import test from 'node:test';
import {offlineReviewClarification} from '../ai/offline-invoice-review.mjs';
import {createOwnerActionButtons} from '../automation/whatsapp/owner-action-buttons.mjs';
import {prepareWhatsAppDispatch} from '../automation/whatsapp/private-dispatch.mjs';
import {offlineReviewTextFallback,OFFLINE_REVIEW_LIST_LABEL} from '../automation/whatsapp/public-reply-copy.mjs';

test('an owned caption date and the INR invoice review pass the unchanged outbound guard',async()=>{
  const phone='+12025550101',workspaceId='fixture-workspace',sourceMessageId='fixture-photo';
  const action={
    type:'invoice_review_draft',extractionRoute:'offline',stage:'incomplete',sourceMessageId,
    invoice:{
      invoiceNumber:'GST-QA-3425-26',clientName:'Fixture Engineering',
      invoiceDate:'2025-07-23',dueDate:'2026-12-06',currency:'INR',tax:684.90,total:4490,
      lineItems:[
        {description:'All-in-One Tool Kit',quantity:1,unitPrice:2535,amount:2535},
        {description:'Universal Tool Kit',quantity:1,unitPrice:1270,amount:1270},
      ],
    },
    dueDateSource:'owner caption',
    ownerProvidedFacts:{dueDate:{sourceMessageId,value:'2026-12-06'}},
    missingFields:['direction'],
  };
  // The observed false match used the month and day as amounts, even though
  // the recipient owned the complete date. Leave those amounts forbidden.
  const snapshot={
    terms:['number:12','number:6','6','number:846219','date:2026-12-07'],
    localTerms:[],
    values:['number:23','number:1','number:2','identifier:inr','date:2025-07-23','date:2026-12-06',
      'number:684.9','number:4490','number:2535','number:1270'],
    identifiers:[],files:[],
  };
  const admit=await prepareWhatsAppDispatch({workspaceId,phone,
    supabase:{rpc:async()=>({data:snapshot})}});
  const rows=createOwnerActionButtons({
    scope:{workspaceId,phone},action:{id:91,version:2,action,expires_at:'2026-12-02T09:00:00Z'},
    env:{WHATSAPP_APP_SECRET:'fixture-caption-review-signing-key'},clock:()=>new Date('2026-12-02T08:05:00Z'),
  });
  assert.equal(rows.length,5);
  const body=offlineReviewClarification(action,{buttonsAvailable:true});
  const list=text=>({to:phone.slice(1),type:'interactive',interactive:{type:'list',body:{text},
    action:{button:OFFLINE_REVIEW_LIST_LABEL,sections:[{rows}]}}});
  const plain=text=>({to:phone.slice(1),type:'text',text:{body:offlineReviewTextFallback(text)}});
  for(const payload of [list,plain]){
    assert.doesNotThrow(()=>admit(payload(body),{audience:'owner'}));
    assert.throws(()=>admit(payload(body.replace('684.9','846219')),{audience:'owner'}),
      {code:'PRIVATE_PAYLOAD_BLOCKED'});
    assert.throws(()=>admit(payload(body.replace('2026-12-06','2026-12-07')),{audience:'owner'}),
      {code:'PRIVATE_PAYLOAD_BLOCKED'});
  }
  assert.match(body,/Due date: 2026-12-06 \(from your caption\)/);
  assert.match(body,/Tax: INR 684\.9\n💰 Total: INR 4490/);
  assert.match(body,/rate 2535 · amount 2535/);
  assert.match(body,/rate 1270 · amount 1270/);
});
