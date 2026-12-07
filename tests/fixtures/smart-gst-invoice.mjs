import {readFileSync} from 'node:fs';
import sharp from 'sharp';

// Keep the synthetic phone-resolution page identical across runner font sets.
const invoice = readFileSync(new URL('./smart-gst-invoice.png', import.meta.url));

export function smartGstInvoice() {
  return Buffer.from(invoice);
}

export async function softSmartGstInvoice() {
  return sharp(smartGstInvoice()).blur(1.6).linear(0.32,155).png().toBuffer();
}
