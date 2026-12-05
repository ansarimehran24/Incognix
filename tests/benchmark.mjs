// Optional developer-only deterministic detection benchmark.
// This does NOT benchmark Chrome's local AI or actual site submission latency.
import { performance } from 'node:perf_hooks';
import { detectRegex } from '../regex.js';
import { detectContext } from '../context.js';
import { mergeSpans } from '../merge.js';
const sample = 'My name is Sample Example. My age is 27, my email is sample@example.org, my PAN is ABCDE1234F. My date of birth is 17/03/1999. ';
const text = sample.repeat(12);
const values=[];
for(let i=0;i<520;i++){
  const start=performance.now();
  mergeSpans(text,detectRegex(text),detectContext(text));
  if(i>=20)values.push(performance.now()-start);
}
values.sort((a,b)=>a-b);
const q=x=>Number(values[Math.floor((values.length-1)*x)].toFixed(3));
console.log(JSON.stringify({stage:'format+context+merge',draftCharacters:text.length,iterations:values.length,
  p50Milliseconds:q(.5),p95Milliseconds:q(.95),p99Milliseconds:q(.99)},null,2));
