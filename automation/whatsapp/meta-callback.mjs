import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_MESSAGES = 100;
export const MAX_INTERACTION_ID_LENGTH = 256;
const E164 = /^\+[1-9]\d{6,14}$/;
const refusal = /^(?:stop(?: messaging me)?|unsubscribe|opt[ -]?out|cancel(?: whatsapp)?|remove me|no more (?:messages|texts|whatsapp(?: updates)?)|(?:do not|don't) (?:message|text|contact) me|(?:do not|don't) send me (?:messages|texts|whatsapp updates)|please (?:stop(?: messaging me| sending me (?:messages|texts|whatsapp updates))?|remove me|(?:do not|don't) (?:message|text|contact) me)|i (?:do not|don't|no longer) (?:consent|agree|want (?:these |whatsapp )?(?:messages|updates)))\b[.!\s]*$/i;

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


export function parseMetaStatuses(payload,phoneNumberId,wabaId) {
  const result=[];
  for(const entry of payload?.entry||[]) {
    if(String(entry.id)!==String(wabaId))continue;
    for(const change of entry.changes||[]) {
      if(change.field!=='messages'||String(change.value?.metadata?.phone_number_id)!==String(phoneNumberId))continue;
      for(const item of change.value.statuses||[]) {
        const phone=String(item.recipient_id||'').replace(/^\+?/,'+');
        if(typeof item.id==='string'&&item.id.length<=256&&/^\+[1-9]\d{6,14}$/.test(phone)
          &&['sent','delivered','read','failed'].includes(item.status))result.push({messageId:item.id,phone,status:item.status,
            ...(/^[a-f0-9]{64}$/.test(item.biz_opaque_callback_data||'')?{callbackToken:item.biz_opaque_callback_data}:{} )});
      }
    }
  }
  return result.slice(0,100);
}

export function verifyMetaSignature(rawBody, signature, appSecret) {
  if (!Buffer.isBuffer(rawBody) || !appSecret || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const actual = Buffer.from(signature.slice(7), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
