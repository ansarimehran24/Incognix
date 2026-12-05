import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldReviewSemantically } from '../smart-risk.js';

test('implicit proper names trigger semantic review even with no fast candidates',()=>{
  for(const prompt of [
    'Kavya Menon attended the conference yesterday.',
    'Priya Shah visited a colleague.',
    'Anika Rao wrote the letter.',
    'I met Neha on Tuesday.',
    'Kavya attended the conference.'
  ])assert.equal(shouldReviewSemantically(prompt,[]),true,prompt);
});

test('ordinary general-knowledge prompts may skip local inference',()=>{
  assert.equal(shouldReviewSemantically('Explain binary search.',[]),false);
  assert.equal(shouldReviewSemantically('What is recursion?',[]),false);
});

test('known fast spans are not automatically reclassified safe when unknown names remain',()=>{
  const text='My name is Arjun, and Kavya Menon attended a conference.';
  const name='Arjun';const start=text.indexOf(name);
  assert.equal(shouldReviewSemantically(text,[{start,end:start+name.length,value:name,type:'PERSON'}]),true);
});
