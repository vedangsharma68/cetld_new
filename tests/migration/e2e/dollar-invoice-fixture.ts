import sharp from "sharp";

export function dollarInvoiceScreenshot() {
  return sharp(
    Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="952" height="1024" viewBox="0 0 952 1024">
<rect width="952" height="1024" fill="white"/>
<path d="M607 840H952V891H607Z" fill="#ccc"/>
<path d="M0 160H952 M0 213H952 M0 264H952 M0 428H952 M0 480H952 M0 532H952 M0 583H952 M0 635H952 M0 686H952 M0 737H952 M0 789H952 M0 840H952 M0 891H952 M0 943H952 M0 1023H952 M762 0V160 M435 213V264 M607 213V264 M124 480V891 M435 480V891 M607 480V891 M762 480V891 M607 943V1023 M762 943V1023" fill="none" stroke="black" stroke-width="2"/>
<g font-family="Liberation Sans, sans-serif" font-size="25" fill="black">
<g font-weight="bold">
<text x="8" y="32">Example Supplies</text><text x="782" y="95" font-size="36">INVOICE</text>
<text x="8" y="248">Invoice #0043</text><text x="446" y="248">Date Issued:</text>
<text x="8" y="299">Bill to: Example Customer</text>
<text x="8" y="516">SKU</text><text x="135" y="516">Item Description</text>
<text x="446" y="516">Quantity</text><text x="618" y="516">Unit price</text><text x="774" y="516">Price</text>
<text x="618" y="773">Net</text><text x="618" y="824">Tax (10%)</text><text x="618" y="876">Total</text>
<text x="618" y="978">Payment</text><text x="618" y="1006">Due:</text><text x="774" y="978">June 15, 2022</text>
</g>
<text x="8" y="61">101 Main Road</text><text x="8" y="89">New York, NY 12345</text>
<text x="8" y="117">(212) 555-0101</text><text x="8" y="145">example@example.com</text>
<text x="618" y="248">May 15, 2022</text>
<text x="8" y="327">202 South Road</text><text x="8" y="355">New York, NY 10101</text>
<text x="8" y="383">(212) 555-0102</text><text x="8" y="411">buyer@example.com</text>
<text x="8" y="568">0015</text><text x="135" y="568">Greasepaint</text><text x="446" y="568">10</text><text x="618" y="568">$20.00</text><text x="774" y="568">$200.00</text>
<text x="8" y="618">0080</text><text x="135" y="618">Protective goggles</text><text x="446" y="618">2</text><text x="618" y="618">$25.00</text><text x="774" y="618">$50.00</text>
<text x="8" y="670">0250</text><text x="135" y="670">Steel canteen</text><text x="446" y="670">2</text><text x="618" y="670">$37.50</text><text x="774" y="670">$75.00</text>
<text x="8" y="721">7846</text><text x="135" y="721">Steering wheel</text><text x="446" y="721">1</text><text x="618" y="721">$500.00</text><text x="774" y="721">$500.00</text>
<text x="774" y="773">$825.00</text><text x="774" y="824">$82.50</text><text x="774" y="876">$907.50</text>
<text x="8" y="978" font-style="italic">Payment accepted via check or credit card within 30</text>
<text x="8" y="1006" font-style="italic">days. Late invoices are subject to a 10% fee.</text>
</g></svg>`),
  )
    .png()
    .toBuffer();
}
