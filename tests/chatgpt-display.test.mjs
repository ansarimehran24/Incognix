import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {withProviderGuide,PROTOCOL_GUIDE,PROTOCOL_MARKER} from '../protocol.js';

// Synthetic DOM/IPC lifecycle test of the actual content-script display code
// and inline.js. This is not a real Chrome extension or live provider test.
const content=await readFile(new URL('../content-multisite.js',import.meta.url),'utf8');
const inline=await readFile(new URL('../inline.js',import.meta.url),'utf8');
const displayStart=content.indexOf('  const activePlaceholderMap=');
const displayEnd=content.indexOf('  // ── Robust response watcher',displayStart);
assert(displayStart>=0&&displayEnd>displayStart);
const displaySource=content.slice(displayStart,displayEnd);
const providerOrigin='https://chatgpt.com';
const extensionOrigin='chrome-extension://internalid';
const owned='[PRIVATE_PERSON_1_ABCDEF]';
const phone='[PRIVATE_PHONE_1_A1B2C3]';
const foreign='[PRIVATE_PERSON_9_ABCDEF]';
const text=value=>({nodeType:3,textContent:value});
function element(tag,...children){
  const classes=new Set();
  const node={
    nodeType:1,tagName:tag.toUpperCase(),childNodes:children,isConnected:true,
    style:{},scrollHeight:48,
    classList:{add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name)},
    get textContent(){return this.childNodes.map(child=>child.textContent||'').join('');},
    get innerText(){return this.textContent;},
    getBoundingClientRect:()=>({left:20,top:20,right:500,bottom:120,width:480,height:100}),
    querySelector(){return this.querySelectorAll().find(child=>/^(BUTTON|INPUT|TEXTAREA)$/.test(child.tagName))||null;},
    querySelectorAll(){return this.childNodes.flatMap(child=>child.nodeType===1?[child,...child.querySelectorAll()]:[]);},
    closest:()=>null,
    appendChild(child){this.childNodes.push(child);child.parentElement=this;return child;},
    replaceChildren(...nodes){this.childNodes=nodes;}
  };
  for(const child of children)child.parentElement=node;
  return node;
}
function textLeaves(node){
  return node.nodeType===3?[node]:node.childNodes.flatMap(textLeaves);
}
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};

function harness(options={}){
  const parentHandlers=new Map(),records=new Map(),frames=[],traffic=[];
  const controls={failPut:0,failGet:0,holdAcks:false,holdGets:false,...options};
  const acknowledgements=[],gets=[],getTraffic=[],diagnostics=[],timers=new Map();
  let time=0,timerId=0;
  const schedule=controls.virtualTime?(fn,delay)=>{
    const id=++timerId;timers.set(id,{fn,at:time+delay});return id;
  }:setTimeout;
  const cancel=controls.virtualTime?id=>timers.delete(id):clearTimeout;
  const debug=(...args)=>diagnostics.push(args);
  const dispatch=event=>{
    for(const handler of parentHandlers.get('message')||[])handler(event);
  };
  let users=[],assistants=[],mutationCallback;
  const root=element('html');
  const runtime=async message=>{
    traffic.push(message);
    if(message.type==='INCOGNIX_DISPLAY_PUT'){
      if(controls.failPut-->0)return {ok:false};
      records.set(message.id,message);
    }
    if(message.type==='INCOGNIX_DISPLAY_REMOVE')records.delete(message.id);
    return {ok:true};
  };
  function createFrame(){
    const frame={isConnected:false,style:{},setAttribute(){},remove(){this.isConnected=false;}};
    const mirror=element('div'),handlers=new Map();
    const parent={postMessage(message,targetOrigin){
      assert.equal(targetOrigin,providerOrigin);
      const event={source:frame.contentWindow,origin:extensionOrigin,data:message};
      if(controls.holdAcks)acknowledgements.push(event);else dispatch(event);
    }};
    frame.contentWindow={postMessage(message,targetOrigin){
      assert.equal(targetOrigin,extensionOrigin);
      assert.deepEqual(Object.keys(message).sort(),['capability','id','revision','type']);
      if(controls.dropAuth-->0)return;
      for(const handler of handlers.get('message')||[])handler({
        source:parent,origin:providerOrigin,data:message
      });
    }};
    const load=()=>{
      const id=new URL(frame.src).searchParams.get('id');
      runInNewContext(controls.diagnostics?inline.replace('const MIRROR_DIAGNOSTICS=false','const MIRROR_DIAGNOSTICS=true'):inline,{
        URL,URLSearchParams,location:{search:'?id='+id},parent,
        console:{debug},
        document:{
          referrer:providerOrigin+'/',
          querySelector:()=>mirror,
          createTextNode:text,createElement:tag=>element(tag)
        },
        window:{addEventListener(type,handler){
          if(!handlers.has(type))handlers.set(type,[]);
          handlers.get(type).push(handler);
        }},
        ResizeObserver:class{observe(){}},
        chrome:{runtime:{sendMessage:async message=>{
          getTraffic.push(message);
          if(controls.failGet-->0)return {ok:false};
          const record=records.get(message.id);
          const response=record?.capability===message.capability?{ok:true,data:record.data}:{ok:false};
          if(controls.holdGets)return new Promise(resolve=>gets.push(()=>resolve(response)));
          return response;
        }}}
      });
    };
    let src='',onload;
    frame.addEventListener=(type,handler)=>{if(type==='load')onload=handler;};
    Object.defineProperty(frame,'src',{
      get:()=>src,
      set(value){
        src=value;load();
        // Reproduce a load event before attachment/first DISPLAY_PUT.
        onload?.();
      }
    });
    frame.mirror=mirror;
    frames.push(frame);
    return frame;
  }
  root.appendChild=node=>{node.isConnected=true;return node;};
  const context={
    URL,URLSearchParams,crypto:{randomUUID},extensionOrigin,location:{pathname:'/c/fictional'},
    console:{debug},
    Node:{TEXT_NODE:3,ELEMENT_NODE:1},NodeFilter:{SHOW_TEXT:4},
    site:'chatgpt',innerWidth:1000,innerHeight:800,
    userMessages:()=>users,visibleModal:()=>null,
    getComputedStyle:()=>({display:'block',lineHeight:'24px',color:'rgb(10, 20, 30)',overflowY:'visible',overflowX:'visible'}),
    requestAnimationFrame:fn=>fn(),setTimeout:schedule,clearTimeout:cancel,
    MutationObserver:class{constructor(callback){mutationCallback=callback;}observe(){}},
    window:{addEventListener(type,handler){
      if(!parentHandlers.has(type))parentHandlers.set(type,[]);
      parentHandlers.get(type).push(handler);
    }},
    chrome:{runtime:{sendMessage:runtime,getURL:path=>extensionOrigin+'/'+path}},
    document:{
      body:element('body'),documentElement:root,addEventListener(){},
      createElement:tag=>tag==='iframe'?createFrame():element(tag),
      querySelectorAll:()=>assistants,
      createTreeWalker(section){
        const leaves=textLeaves(section);
        return {nextNode:()=>leaves.shift()||null};
      }
    }
  };
  runInNewContext(`${controls.diagnostics?displaySource.replace('const MIRROR_DIAGNOSTICS=false','const MIRROR_DIAGNOSTICS=true'):displaySource}
    globalThis.display={
      rememberPrivateSentText,scanPrivateMirrors,privateMirrors,
      setMap:map=>Object.assign(activePlaceholderMap,map)
    };`,context);
  return {
    ...context.display,frames,records,traffic,controls,acknowledgements,gets,getTraffic,diagnostics,timers,dispatch,
    async advance(ms){
      const end=time+ms;
      while(true){
        const next=[...timers.entries()].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next)break;
        const [id,timer]=next;time=timer.at;timers.delete(id);timer.fn();await settle();
      }
      time=end;
    },
    setUsers:value=>{users=value;},setAssistants:value=>{assistants=value;},
    mutate:()=>mutationCallback([{type:'characterData'}])
  };
}

test('ChatGPT posted prompt is masked and the extension frame renders no appended guide, including after rerender',async()=>{
  const h=harness();
  const authored='Please greet Mira Example and include +91 90000 12345.';
  const sanitized=`Please greet ${owned} and include [PRIVATE_PHONE_1_A1B2C3].`;
  const nativeBubble=element('div',text(withProviderGuide(sanitized)));
  const section=element('div',text('You said: '),nativeBubble,element('button',text('Copy')));
  h.setUsers([section]);
  h.rememberPrivateSentText(authored,sanitized,section);
  h.scanPrivateMirrors();
  await settle();
  assert.equal(h.frames.length,1);
  assert.equal(h.frames[0].mirror.textContent,authored);
  assert.equal(h.frames[0].style.visibility,'visible');
  assert(nativeBubble.classList.contains('incognix-private-text-mask'));
  assert(!h.frames[0].mirror.textContent.includes(PROTOCOL_MARKER));
  assert(!h.frames[0].mirror.textContent.includes(PROTOCOL_GUIDE));
  assert(nativeBubble.textContent.includes(PROTOCOL_GUIDE),'provider DOM keeps sanitized wire text');
  assert(!section.textContent.includes('Mira Example'),'raw value never enters provider DOM');

  const replacementBubble=element('div',text(withProviderGuide(sanitized)));
  const replacement=element('div',text('You said: '),replacementBubble);
  section.isConnected=false;nativeBubble.isConnected=false;
  h.setUsers([replacement]);
  h.scanPrivateMirrors();
  await settle();
  assert.equal(h.frames.at(-1).mirror.textContent,authored);
  assert(replacementBubble.classList.contains('incognix-private-text-mask'));
});

test('ChatGPT streamed and final echoed tokens render privately and a detached renderer gets fresh authorization',async()=>{
  const h=harness();
  const node=text(`Hello ${owned}`);
  const paragraph=element('p',node);
  const section=element('div',paragraph);
  h.setMap({[owned]:'Mira Example'});
  h.setAssistants([section]);
  h.scanPrivateMirrors();
  await settle();
  assert.equal(h.frames[0].mirror.textContent,'Hello Mira Example');
  assert(paragraph.classList.contains('incognix-private-text-mask'));
  assert.equal(h.frames[0].style.visibility,'visible');

  node.textContent=`Hello ${owned}. Foreign ${foreign}.`;
  h.scanPrivateMirrors();
  assert(paragraph.classList.contains('incognix-private-text-mask'),'stream refresh keeps the native token masked');
  assert.equal(h.frames[0].style.visibility,'visible');
  h.mutate();
  await new Promise(resolve=>setTimeout(resolve,110));
  await settle();
  assert.equal(h.frames[0].mirror.textContent,`Hello Mira Example. Foreign ${foreign}.`);
  assert.equal(paragraph.textContent,`Hello ${owned}. Foreign ${foreign}.`);
  h.scanPrivateMirrors(); // Stable final render.
  await settle();
  assert.equal(h.frames[0].mirror.textContent,`Hello Mira Example. Foreign ${foreign}.`);
  const oldId=[...h.records.keys()][0];
  h.frames[0].remove();
  h.scanPrivateMirrors();
  await settle();
  assert.equal(h.frames.length,2);
  assert(!h.records.has(oldId));
  assert.equal(h.frames[1].mirror.textContent,`Hello Mira Example. Foreign ${foreign}.`);
  assert.notEqual([...h.records.keys()][0],oldId);
  assert(!section.textContent.includes('Mira Example'));
});

for(const failure of ['put','auth','get','ack']){
  test(`unchanged posted prompt recovers after transient ${failure} failure without duplicate frames`,async()=>{
    const h=harness({virtualTime:true,failPut:failure==='put'?1:0,
      failGet:failure==='get'?1:0,dropAuth:failure==='auth'?1:0,holdAcks:failure==='ack'});
    const authored='Please greet Mira Example at +91 90000 12345.';
    const sanitized=`Please greet ${owned} at ${phone}.`;
    const bubble=element('div',text(withProviderGuide(sanitized)));
    h.setUsers([bubble]);
    h.rememberPrivateSentText(authored,sanitized,bubble);
    h.scanPrivateMirrors();await settle();
    assert.equal(h.frames.length,1);
    assert.equal([...h.privateMirrors.values()][0].ready,false);
    assert(!bubble.classList.contains('incognix-private-text-mask'));
    const puts=()=>h.traffic.filter(message=>message.type==='INCOGNIX_DISPLAY_PUT').length;
    for(let i=0;i<10;i++)h.scanPrivateMirrors();
    await settle();
    assert.equal(puts(),1,'unchanged scans must not multiply pending attempts');
    await h.advance(249);
    assert.equal(puts(),1,'backoff must be respected');
    h.controls.holdAcks=false;
    await h.advance(1);
    assert.equal(puts(),2);
    assert.equal(h.frames.length,1,'retry uses the existing renderer');
    assert.equal(h.frames[0].mirror.textContent,authored);
    assert.equal(h.frames[0].style.visibility,'visible');
    assert(bubble.classList.contains('incognix-private-text-mask'));
    assert(!h.frames[0].mirror.textContent.includes(PROTOCOL_MARKER));
    assert(!h.frames[0].mirror.textContent.includes(PROTOCOL_GUIDE));
    assert(bubble.textContent.includes(PROTOCOL_GUIDE));
    assert(!bubble.textContent.includes('Mira Example'));
    assert(!bubble.textContent.includes('+91 90000 12345'));
    await h.advance(10000);
    assert.equal(puts(),2,'ready acknowledgement cancels retries');
    assert.equal(h.timers.size,0);
  });
}

test('unchanged assistant restores owned PERSON/PHONE after a failed GET and preserves foreign tokens',async()=>{
  const h=harness({virtualTime:true,failGet:1,diagnostics:true});
  const native=`Hello ${owned}; call ${phone}. Foreign ${foreign}.`;
  const paragraph=element('p',text(native));
  h.setMap({[owned]:'Mira Example',[phone]:'+91 90000 12345'});
  h.setAssistants([element('div',paragraph)]);
  h.scanPrivateMirrors();await settle();
  assert.equal([...h.privateMirrors.values()][0].ready,false);
  assert.equal(paragraph.textContent,native);
  await h.advance(250);
  assert.equal(h.frames.length,1);
  assert.equal(h.frames[0].mirror.textContent,`Hello Mira Example; call +91 90000 12345. Foreign ${foreign}.`);
  assert(paragraph.classList.contains('incognix-private-text-mask'));
  assert.equal(paragraph.textContent,native,'raw originals remain outside provider DOM');
  assert.equal(h.getTraffic.length,2);
  assert(h.diagnostics.some(row=>row.includes('display-get')&&row.includes('rejected')));
  assert(h.diagnostics.some(row=>row.includes('ready-ack')&&row.includes('accepted')));
  const logs=JSON.stringify(h.diagnostics);
  for(const secret of ['Mira Example','+91 90000 12345',owned,phone,foreign,
    ...[...h.records.values()].map(record=>record.capability)])assert(!logs.includes(secret));
});

test('stale revision and wrong-origin/source acknowledgements cannot mark a newer render ready',async()=>{
  const h=harness({virtualTime:true,holdAcks:true});
  const node=text(`Hello ${owned}`),paragraph=element('p',node);
  h.setMap({[owned]:'Mira Example'});
  h.setAssistants([element('div',paragraph)]);
  h.scanPrivateMirrors();await settle();
  const stale=h.acknowledgements[0];
  node.textContent+=` at ${phone}`;
  h.setMap({[phone]:'+91 90000 12345'});
  h.scanPrivateMirrors();await settle();
  const current=h.acknowledgements.at(-1);
  assert(current.data.revision>stale.data.revision);
  const record=[...h.privateMirrors.values()][0];
  h.dispatch(stale);
  h.dispatch({...current,origin:providerOrigin});
  h.dispatch({...current,source:{}});
  assert.equal(record.ready,false);
  assert(!paragraph.classList.contains('incognix-private-text-mask'));
  h.dispatch(current);
  assert.equal(record.ready,true);
  assert.equal(record.readyRevision,record.revision);
  assert(paragraph.classList.contains('incognix-private-text-mask'));
  assert.equal(h.timers.size,0);
  h.dispatch(stale);
  assert.equal(record.readyRevision,current.data.revision);
});

test('late GET responses cannot overwrite a newer rendered revision',async()=>{
  const h=harness({virtualTime:true,holdGets:true});
  const node=text(`Hello ${owned}`),paragraph=element('p',node);
  h.setMap({[owned]:'Mira Example'});
  h.setAssistants([element('div',paragraph)]);
  h.scanPrivateMirrors();await settle();
  node.textContent+=' again';
  h.scanPrivateMirrors();await settle();
  assert.equal(h.gets.length,2);
  h.gets[1]();await settle();
  assert.equal(h.frames[0].mirror.textContent,'Hello Mira Example again');
  h.gets[0]();await settle();
  assert.equal(h.frames[0].mirror.textContent,'Hello Mira Example again');
  assert.equal([...h.privateMirrors.values()][0].readyRevision,2);
});

test('persistent failure exhausts a fixed retry budget even when unchanged scans continue',async()=>{
  const h=harness({virtualTime:true,failGet:Infinity,diagnostics:true});
  const paragraph=element('p',text(`Hello ${owned}`));
  h.setMap({[owned]:'Mira Example'});
  h.setAssistants([element('div',paragraph)]);
  h.scanPrivateMirrors();await settle();
  await h.advance(10000);
  for(let i=0;i<100;i++)h.scanPrivateMirrors();
  await settle();await h.advance(10000);
  assert.equal(h.frames.length,1);
  assert.equal(h.getTraffic.length,5);
  assert.equal(h.timers.size,0);
  assert(!paragraph.classList.contains('incognix-private-text-mask'));
  assert(h.diagnostics.some(row=>row.includes('retry-exhausted')));
  assert(h.diagnostics.length<=120,'each local diagnostic emitter has a fixed 60-line cap');
});

for(const detach of ['target','frame']){
  test(`pending retries cancel after ${detach} detachment`,async()=>{
    const h=harness({virtualTime:true,failGet:Infinity});
    const paragraph=element('p',text(`Hello ${owned}`));
    h.setMap({[owned]:'Mira Example'});
    h.setAssistants([element('div',paragraph)]);
    h.scanPrivateMirrors();await settle();
    const old=[...h.records.values()][0];
    if(detach==='target')paragraph.isConnected=false;else h.frames[0].remove();
    await h.advance(10000);
    assert.equal(h.getTraffic.length,1);
    assert.equal(h.privateMirrors.size,0);
    assert.equal(h.records.size,0);
    assert.equal(h.timers.size,0);
    if(detach==='frame'){
      h.controls.failGet=0;
      h.scanPrivateMirrors();await settle();
      assert.equal(h.frames.length,2);
      const replacement=[...h.records.values()][0];
      assert.notEqual(replacement.id,old.id);
      assert.notEqual(replacement.capability,old.capability);
      assert.equal(h.frames[1].mirror.textContent,'Hello Mira Example');
      assert.equal(h.frames[0].isConnected,false);
    }
  });
}
