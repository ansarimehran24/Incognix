// Reusable, deterministic privacy workflow. The model only proposes facts;
// all disclosure permissions are enforced by the core JavaScript engine.
export function toCoreEntities(text, merged, core) {
  if (typeof text !== 'string' || text.length > 12000) throw new Error('Invalid draft length');
  if (!Array.isArray(merged)) throw new Error('Invalid detection results');
  return core.mergeDetected(text, merged.map((e) => ({
    type: e.type, text: e.value, start: e.start, end: e.end,
    necessary: false, reason: `Detected by ${e.sources.join(' + ')}`
  })));
}

// For privacy, the model cannot authorize sharing merely by recommending it.
// All dependency fields must agree. If a value can be used as a placeholder
// (and later restored locally), it is always locked to HIDE.
export function withNecessity(entities, assessments, core) {
  if (!Array.isArray(entities) || !Array.isArray(assessments)) throw new Error('Invalid necessity assessment');
  const allowed = new Map(entities.map((e, i) => [i + 1, e]));
  const byId = new Map();
  const duplicates = new Set();
  for (const a of assessments) {
    if (!a || !Number.isInteger(a.id) || !allowed.has(a.id)) continue;
    if (byId.has(a.id)) { duplicates.add(a.id); byId.delete(a.id); continue; }
    if (duplicates.has(a.id)) continue;
    byId.set(a.id, a);
  }
  for (const id of duplicates) byId.delete(id);
  return entities.map((e, i) => {
    const d = byId.get(i + 1);
    const reviewed = Boolean(d
      && typeof d.materially_required === 'boolean'
      && typeof d.requires_literal_value === 'boolean'
      && typeof d.personally_sensitive === 'boolean'
      && typeof d.placeholder_sufficient === 'boolean'
      && ['NONE', 'COARSE', 'EXACT'].includes(d.value_dependency)
      && ['HIDE', 'PARTIAL', 'EXACT'].includes(d.recommended_disclosure)
      && typeof d.reason === 'string');
    const eligible = core.canAskForDisclosure(e.type);
    // A malformed, partial or conflicting model answer NEVER unlocks a choice.
    // Non-revealable categories remain locked regardless of the model.
    const base = Boolean(reviewed && eligible && d.personally_sensitive &&
      !d.placeholder_sufficient && d.materially_required);
    let recommendation = 'HIDE';
    if (base && d.recommended_disclosure === 'PARTIAL' &&
        d.value_dependency === 'COARSE' && d.requires_literal_value === false &&
        ['PERSON','EMAIL','PHONE','AGE','DOB','INCOME','AMOUNT','USERNAME','IP','ADDRESS','OTHER'].includes(e.type)) {
      recommendation = 'PARTIAL';
    } else if (base && d.recommended_disclosure === 'EXACT' &&
               d.value_dependency === 'EXACT' && d.requires_literal_value === true) {
      recommendation = 'EXACT';
    }
    // Only fields for which literal or coarse values are required can be changed.
    const necessary = recommendation !== 'HIDE';
    return {...e, reviewed: reviewed && eligible, necessary, recommendation,
      placeholderSufficient: reviewed ? d.placeholder_sufficient : true,
      reason: !eligible ? 'Protected identifier: always hidden, even if the task needs it.'
        : !reviewed ? 'No reliable necessity review: placeholder is kept; disclosure is locked.'
        : recommendation === 'HIDE'
          ? 'No disclosure needed. ' + String(d.reason || 'A placeholder can be used and restored later.').slice(0, 150)
          : String(d.reason || 'The external AI needs some of this value.').slice(0, 180)};
  });
}

export function makeProtectedPrompt(core, session, text, entities, decisions = {}) {
  if (!text || !Array.isArray(entities)) throw new Error('Analyze the prompt first');
  return core.prepare(session, {text, entities}, decisions);
}

export function restoreReply(core, session, reply) {
  return core.restore(session, reply);
}
