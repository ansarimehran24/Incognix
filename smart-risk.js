/** Conservative, value-agnostic semantic review gate. This is NOT NER: it only
 * decides whether a local model must inspect the text before Smart can send.
 * It never judges a named person safe or grants permission to disclose. */
const TITLE_WORD = /\p{Lu}[\p{Ll}\p{M}'’-]{1,}/u;
const TITLE_SEQUENCE = /\b\p{Lu}[\p{Ll}\p{M}'’-]{1,}(?:\s+\p{Lu}[\p{Ll}\p{M}'’-]{1,})+\b/gu;
const PERSONAL_CONTEXT = /\b(?:my|mine|our|ours|their|his|her|hers|friend|colleague|client|employee|patient|manager|partner|address|location|profile|person|people|someone|she|he|they|met|visited|attended|joined|spoke|contacted|knows|named|called)\b/i;
const LOW_RISK = /^(?:(?:please|can you|could you|would you)\s+)?(?:explain|define|describe|what (?:is|are)|how (?:does|do)|give (?:me )?(?:a |an )?(?:overview|definition)|summarize)\b/i;
const INDICATOR = /(?:@|\d{3,}|\p{Lu}[\p{L}\d]*[._-][\p{L}\d]+)/u;
const WORD = /\p{L}+/gu;
function coveredBySpans(spans, start, end) {
  return spans.some(e => e.start <= start && e.end >= end);
}
export function shouldReviewSemantically(text, fastSpans = []) {
  if (!text || !text.trim()) return false;
  // Every unmatched title-case sequence might be a personal name, a location,
  // or an organization. It needs semantic resolution even with zero regex hits.
  for (const m of text.matchAll(TITLE_SEQUENCE)) {
    if (!coveredBySpans(fastSpans, m.index, m.index + m[0].length)) return true;
  }
  // A single title-case name in a narrative is also potentially identifying.
  // These are general grammatical signals; they contain no particular names.
  if (PERSONAL_CONTEXT.test(text)) {
    const tokens = [...text.matchAll(WORD)];
    for (const token of tokens) {
      if (token.index === 0 || /[.!?]\s*$/.test(text.slice(0,token.index))) continue;
      if (TITLE_WORD.test(token[0]) && !coveredBySpans(fastSpans, token.index, token.index + token[0].length)) return true;
    }
    // Personal narration with no structured entity can still contain a lowercase
    // unlabelled person / relationship. Only the model can assess that properly.
    if (!fastSpans.length) return true;
  }
  if (INDICATOR.test(text) && !fastSpans.length) return true;
  // A single unlabelled proper name as the narrative subject can coexist with
  // structured fields elsewhere in the sentence. Do not trust those fields to
  // imply the subject is non-sensitive.
  const initial = /^\s*(\p{Lu}[\p{Ll}\p{M}'’-]{2,})\b/u.exec(text);
  if (initial && !LOW_RISK.test(text) && !/^(?:calculate|compute|write|draft|compose|check|summarize|translate|format)\b/i.test(text) &&
      !coveredBySpans(fastSpans, initial.index, initial.index+initial[1].length)) return true;
  // Straightforward non-personal informational questions can use the fast path.
  if (LOW_RISK.test(text) && !PERSONAL_CONTEXT.test(text)) return false;
  // For otherwise ambiguous text, prefer the local model to guessing safe.
  return !fastSpans.length || fastSpans.some(e => e.type === 'OTHER');
}
