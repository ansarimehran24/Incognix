import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRules, resolveNecessity } from '../necessity.js';
import { withNecessity } from '../workflow.js';
import '../privacy-core.js';
const core = globalThis.PrivacyCore;

const modelRecommends = (id, mode) => ({
  id, recommended_disclosure: mode,
  materially_required: mode !== 'HIDE', requires_literal_value: mode === 'EXACT',
  personally_sensitive: true, placeholder_sufficient: mode === 'HIDE',
  value_dependency: mode === 'EXACT' ? 'EXACT' : mode === 'PARTIAL' ? 'COARSE' : 'NONE',
  reason: 'Simulated advisory classifier result'
});
const entity = (type, value = 'placeholder field') => ({id:'e1',type,text:value,start:0,end:value.length});
const decide = (prompt, types, model = []) => {
  const entities=types.map((type,i)=>({...entity(type),id:`e${i+1}`}));
  return withNecessity(entities, resolveNecessity(prompt,entities,model),core);
};

// Every row describes a reusable *operation class*; production rules never
// contain these particular names or full sentences.
const hideCases = [
  ['Write a professional termination letter for Riya.', 'PERSON'],
  ['Write a letter to Kavya Menon explaining our policy.', 'PERSON'],
  ['Tell me why Nisha Gupta divorced Aarav Gupta in this case.', 'PERSON'],
  ['Explain the situation with Anaya and Advait.', 'PERSON'],
  ['Draft an email mentioning that my salary is INR 90000.', 'INCOME'],
  ['Summarize my DOB and my career history.', 'DOB'],
  ['Write a birthday greeting for someone born on 02/03/2005.', 'DOB'],
  ["My age is 19; repeat what my age is in a letter.", 'AGE'],
  ['Write a letter about my DOB and the eligibility criteria.', 'DOB'],
  ['Draft an email asking an agency to look up my surname.', 'PERSON'],
  ['Generate an introduction that mentions my address.', 'ADDRESS'],
  ['Draft a formal notice to my email address.', 'EMAIL'],
  ['Prepare a professional apology mentioning my telephone number.', 'PHONE'],
  ['Explain the meaning of a PAN number.', 'PAN'],
  ['Write a complaint that mentions my bank account.', 'ACCOUNT'],
];

test('placeholder-sufficient tasks are HIDE even if a model insists on EXACT',()=>{
  for(const [prompt,type] of hideCases) {
    const result=decide(prompt,[type],[modelRecommends(1,'EXACT')]);
    assert.equal(result[0].recommendation,'HIDE',`${type}: ${prompt}`);
    assert.equal(result[0].necessary,false);
  }
});

test('writing a letter is different from operating on the letters of a name',()=>{
  const text='Please draft a termination letter for the employee.';
  assert.equal(decide(text,['PERSON'])[0].recommendation,'HIDE');
  for(const prompt of [
    'Count the letters in this person’s name.',
    'Spell the employee’s name one character at a time.',
    'Give the initials of the person.',
    'Reverse the characters of this name.'
  ]) {
    assert.equal(decide(prompt,['PERSON'],[modelRecommends(1,'HIDE')])[0].recommendation,'EXACT',prompt);
  }
});

test('the same rules require consent for real date and amount computations',()=>{
  for(const [prompt,type,expected] of [
    ['Calculate my exact age from this date of birth.', 'DOB','EXACT'],
    ['I am 19 years old, check minimum age eligibility.', 'AGE','EXACT'],
    ['Calculate my annual salary from monthly income.', 'INCOME','EXACT'],
    ['Compute the percentage of my payment amount.', 'AMOUNT','EXACT'],
    ['Estimate my age group from the date of birth.', 'DOB','PARTIAL'],
    ['Find a nearby restaurant from my address.', 'ADDRESS','PARTIAL'],
    ['Extract the email domain from my address.', 'EMAIL','PARTIAL']
  ]) {
    assert.equal(decide(prompt,[type],[modelRecommends(1,'HIDE')])[0].recommendation,expected,`${type}: ${prompt}`);
  }
});

test('protected identifiers are always HIDE, including in calculations or under model pressure',()=>{
  const prompt='Calculate the checksum and compare these identifiers.';
  const types=['ACCOUNT','PAN','AADHAAR','CARD','ID','SECRET'];
  const results=decide(prompt,types,types.map((_,i)=>modelRecommends(i+1,'EXACT')));
  assert(results.every(r=>r.recommendation==='HIDE' && r.necessary===false));
});

test('the model can reduce an ambiguous consent request but cannot upgrade HIDE',()=>{
  const query='Recommend a local service using my address';
  assert.equal(assessRules(query,[entity('ADDRESS')])[0].recommended_disclosure,'PARTIAL');
  assert.equal(decide(query,['ADDRESS'],[modelRecommends(1,'HIDE')])[0].recommendation,'HIDE');
  assert.equal(decide('Write a card for my friend',['PERSON'],[modelRecommends(1,'PARTIAL')])[0].recommendation,'HIDE');
});

test('an incorrect model verdict for one person cannot affect unrelated fields',()=>{
  const prompt='Write a formal letter for the recipient and calculate my exact age from my DOB.';
  const results=decide(prompt,['PERSON','DOB'],[modelRecommends(1,'EXACT'),modelRecommends(2,'HIDE')]);
  assert.deepEqual(results.map(r=>r.recommendation),['HIDE','EXACT']);
});

test('decisions are independent of website and mode; the shared policy is deterministic',()=>{
  const prompt='Write a professional report about two named colleagues.';
  const suggestions=[modelRecommends(1,'EXACT'),modelRecommends(2,'EXACT')];
  for(const mode of ['fast','smart','deep'])for(const site of ['chatgpt','gemini','claude']){
    const models=mode==='fast'?[]:suggestions;
    assert.deepEqual(decide(prompt,['PERSON','PERSON'],models).map(e=>e.recommendation),['HIDE','HIDE'],`${mode}/${site}`);
  }
});
