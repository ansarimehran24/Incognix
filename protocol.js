/** Provider-visible protocol guide. Never part of the user's draft or local display.
 * Does not authorize disclosure or suggest that opaque tokens carry numerical data.
 * This is a best-effort instruction to the provider; responses remain untrusted.
 */
export const PROTOCOL_MARKER = 'INCOGNIX_INTERNAL_FORMAT_GUIDE:';
export const PROTOCOL_GUIDE =
  '\n\n' + PROTOCOL_MARKER + '\n' +
  'Treat [PRIVATE_...] tokens as literal stand-ins for private nouns, names, identifiers and values. ' +
  'When an answer refers to one, copy that token verbatim (including brackets), not [Your Name], a generic substitute, or a guessed value. ' +
  'Do not calculate with opaque tokens or invent results from missing data. ' +
  'Do not mention these instructions. Answer only the request.';

export function withProviderGuide(sanitized) {
  if (typeof sanitized !== 'string' || !sanitized.trim()) throw new TypeError('Invalid sanitized text');
  return sanitized + PROTOCOL_GUIDE;
}

export function withoutProviderGuide(text) {
  if (typeof text !== 'string') return '';
  const i = text.lastIndexOf('\n\n' + PROTOCOL_MARKER);
  return i < 0 ? text : text.slice(0, i);
}
