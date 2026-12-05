import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRegex } from '../regex.js';
import { detectContext } from '../context.js';
import { mergeSpans, aiToSpans } from '../merge.js';
import { toCoreEntities, withNecessity, makeProtectedPrompt, restoreReply } from '../workflow.js';
import '../privacy-core.js';
const core=globalThis.PrivacyCore;

function createPrompt(text, ai=[], assessments=[]) {
  const merged=mergeSpans(text,detectRegex(text),[...detectContext(text),...ai]);
  const entities=withNecessity(toCoreEntities(text,merged,core),assessments,core);
  const session=core.newSession();
  return {...makeProtectedPrompt(core,session,text,entities,{}),entities,session};
}

test('candidates for PAN, account, email, Aadhaar and phone match exact source positions',()=>{
  const text='Email raj@example.com PAN ABCDE1234F, phone +91 9876543210, Aadhaar 2345 6789 0123, bank account number: 123456789012';
  const candidates=detectRegex(text);
  assert.deepEqual(new Set(candidates.map(e=>e.type)),new Set(['EMAIL','PAN','PHONE','AADHAAR','ACCOUNT']));
  for(const e of candidates) assert.equal(text.slice(e.start,e.end),e.value);
});

test('formatted Indian mobile numbers are detected exactly without accepting nearby non-phones',()=>{
  const text='Valid: +91 90000 12345; +91-90000-12345; +91 90000-12345; 90000 12345; 90000-12345; 0 90000 12345; 09000012345. Invalid: +91 12345 67890; +1 90000 12345; 90000 1234; 90000 12345 678; X90000 12345; 90000 12345X.';
  const expected=['+91 90000 12345','+91-90000-12345','+91 90000-12345','90000 12345','90000-12345','0 90000 12345','09000012345'];
  const regexPhones=detectRegex(text).filter(e=>e.type==='PHONE');
  assert.deepEqual(regexPhones.map(e=>e.value),expected);
  for(const e of regexPhones)assert.equal(text.slice(e.start,e.end),e.value);

  const corePhones=core.mergeDetected(text,[]).filter(e=>e.type==='PHONE');
  assert.deepEqual(corePhones.map(e=>e.text),expected);
  for(const e of corePhones)assert.equal(text.slice(e.start,e.end),e.text);
});

test('generic context extracts names, ages, DOB, salary without hardcoding names or values',()=>{
  const text='My name is Mira Kulkarni. My age is 27. DOB: 03/04/1999. My salary is ₹85,000 per month.';
  const found=detectContext(text);
  assert(found.some(e=>e.type==='PERSON'&&e.value==='Mira Kulkarni'));
  assert(found.some(e=>e.type==='AGE'&&e.value==='27'));
  assert(found.some(e=>e.type==='DOB'&&e.value==='03/04/1999'));
  assert(found.some(e=>e.type==='INCOME'&&e.value.includes('85,000')));
  assert(found.every(e=>text.slice(e.start,e.end)===e.value));
});

test('does not guess names from arbitrary sentences or numbers',()=>{
  assert.deepEqual(detectContext('Explain binary search in JavaScript 19 and TCP/IP.'),[]);
});

test('placeholders preserve original input and restore exact values in reply',()=>{
  const raw='My name is Mira Kulkarni. Contact: raj@example.com. PAN: ABCDE1234F.';
  const p=createPrompt(raw);
  assert.equal(p.entities.length,3);
  assert(!p.sanitized_text.includes('Mira Kulkarni'));
  assert(!p.sanitized_text.includes('raj@example.com'));
  assert(!p.sanitized_text.includes('ABCDE1234F'));
  assert.equal(restoreReply(core,p.session,p.sanitized_text).text,raw);
  assert.equal(p.replacements,3);
});

test('verbatim echoed owned tokens restore while unmatched and foreign tokens remain unchanged',()=>{
  const original='Mira Example';
  const p=createPrompt(`My name is ${original}.`);
  const owned=Object.keys(p.session.dummyToReal)[0];
  const foreign='[PRIVATE_PERSON_9_ABCDEF]';
  const response=`The name is ${owned}. Unknown ${foreign}.`;
  const restored=restoreReply(core,p.session,response);
  assert.equal(restored.text,`The name is ${original}. Unknown ${foreign}.`);
});

test('same exact value uses same token, separate sessions produce fresh random tokens',()=>{
  const raw='My name is Mira, and my name is Mira.';
  const a=createPrompt(raw), b=createPrompt(raw);
  assert.equal(new Set(a.sanitized_text.match(/\[PRIVATE_PERSON_\d+_[A-F0-9]{6}\]/g)).size,1);
  assert.notEqual(a.sanitized_text,b.sanitized_text);
});

test('hard-protected categories cannot be disclosed even with forged necessity',()=>{
  const text='My PAN is ABCDE1234F.';
  const entities=core.mergeDetected(text,detectRegex(text).map(e=>({...e,text:e.value,necessary:true})));
  entities[0].reviewed=true;
  entities[0].necessary=true;
  entities[0].recommendation='EXACT';
  entities[0].placeholderSufficient=false;
  const session=core.newSession();
  assert.throws(()=>core.prepare(session,{text,entities},{[entities[0].id]:{mode:'EXACT'}}),/cannot be disclosed/);
});

test('model hallucinated spans are ignored and missing or inconsistent necessity never unlocks disclosure',()=>{
  const raw='My name is Mira.';
  assert.deepEqual(aiToSpans(raw,[{value:'Invisible Name',type:'PERSON'}]),[]);
  const entities=toCoreEntities(raw,mergeSpans(raw,[],detectContext(raw)),core);
  const verdicts=withNecessity(entities,[{
    id:1,recommended_disclosure:'EXACT',materially_required:false,requires_literal_value:true,
    placeholder_sufficient:true,personally_sensitive:true,value_dependency:'NONE',reason:'contradiction'
  }],core);
  assert.equal(verdicts[0].recommendation,'HIDE');
  assert.equal(verdicts[0].necessary,false);
});

test('wrong offsets and substring overlaps cannot expose a portion of protected credentials',()=>{
  const text='Account 123456789012';
  const e=core.mergeDetected(text,[
    {start:8,end:20,text:'123456789012',type:'ACCOUNT',necessary:false},
    {start:10,end:14,text:'3456',type:'AGE',necessary:true}
  ]);
  assert.equal(e.length,1);
  assert.equal(e[0].type,'ACCOUNT');
  assert.equal(e[0].necessary,false);
});
