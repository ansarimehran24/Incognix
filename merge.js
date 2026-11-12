/** Merge regex and AI span candidates; keep which method found each value. */
const TYPE_ALIASES = {
  NAME: 'PERSON', FULL_NAME: 'PERSON', PERSON_NAME: 'PERSON',
  EMAIL_ADDRESS: 'EMAIL', MOBILE: 'PHONE', PHONE_NUMBER: 'PHONE',
  LOCATION: 'ADDRESS', CITY: 'ADDRESS', BANK_ACCOUNT: 'ACCOUNT',
  ACCOUNT_NUMBER: 'ACCOUNT', PAN_NUMBER: 'PAN', AADHAAR_NUMBER: 'AADHAAR',
  DATE_OF_BIRTH: 'DOB', BIRTH_DATE: 'DOB', AGE_YEARS: 'AGE', YEARS_OLD: 'AGE', SALARY: 'INCOME'
};
const RECOGNIZED = new Set([
  'PERSON', 'EMAIL', 'PHONE', 'PAN', 'AADHAAR', 'ACCOUNT',
  'ADDRESS', 'DOB', 'AGE', 'INCOME', 'AMOUNT', 'USERNAME', 'IP', 'CARD', 'ID', 'SECRET', 'OTHER'
]);
const STRUCTURED = new Set(['EMAIL', 'PHONE', 'PAN', 'AADHAAR', 'ACCOUNT']);

export function canonicalType(input) {
  const code = String(input ?? 'OTHER').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const normalized = TYPE_ALIASES[code] ?? code;
  return RECOGNIZED.has(normalized) ? normalized : 'OTHER';
}

// A model supplies an exact text value, never trusted character positions.
// Check lexical boundaries so a small value (e.g. age 19) is not also
// identified inside a longer Aadhaar, account number, or another word.
const WORD_CHARACTER = /[\p{L}\p{N}_]/u;
function hasTokenBoundaries(text, start, end, value) {
  if (WORD_CHARACTER.test(value[0]) && start > 0 && WORD_CHARACTER.test(text[start - 1])) return false;
  if (WORD_CHARACTER.test(value.at(-1)) && end < text.length && WORD_CHARACTER.test(text[end])) return false;
  return true;
}

function inAgeContext(text, start, end) {
  const before = text.slice(Math.max(0, start - 35), start);
  const after = text.slice(end, end + 22);
  return /\b(?:age|aged|my\s+age\s+is|i\s+am|i['’]m)\s*(?:(?:is|:|=)\s*)?$/i.test(before)
    || /^\s*(?:years?\s*old|y\/o\b|yo\b)/i.test(after);
}

// Find every standalone occurrence, but avoid duplicate entries if the model
// repeats an entity. For small numbers, require age context.

export function aiToSpans(text, aiEntities) {
  if (!Array.isArray(aiEntities)) throw new TypeError('AI entities must be an array');
  const spans = [];
  const seen = new Set();
  for (const item of aiEntities.slice(0, 60)) {
    if (!item || typeof item.value !== 'string') continue;
    const value = item.value;
    if (!value || value.length > 200) continue;
    let type = canonicalType(item.type);
    if (type === 'OTHER') continue;
    // A standalone '19' is an AGE, not a date of birth, when used as an age.
    const shortNumber = /^\d{1,3}$/.test(value);
    if (shortNumber && type === 'DOB') type = 'AGE';
    if (shortNumber && type === 'AGE' && Number(value) > 125) continue;
    let searchFrom = 0;
    let occurrences = 0;
    while (searchFrom < text.length && occurrences < 25) {
      const start = text.indexOf(value, searchFrom); // verbatim check; no hallucinated spans
      if (start === -1) break;
      const end = start + value.length;
      searchFrom = end;
      if (!hasTokenBoundaries(text, start, end, value)) continue;
      if (shortNumber && type === 'AGE' && !inAgeContext(text, start, end)) continue;
      // Reject number-only DOB values unless the text identifies an age.
      if (shortNumber && type === 'DOB') continue;
      const key = `${type}:${start}:${end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      spans.push({ value, type, start, end, sources: ['Local AI'] });
      occurrences++;
    }
  }
  return spans;
}

function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

export function mergeSpans(text, regexSpans, aiSpans) {
  const all = [...regexSpans, ...aiSpans]
    .filter(e => e && Number.isInteger(e.start) && Number.isInteger(e.end)
      && e.start >= 0 && e.end <= text.length && e.start < e.end
      && text.slice(e.start, e.end) === e.value)
    .map(e => ({ ...e, type: canonicalType(e.type), sources: [...e.sources] }));

  // Structured regex candidates override conflicting broad AI spans.
  // For non-structured matches, choose the longer span (e.g. full name).
  all.sort((a, b) => {
    const priority = e => (e.sources.includes('Regex') && STRUCTURED.has(e.type) ? 1000 : 0) + (e.end - e.start);
    return priority(b) - priority(a) || a.start - b.start;
  });

  const accepted = [];
  for (const candidate of all) {
    const existing = accepted.find(e => overlaps(e, candidate));
    if (existing) {
      if (existing.start === candidate.start && existing.end === candidate.end) {
        for (const source of candidate.sources) {
          if (!existing.sources.includes(source)) existing.sources.push(source);
        }
      }
      continue;
    }
    accepted.push(candidate);
  }
  return accepted.sort((a, b) => a.start - b.start || a.end - b.end);
}
