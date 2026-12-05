'use strict';
// This extension-origin frame obtains all private data over chrome.runtime IPC.
// It deliberately ignores page-origin messages carrying text (even with a
// guessed id); the host cannot rewrite the restored view through postMessage.
const id=new URLSearchParams(location.search).get('id');
const root=document.querySelector('#mirror');
let lastHeight=0;
let rendererCapability=null;
let parentOrigin=null;
const referrerOrigin=(()=>{
  try{
    const url=new URL(document.referrer);
    return /^https?:$/.test(url.protocol)?url.origin:null;
  }catch{return null;}
})();
const TAGS=new Set(['b','strong','em','i','u','s','del','code','pre','span','p','div','br','a','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','small','mark']);
function renderNode(item,depth=0){
  if(depth>35||!item||typeof item!=='object')return document.createTextNode('');
  if(typeof item.text==='string')return document.createTextNode(item.text);
  const tag=TAGS.has(item.tag)?item.tag:'span';
  const el=document.createElement(tag);
  // Never use host supplied HTML, src, CSS, href, handlers or arbitrary props.
  // All originals are textContent, not executable markup.
  for(const child of (Array.isArray(item.children)?item.children.slice(0,300):[]))el.appendChild(renderNode(child,depth+1));
  return el;
}
async function refresh(capability=rendererCapability,origin=parentOrigin){
  if(!/^[0-9a-f-]{36}$/i.test(id||'')||
     !/^[0-9a-f-]{36}$/i.test(capability||'')||
     typeof origin!=='string'||origin==='null'||(referrerOrigin&&origin!==referrerOrigin)||
     (parentOrigin&&origin!==parentOrigin))return false;
  let response;
  try{response=await chrome.runtime.sendMessage({type:'INCOGNIX_DISPLAY_GET',id,capability});}catch{return false;}
  if(!response?.ok||!response.data)return false;
  rendererCapability=capability;
  parentOrigin=origin;
  const {tree,style}=response.data;
  if(!tree||!style)return false;
  const fields=['fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','textAlign','textTransform','direction','color','paddingTop','paddingBottom','paddingLeft','paddingRight'];
  for(const key of fields)if(typeof style[key]==='string')root.style[key]=style[key];
  root.replaceChildren(renderNode(tree));
  measure(true);
  return true;
}
function measure(force=false){
  const height=Math.min(18000,Math.ceil(root.scrollHeight));
  if(parentOrigin&&(force||height!==lastHeight)){
    lastHeight=height;
    parent.postMessage({type:'INCOGNIX_INLINE_MEASURE',id,height},parentOrigin);
  }
}
const resize=new ResizeObserver(measure);
resize.observe(root);
window.addEventListener('message',event=>{
  if(event.source!==parent||!event.data||event.data.id!==id||
     (referrerOrigin&&event.origin!==referrerOrigin))return;
  if(event.data.type==='INCOGNIX_INLINE_AUTH'){
    // The capability is sent directly to this extension frame, never in its
    // public URL or back through the provider page's message channel.
    if(/^[0-9a-f-]{36}$/i.test(event.data.capability||''))void refresh(event.data.capability,event.origin);
    return;
  }
  if(event.data.type==='INCOGNIX_INLINE_REFRESH'&&rendererCapability&&event.origin===parentOrigin){
    void refresh();
  }
});
