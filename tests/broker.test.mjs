import test from 'node:test';
import assert from 'node:assert/strict';
import { destroyModel } from '../model.js';

let createCount=0, promptCount=0, available=true, delay=4;
let availabilityOverride=null, invalidOutput=false, adversarialPerson=false;
let scanMode='deep';
const responses = async input => {
  await new Promise(resolve=>setTimeout(resolve,delay));
  if(invalidOutput)return '{invalid json';
  const text=/\n<draft>\n([\s\S]*?)\n<\/draft>/.exec(input)?.[1]||'';
  const entities=[];
  for(const [rx,type] of [
    [/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,'PAN'],
    [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,'EMAIL'],
    [/\bmy name is\s+([A-Z][a-z]+(?: [A-Z][a-z]+)?)/gi,'PERSON'],
    [/\b(?:DOB|date of birth)\s*(?::|is)?\s*(\d{1,2}\/\d{1,2}\/\d{4})/gi,'DOB']
  ]) {
    for(const m of text.matchAll(rx)){
      const value=m[1]||m[0];
      const requireExact=(type==='DOB' && /calculate.*age/i.test(text)) || (adversarialPerson && type==='PERSON');
      entities.push({value,type,recommended_disclosure:requireExact?'EXACT':'HIDE',materially_required:requireExact,
        requires_literal_value:requireExact,personally_sensitive:true,placeholder_sufficient:!requireExact,
        value_dependency:requireExact?'EXACT':'NONE',reason:'Test fixture.'});
    }
  }
  // Test-only generic capitalized-name fixture, not production rules.
  const covered=entities.map(e=>e.value);
  for(const match of text.matchAll(/\b[\p{Lu}][\p{Ll}]{2,}\s+[\p{Lu}][\p{Ll}]{2,}\b/gu)) {
    if(covered.includes(match[0]))continue;
    entities.push({value:match[0],type:'PERSON',disclosure:adversarialPerson?'EXACT':'HIDE'});
  }
  return JSON.stringify({entities});
};
globalThis.LanguageModel={
  availability: async()=> availabilityOverride ?? (available ? 'available' : 'unavailable'),
  create:async()=>{
    createCount++;
    return { prompt:async input=>{promptCount++;return responses(input);},destroy(){}};
  }
};
const sentMessages=[];
const sessionMap=new Map();
globalThis.chrome={
  runtime:{
    getURL:path=>'chrome-extension://internalid/'+path,
    onMessage:{addListener(listener){globalThis._ixListener=listener;}}
  },
  tabs:{sendMessage:async(_id,msg)=>{sentMessages.push(msg);}},
  storage:{local:{async get(){return {incognixEngineMode:scanMode};}},session:{
    async set(values){Object.entries(values).forEach(([k,v])=>sessionMap.set(k,v));},
    async get(key){return {[key]:sessionMap.get(key)};},
    async remove(key){sessionMap.delete(key);}
  }}
};
await import('../background.js');
let client=0;
function ask(type,fields={}) {
  return new Promise((resolve,reject)=>{
    const sender={url:'chrome-extension://internalid/composer.html',tab:{id:9},documentId:'test-frame'};
    const message={type,clientId:'session-'+client,...fields};
    const returned=globalThis._ixListener(message,sender,resolve);
    if(returned===undefined)reject(Error('No message listener'));
  });
}

test('preview starts only one combined local model pass, send reuses exact cached results', async()=>{
  createCount=0;promptCount=0;
  const text='My name is Priya, PAN ABCDE1234F. Write a greeting.';
  const preview=await ask('INCOGNIX_PREVIEW',{text});
  assert.equal(preview.ok,true);
  assert.equal(preview.summary.count,2);
  assert.equal(preview.summary.needsConsent,0);
  assert.equal(promptCount,1);
  const sending=await ask('INCOGNIX_PROCESS',{text});
  assert.equal(sending.ok,true);
  assert.equal(sending.fromCache,true);
  assert.equal(promptCount,1);
  assert.equal(sending.replacements,2);
  assert(!sending.sanitizedText.includes('Priya'));
  assert(!sending.sanitizedText.includes('ABCDE1234F'));
  const restored=await ask('INCOGNIX_RESTORE',{sessionId:sending.sessionId,response:sending.sanitizedText});
  assert(restored.restoredText.startsWith(text));
  assert.equal(createCount,1);
});

test('a changed draft invalidates cached analysis and requires fresh inference',async()=>{
  const oldCount=promptCount;
  const response=await ask('INCOGNIX_PROCESS',{text:'My name is Kiran. Please say hello.'});
  assert.equal(response.ok,true);
  assert.equal(promptCount,oldCount+1);
  const next=await ask('INCOGNIX_PROCESS',{text:'My name is Kiran and my email is kiran@example.com.'});
  assert.equal(next.ok,true);
  assert.equal(promptCount,oldCount+2);
  assert(!next.sanitizedText.includes('kiran@example.com'));
});

test('exact disclosure only appears on approved, materially required fields',async()=>{
  const text='My date of birth is 03/04/2000 and my PAN is ABCDE1234F. Calculate my exact age.';
  const r=await ask('INCOGNIX_PROCESS',{text});
  assert.equal(r.ok,true);
  assert.equal(r.needApproval.length,1);
  assert.equal(r.needApproval[0].type,'DOB');
  assert(!r.sanitizedText.includes('03/04/2000'));
  const approval=await ask('INCOGNIX_APPLY_DECISIONS',{sessionId:r.sessionId,decisions:{[r.needApproval[0].id]:{mode:'EXACT'}}});
  assert.equal(approval.ok,true);
  assert(approval.sanitizedText.includes('03/04/2000'));
  assert(!approval.sanitizedText.includes('ABCDE1234F'));
});

test('unsupported local AI fails closed rather than silently sending regex-only text',async()=>{
  available=false;
  destroyModel();
  client++;
  const response=await ask('INCOGNIX_PROCESS',{text:'My name is Testia. Write a greeting.'});
  assert.equal(response.ok,false);
  assert.match(response.error,/Nothing was sent/i);
  available=true;
});

test('untrusted senders cannot retrieve private maps',async()=>{
  const received=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_RESTORE',sessionId:'any',response:'x'},
    {url:'https://example.com',tab:{id:1}},resolve));
  assert.equal(received.ok,false);
  assert.match(received.error,/Untrusted/);
});

test('sensitive delivery occurs over extension tabs channel, not page window messages',async()=>{
  const response=await ask('INCOGNIX_PROCESS',{text:'My name is Arya. Hi!'});
  assert.equal(response.ok,true);
  const relay=await ask('INCOGNIX_SECURE_SUBMIT',{sessionId:response.sessionId});
  assert.equal(relay.ok,true);
  const delivered=sentMessages.findLast(m=>m.type==='INCOGNIX_SECURE_SUBMIT');
  assert(delivered);
  assert(!delivered.sanitizedText.includes('Arya'));
  assert(delivered.sanitizedText.includes('INCOGNIX_INTERNAL_FORMAT_GUIDE:'));
  assert.equal(delivered.displayText,response.sanitizedText.slice(0,response.sanitizedText.lastIndexOf('\n\nINCOGNIX_INTERNAL_FORMAT_GUIDE:')));
  assert(!delivered.displayText.includes('INCOGNIX_INTERNAL_FORMAT_GUIDE:'));
  assert(!delivered.displayText.includes('Treat [PRIVATE_...] tokens'));
  assert(delivered.originalText.includes('Arya'));
  assert.equal(Object.values(delivered.map)[0],'Arya');
  const restored=await ask('INCOGNIX_SECURE_RESTORED',{sessionId:response.sessionId,response:response.sanitizedText});
  assert.equal(restored.ok,true);
  const intoViewer=sentMessages.findLast(m=>m.type==='INCOGNIX_SECURE_RESTORED');
  assert(intoViewer.text.includes('Arya'));
});

test('secure consent relay returns explicit decisions only from the matching host tab', async()=>{
  const approval=ask('INCOGNIX_SECURE_REVIEW',{needApproval:[{type:'DOB',text:'03/04/2000',id:'e1'}]});
  await new Promise(resolve=>setTimeout(resolve,5));
  const request=sentMessages.findLast(m=>m.type==='INCOGNIX_SECURE_REVIEW');
  assert(request?.requestId);
  const wrong=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_SECURE_REVIEW_DECISION',requestId:request.requestId,decisions:{}},
    {url:'https://gemini.google.com/app',tab:{id:12}},resolve));
  assert.equal(wrong.ok,false);
  const correct=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_SECURE_REVIEW_DECISION',requestId:request.requestId,decisions:{e1:{mode:'HIDE'}}},
    {url:'chrome-extension://internalid/review.html?id='+request.requestId,tab:{id:9}},resolve));
  assert.equal(correct.ok,true);
  assert.deepEqual((await approval).decisions,{e1:{mode:'HIDE'}});
});


test('fast mode bypasses AI model and restores recognized values',async()=>{
  scanMode='fast';
  const previous=promptCount;
  const text='My name is Evelyn and my PAN is XYZAB1234C. Draft a greeting.';
  const response=await ask('INCOGNIX_PROCESS',{text});
  assert.equal(response.ok,true);
  assert.equal(promptCount,previous);
  assert.equal(response.coverage,'structured-and-explicit-context-with-necessity-triage');
  assert.equal(response.needApproval.length,0);
  assert(!response.sanitizedText.includes('Evelyn'));
  assert(!response.sanitizedText.includes('XYZAB1234C'));
  const restored=await ask('INCOGNIX_RESTORE',{sessionId:response.sessionId,response:response.sanitizedText});
  assert(restored.restoredText.startsWith(text));
  scanMode='deep';
});

test('mode isolation: a fast scan never contaminates deep inference cache',async()=>{
  const text='My name is Caroline, PAN QWERT1234U. Write hello.';
  scanMode='fast';const earlier=promptCount;
  const quick=await ask('INCOGNIX_PREVIEW',{text});
  assert.equal(quick.summary.fullyChecked,false);
  assert.equal(promptCount,earlier);
  scanMode='deep';
  const deep=await ask('INCOGNIX_PREVIEW',{text});
  assert.equal(deep.summary.fullyChecked,true);
  assert.equal(promptCount,earlier+1);
});

test('UI contains no fixed-position restored-response banner',async()=>{
  const {readFileSync}=await import('node:fs');
  const content=readFileSync(new URL('../content-claude.js',import.meta.url),'utf8');
  const multisite=readFileSync(new URL('../content-multisite.js',import.meta.url),'utf8');
  assert(!content.includes('showRestoredResponse'));
  assert(!content.includes('incognix-restored-banner'));
  assert(!multisite.includes('position:fixed;bottom:14px;right:14px'));
  assert(multisite.includes('incognix-private-text-mask'));
  assert(!multisite.includes('incognix-inline-private-response'));
  assert(multisite.includes('INCOGNIX_DISPLAY_PUT'));
});


test('Fast mode requests consent for a real age calculation without an AI wait',async()=>{
  scanMode='fast';
  const before=promptCount;
  const text='My date of birth is 10/04/2004, my PAN is ABCDE1234F. Calculate my exact age today.';
  const response=await ask('INCOGNIX_PROCESS',{text,site:'chatgpt'});
  assert.equal(response.ok,true);
  assert.equal(promptCount,before);
  assert.equal(response.needApproval.length,1);
  assert.equal(response.needApproval[0].type,'DOB');
  assert.equal(response.needApproval[0].recommendation,'EXACT');
  const choice=await ask('INCOGNIX_APPLY_DECISIONS',{sessionId:response.sessionId,
    decisions:{[response.needApproval[0].id]:{mode:'EXACT'}}});
  assert.equal(choice.ok,true);
  assert(choice.sanitizedText.includes('10/04/2004'));
  assert(!choice.sanitizedText.includes('ABCDE1234F'));
  scanMode='deep';
});

test('Smart mode preserves fast writing path and asks only for value-dependent calculations',async()=>{
  scanMode='smart';
  const before=promptCount;
  const writing=await ask('INCOGNIX_PROCESS',{text:'My name is Arjun. Write a short greeting.',site:'chatgpt'});
  assert.equal(writing.ok,true);
  assert.equal(promptCount,before);
  assert.equal(writing.needApproval.length,0);
  assert(!writing.sanitizedText.includes('Arjun'));
  assert(writing.sanitizedText.includes('copy that token verbatim'));
  const exact=await ask('INCOGNIX_PROCESS',{text:'My age is 19. Check whether I am eligible for a minimum age of 21.',site:'chatgpt'});
  assert.equal(exact.ok,true);
  assert.equal(promptCount,before);
  assert.equal(exact.needApproval[0]?.type,'AGE');
  scanMode='deep';
});

test('Private inline view data requires its capability-bound renderer frame',async()=>{
  const displayId='11111111-2222-4333-8444-555555555555';
  const capability='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const payload={tree:{tag:'p',children:[{text:'Hello Arjun'}]},style:{color:'white'}};
  const put=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_DISPLAY_PUT',id:displayId,capability,data:payload},
    {url:'https://chatgpt.com/c/demo',tab:{id:9},frameId:0,documentId:'provider-doc-9'},resolve));
  assert.equal(put.ok,true);
  const attempted=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_DISPLAY_GET',id:displayId},
    {url:'https://chatgpt.com/c/demo',tab:{id:9},frameId:0,documentId:'provider-doc-9'},resolve));
  assert.equal(attempted.ok,false);
  const other=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_DISPLAY_GET',id:displayId},
    {url:'chrome-extension://internalid/inline.html?id='+displayId,tab:{id:9},frameId:7,documentId:'provider-created-frame'},resolve));
  assert.equal(other.ok,false);
  const allowed=await new Promise(resolve=>globalThis._ixListener(
    {type:'INCOGNIX_DISPLAY_GET',id:displayId,capability},
    {url:'chrome-extension://internalid/inline.html?id='+displayId,tab:{id:9},frameId:3,documentId:'renderer-doc-1'},resolve));
  assert.equal(allowed.ok,true);
  assert.equal(allowed.data.tree.children[0].text,'Hello Arjun');
  const update=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_DISPLAY_PUT',id:displayId,capability,data:payload},
    {url:'https://chatgpt.com/c/demo',tab:{id:9},frameId:0,documentId:'provider-doc-9'},resolve));
  assert.equal(update.ok,true);
  const secondFrame=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_DISPLAY_GET',id:displayId,capability},
    {url:'chrome-extension://internalid/inline.html?id='+displayId,tab:{id:9},frameId:8,documentId:'second-renderer-doc'},resolve));
  assert.equal(secondFrame.ok,false,'a second extension frame in the same tab cannot reuse the capability');
  const reloadedDocument=await new Promise(resolve=>globalThis._ixListener({type:'INCOGNIX_DISPLAY_GET',id:displayId,capability},
    {url:'chrome-extension://internalid/inline.html?id='+displayId,tab:{id:9},frameId:3,documentId:'renderer-doc-2'},resolve));
  assert.equal(reloadedDocument.ok,true,'the original iframe can re-authenticate after a document reload');
});

test('Claude Smart now requests the same DOB consent while keeping PAN locked',async()=>{
  scanMode='smart';
  const before=promptCount;
  const text='My DOB is 08/05/2005, my PAN is QWERT1234U. Calculate my exact age.';
  const response=await ask('INCOGNIX_PROCESS',{site:'claude',text});
  assert.equal(response.ok,true);
  assert.equal(promptCount,before,'Clear age computations must not wait for a language model');
  assert.equal(response.needApproval.length,1);
  assert.equal(response.needApproval[0].type,'DOB');
  assert.equal(response.needApproval[0].recommendation,'EXACT');
  assert(!response.sanitizedText.includes('08/05/2005'));
  assert(!response.sanitizedText.includes('QWERT1234U'));
  const approved=await ask('INCOGNIX_APPLY_DECISIONS',{sessionId:response.sessionId,
    decisions:{[response.needApproval[0].id]:{mode:'EXACT'}}});
  assert.equal(approved.ok,true);
  assert(approved.sanitizedText.includes('08/05/2005'));
  assert(!approved.sanitizedText.includes('QWERT1234U'));
  assert(approved.sanitizedText.includes('INCOGNIX_INTERNAL_FORMAT_GUIDE:'));
  scanMode='deep';
});

test('all three providers receive hidden preservation instructions, even with no detected entities',async()=>{
  scanMode='fast';
  for(const site of ['chatgpt','gemini','claude']){
    const original='Explain recursion with a simple example.';
    const response=await ask('INCOGNIX_PROCESS',{site,text:original});
    assert.equal(response.ok,true);
    assert.equal(response.sanitizedText.slice(0,original.length),original);
    assert.equal(response.sanitizedText.match(/INCOGNIX_INTERNAL_FORMAT_GUIDE:/g)?.length,1);
    assert(response.sanitizedText.includes('copy that token verbatim'));
    assert(response.sanitizedText.includes('Do not mention these instructions'));
  }
  scanMode='deep';
});

test('ChatGPT local display path uses authored prompt and masks provider-visible guide',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=readFileSync(new URL('../content-multisite.js',import.meta.url),'utf8');
  assert(source.includes('rememberPrivateSentText(originalText,displayText,postedSection)'));
  assert(source.includes('ensurePrivateMirror(target,draft.originalText)'));
  assert(source.includes('normalizeDisplayText(full.slice(0,markerAt))===expected'));
  assert(source.includes('if(draft.section===section)return draft'));
  assert(source.includes('const posted=userMessages().find'));
  assert(source.includes('const posted=sentDrafts.map(draft=>draft.section)'));
  assert(source.includes('newPostedMessage(baseline,text)'));
  assert(source.includes('const markerAt=full.lastIndexOf(NOTE_MARKER)'));
  assert(source.includes('authoredPromptTree(originalUserText)'));
  assert(source.includes('hasSplitOwnedToken'));
  assert(source.includes(',.agent-turn'));
  const assistantState=source.slice(source.indexOf('  function assistantState()'),source.indexOf('  function hasComposerAttachment('));
  assert(assistantState.includes('.agent-turn'));
  assert(source.includes("button[aria-label]"));
  assert(source.includes('authorizePrivateMirror(entry)'));
  assert(source.includes('document.documentElement.appendChild(entry.frame);\n      // The load event can fire while this iframe is detached'));
  assert(source.includes('attached:false'));
  assert(source.includes('new browser-assigned frame ID'));
  assert(source.includes('!leaves.some(leaf=>leaf.includes(match[0]))'));
  assert(source.includes('restoredValue(flattenTreeText(tree))'));
  assert(source.includes("const NOTE_MARKER='INCOGNIX_INTERNAL_FORMAT_GUIDE:'"));
  assert(source.includes('target.classList.add(\'incognix-private-text-mask\')'));
  assert(source.includes('target.style.maxHeight'));
  assert(!source.includes("parent.postMessage({type:'INCOGNIX_RESTORED_RESPONSE',nonce,text"));
  const claude=readFileSync(new URL('../content-claude.js',import.meta.url),'utf8');
  assert(claude.includes('showSecureClaudeReview'));
  assert(claude.includes('hideClaudeInternalGuide'));
  assert(claude.includes("msg?.type==='INCOGNIX_SECURE_RESTORED'"));
  assert(!claude.includes("e.data.type==='INCOGNIX_RESTORED_RESPONSE'"));
  assert(!claude.includes('restorePlaceholdersInElement('));
  const composer=readFileSync(new URL('../composer.js',import.meta.url),'utf8');
  assert(composer.includes("type:'INCOGNIX_SECURE_RESTORED'"));
  assert(!composer.includes("parent.postMessage({type:'INCOGNIX_RESTORED_RESPONSE'"));
  const background=readFileSync(new URL('../background.js',import.meta.url),'utf8');
  assert(background.includes('claude\\.ai'));
});

test('posted user-message binding survives provider text formatting changes',async()=>{
  const [{readFileSync},{runInNewContext}]=await Promise.all([import('node:fs'),import('node:vm')]);
  const source=readFileSync(new URL('../content-multisite.js',import.meta.url),'utf8');
  const start=source.indexOf('  const normalizeDisplayText=');
  const end=source.indexOf('  function sentTextTarget(',start);
  assert(start>=0&&end>start,'expected the posted-message matching helpers');
  const script=`
    const NOTE_MARKER='INCOGNIX_INTERNAL_FORMAT_GUIDE:';
    const section={isConnected:true,textContent:'rendered text INCOGNIX_INTERNAL_FORMAT_GUIDE: instructions',
      innerText:'rendered text INCOGNIX_INTERNAL_FORMAT_GUIDE: instructions',querySelectorAll:()=>[]};
    const sentDrafts=[{section,displayText:'different sanitized serialization',
      originalText:'authored text',when:Date.now()}];
    ${source.slice(start,end)}
    findSentDraft(section);
  `;
  const result=runInNewContext(script);
  assert.equal(result.originalText,'authored text');
});

test('posted ChatGPT display tree contains only the authored prompt, not the full provider guide',async()=>{
  const [{readFileSync},{runInNewContext},{PROTOCOL_GUIDE,PROTOCOL_MARKER,withProviderGuide}]=await Promise.all([
    import('node:fs'),import('node:vm'),import('../protocol.js')
  ]);
  const source=readFileSync(new URL('../content-multisite.js',import.meta.url),'utf8');
  const start=source.indexOf('  function authoredPromptTree(');
  const end=source.indexOf('  function rememberPrivateSentText(',start);
  assert(start>=0&&end>start,'expected the authored prompt display-tree helper');
  const authored='Please greet Mira Example and include +91 90000 12345.';
  const providerWire=withProviderGuide('Please greet [PRIVATE_PERSON_1_ABCDEF] and include [PRIVATE_PHONE_1_A1B2C3].');
  assert(providerWire.includes(PROTOCOL_GUIDE));
  const tree=runInNewContext(`${source.slice(start,end)}\nauthoredPromptTree(authored)`,{authored});
  const rendered=JSON.stringify(tree);
  assert.equal(tree.children[0].text,authored);
  assert(!rendered.includes(PROTOCOL_MARKER));
  assert(!rendered.includes(PROTOCOL_GUIDE));
});

test('assistant display tree restores owned tokens split across markup and leaves foreign tokens alone',async()=>{
  const [{readFileSync},{runInNewContext}]=await Promise.all([
    import('node:fs'),import('node:vm')
  ]);
  const source=readFileSync(new URL('../content-multisite.js',import.meta.url),'utf8');
  const start=source.indexOf('  const ownsToken=value=>');
  const end=source.indexOf('  function readableStyle(',start);
  assert(start>=0&&end>start,'expected the renderer restoration helpers');
  const owned='[PRIVATE_PERSON_1_ABCDEF]';
  const text=value=>({nodeType:3,textContent:value});
  const element=(tag,...childNodes)=>({
    nodeType:1,tagName:tag.toUpperCase(),childNodes,
    get textContent(){return childNodes.map(child=>child.textContent||'').join('');}
  });
  const root=element('p',
    element('span',text('[PRIVATE_PERSON_1_ABC')),
    element('em',text('DEF]')),
    text(' / [PRIVATE_PERSON_9_ABCDEF]'));
  const script=`
    const tokenPattern=/\\[PRIVATE_[A-Z]+_\\d+_[0-9A-F]{6}\\]/g;
    const allowedTags=new Set(['b','em','span','p']);
    ${source.slice(start,end)}
    globalThis.__tree=privateIslandTree(root);
    globalThis.__tree;
  `;
  const result=runInNewContext(script,{
    root,Node:{TEXT_NODE:3,ELEMENT_NODE:1},
    activePlaceholderMap:{[owned]:'Mira Example'}
  });
  assert.equal(JSON.stringify(result),
    JSON.stringify({tag:'div',children:[{text:'Mira Example / [PRIVATE_PERSON_9_ABCDEF]'}]}));
});

test('Smart runs real local inference on unlabelled names with no regex matches', async()=>{
  scanMode='smart';available=true;
  const first=promptCount;
  const message='Kavya Menon attended the conference yesterday.';
  const r=await ask('INCOGNIX_PROCESS',{text:message,site:'chatgpt'});
  assert.equal(r.ok,true);
  assert.equal(promptCount,first+1,'Smart must not skip semantic analysis when deterministic scan is empty');
  assert.equal(r.coverage,'semantic-local');
  assert.equal(r.needApproval.length,0);
  assert(!r.sanitizedText.includes('Kavya Menon'));
  assert.match(r.sanitizedText,/\[PRIVATE_PERSON_1_[0-9A-F]{6}\]/);
  const restored=await ask('INCOGNIX_RESTORE',{sessionId:r.sessionId,response:r.sanitizedText});
  assert(restored.restoredText.startsWith(message));
});

test('Smart keeps obviously general educational questions off the language model',async()=>{
  scanMode='smart';const before=promptCount;
  const r=await ask('INCOGNIX_PROCESS',{text:'Explain recursion in JavaScript.',site:'gemini'});
  assert.equal(r.ok,true);
  assert.equal(promptCount,before);
  assert.equal(r.coverage,'structured-and-explicit-context-with-necessity-triage');
});

test('Deep reports a model download requirement and blocks delivery',async()=>{
  scanMode='deep';availabilityOverride='downloadable';destroyModel();
  const r=await ask('INCOGNIX_PROCESS',{text:'Kavya Menon went to work.',site:'chatgpt'});
  assert.equal(r.ok,false);
  assert.equal(r.code,'MODEL_DOWNLOAD_REQUIRED');
  assert.match(r.error,/Initialize it from Incognix settings/);
  availabilityOverride=null;
});

test('Smart cannot silently downgrade to regex if semantic analysis is needed',async()=>{
  scanMode='smart';available=false;destroyModel();
  const r=await ask('INCOGNIX_PROCESS',{text:'Noah Rivera attended a meeting.',site:'gemini'});
  assert.equal(r.ok,false);
  assert.equal(r.code,'MODEL_UNAVAILABLE');
  available=true;
});

test('Deep rejects malformed structured model output instead of reporting semantic coverage',async()=>{
  scanMode='deep';destroyModel();invalidOutput=true;
  const r=await ask('INCOGNIX_PROCESS',{text:'Avery Stone met a colleague.',site:'claude'});
  assert.equal(r.ok,false);
  assert.equal(r.code,'MODEL_OUTPUT_INVALID');
  invalidOutput=false;
});

test('Deep marks inference complete only after prompt executed successfully',async()=>{
  scanMode='deep';destroyModel();
  const before=promptCount;
  const r=await ask('INCOGNIX_PREVIEW',{text:'Helena Brooks attended a lecture.',site:'claude'});
  assert.equal(r.ok,true);
  assert.equal(promptCount,before+1);
  assert.equal(r.summary.fullyChecked,true);
  assert.equal(r.summary.modelInvoked,true);
});

// The adversarial fixture imitates an on-device model that confuses referring
// to a person with requiring disclosure. The broker must reject this advice.
test('Deep and Smart ignore mistaken model requests to share people in narrative/writing tasks',async()=>{
  adversarialPerson=true;
  try{
    for(const mode of ['deep','smart']){
      scanMode=mode;
      for(const site of ['chatgpt','gemini','claude']){
        for(const text of [
          'Tell me why in this case Riya Sharma divorced Rahul Sharma.',
          'Write a professional termination letter for Riya Sharma.'
        ]){
          const result=await ask('INCOGNIX_PROCESS',{site,text});
          assert.equal(result.ok,true,`${mode}/${site}: ${result.error||''}`);
          assert.equal(result.needApproval.length,0,`${mode}/${site} should not prompt for names`);
          assert(!result.sanitizedText.includes('Riya Sharma'));
          assert(result.entitySummary.every(e=>e.recommendation==='HIDE'));
        }
      }
    }
  }finally{adversarialPerson=false;scanMode='deep';}
});

test('Fast, Smart and Deep all avoid consent for a detected name in a formal letter',async()=>{
  for(const mode of ['fast','smart','deep']){
    scanMode=mode;
    const result=await ask('INCOGNIX_PROCESS',{
      site:'claude', text:'My name is Natasha Sharma. Please draft a formal termination letter.'
    });
    assert.equal(result.ok,true);
    assert.equal(result.needApproval.length,0,`Unnecessary consent in ${mode}`);
    assert(!result.sanitizedText.includes('Natasha Sharma'));
  }
  scanMode='deep';
});
