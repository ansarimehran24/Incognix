/**
 * Pure JavaScript, no AI or network access.
 * Output spans use JavaScript UTF-16 offsets: [start, end).
 * A format match is a CANDIDATE, not proof that an identifier is genuine.
 */
export function detectRegex(text) {
  if (typeof text !== 'string') throw new TypeError('Expected text');
  const found = [];
  const hasUnsupportedInternationalPrefix = start =>
    /(?:\+\d{1,3}|00[ -]?\d{1,3})[\s-]+$/.test(text.slice(Math.max(0, start - 12), start));

  const patterns = [
    { type: 'EMAIL', pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
    { type: 'PAN', pattern: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g },
    { type: 'AADHAAR', pattern: /(?<!\w)[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\w)/g },
    { type: 'PHONE', pattern: /(?<!\w)(?:\+91[ -]?|0[ -]?)?[6-9]\d{4}[ -]?\d{5}(?![\w]|[ -]\d)/g }
  ];

  for (const { type, pattern } of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (type === 'PHONE' && hasUnsupportedInternationalPrefix(match.index)) continue;
      found.push({
        value: match[0],
        type,
        start: match.index,
        end: match.index + match[0].length,
        sources: ['Regex']
      });
    }
  }

  // Bank account lengths vary, so only extract a candidate with a nearby label.
  const accountPattern = /\b(?:bank\s+)?(?:account|a\/c)\s*(?:number|no\.?|#)?\s*(?:is|[:=#-])?\s*(\d[\d -]{7,24}\d)\b/gi;
  for (const match of text.matchAll(accountPattern)) {
    const candidate = match[1];
    const digits = candidate.replace(/[^0-9]/g, '');
    if (digits.length < 9 || digits.length > 18) continue;
    const offset = match[0].lastIndexOf(candidate);
    const start = match.index + offset;
    found.push({ value: candidate, type: 'ACCOUNT', start, end: start + candidate.length, sources: ['Regex'] });
  }

  return found.sort((a, b) => a.start - b.start || a.end - b.end);
}
