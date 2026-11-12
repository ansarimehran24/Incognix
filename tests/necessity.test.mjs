import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRules, warrantsModelReview } from '../necessity.js';
import { detectRegex } from '../regex.js';
import { detectContext } from '../context.js';
import { mergeSpans } from '../merge.js';
import { toCoreEntities, withNecessity, makeProtectedPrompt, restoreReply } from '../workflow.js';
import '../privacy-core.js';
const core=globalThis.PrivacyCore;
function review(text){
 const entities=toCoreEntities(text,mergeSpans(text,detectRegex(text),detectContext(text)),core);
 const approvals=withNecessity(entities,assessRules(text,entities),core);
 return approvals;
}
test('A writing request needs no exact name or PAN: placeholders restore locally',()=>{
 const text='My name is Mira and my PAN is ABCDE1234F. Write a professional greeting.';
 const entities=review(text);
 assert.equal(entities.length,2);
 assert(entities.every(e=>!e.necessary));
 const session=core.newSession();const prompt=makeProtectedPrompt(core,session,text,entities);
 assert(!prompt.sanitized_text.includes('Mira'));
 assert(!prompt.sanitized_text.includes('ABCDE1234F'));
 assert.equal(restoreReply(core,session,prompt.sanitized_text).text,text);
});
test('Exact age from DOB offers consent; PAN remains locked',()=>{
 const text='My DOB is 10/04/2005 and PAN is ABCDE1234F. Calculate my exact age.';
 const entities=review(text);
 const dob=entities.find(e=>e.type==='DOB'),pan=entities.find(e=>e.type==='PAN');
 assert.equal(dob.recommendation,'EXACT');
 assert.equal(pan.recommendation,'HIDE');
 const session=core.newSession();
 const sent=makeProtectedPrompt(core,session,text,entities,{[dob.id]:{mode:'EXACT'}});
 assert(sent.sanitized_text.includes('10/04/2005'));
 assert(!sent.sanitized_text.includes('ABCDE1234F'));
});
test('Coarse address, email domain, and financial range invite consent only if needed',()=>{
 const address=review('My address is 22 Lake Road, Pune. Find a nearby restaurant.');
 assert.equal(address.find(e=>e.type==='ADDRESS').recommendation,'PARTIAL');
 const email=review('My email is bob@example.com. Analyze my email domain.');
 assert.equal(email.find(e=>e.type==='EMAIL').recommendation,'PARTIAL');
 const amount=review('My salary is ₹85,000 per month. Calculate my annual income.');
 assert.equal(amount.find(e=>e.type==='INCOME').recommendation,'EXACT');
 const session=core.newSession();
 const e=amount.find(e=>e.type==='INCOME');
 assert(makeProtectedPrompt(core,session,'My salary is ₹85,000 per month. Calculate my annual income.',amount,
   {[e.id]:{mode:'RANGE',lower:80000,upper:90000}}).sanitized_text.includes('INR 80000–90000'));
});
test('Only ambiguous decision prompts are candidates for optional local LanguageModel',()=>{
 const writing=review('My name is Arjun. Write an email.');
 assert.equal(warrantsModelReview('My name is Arjun. Write an email.',writing),false);
 const ambiguous=review('My name is Arjun. Evaluate whether my particular identity affects this request.');
 assert.equal(warrantsModelReview('My name is Arjun. Evaluate whether my particular identity affects this request.',ambiguous),true);
});
