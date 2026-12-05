/** Fast, generic contextual candidates. Not a substitute for a semantic NER model.
 * Results are advisory spans: offsets are validated again in PrivacyCore.
 * No individual names, values, or prompt-specific examples are embedded here.
 */
export function detectContext(text, {includeAmounts=false} = {}) {
  if (typeof text !== 'string') throw new TypeError('Expected text');
  const found = [];
  const add = (type, match, value) => {
    if (!value) return;
    const offset = match[0].lastIndexOf(value);
    if (offset < 0) return;
    const start = match.index + offset;
    found.push({ value, type, start, end: start + value.length, sources: ['Context'] });
  };
  // Explicitly labelled identities only. Arbitrary proper nouns are left to AI.
  const person = /\b(?:my\s+(?:full\s+)?name\s+(?:is|:|=)\s*|(?:please\s+)?call\s+me\s+|(?:person|employee|customer|recipient|client|contact)\s+name\s*[:=]\s*|(?:friend|colleague|coworker|manager|partner|daughter|son)\s+(?:is\s+)?named\s+)([\p{Lu}][\p{L}'’-]{1,40}(?:\s+[\p{Lu}][\p{L}'’-]{1,40}){0,3})/giu;
  // Only the captured name is protected, never the preceding label.
  for (const match of text.matchAll(person)) {
    // The case-insensitive introducer regex can greedily consume conjunctions
    // ("Evelyn and my PAN"). Extract only the contiguous capitalized name
    // prefix. Crucially, this regex is case-SENSITIVE unlike the introducer.
    const prefix = /^\p{Lu}[\p{L}'’-]{1,40}(?:\s+\p{Lu}[\p{L}'’-]{1,40}){0,3}/u.exec(match[1] || '');
    if (prefix) add('PERSON', match, prefix[0].replace(/[.,;:!?]+$/, ''));
  }

  const numericContexts = [
    ['AGE', /\b(?:my\s+age\s*(?:is|:|=)?\s*|i\s+am\s+|i['’]m\s+|aged?\s+)(\d{1,3})(?=\s*(?:years?\s*old\b|y\/o\b|yo\b|[,.!?;]|$|\band\b))/gi, value => Number(value) <= 120],
    ['DOB', /\b(?:date\s+of\s+birth|dob|born\s+on|birthday)\s*(?:is|:|=|on)?\s*((?:\d{1,2}[\/.-]){2}\d{2,4}|\d{4}[\/-]\d{1,2}[\/-]\d{1,2}|\d{1,2}\s+[A-Za-z]+\s+\d{4}|[A-Za-z]+\s+\d{1,2},?\s+\d{4})/gi],
    ['DOB', /\b(?:born\s+in|birth\s+year\s*(?:is|:|=)?)\s*((?:19|20)\d{2})\b/gi],
    ['INCOME', /\b(?:my\s+(?:monthly\s+|annual\s+)?(?:salary|income|earnings)|i\s+(?:earn|make)|my\s+pay)\s*(?:is|of|:|=|around|about)?\s*(₹\s*[\d,]+(?:\.\d{1,2})?\s*(?:k|lakh(?:s)?|lpa|per\s+(?:month|year))?|(?:rs\.?|inr|usd|\$)\s*[\d,]+(?:\.\d{1,2})?\s*(?:k|lakh(?:s)?|lpa)?|[\d,]+(?:\.\d{1,2})?\s*(?:lpa|lakhs?|per\s+month|per\s+year))/gi]
  ];
  for (const [type, rx, validate] of numericContexts) {
    for (const match of text.matchAll(rx)) if (!validate || validate(match[1])) add(type, match, match[1]?.trim());
  }
  // Amounts are private when tied to a labelled financial field; arbitrary
  // currency strings in a price comparison aren't necessarily personal data.
  const amounts=/\b(?:my\s+)?(?:transaction\s+|transfer\s+|withdrawal\s+|payment\s+|invoice\s+|debited\s+|credited\s+|loan\s+)?(?:amount|balance|total\s+debit|debit|credit)\s*(?:is|of|was|:|=|around|about)?\s*((?:₹|Rs\.?|INR|USD|\$)\s*[\d,]+(?:\.\d{1,2})?(?:\s*(?:lakh(?:s)?|crore(?:s)?|k))?)/gi;
  if(includeAmounts)for(const match of text.matchAll(amounts))add('AMOUNT',match,match[1]?.trim());
  // Address-like spans require explicit labels and a bounded line/sentence end.
  const addresses = /\b(?:my\s+(?:home\s+|postal\s+|current\s+)?address\s*(?:is|:|=)?\s*|i\s+live\s+at\s+|ship\s+to\s*[:=]\s*)([^\n;.!?]{5,110})/gi;
  for (const m of text.matchAll(addresses)) {
    const value = m[1]?.replace(/\s+(?:and\s+my|and\s+i|please\b|write\b|draft\b).*$/i, '').trim();
    if (value && /[\p{L}\p{N}]/u.test(value)) add('ADDRESS', m, value);
  }
  return found.sort((a, b) => a.start - b.start || a.end - b.end);
}
