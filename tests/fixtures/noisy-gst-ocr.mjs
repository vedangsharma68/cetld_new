// Synthetic values with the layout and token errors seen in phone OCR.
export function noisyGstOcr({glyph='g', customer='Mis Alder Engineering'}={}) {
  return `Tax Invoice
Invoice No: GST-QA-70
Invoice Date: 21-Oct-2026
Customer Detail
${customer}
Customer: gineering
Sr. No. Description HSN/SAC Qty Rate Taxable Amount
1 Bench Clamp 8205 1NOS 2,510.00 2,510.00
2 Hex Key Set 8204 | 1 NOS | 1,265.00 | 1,265.00
Taxable Value 3,775.00
IGST (18.00 %)   679.50
Total   2NOS   ${glyph} 4,455.00
Total in words (E&OE,
FOUR THOUSAND FOUR HUNDRED AND FIFTY-FIVE RUPEES ONLY
Total Tax in words:
SIX HUNDRED AND SEVENTY-NINE RUPEES AND FIFTY PAISA ONLY`;
}

export function ocrTsv(text) {
  return 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
    + text.split('\n').flatMap((line,index)=>[...line.matchAll(/\S+/g)].map((match,word)=>{
      const [token] = match;
      return [5,1,1,1,index+1,word+1,25+match.index*8,25+index*26,token.length*8,14,96,token].join('\t');
    })).join('\n');
}
