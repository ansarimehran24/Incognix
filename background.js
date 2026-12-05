/** Incognix MV3 privacy broker. Memory-only draft analysis cache, per-message
 * placeholder sessions, and one-pass local AI inference. No remote requests.
 */
'use strict';
import './privacy-core.js';
import { detectRegex } from './regex.js';
import { detectContext } from './context.js';
import { resolveNecessity } from './necessity.js';
import { shouldReviewSemantically } from './smart-risk.js';
import { mergeSpans } from './merge.js';
import { analyzeLocally, localModelReady, matchAssessments, publicAIError } from './model.js';
import { toCoreEntities, withNecessity, makeProtectedPrompt, restoreReply } from './workflow.js';
import { withProviderGuide, withoutProviderGuide } from './protocol.js';

const core = globalThis.PrivacyCore;
const sessions = new Map();
const previewCache = new Map();
const activePreview = new Map();
const pendingReviews = new Map();
// Cross-origin inline text islands never receive originals from the host-page
// window bus. Content scripts register a display payload via extension IPC;
// only its capability-bound renderer frame in the same tab can retrieve it.
const displayRecords = new Map();
const DISPLAY_TTL_MS = 3 * 60 * 60 * 1000;
const CACHE_TTL_MS = 90000;
const SESSION_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_CACHED = 20;
const MAX_SESSIONS = 50;
const now = () => Date.now();
const clock = () => performance.now();
const validText = t => typeof t === 'string' && !!t.trim() && t.length <= 12000;

function prune() {
  for (const [key, value] of previewCache) if (now() - value.time > CACHE_TTL_MS) previewCache.delete(key);
  while (previewCache.size > MAX_CACHED) previewCache.delete(previewCache.keys().next().value);
  for (const [key, value] of sessions) {
    if (now() - value.created > SESSION_TTL_MS) {
      sessions.delete(key);
      chrome.storage.session.remove('ixSession:' + key).catch(() => {});
    }
  }
  while (sessions.size >= MAX_SESSIONS) {
    const id = sessions.keys().next().value;
    sessions.delete(id);
    chrome.storage.session.remove('ixSession:' + id).catch(() => {});
  }
}
function clientKey(sender, message) {
  const tab = sender.tab?.id ?? 'extension';
  const doc = sender.documentId ?? sender.frameId ?? 'frame';
  // This value is an iframe-generated UUID. It is not a secret or authorization.
  const nonce = typeof message.clientId === 'string' ? message.clientId.slice(0, 80) : 'default';
  return `${tab}:${doc}:${nonce}`;
}
function cacheLookup(key, text) {
  const entry = previewCache.get(key);
  if (entry && entry.text === text && now() - entry.time < CACHE_TTL_MS) return entry;
  return null;
}
function ensureCurrent(signal) {
  if (signal?.aborted) throw new DOMException('Outdated analysis', 'AbortError');
}

async function analyze(text, { signal, progress = () => {}, mode = 'smart', site = 'chatgpt' } = {}) {
  const started = clock();
  ensureCurrent(signal);
  const fast = mergeSpans(text, detectRegex(text), detectContext(text,{includeAmounts:true}));
  const fastMs = clock() - started;
  const fastEntities = toCoreEntities(text, fast, core);
  let modelMs = 0;
  let modelUsed = false;
  let entities = fastEntities;
  let modelSuggestions = [];
  // Deep always requires successful local inference. Smart uses a conservative
  // semantic risk gate, even when deterministic detection found ZERO entities.
  const runModel = mode === 'deep' || (mode === 'smart' && shouldReviewSemantically(text, fast));
  if (runModel) {
    const before = clock();
    // Never silently bypass a scheduled semantic scan. A user may explicitly
    // select Fast mode if reduced coverage is acceptable, but cannot mistake
    // Smart or Deep mode for a completed semantic pass.
    const inferred = await analyzeLocally(text, fast, { signal, progress });
    ensureCurrent(signal);
    modelUsed = true; // Set only AFTER a real model prompt succeeds and validates.
    try { chrome.storage.local.set?.({incognixLastAIInference:{when:now(),mode}})?.catch?.(()=>{}); } catch {}
    entities = toCoreEntities(text, mergeSpans(text, fast, inferred.spans), core);
    modelSuggestions = matchAssessments(entities, inferred.decisions, inferred.spans);
    modelMs = clock() - before;
  }
  ensureCurrent(signal);
  // One shared policy for Fast, Smart and Deep: model output is advisory only.
  // No model recommendation may override placeholder sufficiency or protected IDs.
  entities = withNecessity(entities, resolveNecessity(text, entities, modelSuggestions), core);
  const needApproval = entities.filter(e => e.necessary && e.recommendation !== 'HIDE' && !e.placeholderSufficient)
    .map(e => ({ id: e.id, type: e.type, text: e.text, recommendation: e.recommendation, reason: e.reason }));
  return {
    entities, needApproval,
    summary: {count: entities.length, needsConsent: needApproval.length,
      fullyChecked: modelUsed, modelInvoked: modelUsed,
      coverage: modelUsed ? 'semantic-local' : 'structured-and-explicit-context-with-necessity-triage'},
    timings: {fastMs: Math.round(fastMs*10)/10, modelMs: Math.round(modelMs*10)/10,
      totalMs: Math.round((clock()-started)*10)/10}
  };
}

async function getAnalyzed(text, key, { priority = 'preview', progress = () => {}, mode = 'smart', site = 'chatgpt' } = {}) {
  key += ':' + mode; // Never reuse a fast analysis for a deep request, or vice versa.
  prune();
  const cached = cacheLookup(key, text);
  if (cached) return { ...cached.result, fromCache: true };
  const current = activePreview.get(key);
  if (current?.text === text) {
    if (priority === 'send') current.priority = 'send';
    return current.promise;
  }
  // Supersede stale preview work, but never abort a committed send.
  if (current && current.priority === 'preview') current.controller.abort();
  const controller = new AbortController();
  const task = analyze(text, { signal: controller.signal, progress, mode, site })
    .then(result => {
      if (!controller.signal.aborted) {
        previewCache.delete(key);
        previewCache.set(key, { text, result, time: now() });
      }
      return { ...result, fromCache: false };
    }).finally(() => { if (activePreview.get(key)?.promise === task) activePreview.delete(key); });
  activePreview.set(key, { text, controller, priority, promise: task });
  return task;
}

async function saveSession(id, record) {
  sessions.set(id, record);
  try { await chrome.storage.session.set({ ['ixSession:' + id]: record }); }
  catch { /* SW memory still works for the current lifetime. */ }
}
async function getSession(id) {
  const saved = sessions.get(id);
  if (saved && now() - saved.created < SESSION_TTL_MS) return saved;
  try {
    const obj = await chrome.storage.session.get('ixSession:' + id);
    const stored = obj['ixSession:' + id];
    if (stored && now() - stored.created < SESSION_TTL_MS) {
      sessions.set(id, stored);
      return stored;
    }
  } catch { /* fail closed */ }
  await deleteSession(id);
  throw Error('Privacy session expired. Please re-send using a fresh private draft.');
}
async function deleteSession(id) {
  sessions.delete(id);
  try { await chrome.storage.session.remove('ixSession:' + id); } catch {}
}
function preserveTokensInstruction(sanitized) {
  // Every Incognix send carries this guide, regardless of the target provider.
  // The guide is hidden from the user's own message by the local display layer.
  return withProviderGuide(sanitized);
}
async function processText(text, key, progress, ownerTabId, mode, site) {
  const analysis = await getAnalyzed(text, key, { priority: 'send', progress, mode, site });
  const session = core.newSession();
  const prepared = makeProtectedPrompt(core, session, text, analysis.entities, {});
  prune();
  const sessionId = crypto.randomUUID();
  const providerText = preserveTokensInstruction(prepared.sanitized_text);
  await saveSession(sessionId, { session, entities: analysis.entities, text, sanitizedText: providerText, site, created: now(), ownerTabId });
  return {
    sanitizedText: providerText,
    sessionId,
    replacements: prepared.replacements,
    needApproval: analysis.needApproval,
    entitySummary: analysis.entities.map(e => ({ type: e.type, recommendation: e.recommendation, locked: !e.necessary || e.placeholderSufficient })),
    necessityFailed: false,
    coverage: analysis.summary.coverage || 'semantic-local',
    timings: analysis.timings,
    fromCache: analysis.fromCache
  };
}
async function applyDecisions(id, decisions, senderTabId) {
  const record = await getSession(id);
  if (record.ownerTabId !== senderTabId) throw Error('Privacy session ownership mismatch');
  const session = core.newSession();
  const prepared = makeProtectedPrompt(core, session, record.text, record.entities, decisions);
  record.session = session;
  record.sanitizedText = preserveTokensInstruction(prepared.sanitized_text);
  await saveSession(id, record);
  return { sanitizedText: record.sanitizedText, replacements: prepared.replacements };
}
async function restoreResponse(id, text, senderTabId) {
  const record = await getSession(id);
  if (record.ownerTabId !== senderTabId) throw Error('Privacy session ownership mismatch');
  const result = restoreReply(core, record.session, text);
  return { restoredText: result.text, unresolved: result.unresolved, map: record.session.dummyToReal };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  // Content scripts run in Chrome's isolated world; unlike window.postMessage,
  // extension messaging does not broadcast sensitive values to page scripts.
  if (message?.type === 'INCOGNIX_SECURE_REVIEW_DECISION') {
    const request = pendingReviews.get(message.requestId);
    const valid = request && sender.tab?.id === request.tabId &&
      sender.url?.startsWith(chrome.runtime.getURL('review.html'));
    if (!valid) { respond({ ok: false, error: 'Review origin rejected' }); return false; }
    pendingReviews.delete(message.requestId);
    request.finish(message.decisions ?? null);
    respond({ ok: true });
    return false;
  }
  if (message?.type === 'INCOGNIX_REVIEW_GET') {
    const request = pendingReviews.get(message.requestId);
    const allowed = request && sender.tab?.id === request.tabId &&
      sender.url?.startsWith(chrome.runtime.getURL('review.html'));
    respond(allowed ? {ok:true,items:request.items} : {ok:false,error:'Review request unavailable'});
    return false;
  }
  const displayTabId = sender.tab?.id;
  const isProviderContent = displayTabId != null &&
    /^https:\/\/(?:claude\.ai|chatgpt\.com|chat\.openai\.com|gemini\.google\.com)\//.test(sender.url || '');
  if (message?.type === 'INCOGNIX_DISPLAY_PUT') {
    if (!isProviderContent || typeof message.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(message.id) ||
        typeof message.capability !== 'string' || !/^[0-9a-f-]{36}$/i.test(message.capability)) {
      respond({ok:false,error:'Display sender rejected'});return false;
    }
    let encoded;
    try { encoded = JSON.stringify(message.data); } catch {}
    if (!encoded || encoded.length > 240000) { respond({ok:false,error:'Display too large'}); return false; }
    const key = `ixView:${displayTabId}:${message.id}`;
    const previous = displayRecords.get(key);
    const sameRenderer = previous?.tabId === displayTabId && previous.capability === message.capability;
    const record = { data: message.data, updated: now(), tabId: displayTabId,
      capability: message.capability,
      rendererFrameId: sameRenderer ? previous.rendererFrameId : null,
      rendererDocumentId: sameRenderer ? previous.rendererDocumentId : null };
    displayRecords.set(key, record);
    if (displayRecords.size > 120) {
      const oldest = displayRecords.keys().next().value;
      displayRecords.delete(oldest);
      chrome.storage.session.remove(oldest).catch(()=>{});
    }
    chrome.storage.session.set({[key]: record}).then(()=>respond({ok:true}))
      .catch(()=>respond({ok:true}));
    return true;
  }
  if (message?.type === 'INCOGNIX_DISPLAY_REMOVE') {
    if (!isProviderContent || typeof message.id !== 'string') {respond({ok:false});return false;}
    const key = `ixView:${displayTabId}:${message.id}`;
    displayRecords.delete(key);
    chrome.storage.session.remove(key).catch(()=>{});
    respond({ok:true});return false;
  }
  if (message?.type === 'INCOGNIX_DISPLAY_GET') {
    if (displayTabId == null || !sender.url?.startsWith(chrome.runtime.getURL('inline.html')) ||
        typeof message.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(message.id) ||
        typeof message.capability !== 'string' || !/^[0-9a-f-]{36}$/i.test(message.capability) ||
        !Number.isInteger(sender.frameId) || typeof sender.documentId !== 'string') {
      respond({ok:false,error:'Display access rejected'});return false;
    }
    const key = `ixView:${displayTabId}:${message.id}`;
    const read = async () => {
      let record = displayRecords.get(key);
      if (!record) record = (await chrome.storage.session.get(key))[key];
      if (!record || now()-record.updated > DISPLAY_TTL_MS || record.tabId !== displayTabId ||
          record.capability !== message.capability)
        throw Error('Private display expired');
      // The capability is delivered only to the extension iframe's window;
      // its public URL contains the record ID, never this secret. Bind the
      // capability to the browser-assigned frame ID and current document ID.
      // A same-frame reload can re-authenticate with the capability, but a
      // second extension iframe in the tab cannot claim the record.
      if (record.rendererFrameId == null) {
        record.rendererFrameId = sender.frameId;
        record.rendererDocumentId = sender.documentId;
      } else if (record.rendererFrameId !== sender.frameId) {
        throw Error('Private display frame rejected');
      } else if (record.rendererDocumentId !== sender.documentId) {
        record.rendererDocumentId = sender.documentId;
      }
      displayRecords.set(key, record);
      await chrome.storage.session.set({[key]:record}).catch(()=>{});
      return record.data;
    };
    read().then(data=>respond({ok:true,data})).catch(()=>respond({ok:false,error:'Private display unavailable'}));
    return true;
  }
  // Only extension-owned iframe pages may access local analyses / placeholder maps.
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) {
    respond({ ok: false, error: 'Untrusted sender' });
    return false;
  }
  const type = message?.type;
  if (type === 'INCOGNIX_PREVIEW' || type === 'INCOGNIX_PROCESS') {
    const text = message.text;
    if (!validText(text)) { respond({ ok: false, error: 'Text must contain 1–12,000 characters.' }); return false; }
    const key = clientKey(sender, message);
    // Mode is stored in extension-owned storage, never trusted from a provider
    // page or a message payload. Smart is the balanced default.
    const run = async () => {
      let mode = 'smart';
      try {
        const config = await chrome.storage.local.get({ incognixEngineMode: 'smart' });
        mode = ['fast','smart','deep'].includes(config.incognixEngineMode) ? config.incognixEngineMode : 'smart';
      } catch { /* default to limited Smart scan, documented in settings */ }
      return mode;
    };
    const report = msg => {
      // Progress is routed only to its originating tab. Stale preview progress
      // carries a draft revision, which the iframe must reject after an edit.
      if (type === 'INCOGNIX_PREVIEW' && message.site === 'claude') return;
      const tab = sender.tab?.id;
      if (tab != null) chrome.tabs.sendMessage(tab, {
        type: 'INCOGNIX_STATUS', message: msg,
        mode: type === 'INCOGNIX_PREVIEW' ? 'preview' : 'send',
        revision: message.revision
      }, { frameId: 0 }).catch(() => {});
    };
    const promise = run().then(mode => type === 'INCOGNIX_PREVIEW'
      ? getAnalyzed(text, key, { progress: mode !== 'fast' ? report : () => {}, mode, site: message.site }).then(r => ({ summary: r.summary, timings: r.timings, fromCache: r.fromCache }))
      : processText(text, key, mode !== 'fast' ? report : () => {}, sender.tab?.id, mode, message.site));
    promise.then(r => respond({ ok: true, ...r })).catch(err => {
      // Do not leak private draft text in the console or error response.
      const aborted = err?.name === 'AbortError';
      respond({ ok: false, cancelled: aborted, code: aborted ? 'ABORTED' : publicAIError(err).code,
        error: aborted ? 'Draft changed' : publicAIError(err).message });
    });
    return true;
  }
  if (type === 'INCOGNIX_CANCEL_PREVIEW') {
    const key = clientKey(sender, message);
    // Abort previews in both modes, never a committed send.
    for (const mode of ['smart', 'fast', 'deep']) {
      const pending = activePreview.get(key + ':' + mode);
      if (pending?.priority === 'preview') pending.controller.abort();
    }
    respond({ ok: true });
    return false;
  }
  const work = (async () => {
    if (type === 'INCOGNIX_APPLY_DECISIONS') {
      if (typeof message.sessionId !== 'string') throw Error('Invalid session');
      return applyDecisions(message.sessionId, message.decisions ?? {}, sender.tab?.id);
    }
    if (type === 'INCOGNIX_RESTORE') {
      if (typeof message.sessionId !== 'string' || typeof message.response !== 'string' || message.response.length > 200000) throw Error('Invalid restoration request');
      return restoreResponse(message.sessionId, message.response, sender.tab?.id);
    }
    if (type === 'INCOGNIX_CLEAR_SESSION') {
      if (typeof message.sessionId !== 'string') throw Error('Invalid session');
      await deleteSession(message.sessionId);
      return {};
    }
    if (type === 'INCOGNIX_SECURE_REVIEW') {
      const tabId = sender.tab?.id;
      if (tabId == null || !Array.isArray(message.needApproval) || message.needApproval.length > 100) throw Error('Invalid review request');
      const requestId = crypto.randomUUID();
      const decision = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pendingReviews.delete(requestId);
          reject(Error('Privacy review expired — nothing sent.'));
        }, 180000);
        pendingReviews.set(requestId, { tabId, items: message.needApproval, finish: value => { clearTimeout(timeout); resolve(value); } });
      });
      try {
        await chrome.tabs.sendMessage(tabId,
          { type: 'INCOGNIX_SECURE_REVIEW', requestId }, { frameId: 0 });
      } catch {
        pendingReviews.get(requestId)?.finish(null);
        pendingReviews.delete(requestId);
      }
      return { decisions: await decision };
    }
    if (type === 'INCOGNIX_SECURE_SUBMIT') {
      const record = await getSession(message.sessionId);
      const tabId = sender.tab?.id;
      if (record.ownerTabId !== tabId) throw Error('Privacy session ownership mismatch');
      if (tabId == null || !record.sanitizedText?.trim()) throw Error('Protected draft is missing');
      await chrome.tabs.sendMessage(tabId, {
        type: 'INCOGNIX_SECURE_SUBMIT', sanitizedText: record.sanitizedText,
        displayText: withoutProviderGuide(record.sanitizedText),
        originalText: record.text, map: record.session.dummyToReal
      }, { frameId: 0 });
      return {};
    }
    if (type === 'INCOGNIX_SECURE_RESTORED') {
      const tabId = sender.tab?.id;
      if (tabId == null || typeof message.response !== 'string') throw Error('Invalid response');
      const result = await restoreResponse(message.sessionId, message.response, tabId);
      await chrome.tabs.sendMessage(tabId, { type: 'INCOGNIX_SECURE_RESTORED',
        text: result.restoredText, unresolved: result.unresolved, map: result.map }, { frameId: 0 });
      return {};
    }
    if (type === 'INCOGNIX_MODEL_STATUS') {
      const last = await chrome.storage.local.get('incognixLastAIInference').catch(()=>({}));
      return { modelAvailability: await localModelReady().catch(() => 'unavailable'),
        lastLocalInference: last.incognixLastAIInference || null };
    }
    throw Error('Unknown message type');
  })();
  work.then(r => respond({ ok: true, ...r })).catch(err => respond({ ok: false, error: err.message }));
  return true;
});

// Cleanup stale memory-backed session records on service-worker wake. The
// storage API is session-scoped and not persisted across browser restarts.
(async () => {
  try {
    const all = await chrome.storage.session.get(null);
    const expired = Object.keys(all).filter(key => key.startsWith('ixSession:') &&
      (!all[key] || !Number.isFinite(all[key].created) || now() - all[key].created > SESSION_TTL_MS));
    if (expired.length) await chrome.storage.session.remove(expired);
  } catch { /* Session storage can be unavailable in some test contexts. */ }
})();
