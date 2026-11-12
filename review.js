'use strict';
// All private review items arrive over extension IPC from the service worker.
// Page-origin window messages are never accepted as disclosure decisions.
const id=new URLSearchParams(location.search).get('id');
const itemsRoot=document.querySelector('#items');
let pending=[];
let finished=false;
const selections=new Map();
const additional=new Map();
const partials=new Map([
  ['PERSON',['PARTIAL','Share part of the name']],
  ['EMAIL',['PARTIAL','Share email domain only']],
  ['PHONE',['PARTIAL','Share last four digits only']],
  ['AGE',['PARTIAL','Share age range']],
  ['DOB',['YEAR','Share birth year only']],
  ['INCOME',['RANGE','Share a custom income range']],
  ['AMOUNT',['RANGE','Share a custom amount range']],
  ['ADDRESS',['PARTIAL','Share a coarser address (city/region)']],
  ['OTHER',['PARTIAL','Share a less specific description']],
  ['IP',['PARTIAL','Share approximate network']],
  ['USERNAME',['PARTIAL','Share initial only']]
]);
function option(select,value,text){const o=document.createElement('option');o.value=value;o.textContent=text;select.append(o);}
function render(){
  itemsRoot.replaceChildren();selections.clear();additional.clear();
  for(const item of pending.slice(0,100)){
    const card=document.createElement('div');card.className='item';
    const top=document.createElement('div');top.className='item-head';
    const tag=document.createElement('span');tag.className='tag';tag.textContent=String(item.type||'OTHER');
    const value=document.createElement('span');value.className='value';value.textContent=String(item.text||'');
    top.append(tag,value);
    const reason=document.createElement('p');reason.className='reason';reason.textContent=String(item.reason||'This task may require a value.').slice(0,240);
    const sel=document.createElement('select');
    sel.setAttribute('aria-label',String(item.type||'Sensitive field')+' disclosure');
    option(sel,'HIDE','Don’t share — use a placeholder');
    const partial=partials.get(item.type);
    if(partial && ['PARTIAL','EXACT'].includes(item.recommendation))option(sel,...partial);
    if(['PARTIAL','EXACT'].includes(item.recommendation))option(sel,'EXACT','Share fully — exact value');
    const extra=document.createElement('div');extra.className='extra';extra.hidden=true;
    if(['ADDRESS','OTHER'].includes(item.type)){
      const input=document.createElement('input');input.type='text';input.placeholder='Less-specific location or description';input.maxLength=80;input.autocomplete='off';
      input.setAttribute('aria-label','Coarser information to share');extra.append(input);
    }else if(['INCOME','AMOUNT'].includes(item.type)){
      const lower=document.createElement('input');lower.type='number';lower.min='0';lower.placeholder='From (₹)';lower.setAttribute('aria-label','Minimum rupees');
      const upper=document.createElement('input');upper.type='number';upper.min='0';upper.placeholder='To (₹)';upper.setAttribute('aria-label','Maximum rupees');
      extra.append(lower,upper);
    }
    sel.addEventListener('change',()=>{extra.hidden=!(sel.value==='RANGE'||(sel.value==='PARTIAL'&&extra.childElementCount>0));});
    card.append(top,reason,sel,extra);itemsRoot.append(card);
    selections.set(item.id,sel);additional.set(item.id,extra);
  }
}
async function finish(decisions){
  if(finished)return;
  const feedback=document.querySelector('#feedback');
  if(decisions){
    for(const [key,select] of selections){
      if(select.value==='RANGE'){
        const inputs=additional.get(key).querySelectorAll('input');
        const lower=Number(inputs[0].value),upper=Number(inputs[1].value);
        if(!inputs[0].value||!inputs[1].value||!Number.isFinite(lower)||!Number.isFinite(upper)||lower<0||upper<=lower){
          feedback.textContent='Enter a valid lower and upper amount for a partial range.';inputs[0].focus();return;
        }
        decisions[key]={mode:'RANGE',lower,upper};
      }else if(select.value==='PARTIAL'&&additional.get(key).querySelector('input')){
        const value=additional.get(key).querySelector('input').value.trim();
        if(!value){feedback.textContent='Enter a less-specific value or choose Don’t share.';return;}
        decisions[key]={mode:'PARTIAL',partial:value};
      }else decisions[key]={mode:select.value};
    }
  }
  try{
    const result=await chrome.runtime.sendMessage({type:'INCOGNIX_SECURE_REVIEW_DECISION',requestId:id,decisions});
    if(!result?.ok){feedback.textContent='Could not confirm the privacy choice. Nothing was sent.';return;}
    finished=true;
    parent.postMessage({type:'INCOGNIX_REVIEW_DONE',id},'*');
  }catch{feedback.textContent='Could not reach Incognix. Nothing was sent.';}
}
document.querySelector('#cancel').addEventListener('click',()=>finish(null));
document.querySelector('#confirm').addEventListener('click',()=>finish({}));
document.querySelector('#backdrop').addEventListener('click',e=>{if(e.target.id==='backdrop')finish(null);});
document.addEventListener('keydown',e=>{if(e.key==='Escape')finish(null);});
(async()=>{
  try{
    const response=await chrome.runtime.sendMessage({type:'INCOGNIX_REVIEW_GET',requestId:id});
    if(!response?.ok||!Array.isArray(response.items))throw Error('Review expired');
    pending=response.items;render();
  }catch{document.querySelector('#feedback').textContent='Privacy review expired. Cancel and try again.';}
})();
