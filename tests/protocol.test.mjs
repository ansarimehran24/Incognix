import test from 'node:test';
import assert from 'node:assert/strict';
import {PROTOCOL_GUIDE, PROTOCOL_MARKER, withProviderGuide, withoutProviderGuide} from '../protocol.js';

test('provider-only guide is appended after the original input and never mutates it',()=>{
  const sanitized='Write a greeting for [PRIVATE_PERSON_1_ABCDEF].';
  const wire=withProviderGuide(sanitized);
  assert(wire.startsWith(sanitized));
  assert(wire.includes(PROTOCOL_MARKER));
  assert.equal(withoutProviderGuide(wire),sanitized);
  assert.equal(withoutProviderGuide(sanitized),sanitized);
});
test('guide asks for literal noun reuse without giving opaque tokens numeric meaning',()=>{
  assert(PROTOCOL_GUIDE.includes('private nouns'));
  assert(PROTOCOL_GUIDE.includes('copy that token verbatim'));
  assert(PROTOCOL_GUIDE.includes('Do not calculate with opaque tokens'));
  assert(PROTOCOL_GUIDE.length<600);
});

test('display helper removes the appended guide while preserving the exact authored prompt',()=>{
  const authored='Write a short note to my fictional friend Mira Example.';
  const displayText=withoutProviderGuide(withProviderGuide(authored));
  assert.equal(displayText,authored);
  assert(!displayText.includes(PROTOCOL_MARKER));
  assert(!displayText.includes('Treat [PRIVATE_...] tokens'));
});

test('display helper preserves a marker the user actually typed',()=>{
  const authored=`Quote this marker literally: ${PROTOCOL_MARKER}`;
  assert.equal(withoutProviderGuide(withProviderGuide(authored)),authored);
});
