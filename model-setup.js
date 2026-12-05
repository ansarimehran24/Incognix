import {MODEL_LANGUAGES, MODEL_ENTITY_SCHEMA} from './model.js';
const availabilityEl=document.getElementById('availability');
const inferenceEl=document.getElementById('inference');
const nerEl=document.getElementById('ner');
const progress=document.getElementById('progress');
const button=document.getElementById('initialize');
const api=()=>globalThis.LanguageModel;
async function status(){
  if(typeof api()?.availability!=='function'||typeof api()?.create!=='function')return 'unavailable';
  return api().availability(MODEL_LANGUAGES);
}
function label(s){return ({available:'Installed and ready',readily:'Installed and ready',downloadable:'Needs initial download',downloading:'Download in progress',unavailable:'Unavailable on this device'})[s]||String(s);}
async function refresh(){try{availabilityEl.textContent=label(await status());}catch{availabilityEl.textContent='API status failed';}}
await refresh();
button.addEventListener('click',async()=>{
  button.disabled=true;inferenceEl.textContent='Running';nerEl.textContent='Not run';
  let session=null;
  try{
    const state=await status();availabilityEl.textContent=label(state);
    if(state==='unavailable')throw Error('The Chrome LanguageModel API is not available on this device/profile.');
    progress.textContent=state==='downloadable'||state==='downloading'?'Starting the on-device model download…':'Creating a real on-device session…';
    // This create() is only invoked by the explicit user button click in a
    // persistent extension-owned tab; Chrome may require a user gesture.
    session=await api().create({...MODEL_LANGUAGES,monitor(m){
      m?.addEventListener?.('downloadprogress',e=>{
        const ratio=e.total?e.loaded/e.total:e.loaded;
        const pct=Math.round((Number(ratio)||0)*100);
        progress.textContent=`Downloading local model: ${Math.max(0,Math.min(100,pct))}%`;
      });
    }});
    progress.textContent='Model initialized. Testing structured, local inference…';
    // Synthetic fixture ONLY. It is never consulted by production detection.
    const example='Marina Solano spoke with an organizer yesterday.';
    const result=await session.prompt(`Find sensitive personal names in this synthetic sentence. Output each exact substring with type PERSON and disclosure HIDE, using the provided JSON schema. Sentence: ${example}`,{responseConstraint:MODEL_ENTITY_SCHEMA});
    const parsed=JSON.parse(result);
    if(!Array.isArray(parsed?.entities))throw Error('Model returned invalid structured output.');
    inferenceEl.textContent='Verified — real prompt() succeeded';
    const found=parsed.entities.some(e=>e?.type==='PERSON'&&e?.value==='Marina Solano');
    nerEl.textContent=found?'Detected synthetic person correctly':'Model ran, but missed test name';
    progress.textContent=found?'Local AI initialization and NER smoke test passed. Deep mode can now use the installed model.':'Inference works, but the name extraction test did not pass. Do not rely on Deep mode for confidential data.';
  }catch(err){
    inferenceEl.textContent='Failed';
    progress.textContent=`Local test failed (${err?.name||'Error'}). ${err?.message||'Unknown error'}. No user prompt was sent anywhere.`;
  }finally{
    try{session?.destroy?.();}catch{}
    await refresh();button.disabled=false;
  }
});
