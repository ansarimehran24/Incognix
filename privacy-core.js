/* Privacy Shield core. Runs entirely in the extension; no fetch, network, telemetry,
 * Python, or remote API. Shared by MV3 service worker and Node unit tests. */
(function (root) {
  'use strict';
  const TOKEN = /\[PRIVATE_[A-Z]+_\d+_[0-9A-F]{6}\]/g;
  const TYPES = new Set(['PERSON','EMAIL','PHONE','ADDRESS','PAN','AADHAAR','ACCOUNT','DOB','AGE','INCOME','AMOUNT','CARD','ID','SECRET','USERNAME','IP','OTHER']);
  const TYPE_ALIASES = {
    NAME:'PERSON',FULL_NAME:'PERSON',FIRST_NAME:'PERSON',LAST_NAME:'PERSON',
    DATE_OF_BIRTH:'DOB',BIRTH_DATE:'DOB',YEARS_OLD:'AGE',AGE_YEARS:'AGE',BANK_ACCOUNT:'ACCOUNT',ACCOUNT_NUMBER:'ACCOUNT',
    TAX_ID:'PAN',TAX_NUMBER:'PAN',PAN_NUMBER:'PAN',PAN_CARD:'PAN',AADHAAR_NUMBER:'AADHAAR',AADHAAR_CARD:'AADHAAR',GOVERNMENT_ID:'ID',NATIONAL_ID_NUMBER:'ID',
    PHONE_NUMBER:'PHONE',PHONE_NUM:'PHONE',MOBILE:'PHONE',ID_NUM:'ID',PAYMENT_CARD:'CARD',CREDIT_CARD:'CARD',
    SALARY:'INCOME',TRANSACTION_AMOUNT:'AMOUNT',PAYMENT_AMOUNT:'AMOUNT',FINANCIAL_AMOUNT:'AMOUNT',MONEY:'AMOUNT',PASSWORD:'SECRET',API_KEY:'SECRET',
    PASSPORT:'ID',IP_ADDRESS:'IP',LOCATION:'ADDRESS',CITY:'ADDRESS'
  };
  // Category-level safeguard, never hardcoded prompt text or individual values.
  // An inference model must never override the user's decision to keep credentials hidden.
  const NEVER_DISCLOSE=new Set(['ACCOUNT','PAN','AADHAAR','CARD','ID','SECRET']);
  function canAskForDisclosure(rawType){return !NEVER_DISCLOSE.has(typeOf(rawType));}
  function typeOf(raw) {
    const normalized = String(raw || 'OTHER').trim().toUpperCase().replace(/[^A-Z]+/g, '_');
    let result = TYPE_ALIASES[normalized] || normalized;
    // Model label wording can vary. Normalize identifier families without
    // matching or hardcoding any particular user's content.
    if(!TYPES.has(result)){
      if(result.includes('ACCOUNT')||result==='IBAN'||result==='BANK_ACCT')result='ACCOUNT';
      else if(result.includes('PAN'))result='PAN';
      else if(result.includes('CARD'))result='CARD';
      else if(result.includes('AADHAAR'))result='AADHAAR';
      else if(result.includes('PASSWORD')||result.includes('SECRET')||result.includes('API_KEY')||result.includes('ACCESS_TOKEN'))result='SECRET';
      else if(result.includes('PASSPORT')||result.includes('NATIONAL_ID')||result.includes('GOVERNMENT_ID'))result='ID';
      else if(result.includes('TAX')&&result.includes('ID'))result='ID';
    }
    return TYPES.has(result) ? result : 'OTHER';
  }
  function overlaps(a,b) {return a.start<b.end && b.start<a.end;}
  // Never let an ambiguous model label override an overlapping credential
  // recognized by a deterministic format validator. Mask the union rather
  // than expose part of an identifier or invite disclosure for that span.
  function neverDisclose(rawType){return NEVER_DISCLOSE.has(typeOf(rawType));}
  function validates(text, e) {
    return Number.isInteger(e.start) && Number.isInteger(e.end) &&
      e.start>=0 && e.end<=text.length && e.start<e.end &&
      text.slice(e.start,e.end)===e.text && e.text.length<=500;
  }
  function spansFor(text, raw) {
    if (typeof text !== 'string' || text.length>12000) throw Error('Draft is too long for local analysis.');
    if (!Array.isArray(raw) || raw.length>100) throw Error('Local detector returned invalid results.');
    const proposed = [];
    for (const e of raw) {
      if (!e || typeof e!=='object') continue;
      const type=typeOf(e.type);
      // The inference side MUST return offsets validated against the exact draft.
      const value=typeof e.text==='string'?e.text:'';
      const candidate={start:e.start,end:e.end,text:value,type,necessary:e.necessary===true && canAskForDisclosure(type),
        reason:typeof e.reason==='string'?e.reason.slice(0,250):''};
      if(!validates(text,candidate))continue;
      if (TOKEN.test(candidate.text)) { TOKEN.lastIndex=0; continue; }
      TOKEN.lastIndex=0;
      proposed.push(candidate);
    }
    proposed.sort((a,b)=>a.start-b.start || b.end-a.end);
    const clean=[];
    for(const e of proposed){
      const prior=clean.at(-1);
      if(!prior || !overlaps(prior,e)){clean.push(e);continue;}
      if(neverDisclose(prior.type)||neverDisclose(e.type)){
        // A broad or incorrect NER span must not turn a PAN/account into a
        // user-revealable field. Protect the entire collision, conservatively.
        prior.start=Math.min(prior.start,e.start);
        prior.end=Math.max(prior.end,e.end);
        prior.text=text.slice(prior.start,prior.end);
        if(!neverDisclose(prior.type))prior.type=e.type;
        prior.necessary=false;
        prior.reason='Protected identifier; exact disclosure is blocked.';
      }else if(e.end>prior.end){
        prior.end=e.end;
        prior.text=text.slice(prior.start,prior.end);
        // Do not carry a necessity prediction across two distinct entities.
        prior.necessary=false;
      }else if(e.start===prior.start&&e.end===prior.end&&e.type===prior.type){
        prior.necessary=prior.necessary||e.necessary;
      }
    }
    return clean.map((e,i)=>({...e,id:'e'+(i+1)}));
  }
  // Pure format checks complement model extraction. They are generic validators,
  // never hardcoded individuals, PANs, user prompts, or sensitive values.
  function hasUnsupportedInternationalPrefix(text,start) {
    return /(?:\+\d{1,3}|00[ -]?\d{1,3})[\s-]+$/.test(text.slice(Math.max(0,start-12),start));
  }
  function detectFormats(text) {
    const findings=[];
    const formats = [
      {type:'EMAIL',rx:/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi},
      {type:'PAN',rx:/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g},
      // Candidate Indian mobile numbers: include international prefix when present.
      {type:'PHONE',rx:/(?<!\w)(?:\+91[ -]?|0[ -]?)?[6-9]\d{4}[ -]?\d{5}(?![\w]|[ -]\d)/g},
      {type:'AADHAAR',rx:/(?<!\w)[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\w)/g},
      {type:'IP',rx:/\b(?:\d{1,3}\.){3}\d{1,3}\b/g}
    ];
    for (const f of formats) for (const m of text.matchAll(f.rx)) {
      if(f.type==='PHONE' && hasUnsupportedInternationalPrefix(text,m.index))continue;
      // IP candidates must be valid IPv4 octets.
      if(f.type==='IP' && m[0].split('.').some(x=>Number(x)>255)) continue;
      findings.push({type:f.type,text:m[0],start:m.index,end:m.index+m[0].length,necessary:false,reason:'Structured identifier; hidden by default.'});
    }
    // Generic context-aware account-number format detection, not a specific
    // prompt or account value. Plain long numbers are NOT all bank accounts.
    const accountRx=/\b(?:bank\s+)?(?:account|a\/c)\s*(?:number|no\.?|#)?\s*(?:is|[:=#-])?\s*(\d[\d -]{7,24}\d)\b/gi;
    for(const match of text.matchAll(accountRx)){
      const number=match[1],digits=number.replace(/[^0-9]/g,'');
      if(digits.length<9||digits.length>18)continue;
      const start=match.index+match[0].lastIndexOf(number);
      findings.push({type:'ACCOUNT',text:number,start,end:start+number.length,necessary:false,reason:'Account identifier; hidden by default.'});
    }
    return findings;
  }
  function mergeDetected(text, modelEntities) {
    const all=[...modelEntities,...detectFormats(text)];
    // Prefer the longest span, and model's contextual category on exact collisions.
    all.sort((a,b)=>a.start-b.start || b.end-a.end);
    return spansFor(text,all);
  }
  function newSession() {return {realToDummy:{},dummyToReal:{},counts:{}};}
  function tokenFor(session,e) {
    // Preserve exact spelling/case for lossless round-trip. A case-folded key
    // maps distinct user-provided strings to the same placeholder and restores
    // the wrong original text.
    const key=e.type+'\u0000'+e.text.normalize('NFC');
    if(session.realToDummy[key])return session.realToDummy[key];
    const count=(session.counts[e.type]||0)+1;
    session.counts[e.type]=count;
    const bytes=new Uint8Array(3);
    crypto.getRandomValues(bytes);
    const suffix=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
    const token=`[PRIVATE_${e.type}_${count}_${suffix}]`;
    if(session.dummyToReal[token]) throw Error('Placeholder collision; sending blocked.');
    session.realToDummy[key]=token;
    session.dummyToReal[token]=e.text;
    return token;
  }
  function partialReplacement(e, requested) {
    const type=typeOf(e.type);
    if(type==='PERSON') {
      const words=e.text.trim().split(/\s+/);
      if(words.length>1) return `${words[0]} (remaining name withheld)`;
      return `${[...e.text.trim()][0] || '?'}… (name withheld)`;
    }
    if(type==='EMAIL') {
      const at=e.text.lastIndexOf('@');
      if(at<=0 || at>=e.text.length-1) throw Error('Cannot safely share an email domain');
      return `email domain ${e.text.slice(at+1)} (username withheld)`;
    }
    if(type==='PHONE') {
      const digits=e.text.replace(/\D/g,'');
      if(digits.length<7) throw Error('Cannot safely share partial phone');
      return `phone ending ${digits.slice(-4)} (other digits withheld)`;
    }
    if(type==='AGE') {
      const age=Number(e.text);
      if(!Number.isInteger(age)||age<0||age>120) throw Error('Could not determine an age range');
      const low=Math.floor(age/5)*5;
      return `age ${low}–${low+4} (exact age withheld)`;
    }
    if(type==='USERNAME') return `${[...e.text][0] || '?'}… (username withheld)`;
    if(type==='IP') {
      const bits=e.text.split('.');
      if(bits.length!==4 || bits.some(x=>!/^\d{1,3}$/.test(x)||Number(x)>255)) throw Error('Cannot safely generalize IP');
      return `${bits.slice(0,3).join('.')}.* (last octet withheld)`;
    }
    if(type==='ADDRESS'||type==='OTHER') {
      const value=typeof requested.partial==='string'?requested.partial.trim():'';
      if(!value || value.length>80 || value.length>=e.text.length || value.toLowerCase()===e.text.trim().toLowerCase())
        throw Error('Provide a shorter, less-specific partial value (e.g. city/state only)');
      // No accidental full credentials in a manually supplied partial description.
      if(detectFormats(value).some(x=>neverDisclose(x.type)) || /\[PRIVATE_/.test(value))
        throw Error('Partial value contains a protected identifier');
      return `${value} (more specific details withheld)`;
    }
    throw Error('This field needs a type-specific partial option');
  }
  function prepare(session,draft,decisions={}) {
    if(!draft || typeof draft.text!=='string' || !Array.isArray(draft.entities))throw Error('Invalid draft');
    let text=draft.text;
    let replacements=0;
    for(const e of [...draft.entities].sort((a,b)=>b.start-a.start)){
      const requested=decisions[e.id]||{mode:'HIDE'};
      const mode=(requested.mode||'HIDE').toUpperCase();
      if(!['HIDE','EXACT','PARTIAL','RANGE','YEAR'].includes(mode))throw Error('Unsupported disclosure selection');
      if(mode!=='HIDE' && !canAskForDisclosure(e.type))throw Error('This identifier is protected and cannot be disclosed by the extension');
      if(mode!=='HIDE' && e.reviewed!==true)throw Error('Sharing requires a completed necessity review');
      if(mode!=='HIDE' && (!['EXACT','PARTIAL'].includes(e.recommendation) || e.necessary!==true || e.placeholderSufficient===true))throw Error('This field is locked to Do Not Share; a placeholder is sufficient or necessity is unverified');
      let replacement;
      if(mode==='EXACT')replacement=e.text;
      else if(mode==='YEAR'){
        if(e.type!=='DOB')throw Error('Birth year only applies to dates of birth');
        const match=e.text.match(/(?:19|20)\d{2}/);
        if(!match)throw Error('Birth year could not be extracted safely');
        replacement=`birth year ${match[0]} (exact birth date withheld)`;
      }
      else if(mode==='PARTIAL')replacement=partialReplacement(e,requested);
      else if(mode==='RANGE'){
        if(e.type!=='INCOME' && e.type!=='AMOUNT')throw Error('Ranges only apply to income or amounts');
        if(!Number.isFinite(requested.lower)||!Number.isFinite(requested.upper)||requested.lower<0||requested.upper<=requested.lower)throw Error('Invalid income range');
        replacement=`INR ${requested.lower}–${requested.upper} (user-specified range)`;
      } else {replacement=tokenFor(session,e);replacements++;}
      if(text.slice(e.start,e.end)!==e.text)throw Error('Entity alignment changed; sending blocked.');
      text=text.slice(0,e.start)+replacement+text.slice(e.end);
    }
    return {sanitized_text:text,replacements};
  }
  function restore(session,text) {
    if(typeof text!=='string' || text.length>200000)throw Error('Invalid response text');
    const restored=text.replace(TOKEN,t=>Object.prototype.hasOwnProperty.call(session.dummyToReal,t)?session.dummyToReal[t]:t);
    const unresolved=[...restored.matchAll(TOKEN)].some(m=>!Object.prototype.hasOwnProperty.call(session.dummyToReal,m[0]));
    return {text:restored,unresolved};
  }
  const api={typeOf,canAskForDisclosure,partialReplacement,spansFor,detectFormats,mergeDetected,newSession,prepare,restore,TOKEN};
  root.PrivacyCore=api;
  if(typeof module!=='undefined' && module.exports)module.exports=api;
})(typeof self!=='undefined'?self:globalThis);
