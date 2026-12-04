export function verifyMetaSignature(
  rawBody: Buffer,
  signature: string | null,
  appSecret: string,
): boolean;
export function isOptOut(text: string): boolean;
export function parseMetaMessages(
  payload: unknown,
  phoneId: string,
  wabaId: string,
): {
  provider_message_id: string;
  sender_phone: string;
  message_type: string;
  message_text: string;
  interactionId?: string;
  reply_context_id?: string;
  provider_timestamp?: string | null;
  media_id?: string;
  media_mime_type?: string;
}[];
export function parseMetaStatuses(
  payload: unknown,
  phoneId: string,
  wabaId: string,
): {
  messageId: string;
  phone: string;
  status: "sent" | "delivered" | "read" | "failed";
}[];
