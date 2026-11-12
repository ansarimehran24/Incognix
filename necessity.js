/**
 * Shared minimum-disclosure decision engine for Fast, Smart and Deep.
 *
 * Detection and necessity are separate. A model can suggest a disclosure, but
 * it cannot authorize a consent prompt without independent, category-specific
 * evidence that an opaque placeholder would prevent the requested operation.
 * These are generic task/operation signals, NOT named-person or prompt matches.
 */
const NEVER = new Set(['ACCOUNT', 'PAN', 'AADHAAR', 'CARD', 'ID', 'SECRET']);

// A document mentioning a name is not a character operation on that name.
// In particular, a bare "letter" (a document) is NOT a spelling/counting cue.
const WRITE = /\b(?:write|draft|compose|polish|rewrite|proofread|translate|summari[sz]e|format|prepare|generate|create)\b/i;
const CHARACTER_OPERATION = /\b(?:spell(?:ing)?|anagram|initials?|acronym|pronounc(?:e|iation)|transliterat(?:e|ion)|phonetic|syllables?|character\s+by\s+character|letter\s+by\s+letter|reverse\s+(?:the\s+)?(?:name|text|string|letters?|characters?)|(?:count|number\s+of|how\s+many)\s+(?:\w+\s+){0,2}(?:letters?|characters?|syllables?)|(?:first|last|middle)\s+(?:letter|character)|sort\s+(?:the\s+)?(?:letters|characters))\b/i;
const IDENTITY_LOOKUP = /\b(?:look\s+up|search\s+(?:for|online|the\s+web)|verify\s+(?:the\s+)?identity|background\s+check|find\s+(?:the\s+)?(?:public|court|official|legal)\s+(?:records?|filings?|case\s+files?))\b/i;
const COMPUTE = /\b(?:calculat(?:e|ion|ing)|comput(?:e|ation|ing)|work\s+out|sum\s+(?:up|of)|subtract|multiply|divide|percentage|percent|convert|annuali[sz]e|round\s+(?:off|up|down)|difference\s+between|how\s+(?:much|many))\b/i;
const COMPARISON = /\b(?:compare|greater\s+than|less\s+than|at\s+least|at\s+most|minimum|maximum|threshold|cutoff|older\s+than|younger\s+than|above|below|exceed|under\s+the\s+limit)\b/i;
const AGE_DEPENDENCY = /\b(?:how\s+old|age|aged|years?\s+old|date\s+of\s+birth|dob|birth\s*(?:date|year)|born|birthday|eligib(?:le|ility)|qualif(?:y|ication))\b/i;
const AGE_QUESTION = /\b(?:how\s+old|what(?:'s|\s+is)\s+(?:my|the|their|his|her)\s+age|find\s+(?:my|the|their|his|her)\s+age|age\s+on|age\s+as\s+of|days?\s+(?:between|until)|day\s+of\s+the\s+week|weekday|zodiac|eligib(?:le|ility)|qualif(?:y|ication))\b/i;
const COARSE = /\b(?:approximate|rough(?:ly)?|estim(?:ate|ation)|general|broad|range|band|age\s+group|generation|birth\s+year|region)\b/i;
const MONEY_OPERATION = /\b(?:budget(?:ing)?|afford(?:ability)?|loan\s+(?:repayment|payment|eligibility)|interest\s+(?:rate|amount)|emi|tax\s+(?:owed|liability|calculation|estimate)|invest(?:ment)?\s+(?:return|growth)|profit\s+margin|profit\s+and\s+loss|refund\s+amount|deduct(?:ion)?\s+amount|savings?\s+(?:rate|goal)|monthly\s+(?:payment|equivalent)|yearly\s+(?:payment|equivalent)|annual\s+(?:income|salary|pay|amount)|net\s+(?:pay|income|salary)|gross\s+(?:pay|income|salary))\b/i;
const GEO_EXPLICIT = /\b(?:nearest|nearby|near\s+(?:me|my)|directions?|routes?|distance|navigat(?:e|ion)|commute|travel\s+time|restaurants?\s+near|places?\s+near)\b/i;
const GEO_OPERATION = /\b(?:nearest|nearby|near\s+(?:me|my)|directions?|routes?|distance|navigat(?:e|ion)|commute|travel\s+time|delivery\s+(?:to|time)|shipping\s+(?:to|cost)|restaurants?\s+near|places?\s+near|local\s+(?:place|service))\b/i;
const EMAIL_DOMAIN = /\b(?:email\s+(?:domain|provider|host)|domain\s+(?:of|from)\s+(?:my|the|this)\s+email|extract\s+(?:the\s+)?domain)\b/i;
const EMAIL_SYNTAX = /\b(?:validat(?:e|ion)|check\s+(?:the\s+)?syntax|verify\s+(?:the\s+)?format)\b/i;
const PHONE_PREFIX = /\b(?:calling\s+code|area\s+code|phone\s+prefix|country\s+code|dialling\s+code|dialing\s+code)\b/i;

function verdict(id, mode, reason, evidence = 'none') {
  const dependency = mode === 'EXACT' ? 'EXACT' : mode === 'PARTIAL' ? 'COARSE' : 'NONE';
  return {
    id, recommended_disclosure: mode,
    materially_required: mode !== 'HIDE', requires_literal_value: mode === 'EXACT',
    personally_sensitive: true, placeholder_sufficient: mode === 'HIDE',
    value_dependency: dependency, reason, evidence
  };
}

/**
 * The placeholder-sufficiency test is applied separately for each field.
 * A value being named in a request is never itself evidence of dependency.
 * An operation on *the value* (numeric, date, character, location, etc.) is.
 *
 * 'explicit' means direct value-dependence and cannot be vetoed by an LLM.
 * 'potential' means a coarse eligibility/planning operation that a semantic
 * model may downgrade to HIDE, but never upgrade beyond the allowed tier.
 */
function dependencyFor(text, type) {
  if (NEVER.has(type)) return null;
  const writing = WRITE.test(text);
  const characters = CHARACTER_OPERATION.test(text);
  const compute = COMPUTE.test(text);
  const compare = COMPARISON.test(text);
  const coarse = COARSE.test(text);

  if (type === 'PERSON' || type === 'USERNAME') {
    if (characters) return { mode: 'EXACT', evidence: 'explicit', reason: 'The requested character-level operation depends on the literal spelling.' };
    if (IDENTITY_LOOKUP.test(text) && !writing) return { mode: 'EXACT', evidence: 'potential', reason: 'The requested external identity lookup may require the exact identity.' };
    return null; // Mentions, questions, narratives and written documents need only a token.
  }
  if (type === 'DOB' || type === 'AGE') {
    const ageRelated = AGE_DEPENDENCY.test(text);
    if (!ageRelated) return null;
    const groupOperation = coarse && /\b(?:age\s+group|generation|birth\s+year)\b/i.test(text);
    // A stated AGE can be repeated via a token; a DOB must be interpreted to
    // answer an age question. Neither requires disclosure just to write about it.
    const ageQuestion = AGE_QUESTION.test(text);
    const direct = type === 'DOB'
      ? ageQuestion || compute || compare || groupOperation
      : compute || compare || groupOperation;
    if (!direct) return null; // Copying the value or composing a document is safe.
    // Writing about an eligibility or age concept is not an eligibility check.
    if (writing && !compute && !compare && !groupOperation &&
        !/\b(?:check|determine|assess|evaluate|am\s+i|meets?|find\s+(?:my|the)\s+age)\b/i.test(text)) return null;
    return { mode: coarse ? 'PARTIAL' : 'EXACT', evidence: compute || ageQuestion || groupOperation ? 'explicit' : 'potential',
      reason: coarse ? 'The requested age/date operation needs an approximate value rather than a placeholder.' :
        'The requested date or age operation requires the underlying value.' };
  }
  if (type === 'INCOME' || type === 'AMOUNT') {
    if (!compute && !compare && !MONEY_OPERATION.test(text)) return null;
    if (writing && !compute && !compare && !MONEY_OPERATION.test(text)) return null;
    return { mode: coarse ? 'PARTIAL' : 'EXACT', evidence: compute ? 'explicit' : 'potential',
      reason: 'This numerical or financial operation requires an amount or approximate range.' };
  }
  if (type === 'ADDRESS') {
    if (!GEO_OPERATION.test(text)) return null;
    // Location precision should always be minimized before asking for exactness.
    return { mode: 'PARTIAL', evidence: GEO_EXPLICIT.test(text) ? 'explicit' : 'potential', reason: 'Coarse location information may be necessary for this geographic task.' };
  }
  if (type === 'EMAIL') {
    if (EMAIL_DOMAIN.test(text)) return { mode: 'PARTIAL', evidence: 'explicit', reason: 'The email domain is sufficient; the local part is unnecessary.' };
    if (EMAIL_SYNTAX.test(text) && /\b(?:email|e-mail|address)\b/i.test(text))
      return { mode: 'EXACT', evidence: 'potential', reason: 'Checking the literal format may require the address characters.' };
    return null;
  }
  if (type === 'PHONE') {
    if (PHONE_PREFIX.test(text)) return { mode: 'PARTIAL', evidence: 'explicit', reason: 'Only the calling code or number prefix is relevant.' };
    return null;
  }
  if (type === 'IP') {
    if (/\b(?:subnet|network\s+prefix|ip\s+(?:range|class)|geolocat(?:e|ion))\b/i.test(text))
      return { mode: 'PARTIAL', evidence: 'potential', reason: 'A generalized network prefix may be sufficient.' };
    return null;
  }
  // Unclassified sensitive fields stay hidden: model confidence alone is not
  // sufficient authority to ask for disclosure of an unknown field type.
  return null;
}

export function assessRules(text, entities) {
  return entities.map((entity, index) => {
    if (NEVER.has(entity.type)) return verdict(index + 1, 'HIDE',
      'This protected identifier must never be disclosed.', 'locked');
    const dependency = dependencyFor(text, entity.type);
    return dependency ? verdict(index + 1, dependency.mode, dependency.reason, dependency.evidence) :
      verdict(index + 1, 'HIDE', 'The AI can use a placeholder and Incognix can restore the value locally.');
  });
}

/** Combine the model's advisory assessment with the same policy in all modes.
 * A model can veto a *potential* dependency (avoid an interruption), but cannot
 * invent a new disclosure opportunity when the local sufficiency test is HIDE.
 * Explicit computations retain their required consent despite model mistakes.
 */
export function resolveNecessity(text, entities, suggestions = []) {
  const baseline = assessRules(text, entities);
  const byId = new Map();
  const duplicates = new Set();
  for (const suggestion of suggestions) {
    if (!suggestion || !Number.isInteger(suggestion.id)) continue;
    if (byId.has(suggestion.id)) { byId.delete(suggestion.id); duplicates.add(suggestion.id); }
    else if (!duplicates.has(suggestion.id)) byId.set(suggestion.id, suggestion);
  }
  return baseline.map((policy) => {
    if (policy.recommended_disclosure === 'HIDE') return policy;
    if (policy.evidence === 'explicit') return policy;
    const model = byId.get(policy.id);
    if (model?.recommended_disclosure === 'HIDE' && model.placeholder_sufficient === true)
      return verdict(policy.id, 'HIDE', 'The reviewed task can use a placeholder and local restoration.');
    if (policy.recommended_disclosure === 'EXACT' && model?.recommended_disclosure === 'PARTIAL' &&
        model.value_dependency === 'COARSE' && model.placeholder_sufficient === false)
      return verdict(policy.id, 'PARTIAL', 'The reviewed task appears achievable with less precise information.', 'potential');
    return policy;
  });
}

/** Optional necessity review hint. Actual Smart NER routing is in smart-risk.js. */
export function warrantsModelReview(text, entities) {
  if (!entities.length) return false;
  const policy = assessRules(text, entities);
  if (policy.some(p => p.evidence === 'potential')) return true;
  if (WRITE.test(text) && policy.every(p => p.recommended_disclosure === 'HIDE')) return false;
  return /\b(?:analy[sz]e|reason|evaluate|advise|recommend|decide|predict|interpret|explain\s+(?:why|whether))\b/i.test(text);
}
