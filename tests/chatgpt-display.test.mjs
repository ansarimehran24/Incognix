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

function harness(){
  const parentHandlers=new Map(),records=new Map(),frames=[],traffic=[];
  let users=[],assistants=[],mutationCallback;
  const root=element('html');
  const runtime=async message=>{
    traffic.push(message);
    if(message.type==='INCOGNIX_DISPLAY_PUT')records.set(message.id,message);
    if(message.type==='INCOGNIX_DISPLAY_REMOVE')records.delete(message.id);
    return {ok:true};
  };
  function createFrame(){
    const frame={isConnected:false,style:{},setAttribute(){},remove(){this.isConnected=false;}};
    const mirror=element('div'),handlers=new Map();
    const parent={postMessage(message,targetOrigin){
      assert.equal(targetOrigin,providerOrigin);
      for(const handler of parentHandlers.get('message')||[])handler({
        source:frame.contentWindow,origin:extensionOrigin,data:message
      });
    }};
    frame.contentWindow={postMessage(message,targetOrigin){
      assert.equal(targetOrigin,extensionOrigin);
      assert.deepEqual(Object.keys(message).sort(),['capability','id','type']);
      for(const handler of handlers.get('message')||[])handler({
        source:parent,origin:providerOrigin,data:message
      });
    }};
    const load=()=>{
      const id=new URL(frame.src).searchParams.get('id');
      runInNewContext(inline,{
        URL,URLSearchParams,location:{search:'?id='+id},parent,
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
          const record=records.get(message.id);
          return record?.capability===message.capability?{ok:true,data:record.data}:{ok:false};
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
    Node:{TEXT_NODE:3,ELEMENT_NODE:1},NodeFilter:{SHOW_TEXT:4},
    site:'chatgpt',innerWidth:1000,innerHeight:800,
    userMessages:()=>users,visibleModal:()=>null,
    getComputedStyle:()=>({display:'block',lineHeight:'24px',color:'rgb(10, 20, 30)',overflowY:'visible',overflowX:'visible'}),
    requestAnimationFrame:fn=>fn(),setTimeout,clearTimeout,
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
  runInNewContext(`${displaySource}
    globalThis.display={
      rememberPrivateSentText,scanPrivateMirrors,privateMirrors,
      setMap:map=>Object.assign(activePlaceholderMap,map)
    };`,context);
  return {
    ...context.display,frames,records,traffic,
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
