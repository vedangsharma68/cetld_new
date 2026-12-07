// Parse the English rupee amount printed in a words row solely as corroboration.
const units = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const scales = new Map([['billion',1_000_000_000],['crore',10_000_000],['million',1_000_000],
  ['lakh',100_000],['lac',100_000],['thousand',1_000]]);

function wordGroup(text) {
  const hundreds = text.match(/^(one|two|three|four|five|six|seven|eight|nine) hundred(?: (?:and )?(.+))?$/);
  if (hundreds) {
    const remainder = hundreds[2] ? wordGroup(hundreds[2]) : 0;
    return remainder !== null && remainder < 100 ? units.indexOf(hundreds[1]) * 100 + remainder : null;
  }
  const unit = units.indexOf(text);
  if (unit >= 0) return unit;
  const [tensWord, onesWord, extra] = text.split(' ');
  const tensIndex = tens.indexOf(tensWord);
  const ones = onesWord ? units.indexOf(onesWord) : 0;
  return !extra && tensIndex >= 0 && ones >= 0 && ones < 10 && (!onesWord || ones > 0)
    ? (tensIndex + 2) * 10 + ones : null;
}

function numberInWords(text) {
  let sum = 0, start = 0, previous = Infinity;
  for (const match of text.matchAll(/\b(billion|crore|million|lakh|lac|thousand)\b/g)) {
    const count = wordGroup(text.slice(start,match.index).trim());
    const scale = scales.get(match[0]);
    if (count == null || count === 0 || scale >= previous || count * scale >= previous) return null;
    sum += count * scale;
    previous = scale;
    start = match.index + match[0].length;
  }
  const rest = text.slice(start).trim();
  const remainder = rest ? wordGroup(start ? rest.replace(/^and /,'') : rest) : start ? 0 : null;
  return remainder == null || remainder >= previous ? null : sum + remainder;
}

export function rupeeAmountInWords(text) {
  const normalized = text.toLowerCase().replaceAll('-',' ').replace(/ +/g,' ').trim();
  const suffix = normalized.match(/^([a-z ]{1,180}?) (?:indian )?rupees?(?: (?:and )?([a-z ]{1,60}?) (?:paisa|paise))?(?: only)?[.]?$/);
  const prefix = normalized.match(/^(?:(?:indian )?rupees?|inr) ([a-z ]{1,180}?) only[.]?$/);
  if (!suffix && !prefix) return null;
  const rupees = numberInWords((suffix || prefix)[1]);
  const paise = suffix?.[2] ? numberInWords(suffix[2]) : 0;
  const minor = rupees * 100 + paise;
  return rupees !== null && paise !== null && paise < 100 && Number.isSafeInteger(minor) ? minor : null;
}

// Only a printed number can become the total. Compare minor units so binary
// fractions cannot move an amount across the rounding threshold.
export function corroboratedInvoiceTotal(printed, words, sums, {roundToRupee=false}={}) {
  const matching = [...new Set(printed)].filter(value => {
    const minor = Math.round(value*100);
    return words.includes(minor) || sums.some(sum => minor===sum || Math.abs(minor-sum)===1
      || roundToRupee && minor===Math.round(sum/100)*100);
  });
  return matching.length===1 ? matching[0] : null;
}
