import sharp from "sharp";

export function ruledInvoiceScreenshot() {
  return sharp(
    Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="920" viewBox="0 0 1280 920">
<path fill="#fff" d="M0 0h1280v920H0z"/><path fill="#565a60" d="M0 0h1280v58H0z"/>
<g transform="translate(267 64)" font-family="Liberation Sans, sans-serif" fill="#171a1a" font-size="13">
<path fill="#193554" d="M0 0h620v37H0z M317 692h303v32H317z"/>
<path fill="#d9eef3" d="M0 168h620v129H0z M0 610h317v114H0z"/>
<path fill="none" stroke="#121619" stroke-width="2" d="M0 0h620v824H0z M0 37h620 M0 168h620 M0 297h620 M0 330h620 M0 610h620 M0 724h620 M0 774h620 M317 168v556 M382 297v313 M443 297v313 M514 297v313"/>
<g fill="#fff" font-weight="bold">
<text x="205" y="27" font-size="25">TAX INVOICE</text>
<text x="474" y="16">INVOICE NO : 1234</text><text x="474" y="31">DATE : 05-07-2024</text>
<text x="320" y="714">Grand Total</text><text x="616" y="714" text-anchor="end">11,800.00</text>
</g>
<text x="133" y="65" font-size="30" font-weight="bold">EXAMPLE ELECTRONICS</text>
<text x="180" y="90">132 Example Street, City, PIN</text><text x="190" y="108">GSTIN: 27AAAAA0000A1Z5</text>
<text x="4" y="193" font-weight="bold">Bill To: PQR</text><text x="4" y="213">PARTY'S NAME -</text>
<text x="4" y="232">ADDRESS:</text><text x="4" y="251">132 EXAMPLE STREET, STATE - 132456</text>
<text x="321" y="225">Payment Due Date:</text><text x="321" y="244">Payment Mode:</text>
<text x="4" y="318">Description</text><text x="326" y="318">HSN Code</text><text x="400" y="318">Qty</text>
<text x="467" y="318">Rate</text><text x="562" y="318">Amount</text>
<text x="4" y="351">Laptop</text><text x="431" y="351">1</text><text x="475" y="351">10,000</text><text x="580" y="351">10,000</text>
<text x="386" y="605">Total</text><text x="616" y="605" text-anchor="end">10,000</text>
<text x="320" y="626">Add : CGST @ 18%</text><text x="616" y="626" text-anchor="end">1,800.00</text>
<text x="320" y="669">Balance Received :</text><text x="320" y="686">Balance Due :</text>
<text x="616" y="686" text-anchor="end">11,800.00</text><text x="4" y="638">Terms &amp; conditions</text>
<text x="4" y="751" font-style="italic">Total Amount (₹ - In Words) :</text>
</g></svg>`),
  )
    .png()
    .toBuffer();
}
