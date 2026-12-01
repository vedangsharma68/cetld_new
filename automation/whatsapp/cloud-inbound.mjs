import {resolveOwnerBinding,resolveOwnerIdentity,resolveServiceOwnerBinding} from './owner-binding.mjs';
import {createOwnerMessageHandler} from './owner-handler.mjs';
import {createConversationStore} from './conversation-store.mjs';
import { resolveActiveBindings, revokeConsentForPhone, suppressUnknownPhone } from './consent.mjs';
import {createWhatsAppInvoiceUpdateStore} from './invoice-update-store.mjs';
import {writeConversationTurn} from './conversation-memory.mjs';
import {createServiceDeliveryStore,wrapServiceDelivery} from './service-delivery.mjs';

const MAX_MESSAGES = 100;
const MAX_INBOUND_RETRY_AGE_MS = 60 * 60_000;
const MAX_INTERACTION_ID_LENGTH = 256;
function staleInboundEvent(event, now) {
  const receivedAt=Date.parse(event.reply_has_pending_intent?(event.provider_timestamp||event.received_at||event.created_at||''):(event.received_at||event.created_at||event.provider_timestamp||''));
  const maxAge=event.reply_has_pending_intent?24*60*60_000:MAX_INBOUND_RETRY_AGE_MS;
  return Number.isFinite(receivedAt)&&now-receivedAt>=maxAge;
}
const TIMEOUT_REPLY = 'That took too long, so I stopped. I received your message; try again in a minute.';
const DEFAULT_PROCESS_BUDGET_MS = 240_000;
// Leave enough runway for a database lookup and a deterministic reply. Slow
// planner work may use the first slot, but is never started near the deadline.
const MIN_EVENT_BUDGET_MS = 5_000;
const SAFE_FALLBACK_REPLY = "I couldn’t process that message. Send it again in a minute.";
const MEDIA_FETCH_FAILED_REPLY = "I couldn’t load that photo. Send it again.";
const EMPTY_CONTENT_REPLY = "I couldn’t read that. Send text, a photo, or a PDF. Nothing was changed.";
const STICKER_REPLY = 'That’s a sticker. Attach the invoice as a photo or PDF instead. Nothing was changed.';
const unreadableContentReply = event => event.message_type === 'sticker' ? STICKER_REPLY : EMPTY_CONTENT_REPLY;
function hasEmptyIncomingContent(event) {
  const interactionId = event.interaction_id ?? event.interactionId;
  return !String(event.message_text || '').trim()
    && !(['image','document'].includes(event.message_type) && (event.media_ref || event.media_error))
    && !(event.message_type === 'interactive' && typeof interactionId === 'string'
      && interactionId.trim() && Buffer.byteLength(interactionId, 'utf8') <= MAX_INTERACTION_ID_LENGTH);
}
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const E164 = /^\+[1-9]\d{6,14}$/;
const refusal = /^(?:stop(?: messaging me)?|unsubscribe|opt[ -]?out|cancel(?: whatsapp)?|remove me|no more (?:messages|texts|whatsapp(?: updates)?)|(?:do not|don't) (?:message|text|contact) me|(?:do not|don't) send me (?:messages|texts|whatsapp updates)|please (?:stop(?: messaging me| sending me (?:messages|texts|whatsapp updates))?|remove me|(?:do not|don't) (?:message|text|contact) me)|i (?:do not|don't|no longer) (?:consent|agree|want (?:these |whatsapp )?(?:messages|updates)))\b[.!\s]*$/i;
const ambiguousOwnerCancel = text => typeof text === 'string' && /^cancel[.!\s]*$/i.test(text.trim());

export function isResubscribe(text) {
  return typeof text === 'string' && /^(?:start|unstop)$/i.test(text.trim());
}

export function isOptOut(text) {
  return typeof text === 'string' && refusal.test(text.trim());
}

export function parseMetaMessages(payload, expectedPhoneNumberId, expectedWabaId) {
  if (!expectedPhoneNumberId) throw Object.assign(new Error('Phone number ID missing'), { status: 503 });
  if (!expectedWabaId) throw Object.assign(new Error('WABA ID missing'), { status: 503 });
  if (!payload || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) throw Object.assign(new Error('Invalid Meta webhook'), { status: 400 });
  const found = [];
  for (const entry of payload.entry) for (const change of entry?.changes || []) {
    if (String(entry?.id || '') !== String(expectedWabaId)) continue;
    if (change?.field !== 'messages') continue;
    const value = change.value;
    if (String(value?.metadata?.phone_number_id || '') !== String(expectedPhoneNumberId)) continue;
    for (const message of value?.messages || []) {
      if (found.length >= MAX_MESSAGES) throw Object.assign(new Error('Too many messages'), { status: 413 });
      const id = String(message?.id || '');
      const sender = String(message?.from || '');
      const phone = sender.startsWith('+') ? sender : `+${sender}`;
      const type = String(message?.type || '');
      const media = type === 'image' || type === 'document' ? message?.[type] : null;
      const interactive = type==='interactive'?message?.interactive:null;
      const selection = interactive?.type==='button_reply'?interactive.button_reply
        :interactive?.type==='list_reply'?interactive.list_reply:null;
      const interactionId = selection?.id
        ?? (type==='button'&&typeof message.context?.id==='string'&&message.context.id.length<=252?'rt1.'+message.context.id:undefined);
      // The display title never supplies or substitutes for the signed choice.
      if (type==='interactive' && (!selection || typeof interactionId !== 'string'
          || !interactionId.trim() || Buffer.byteLength(interactionId, 'utf8') > MAX_INTERACTION_ID_LENGTH)) continue;
      // Persist the small contact payload in the existing text column so retries
      // retain its type and data without a schema change. Never select among cards.
      const card = type === 'contacts' && message.contacts?.length === 1 ? message.contacts[0] : null;
      const contactBody = JSON.stringify({name: String(card?.name?.formatted_name || '').slice(0, 255),
        phone: card?.phones?.length === 1 ? String(card.phones[0].phone || '').slice(0, 100) : ''});
      const body = type === 'contacts' ? contactBody : type === 'text' ? message?.text?.body : type === 'button' ? (/^(stop|pause)$/i.test(message?.button?.payload||'')?message.button.payload:message?.button?.text) : type === 'interactive' ? (selection.title ?? '') : media?.caption || '';
      if (!id || id.length > 256 || !E164.test(phone) || !type || type.length > 64 || typeof body !== 'string' || body.length > 4000) continue;
      const seconds = Number(message?.timestamp);
      const timestamp = Number.isSafeInteger(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
      const replyContextId = message?.context?.id;
      found.push({ provider_message_id: id, phone_number_id: String(expectedPhoneNumberId), sender_phone: phone, message_type: type, message_text: body, provider_timestamp: timestamp,
        ...(typeof replyContextId === 'string' && replyContextId.trim() && Buffer.byteLength(replyContextId, 'utf8') <= 256
          ? {reply_context_id: replyContextId} : {}),
        ...(interactionId ? {interactionId} : {}),
        ...(media ? {media_id: String(media.id || ''), media_mime_type: String(media.mime_type || ''), media_caption: String(media.caption || '')} : {}) });
    }
  }
  return found;
}

function dataOrThrow(result, operation) {
  if (result?.error) throw Object.assign(new Error(`WhatsApp ${operation} failed`), { code: 'WHATSAPP_INBOX_STORE_ERROR', cause: result.error });
  return result?.data;
}

/** Service-role-only durable inbox. No webhook body is stored. */
export class SupabaseInboundInbox {
  constructor(supabase,{env=process.env}={}) { if (!supabase) throw new Error('Supabase service client required'); this.supabase = supabase; this.env=env; }

  async enqueue(messages) {
    if (!messages.length) return [];
    const rows = messages.map(({interactionId, ...message}) => {
      const storedInteractionId = interactionId ?? message.interaction_id;
      if (storedInteractionId === undefined) return message;
      if (typeof storedInteractionId !== 'string' || !storedInteractionId.trim()
          || Buffer.byteLength(storedInteractionId, 'utf8') > MAX_INTERACTION_ID_LENGTH) {
        throw new TypeError('Invalid WhatsApp interaction ID');
      }
      return {...message, interaction_id: storedInteractionId};
    });
    const inserted = dataOrThrow(await this.supabase.from('whatsapp_inbound_events')
      .upsert(rows, { onConflict: 'provider_message_id', ignoreDuplicates: true })
      .select('*'), 'enqueue') || [];
    const stopIds=[];
    for(const message of messages.filter(item=>item.message_type!=='interactive'&&isOptOut(item.message_text))){
      // Only bare cancel can mean an owner's pending action. Clear opt-outs
      // install the barrier without depending on owner lookup availability.
      const owner=message.message_type==='button'||!ambiguousOwnerCancel(message.message_text)?null
        :await (this.env.WHATSAPP_COMMERCIAL_OUTBOUND_ENABLED==='true'?resolveServiceOwnerBinding:resolveOwnerBinding)({supabase:this.supabase,phone:message.sender_phone});
      if(!owner)stopIds.push(message.provider_message_id);
    }
    if (!stopIds.length) return inserted;
    // If storage succeeded but synchronous revocation failed, Meta's retry
    // must finish the STOP even though the message ID is already in the inbox.
    const pendingStops = dataOrThrow(await this.supabase.from('whatsapp_inbound_events')
      .select('*').in('provider_message_id', stopIds).is('stop_processed_at', null), 'recover stop') || [];
    const byId = new Map(inserted.map(event => [event.provider_message_id, event]));
    for (const event of pendingStops) byId.set(event.provider_message_id, event);
    return [...byId.values()];
  }

  async hasMedia(providerMessageId) {
    const row = dataOrThrow(await this.supabase.from('whatsapp_inbound_media').select('provider_message_id')
      .eq('provider_message_id', providerMessageId).maybeSingle(), 'check media');
    return Boolean(row);
  }

  async storeMedia(message, bytes, mimeType) {
    dataOrThrow(await this.supabase.from('whatsapp_inbound_media').upsert({provider_message_id: message.provider_message_id,
      media_id: message.media_id, mime_type: mimeType, bytes: `\\x${Buffer.from(bytes).toString('hex')}`,
      size_bytes: bytes.byteLength}, {onConflict: 'provider_message_id', ignoreDuplicates: true}), 'store media');
  }

  async getMedia(event) {
    const row = dataOrThrow(await this.supabase.from('whatsapp_inbound_media').select('mime_type,bytes,size_bytes')
      .eq('provider_message_id', event.media_ref).maybeSingle(), 'read media');
    if (!row) return null;
    const bytes = typeof row.bytes === 'string' && row.bytes.startsWith('\\x')
      ? Buffer.from(row.bytes.slice(2), 'hex') : Buffer.from(row.bytes || []);
    return {bytes, mimeType: row.mime_type, fileName: event.message_type === 'document' ? 'invoice.pdf' : 'invoice-image'};
  }

  async claim(limit = 10) {
    return dataOrThrow(await this.supabase.rpc('whatsapp_claim_inbound_events', { p_limit: limit }), 'claim') || [];
  }

  async deliveryState(event){
    const state=dataOrThrow(await this.supabase.from('whatsapp_inbound_events').select('reply_has_pending_intent,reply_claimed_at,reply_reservation_nonce,reply_dispatch_started_at,ack_dispatch_started_at').eq('id',event.id).maybeSingle(),'reply state');
    const intents=dataOrThrow(await this.supabase.from('whatsapp_messages').select('*').eq('idempotency_key','reply:'+event.provider_message_id).eq('direction','outbound').eq('phone',event.sender_phone).limit(2),'saved reply');
    if(intents?.length>1)throw Error('Ambiguous saved reply intent');
    const deliveries=await createServiceDeliveryStore(this.supabase).state(event);
    return {...event,...state,reply_has_pending_intent:state?.reply_has_pending_intent===true,replyIntent:intents?.[0]||null,deliveryIntent:deliveries.find(d=>d.phase==='answer')||null};
  }
  stageProtocol(event,protocol){return createServiceDeliveryStore(this.supabase).protocol(event,protocol);}
  claimDelivery(excluded){return createServiceDeliveryStore(this.supabase).claim(excluded);}
  assertDeliveryReady(){return createServiceDeliveryStore(this.supabase).ready();}
  releaseDelivery(lease){return createServiceDeliveryStore(this.supabase).release(lease);}

  async checkpoint(event, workspaceId, ownerId, checkpoint) {
    if(!checkpoint||checkpoint.version!==1||Buffer.byteLength(JSON.stringify(checkpoint))>256*1024)
      throw Object.assign(new Error('Owner checkpoint exceeds its storage bounds'),{code:'OWNER_JOB_CHECKPOINT_INVALID'});
    const result=await this.supabase.from('whatsapp_inbound_events').update({owner_job_checkpoint:checkpoint,
      owner_job_workspace_id:workspaceId,owner_job_owner_id:ownerId})
      .eq('id',event.id).eq('claim_token',event.claim_token).eq('status','processing').select('id');
    const rows=dataOrThrow(result,'checkpoint');
    if(!rows?.length)throw Object.assign(new Error('Owner job lease was lost'),{code:'OWNER_JOB_LEASE_LOST'});
  }

  async beginOwnerJob(event,workspaceId,ownerId){
    const rows=dataOrThrow(await this.supabase.from('whatsapp_inbound_events').update({owner_job_workspace_id:workspaceId,owner_job_owner_id:ownerId})
      .eq('id',event.id).eq('claim_token',event.claim_token).eq('status','processing').select('id'),'begin owner job');
    if(!rows?.length)throw Object.assign(new Error('Owner job lease was lost'),{code:'OWNER_JOB_LEASE_LOST'});
  }

  async yieldJob(event) {
    const rows=dataOrThrow(await this.supabase.from('whatsapp_inbound_events').update({status:'pending',claim_token:null,
      claimed_at:null,processed_at:null,next_attempt_at:new Date().toISOString(),attempts:Math.max(0,Number(event.attempts||1)-1),
      error_code:null,error_detail:null}).eq('id',event.id).eq('claim_token',event.claim_token).select('id'),'yield owner job');
    if(!rows?.length)throw Object.assign(new Error('Owner job lease was lost'),{code:'OWNER_JOB_LEASE_LOST'});
  }

  async markStop(event, { confirmationDue = false, workspaceId = null } = {}) {
    dataOrThrow(await this.supabase.rpc('whatsapp_record_inbound_stop', {
      p_provider_message_id: event.provider_message_id,
      p_confirmation_due: confirmationDue,
      p_workspace_id: workspaceId,
    }), 'mark stop');
  }

  async claimReply({ workspaceId, phone, kind, messageId,reservationNonce,audience='customer',phase='answer' }) {
    if(reservationNonce)return {allowed:dataOrThrow(await this.supabase.rpc('whatsapp_claim_reserved_reply',{
      p_workspace_id:workspaceId||null,p_message_id:messageId,p_phone:phone,p_kind:kind,p_phase:phase,p_audience:audience,
      p_phone_number_id:this.env.WHATSAPP_PHONE_NUMBER_ID||'',p_commercial:this.env.WHATSAPP_COMMERCIAL_OUTBOUND_ENABLED==='true',p_nonce:reservationNonce}),'claim reply reservation')===true};
    const rpc = kind === 'start_confirmation' ? 'whatsapp_claim_resubscribe_reply' : 'whatsapp_claim_inbound_reply';
    const data = dataOrThrow(await this.supabase.rpc(rpc, {
      p_provider_message_id: messageId, p_sender_phone: phone, p_kind: kind, p_workspace_id: workspaceId || null,
    }), 'claim reply');
    return { allowed: data === true };
  }

  async complete(event, errorCode = null, errorDetail = null, retryable = true) {
    const failed = Boolean(errorCode);
    if(failed&&retryable&&staleInboundEvent(event,Date.now())){const current=dataOrThrow(await this.supabase.from('whatsapp_inbound_events').select('reply_has_pending_intent').eq('id',event.id).maybeSingle(),'pending reply state');event={...event,reply_has_pending_intent:current?.reply_has_pending_intent===true};if(staleInboundEvent(event,Date.now()))return this.deadLetter(event,errorDetail||errorCode);}
    const retry = failed && retryable && event.attempts < 5;
    const next = new Date(Date.now() + Math.min(60_000 * 2 ** Math.max(0, event.attempts - 1), 60 * 60_000)).toISOString();
    dataOrThrow(await this.supabase.from('whatsapp_inbound_events')
      .update({ status: retry ? 'pending' : failed && retryable ? 'failed' : 'done', processed_at: retry ? null : new Date().toISOString(),
        claim_token: null, claimed_at: null, next_attempt_at: retry ? next : event.next_attempt_at,
        ...(!retry?{owner_job_checkpoint:null}:{}),
        error_code: errorCode, error_detail: errorDetail })
      .eq('id', event.id).eq('claim_token', event.claim_token), 'complete');
  }

  async deadLetter(event, errorDetail = null) {
    dataOrThrow(await this.supabase.from('whatsapp_inbound_events').update({
      status: 'failed', processed_at: new Date().toISOString(), claim_token: null, claimed_at: null,
      error_code: 'INBOUND_DEAD_LETTER', error_detail: String(errorDetail || event.error_code || 'Stale delivery retry expired.').slice(0, 1000),
      owner_job_checkpoint:null,
    }).eq('id', event.id).eq('claim_token', event.claim_token), 'dead letter');
  }

  async defer(event, errorCode = null, errorDetail = null) {
    if(errorCode&&staleInboundEvent(event,Date.now())){const current=dataOrThrow(await this.supabase.from('whatsapp_inbound_events').select('reply_has_pending_intent').eq('id',event.id).maybeSingle(),'pending reply state');event={...event,reply_has_pending_intent:current?.reply_has_pending_intent===true};if(staleInboundEvent(event,Date.now()))return this.deadLetter(event,errorDetail||errorCode);}
    const receivedAt=Date.parse(event.received_at||event.created_at||'');
    const retryAgeSteps=Number.isFinite(receivedAt)
      ?Math.floor(Math.max(0,Date.now()-receivedAt)/60_000):Math.max(0,Number(event.attempts||1)-1);
    const delayMs=Math.min(60_000*2**retryAgeSteps,60*60_000);
    dataOrThrow(await this.supabase.from('whatsapp_inbound_events').update({status: 'pending', processed_at: null,
      claim_token: null, claimed_at: null, next_attempt_at: new Date(Date.now()+delayMs).toISOString(),
      attempts: Math.max(0, Number(event.attempts || 1) - 1),
      ...(errorCode ? {error_code: errorCode, error_detail: String(errorDetail || '').slice(0, 1000)} : {})})
      .eq('id', event.id).eq('claim_token', event.claim_token), 'defer');
  }
}

const stopReply = 'You won’t receive any more WhatsApp invoice updates from this business.';

/** Route only through service-role consent/customer binding; never use a claimed name. */
export function createInboundRuntime({ env = process.env, fetchImpl = globalThis.fetch, supabase, inbox = new SupabaseInboundInbox(supabase,{env}), outbound,
  onBoundMessage, onOwnerMessage, conversationStore = createConversationStore(supabase), reminderReceiptStore=null, logger = console, clock = () => Date.now() } = {}) {
  if (!supabase) throw new Error('Supabase service client required');
  const resolveReplyOwner=env.WHATSAPP_COMMERCIAL_OUTBOUND_ENABLED==='true'?resolveServiceOwnerBinding:resolveOwnerBinding;
  let ownerHandler=onOwnerMessage||null;
  const runOwnerMessage=async input=>{
    if(!ownerHandler)ownerHandler=createOwnerMessageHandler({supabase,env,fetchImpl});
    return ownerHandler(input);
  };
  async function ownerFailureContext(event){
    let binding;
    try{binding=await resolveReplyOwner({supabase,phone:event.sender_phone});}
    catch(error){
      logger?.error?.('WhatsApp owner recovery binding lookup failed',{messageId:event.provider_message_id,
        code:String(error?.code||'OWNER_BINDING_UNAVAILABLE').slice(0,60)});
      return {verifiedOwner:false,bindingUnavailable:true};
    }
    if(!binding)return {verifiedOwner:false};
    if(hasEmptyIncomingContent(event))return {verifiedOwner:true,binding,reply:unreadableContentReply(event)};
    if(!ownerHandler)ownerHandler=createOwnerMessageHandler({supabase,env,fetchImpl});
    if(typeof ownerHandler.createSafeFailureReply!=='function')return {verifiedOwner:true,binding,reply:null};
    const reply=await ownerHandler.createSafeFailureReply({workspaceId:binding.workspaceId,
      hasAttachment:Boolean(event.media_ref||['image','document'].includes(event.message_type))});
    return {verifiedOwner:true,binding,reply};
  }
  async function transcript(input){await conversationStore?.record(input);}
  let outboundPromise;
  let rawOutbound;
  const getRawOutbound = async () => {
    if (outbound) return outbound;
    outboundPromise ||= import('./cloud-outbound.mjs').then(({ createWhatsAppOutbound }) => {
      const invoiceUpdates = createWhatsAppInvoiceUpdateStore({supabase});
      return createWhatsAppOutbound({env, fetchImpl, supabase, logger, ...invoiceUpdates,
        dispatchDeadline:()=>activeDeadlineAt===undefined?undefined:activeDeadlineAt-clock(),
        authorizeInboundReply:async input=>({allowed:dataOrThrow(await supabase.rpc('whatsapp_claim_reserved_reply',{
          p_workspace_id:input.workspaceId||null,p_message_id:input.messageId,p_phone:input.phone,p_kind:input.kind,
          p_phase:input.phase||'answer',p_audience:input.audience||'customer',p_phone_number_id:env.WHATSAPP_PHONE_NUMBER_ID,
          p_commercial:env.WHATSAPP_COMMERCIAL_OUTBOUND_ENABLED==='true',p_nonce:input.reservationNonce}),'claim reply reservation')===true})});
    });
    return outboundPromise;
  };
  let wrappedOutbound;
  // The active processPending budget, exposed to outbound admission so a
  // stalled snapshot read expires with the worker deadline instead of
  // starving the queue. Never serialized into durable delivery requests.
  let activeDeadlineAt;
  const getOutbound=async()=>{
    rawOutbound=await getRawOutbound();
    if(typeof inbox.stageProtocol!=='function')return rawOutbound;
    return wrappedOutbound||=(wrapServiceDelivery(rawOutbound,createServiceDeliveryStore(supabase)));
  };
  async function sendConfirmation(input) {
    const sender=await getOutbound();
    const result=await sender.sendServiceReply(input);
    // Pending is a known-unsent delivery, not successful event processing.
    // All confirmation routes share this contract, including unbound replies
    // whose durable claim lives on the inbox rather than a scoped receipt.
    if(result?.status==='pending')throw Object.assign(new Error('Confirmation awaits delivery'),{
      code:'CONFIRMATION_REPLY_NOT_ACCEPTED',deliveryPending:true});
    return result;
  }
  async function downloadMedia(message) {
    if (!message.media_id) throw new Error('Media ID missing');
    const version = String(env.WHATSAPP_GRAPH_API_VERSION || '');
    const token = String(env.WHATSAPP_ACCESS_TOKEN || '');
    if (!/^v\d+\.\d+$/.test(version) || !token) throw new Error('WhatsApp media credentials unavailable');
    const headers = {Authorization: `Bearer ${token}`};
    const metadata = await fetchImpl(`https://graph.facebook.com/${version}/${encodeURIComponent(message.media_id)}`,
      {headers, redirect: 'error', signal: AbortSignal.timeout(10000)});
    if (!metadata.ok) throw new Error('Media lookup failed');
    const details = await metadata.json();
    if (typeof details?.url !== 'string' || !details.url.startsWith('https://')) throw new Error('Invalid media URL');
    const response = await fetchImpl(details.url, {headers, redirect: 'error', signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error('Media download failed');
    const declared = String(details.mime_type || message.media_mime_type || '').split(';')[0].toLowerCase();
    const allowed = message.message_type === 'document' ? ['application/pdf'] : ['image/png','image/jpeg','image/webp'];
    if (!allowed.includes(declared)) throw new Error('Unsupported media type');
    const length = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(length) && length > MAX_MEDIA_BYTES) throw new Error('Media exceeds 10 MiB');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) throw new Error('Media exceeds 10 MiB');
    return {bytes, mimeType: declared};
  }
  async function businessName(workspaceId) {
    if (!workspaceId) return 'CETLD';
    const settings = dataOrThrow(await supabase.from('workspace_settings').select('business_name')
      .eq('workspace_id', workspaceId).maybeSingle(), 'business name');
    if (settings?.business_name?.trim()) return settings.business_name.trim();
    const workspace = dataOrThrow(await supabase.from('workspaces').select('name')
      .eq('id', workspaceId).maybeSingle(), 'workspace name');
    return workspace?.name?.trim() || 'CETLD';
  }
  async function revokeOptOut(event) {
    if (event.stop_processed_at || event.message_type==='interactive') return;
    // The signed webhook calls this before its worker runs. Resolve the same
    // current owner binding for ambiguous cancel, before suppression invalidates
    // it. Historical verification cannot exempt an unbound recipient.
    // Template reminder buttons retain their recipient opt-out path.
    if(event.message_type!=='button'&&ambiguousOwnerCancel(event.message_text)){
      const owner=await resolveReplyOwner({supabase,phone:event.sender_phone});
      // A webhook replay of a durable owner job must not become a recipient
      // opt-out if the binding changed after the original turn.
      if((event.owner_job_checkpoint||event.owner_ack_claimed_at||event.owner_job_workspace_id)
        &&(!owner||event.owner_job_workspace_id!==owner.workspaceId||event.owner_job_owner_id!==owner.ownerId))
        throw Object.assign(new Error('Owner job binding changed'),{code:'OWNER_JOB_BINDING_CHANGED'});
      if(owner)return;
    }
    // Install the phone-wide barrier before discovering workspace scopes. A
    // consent added in another workspace during this loop must stay blocked.
    const global = await suppressUnknownPhone({ supabase, phone: event.sender_phone,
      messageId: event.provider_message_id });
    const consents = dataOrThrow(await supabase.from('whatsapp_consents').select('workspace_id')
      .eq('phone', event.sender_phone), 'find revocation scopes') || [];
    let confirmation = null;
    // Revoke all consent scopes for this phone, including stale customer links.
    // A claimed name in the message never selects a workspace.
    for (const workspaceId of new Set(consents.map(row => row.workspace_id))) {
      const result = await revokeConsentForPhone({ supabase, workspaceId,
        phone: event.sender_phone, via: /^stop\b/i.test(event.message_text.trim()) ? 'stop' : 'refusal', messageId: event.provider_message_id });
      if (result.confirmationDue && !confirmation) confirmation = workspaceId;
    }
    await inbox.markStop(event, { confirmationDue: Boolean(confirmation || global.confirmationDue), workspaceId: confirmation });
  }
  async function recordOptOut(event) {
    if(!conversationStore)return;
    // Suppression has already committed. Only verified current identities get history.
    const owner=await resolveOwnerIdentity({supabase,phone:event.sender_phone});
    const bindings=owner?[owner]:[];
    if(!owner){
      const consents=dataOrThrow(await supabase.from('whatsapp_consents').select('workspace_id,customer_id')
        .eq('phone',event.sender_phone),'STOP history scopes')||[];
      for(const consent of consents){
        const customer=dataOrThrow(await supabase.from('customers').select('id')
          .eq('workspace_id',consent.workspace_id).eq('id',consent.customer_id)
          .eq('phone',event.sender_phone).maybeSingle(),'STOP history customer');
        if(customer)bindings.push({workspaceId:consent.workspace_id,customerId:customer.id});
      }
    }
    for(const binding of bindings)await transcript({workspaceId:binding.workspaceId,customerId:binding.customerId,
      phone:event.sender_phone,audience:owner?'owner':'customer',direction:'inbound',body:event.message_text,
      kind:event.message_type,status:'received',providerMessageId:event.provider_message_id,
      key:`inbound:${event.provider_message_id}`,createdAt:event.provider_timestamp||event.received_at});
  }
  async function processEvent(event, {signal, deadlineAt} = {}) {
    const active = () => {
      if (signal?.aborted || (Number.isFinite(deadlineAt) && clock() >= deadlineAt)) throw Object.assign(new Error('Inbound processing deadline expired'), {name: 'AbortError'});
    };
    active();
    // Explicit recipient consent must run before suppressed sender/owner lookup.
    if (event.message_type === 'text' && isResubscribe(event.message_text)) {
      const restored = dataOrThrow(await supabase.rpc('whatsapp_resubscribe_phone', {
        p_provider_message_id: event.provider_message_id, p_sender_phone: event.sender_phone,
        p_claim_token: event.claim_token,
      }), 'resubscribe');
      if (restored === true) {
        await sendConfirmation({workspaceId: null, to: event.sender_phone,
          kind: 'start_confirmation', messageId: event.provider_message_id,
          lastInboundAt: event.provider_timestamp || event.received_at, businessName: 'CETLD'});
      }
      return 'resubscribe';
    }
    const interactionId = event.interaction_id ?? event.interactionId;
    if(event.message_type==='button'){
      // A signed reply must reference an actual reminder to this phone. The
      // server resolves tenant/invoice from its receipt, never from button data.
      if(typeof interactionId!=='string'||!interactionId.startsWith('rt1.'))return 'unmatched_template_button';
      const result=dataOrThrow(await supabase.rpc('cetld_core_handle_reminder_button',{
        p_phone:event.sender_phone,p_context_message_id:interactionId.slice(4),p_message_id:event.provider_message_id,
        p_action:isOptOut(event.message_text)||/^stop(?: updates| messages| reminders)?$/i.test(event.message_text||'')?'stop':'pause',
      }),'reminder button');
      return result?.ok===true?result.status:'unmatched_template_button';
    }
    // Clear opt-outs always exit before owner/model routing. Only bare cancel
    // needs a current binding to distinguish an action from recipient refusal.
    const optOut=event.message_type!=='interactive'&&isOptOut(event.message_text);
    const explicitOptOut=optOut&&!ambiguousOwnerCancel(event.message_text);
    const owner=explicitOptOut?null:await resolveReplyOwner({supabase,phone:event.sender_phone});
    // A resumed owner job cannot be reinterpreted as a debtor message after
    // unbinding. Validate its persisted scope before STOP/link routing.
    if(!explicitOptOut&&(event.owner_job_checkpoint||event.owner_ack_claimed_at||event.owner_job_workspace_id)
      &&(!owner||event.owner_job_workspace_id!==owner.workspaceId||event.owner_job_owner_id!==owner.ownerId))
      throw Object.assign(new Error('Owner job binding changed'),{code:'OWNER_JOB_BINDING_CHANGED'});
    if (!owner&&optOut) {
      if (!event.stop_processed_at) {
        await revokeOptOut(event);
        // The just-claimed copy predates the stop update; use the fresh binding
        // result only after re-reading the durable row.
        const { data, error } = await supabase.from('whatsapp_inbound_events').select('*').eq('id', event.id).single();
        if (error) throw error;
        event = data;
      }
      await recordOptOut(event);
      if (event.stop_confirmation_due) {
        await sendConfirmation({ workspaceId: event.stop_workspace_id, to: event.sender_phone,
          body: stopReply, lastInboundAt: event.provider_timestamp || event.received_at, kind: 'stop_confirmation',
          messageId: event.provider_message_id, businessName: await businessName(event.stop_workspace_id) });
      }
      return 'opt_out';
    }
      const linkMatch = event.message_type!=='interactive' && /^\s*link[\s:-]*(\d{6})\s*$/i.exec(event.message_text || '');
      // A committed linking side effect changes the current binding. A known
      // unsent confirmation still belongs to the original protocol turn, not
      // a new owner/model turn; the verification RPC itself replays safely.
      const unsentConfirmation=event.deliveryIntent?.request?.method==='protocol'&&event.deliveryIntent.request.protocol==='link';
      if (linkMatch&&(!owner||unsentConfirmation)) {
        // The sender phone comes from WhatsApp, so a matching dashboard code proves they hold the number.
        let protocolDelivery=false;
        try {
          if(typeof inbox.stageProtocol==='function'){protocolDelivery=true;await inbox.stageProtocol(event,'link');}
          const { data: result, error } = await supabase.rpc('whatsapp_verify_owner_code', { p_phone: event.sender_phone, p_code: linkMatch[1] });
          if (error) throw error;
          await sendConfirmation({ workspaceId: null, to: event.sender_phone, body: '',
            ownerLinkResult: result?.ok === true ? 'linked' : 'failed',
            lastInboundAt: event.provider_timestamp || event.received_at, kind: 'verification',
            messageId: event.provider_message_id, businessName: 'CETLD' });
          return 'verify';
        } catch (error) {
          if(protocolDelivery||error?.deliveryPending)throw Object.assign(error,{deliveryPending:true});
          logger?.error?.('WhatsApp owner link failed', { message: String(error?.message || '').slice(0, 200) });
        }
      }
    const bindings=owner?[owner]:await resolveActiveBindings({supabase,phone:event.sender_phone});
    if(bindings.length!==1){
      if(env.WHATSAPP_COMMERCIAL_OUTBOUND_ENABLED==='true'){
        await sendConfirmation({workspaceId:null,to:event.sender_phone,kind:'verification',
          messageId:event.provider_message_id,lastInboundAt:event.provider_timestamp||event.received_at,businessName:'CETLD'});
      }
      return 'verify';
    }
    const binding = bindings[0];
    if (!binding.workspaceId || (!owner && (!binding.customerId || !binding.customer))) throw new Error('Incomplete sender binding');
    if(owner&&!event.owner_job_workspace_id&&typeof inbox.beginOwnerJob==='function')await inbox.beginOwnerJob(event,binding.workspaceId,binding.ownerId);
    await transcript({workspaceId:binding.workspaceId,customerId:owner?null:binding.customerId,phone:event.sender_phone,
      audience:owner?'owner':'customer',direction:'inbound',body:event.message_text||`[${event.message_type} attachment]`,
      kind:event.message_type,status:'received',providerMessageId:event.provider_message_id,key:`inbound:${event.provider_message_id}`,
      createdAt:event.provider_timestamp||event.received_at});
    // An unreadable turn cannot authorize work or revive intent from history.
    // Keep sender authorization and transport bookkeeping, but exit before
    // customer follow-up writes, pending-action handling, or model routing.
    if(hasEmptyIncomingContent(event)){
      const sender=await getOutbound();
      const sent=await sender.sendServiceReply({workspaceId:binding.workspaceId,to:event.sender_phone,
        body:unreadableContentReply(event),lastInboundAt:event.provider_timestamp||event.received_at,
        kind:'normal',audience:owner?'owner':'customer',messageId:event.provider_message_id,
        businessName:await businessName(binding.workspaceId)});
      if(sent?.status!=='accepted')throw Object.assign(new Error('Reply was not accepted for delivery.'),{code:owner?'OWNER_REPLY_NOT_ACCEPTED':'CUSTOMER_REPLY_NOT_ACCEPTED'});
      return 'bound';
    }
    if(!owner)dataOrThrow(await supabase.rpc('whatsapp_pause_customer_followups',{
      p_workspace_id:binding.workspaceId,p_customer_id:binding.customerId,p_message_id:event.provider_message_id}),'pause customer follow-ups');
    const handle=owner?runOwnerMessage:onBoundMessage;
    if (handle) {
      // This UX signal must never affect durable event processing. In
      // particular, Graph failures must not cause the inbound event to retry.
      try {
        const sender = await getOutbound();
        await sender.sendTypingIndicator({messageId: event.provider_message_id});
      } catch (error) {
        logger?.error?.('WhatsApp typing indicator failed', {messageId: event.provider_message_id,
          message: String(error?.message || '').slice(0, 200)});
      }
      const media = event.media_ref && !event.media_error ? await inbox.getMedia(event) : null;
      const ownerMediaError=owner&&(event.media_error||Boolean(event.media_ref&&!media))?'The attachment could not be loaded.':null;
      // Quick turns only show typing. Progress text is reserved for work that
      // is still running after a full minute, never sent ahead of every reply.
      let progressSend=null;
      const progressTimer=owner&&!event.owner_ack_claimed_at&&typeof inbox.checkpoint==='function'
        ?setTimeout(()=>{
          progressSend=(async()=>{
            try{const sender=await getOutbound();await sender.sendServiceReply({workspaceId:binding.workspaceId,to:event.sender_phone,
              body:"I'm still working on this. I'll message you when it's done.",lastInboundAt:event.provider_timestamp||event.received_at,
              kind:'normal',audience:'owner',phase:'ack',messageId:event.provider_message_id,businessName:binding.businessName||'CETLD'});}
            catch{logger?.warn?.('WhatsApp owner acknowledgement failed',{code:'OWNER_ACK_NOT_ACCEPTED'});}
          })();
        },60_000):null;
      let typingRefreshInFlight=false;
      const typingTimer=owner?setInterval(async()=>{
        if(typingRefreshInFlight)return;
        typingRefreshInFlight=true;
        try{const sender=await getOutbound();await sender.sendTypingIndicator({messageId:event.provider_message_id});}
        catch{logger?.warn?.('WhatsApp typing refresh failed',{code:'TYPING_NOT_ACCEPTED'});}
        finally{typingRefreshInFlight=false;}
      },20_000):null;
      let response;
      try{
        response = event.media_error&&!owner ? MEDIA_FETCH_FAILED_REPLY : await handle({ workspaceId: binding.workspaceId, customerId: binding.customerId, ownerId:binding.ownerId,
        phone: event.sender_phone, message: event.message_text, messageType:event.message_type,
        ...(owner ? {replyContextId:event.reply_context_id||null,messageTimestamp:event.provider_timestamp||event.received_at} : {}),
        ...(event.message_type === 'contacts' ? {contactCard: JSON.parse(event.message_text)} : {}), messageId: event.provider_message_id, media,
        ...(owner&&typeof interactionId==='string'&&Buffer.byteLength(interactionId,'utf8')<=MAX_INTERACTION_ID_LENGTH
          ?{interactionId}:{}),
        mediaError: owner?ownerMediaError:event.media_ref && !media ? 'Stored media unavailable' : null, signal, deadlineAt,
        ...(owner?{verifiedOwnerBinding:binding,allowDeferred:true,checkpoint:event.owner_job_checkpoint||null,
          onCheckpoint:typeof inbox.checkpoint==='function'?checkpoint=>inbox.checkpoint(event,binding.workspaceId,binding.ownerId,checkpoint):null}: {}) });
      }finally{
        if(typingTimer!==null)clearInterval(typingTimer);
        if(progressTimer!==null)clearTimeout(progressTimer);
        if(progressSend)await progressSend;
      }
      if(owner&&response?.deferred){
        if(typeof inbox.yieldJob!=='function')throw Object.assign(new Error('Durable continuation is unavailable'),{code:'OWNER_JOB_STORE_UNAVAILABLE'});
        await inbox.yieldJob(event);
        return {deferred:true};
      }
      active();
      // An accepted reply can outlive its inbox lease. Finish that recovered
      // event without a second Graph send or another claim of the same reply.
      if(owner&&response?.replayed&&response.replayMessageId===event.provider_message_id
        &&['accepted','sent','delivered','read'].includes(response.replayDeliveryStatus))return 'bound';
      const answer = typeof response === 'string' ? response : response?.answer;
      if (typeof answer === 'string' && answer.trim()) {
        const sender = await getOutbound();
        const send = response?.media && typeof sender.sendServiceMedia === 'function' ? sender.sendServiceMedia.bind(sender) : sender.sendServiceReply.bind(sender);
        const sent = await send({ workspaceId: binding.workspaceId, to: event.sender_phone, body: answer, caption: answer,
          ...(response?.media ? {media: response.media} : {}),
          ...(owner&&Array.isArray(response?.buttons)?{buttons:response.buttons}:{}),
          ...(owner&&response?.ownerActionFallback?{ownerActionFallback:response.ownerActionFallback}:{}),
          lastInboundAt: event.provider_timestamp || event.received_at, kind: 'normal', audience:owner?'owner':'customer', messageId: event.provider_message_id,
          businessName: await businessName(binding.workspaceId) });
        if(sent?.status!=='accepted')throw Object.assign(new Error('Reply was not accepted for delivery.'),{code:owner?'OWNER_REPLY_NOT_ACCEPTED':'CUSTOMER_REPLY_NOT_ACCEPTED'});
        // The owner handler already persisted this structured review to
        // shared owner history. Do not relearn its prose in a second store.
        if (sent?.status === 'accepted' && !(owner && response?.renderedOfflineInvoiceReview)) {
          try {
            await writeConversationTurn({supabase, workspaceId: binding.workspaceId,
              customerId: owner?null:binding.customerId, phone: event.sender_phone, role: 'assistant', content: answer,audience:owner?'owner':'customer'});
          } catch (memoryError) {
            logger?.error?.('WhatsApp conversation memory write failed', {workspaceId: binding.workspaceId,
              role: 'assistant', message: String(memoryError?.message || '').slice(0, 200)});
          }
        }
      }
      if (response?.plannerFailure) return {outcome: 'bound', plannerFailure: response.plannerFailure};
    }
    return 'bound';
  }
  async function deadLetter(event, reason) {
    if (typeof inbox.deadLetter === 'function') await inbox.deadLetter(event, reason);
    else await inbox.complete(event, 'INBOUND_DEAD_LETTER', reason, false);
    logger?.warn?.('WhatsApp inbound event dead-lettered', {messageId: event.provider_message_id,
      code: 'INBOUND_DEAD_LETTER', reason, receivedAt: event.received_at || event.created_at || event.provider_timestamp || null});
    return true;
  }
  async function refreshDelivery(event){return typeof inbox.deliveryState==='function'?inbox.deliveryState(event):event;}
  async function retainSavedReply(event,error){
    if(event.deliveryIntent){
      if(event.deliveryIntent.status==='pending'&&!event.reply_dispatch_started_at){
        await createServiceDeliveryStore(supabase).finish(event.deliveryIntent.request.input,{status:'pending',reason:error?.code||'delivery_unavailable'});
        await inbox.defer(event,event.replyIntent?(event.replyIntent.audience==='owner'?'OWNER_REPLY_NOT_ACCEPTED':'CUSTOMER_REPLY_NOT_ACCEPTED'):'DELIVERY_PENDING',String(error?.message||'Saved delivery awaits transport').slice(0,1000));return 'deferred';
      }
      await inbox.complete(event);return 'completed';
    }
    if(!event.replyIntent)return false;
    const intent=event.replyIntent;
    if(intent.status==='pending'&&!intent.dispatch_started_at){await inbox.defer(event,intent.audience==='owner'?'OWNER_REPLY_NOT_ACCEPTED':'CUSTOMER_REPLY_NOT_ACCEPTED',String(error?.message||'Saved reply awaits delivery').slice(0,1000));}
    else {await inbox.complete(event);return 'completed';} // Accepted, uncertain or blocked intent: never substitute a fallback.
    return 'deferred';
  }
  async function resumeCustomerReply(event){
    const intent=event.replyIntent;
    if(!intent||intent.audience!=='customer')return false;
    if(intent.status!=='pending'||intent.dispatch_started_at){await inbox.complete(event);return true;}
    // Attachments keep their existing source-resolution path; they must not be
    // downgraded to text. Their saved intent still prevents any fallback.
    if(intent.invoice_id||intent.owner_reply_media_ref)return false;
    const sender=await getOutbound();const sent=await sender.sendServiceReply({workspaceId:intent.workspace_id,to:event.sender_phone,body:intent.body,
      lastInboundAt:event.provider_timestamp||event.received_at,kind:intent.kind,audience:intent.audience,messageId:event.provider_message_id,businessName:await businessName(intent.workspace_id)});
    if(sent?.status!=='accepted')throw Object.assign(Error('Saved customer reply awaits delivery'),{code:'CUSTOMER_REPLY_NOT_ACCEPTED'});
    await inbox.complete(event);return true;
  }
  async function dispatchDelivery(lease,release=true){
    const event={...lease.event,deliveryIntent:lease.delivery};
    const store=createServiceDeliveryStore(supabase);
    try{
      if(lease.delivery.request.method==='protocol')await processEvent(event);
      else{
        const input={...lease.delivery.request.input};
        // Legacy receipts preserve bytes but never stored display metadata.
        // Resolve that missing authority input through the original helper.
        if(lease.delivery.request.source==='legacy_receipt')input.businessName=await businessName(input.workspaceId);
        let method=lease.delivery.request.method;
        if(input.audience==='owner'&&input.kind==='normal'&&input.phase==='answer'){
          const owner=await resolveReplyOwner({supabase,phone:input.to});
          if(!owner||owner.workspaceId!==input.workspaceId){await store.finish(input,{status:'blocked',reason:'owner_binding_changed'});return;}
          const receipt=dataOrThrow(await supabase.from('whatsapp_messages').select('owner_action_ref,owner_next_action_ref,owner_reply_media_ref').eq('workspace_id',input.workspaceId).eq('idempotency_key','reply:'+input.messageId).maybeSingle(),'delivery references');
          if(receipt&&(receipt.owner_action_ref||receipt.owner_next_action_ref||receipt.owner_reply_media_ref)){
            const {createOwnerReplyStore}=await import('./owner-reply-store.mjs');
            const reply=await createOwnerReplyStore({supabase,env}).find({...owner,phone:input.to,messageId:input.messageId});
            if(reply){input.body=reply.answer;input.caption=reply.answer;input.buttons=reply.buttons||[];input.ownerActionFallback=reply.ownerActionFallback;if(reply.media){input.media=reply.media;method='media';}}
          }
        }
        if(method==='media'&&!input.media?.bytes){
          input.media=await store.media(input);
        }
        const sender=await getRawOutbound();
        const result=await sender[method==='media'?'sendServiceMedia':'sendServiceReply'](input);
        await store.finish(input,result);
      }
    }catch(error){
      const input=lease.delivery.request.input;
      try{await store.finish(input,{status:'pending',reason:error?.code||'delivery_unavailable'});}catch{}
      logger?.error?.('WhatsApp saved delivery deferred',{code:String(error?.code||'DELIVERY_PENDING').slice(0,80)});
    }finally{if(release)await inbox.releaseDelivery(lease);}
  }
  async function failFinalAttempt(event) {
    event=await refreshDelivery(event);
    const retained=await retainSavedReply(event);if(retained)return retained==='completed';
    if (staleInboundEvent(event, clock())) return deadLetter(event, 'Stale event exhausted delivery attempts.');
    let failedOwner=null;
    try {
      failedOwner=await ownerFailureContext(event);
      if(failedOwner.bindingUnavailable||(failedOwner.verifiedOwner&&!failedOwner.reply)){
        if(typeof inbox.defer==='function'){await inbox.defer(event, 'OWNER_REPLY_NOT_ACCEPTED');return false;}
        throw new Error('Owner message must remain queued until an AI reply can be generated.');
      }
      const sender = await getOutbound();
      if(failedOwner.verifiedOwner){
        const sent=await sender.sendServiceReply({workspaceId:failedOwner.binding.workspaceId,to:event.sender_phone,
          body:failedOwner.reply,lastInboundAt:event.provider_timestamp||event.received_at,kind:'normal',audience:'owner',
          messageId:event.provider_message_id,businessName:await businessName(failedOwner.binding.workspaceId)});
        if(sent?.status!=='accepted'){await inbox.defer(event, 'OWNER_REPLY_NOT_ACCEPTED');return false;}
      }else await sendConfirmation({ workspaceId: null, to: event.sender_phone, body: SAFE_FALLBACK_REPLY,
        lastInboundAt: event.provider_timestamp || event.received_at, kind: 'verification',
        messageId: event.provider_message_id, businessName: 'CETLD' });
    } catch (error) {
      logger.error('WhatsApp final-attempt fallback failed', { messageId: event.provider_message_id,
        message: String(error?.message || '').slice(0, 200) });
      if(error?.deliveryPending){await inbox.defer(event,error.code,error.message);return false;}
      if(failedOwner?.verifiedOwner||failedOwner?.bindingUnavailable){await inbox.defer(event, 'OWNER_REPLY_NOT_ACCEPTED');return false;}
    }
    await inbox.complete(event, 'PROCESSING_FAILED', null, false);
    return true;
  }
  return {
    async diagnoseOwnerChat(options){
      const {diagnoseOwnerChat}=await import('./owner-diagnostics.mjs');
      return diagnoseOwnerChat({supabase,env,fetchImpl,logger,...options});
    },
    async enqueue(messages) {
      for (const message of messages) {
        if (!['image','document'].includes(message.message_type)) continue;
        message.media_ref = message.provider_message_id;
        try {
          if (!await inbox.hasMedia(message.provider_message_id)) {
            const media = await downloadMedia(message);
            await inbox.storeMedia(message, media.bytes, media.mimeType);
          }
        } catch (error) {
          message.media_error = String(error?.message || 'Media download failed').slice(0, 500);
          logger?.error?.('WhatsApp media ingest failed', {messageId: message.provider_message_id,
            message: message.media_error});
        }
      }
      return inbox.enqueue(messages);
    },
    revokeOptOut,
    async recordStatuses(items){for(const item of items){await conversationStore?.status(item);await reminderReceiptStore?.status(item);}},
    async processPending() {
      const configuredBudget = Number(env.WHATSAPP_PROCESS_BUDGET_MS);
      const budgetMs = Number.isFinite(configuredBudget) && configuredBudget > 0
        ? Math.min(configuredBudget,DEFAULT_PROCESS_BUDGET_MS) : DEFAULT_PROCESS_BUDGET_MS;
      const startedAt = clock();
      const deadlineAt = startedAt + budgetMs;
      const controller = new AbortController();
      const deadlineTimer = setTimeout(() => controller.abort(), budgetMs);
      activeDeadlineAt=deadlineAt;
      const seen = new Set(),deliveryPhases=new Set();
      let preferInbox=false;
      let claimed = 0;
      let completed = 0;
      try {
        if(typeof inbox.assertDeliveryReady==='function')await inbox.assertDeliveryReady();
        while (claimed < 10 && deadlineAt - clock() >= MIN_EVENT_BUDGET_MS) {
        if(!preferInbox&&typeof inbox.claimDelivery==='function'){
          const lease=await inbox.claimDelivery([...deliveryPhases]);
          if(lease){
            // Retiring a locked candidate is progress, not an empty queue.
            // No delivery lease was acquired, so do not consume the existing
            // claim quota. Cleanup remains bounded by the unchanged deadline;
            // give the ordinary inbox its turn, then continue queue progress.
            if(lease.retired===true){preferInbox=true;continue;}
            const key='delivery:'+lease.event.id+':'+lease.delivery.phase;
            if(seen.has(key)){await inbox.releaseDelivery(lease);preferInbox=true;}
            else{
            seen.add(key);deliveryPhases.add(lease.event.id+':'+lease.delivery.phase);claimed++;await dispatchDelivery(lease);preferInbox=true;
            const rows=await createServiceDeliveryStore(supabase).state(lease.event);
            if(rows.find(d=>d.phase===lease.delivery.phase)?.status!=='pending')completed++;
            continue;
            }
          }
        }
        // Claim individually so a deadline never leaves an unstarted batch
        // leased for five minutes.
        let [event] = await inbox.claim(1);
        if(!event){if(preferInbox){preferInbox=false;continue;}break;}
        preferInbox=false;
        if(seen.has(event.id))break;
        seen.add(event.id);
        claimed++;
        if (deadlineAt - clock() < MIN_EVENT_BUDGET_MS) {
          if (typeof inbox.defer === 'function') await inbox.defer(event);
          break;
        }
        if(event.reply_has_pending_intent||event.reply_claimed_at)event=await refreshDelivery(event);
        // A normal inbox lease may own a saved answer retry. Resume its first
        // immutable intent before binding-based routing can reinterpret it.
        // Independent ack phases remain exclusively scheduled by their queue.
        if(event.deliveryIntent){
          if(event.deliveryIntent.status==='pending')await dispatchDelivery({event,delivery:event.deliveryIntent},false);
          event=await refreshDelivery(event);
          if(event.deliveryIntent.status==='pending')await inbox.defer(event,'DELIVERY_PENDING');
          else{await inbox.complete(event);completed++;}
          continue;
        }
        if (staleInboundEvent(event, clock()) && (event.error_code || event.reply_claimed_at || (!event.owner_job_workspace_id&&!event.owner_job_checkpoint&&Number(event.attempts) > 1))) {
          await deadLetter(event, 'Stale delivery retry expired before reprocessing.');
          completed++;
          continue;
        }
        if (event.attempts >= 5 && !event.replyIntent) {
          if(await failFinalAttempt(event))completed++;
          continue;
        }
        try {
          if(await resumeCustomerReply(event)){completed++;continue;}
          const result = await processEvent(event, {signal: controller.signal, deadlineAt});
          if(result?.deferred)break;
          // Confirmation routes must also settle their durable intent. Normal
          // replies already require the sender's accepted-result contract;
          // their review drafts are not confirmation delivery receipts.
          event=await refreshDelivery(event);
          if(event.replyIntent?.kind!=='normal'&&event.replyIntent?.status==='pending'&&!event.replyIntent.dispatch_started_at){await retainSavedReply(event);continue;}
          if (result?.plannerFailure) {
            const detail = JSON.stringify(result.plannerFailure).slice(0, 1000);
            await inbox.complete(event, 'ASSISTANT_PLANNER_FAILED', detail, false);
          } else await inbox.complete(event);
          completed++;
        }
        catch (error) {
          const timedOut = controller.signal.aborted || clock() >= deadlineAt;
          logger.error('WhatsApp inbound event failed', { messageId: event.provider_message_id, name: error?.name || 'Error',
            timedOut, message: String(error?.message || '').slice(0, 200) });
          try{event=await refreshDelivery(event);}catch{await inbox.defer({...event,reply_has_pending_intent:true},'REPLY_STATE_UNAVAILABLE');if(timedOut)break;continue;}
          const retained=await retainSavedReply(event,error);if(retained){if(retained==='completed')completed++;if(timedOut)break;continue;}
          if(error?.deliveryPending){await inbox.defer(event,error.code,error.message);if(timedOut)break;continue;}
          if(timedOut&&typeof inbox.yieldJob==='function'){
            await inbox.yieldJob(event);
            logger?.info?.('WhatsApp background work retained',{code:'OWNER_JOB_CONTINUATION',durationMs:clock()-startedAt});
            break;
          }
          if (staleInboundEvent(event, clock())) {
            await deadLetter(event, String(error?.code || 'PROCESSING_FAILED').slice(0, 80));
            completed++;
            if (timedOut) break;
            continue;
          }
          // Never leave the sender in silence: say what happened, then close the event.
          let failedOwner=null;
          let ownerReplyAccepted=false;
          let confirmationPending=false;
          try {
            failedOwner=await ownerFailureContext(event);
            if(failedOwner.bindingUnavailable)throw Object.assign(new Error('Owner binding is temporarily unavailable.'),{code:'OWNER_BINDING_UNAVAILABLE'});
            const sender = await getOutbound();
            if(failedOwner.verifiedOwner){
              if(failedOwner.reply){const sent=await sender.sendServiceReply({workspaceId:failedOwner.binding.workspaceId,to:event.sender_phone,
                body:failedOwner.reply,lastInboundAt:event.provider_timestamp||event.received_at,kind:'normal',audience:'owner',
                messageId:event.provider_message_id,businessName:await businessName(failedOwner.binding.workspaceId)});
                ownerReplyAccepted=sent?.status==='accepted';
              }
            }else await sendConfirmation({ workspaceId: null, to: event.sender_phone,
              body: timedOut ? TIMEOUT_REPLY : SAFE_FALLBACK_REPLY,
              lastInboundAt: event.provider_timestamp || event.received_at, kind: 'verification',
              messageId: event.provider_message_id, businessName: 'CETLD' });
          } catch (replyError) {
            confirmationPending=replyError?.deliveryPending===true;
            logger.error('WhatsApp failure notice failed', { messageId: event.provider_message_id,
              message: String(replyError?.message || '').slice(0, 200) });
          }
          if(confirmationPending){await inbox.defer(event,'CONFIRMATION_REPLY_NOT_ACCEPTED');if(timedOut)break;continue;}
          if((failedOwner?.verifiedOwner&&!ownerReplyAccepted)||failedOwner?.bindingUnavailable){
            if(typeof inbox.defer==='function')await inbox.defer(event, failedOwner?.bindingUnavailable ? 'OWNER_BINDING_UNAVAILABLE' : 'OWNER_REPLY_NOT_ACCEPTED', String(error?.message || '').slice(0, 1000));
            else await inbox.complete(event,timedOut?'PROCESSING_TIMEOUT':'PROCESSING_FAILED',
              String(error?.message||'').slice(0,1000));
            if(timedOut)break;
            continue;
          }
          await inbox.complete(event, timedOut ? 'PROCESSING_TIMEOUT' : 'PROCESSING_FAILED', String(error?.message || '').slice(0, 1000));
          if (timedOut) break;
        }
        // Media is the long path. Leave later events unclaimed for the next
        // webhook continuation or five-minute cron invocation.
        if (event.media_ref) break;
      }} finally { clearTimeout(deadlineTimer); activeDeadlineAt=undefined; }
      return { claimed, completed };
    },
  };
}
