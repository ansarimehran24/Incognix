const params=new URLSearchParams(location.search);
const nonce=params.get('nonce');
const site=params.get('site');
if(site==='chatgpt'||site==='gemini')document.documentElement.dataset.incognixSite=site;
const draft=document.querySelector('#draft'), statusEl=document.querySelector('#status');

let busy=false,composing=false,waiting=false;
let inFlightText=null;
// Session from background — needed to restore AI response placeholders.
let activeSessionId=null;
// Every preview is tied to the *exact* private draft, never a prefix or
// normalized approximation. A stale response cannot authorize sending.
let previewTimer=null, previewSerial=0, previewText='', previewReady=false;
const PREVIEW_IDLE_MS=650;
let engineMode='smart';
chrome.storage.local.get({incognixEngineMode:'smart'}, data=>{engineMode=['fast','smart','deep'].includes(data.incognixEngineMode)?data.incognixEngineMode:'smart';});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local'||!changes.incognixEngineMode)return;
  engineMode=['fast','smart','deep'].includes(changes.incognixEngineMode.newValue)?changes.incognixEngineMode.newValue:'smart';
  clearPreview();
  if(engineMode!=='fast')schedulePreview();
});

function focusDraft(){if(site==='chatgpt'||site==='gemini')draft.focus({preventScroll:true});else draft.focus();}

function showStatus(msg,isError=false){
  // Normal analysis and send progress is silent: no overlays over draft text,
  // no success toasts, and no messages flashing on every revision.
  statusEl.textContent='';
  if(!isError || !msg)return; // Do not generate routine status traffic either.
  parent.postMessage({type:'INCOGNIX_PIPELINE_UI',nonce,message:String(msg),isError:true},'*');
}

function clearPreview(){
  clearTimeout(previewTimer);
  previewSerial++;
  previewReady=false;
  previewText='';
  // A pending model prompt is abortable, but a committed send is not.
  chrome.runtime.sendMessage({type:'INCOGNIX_CANCEL_PREVIEW',clientId:nonce}).catch(()=>{});
}
function schedulePreview(){
  clearTimeout(previewTimer);
  if(busy||engineMode==='fast')return;
  const text=draft.value;
  if(!text.trim()){
    clearPreview();
    showStatus('');
    return;
  }
  const serial=++previewSerial;
  if(previewText===text && previewReady)return;
  // Don't trigger heavy inference for every keystroke. Background also
  // aborts superseded previews, and caches completed analysis by exact text.
  previewTimer=setTimeout(async()=>{
    if(serial!==previewSerial||busy||draft.value!==text)return;
    previewText=text;
    previewReady=false;
    if(site!=='claude')showStatus('Checking privately on this device…');
    try{
      const r=await chrome.runtime.sendMessage({type:'INCOGNIX_PREVIEW',text,site,clientId:nonce,revision:serial});
      if(serial!==previewSerial||busy||draft.value!==text)return;
      if(!r?.ok){
        if(r?.cancelled)return;
        // A failed background preview does not send anything. Show the error
        // only if the user actually presses Send.
        return;
      }
      previewReady=true; // Silently cached for exact-match send.
    }catch{
      // Quiet preview failure; committed Send will fail closed and report it.
    }
  },PREVIEW_IDLE_MS);
}

function resizeTheme(fg,bg){
  document.documentElement.style.setProperty('--fg',fg||'#222');
  document.documentElement.style.setProperty('--bg',bg&&bg!=='rgba(0, 0, 0, 0)'?bg:'rgb(48,48,48)');
  const nums=(fg||'').match(/\d+/g);
  const light=nums && nums.slice(0,3).reduce((a,b)=>a+Number(b),0)>400;
  document.documentElement.style.setProperty('--button',light?'#f2f2f2':'#222');
  document.documentElement.style.setProperty('--buttonfg',light?'#222':'#fff');
}

// ─── Approval overlay (delegated to parent window for full-screen display) ───
let approvalResolve=null;

async function askApproval(entities){
  // All three providers use one secure extension-origin review. Private items
  // and decisions never traverse the provider-visible window message bus.
  const result=await chrome.runtime.sendMessage({
    type:'INCOGNIX_SECURE_REVIEW',clientId:nonce,needApproval:entities
  });
  if(!result?.ok)throw Error(result?.error||'Privacy review unavailable');
  return result.decisions||null;
}

// ─── Message listener ─────────────────────────────────────────────────────────
window.addEventListener('message',e=>{
  if(e.source!==parent || e.data?.nonce!==nonce)return;
  if(e.data.type==='INCOGNIX_THEME'){
    resizeTheme(e.data.fg,e.data.bg);
    if(e.data.placeholderColor)document.documentElement.style.setProperty('--muted',e.data.placeholderColor);
    if(e.data.placeholder)draft.placeholder=e.data.placeholder;
    for(const [prop,value] of Object.entries({fontFamily:e.data.fontFamily,fontSize:e.data.fontSize,lineHeight:e.data.lineHeight,fontWeight:e.data.fontWeight,letterSpacing:e.data.letterSpacing,textAlign:e.data.textAlign})){if(value)draft.style[prop]=value;}
  }
  if(e.data.type==='INCOGNIX_REQUEST_SEND')submit();
  if(e.data.type==='INCOGNIX_APPEND_TEXT'){
    const addition=String(e.data.text||'');
    if(addition){
      const start=draft.selectionStart,end=draft.selectionEnd;
      const prefix=(start>0 && !/\s$/.test(draft.value.slice(0,start)) && !/^\s/.test(addition))?' ':'';
      draft.setRangeText(prefix+addition,start,end,'end');
      publishState();
    }
    focusDraft();
  }
  if(e.data.type==='INCOGNIX_SLASH_CONSUME'){
    if(/^\/[a-z\s-]{0,32}$/i.test(draft.value)){
      draft.value=e.data.command==='newline'?'\n':'';
      draft.setSelectionRange(draft.value.length,draft.value.length);
      draft.dispatchEvent(new Event('input',{bubbles:true}));
    }
    draft.focus({preventScroll:true});
  }
  if(e.data.type==='INCOGNIX_SLASH_NO_MATCH')submit();
  if(e.data.type==='INCOGNIX_SLASH_CLOSE'){draft.focus({preventScroll:true});}
  if(e.data.type==='INCOGNIX_FOCUS')focusDraft();
  // Progress updates streamed from background.js during pipeline execution.
  if(e.data.type==='INCOGNIX_STATUS'){
    if(e.data.mode==='preview' && (busy||e.data.revision!==previewSerial))return;
    showStatus(e.data.message||'');
  }
  if(e.data.type==='INCOGNIX_DELIVERY_RESULT'){
    if(!waiting)return;
    waiting=false;busy=false;
    parent.postMessage({type:'INCOGNIX_PROCESSING',nonce,busy:false},'*');
    if(e.data.ok){
      if(site==='claude' && draft.value===inFlightText){draft.value='';draft.dispatchEvent(new Event('input',{bubbles:true}));}
      publishState();statusEl.textContent='';
    }else{
      if(site!=='claude' && inFlightText){
        const current=draft.value;
        draft.value=inFlightText+(current?'\n'+current:'');
        draft.dispatchEvent(new Event('input',{bubbles:true}));
      }
      showStatus(e.data.message||'Delivery not confirmed; draft restored',true);
    }
    inFlightText=null;focusDraft();
  }
  // User's approval decisions returned from the parent window.
  if(e.data.type==='INCOGNIX_APPROVAL_RESPONSE'){
    if(approvalResolve){
      const fn=approvalResolve;
      approvalResolve=null;
      fn(e.data.decisions||null);
    }
  }
  // AI response text from content script → restore placeholders and relay back.
  if(e.data.type==='INCOGNIX_AI_RESPONSE'){
    const responseText=String(e.data.text||'');
    if(!responseText||!activeSessionId)return;
    if(site!=='claude'){
      chrome.runtime.sendMessage({type:'INCOGNIX_SECURE_RESTORED',sessionId:activeSessionId,response:responseText}).catch(()=>{});
      return;
    }
    chrome.runtime.sendMessage({type:'INCOGNIX_RESTORE',sessionId:activeSessionId,response:responseText})
      .then(r=>{
        if(r?.ok){
          parent.postMessage({type:'INCOGNIX_RESTORED_RESPONSE',nonce,text:r.restoredText,unresolved:r.unresolved,map:r.map||{}},'*');
        }
      }).catch(()=>{});
  }
});

function publishState(){
  schedulePreview();
  parent.postMessage({type:'INCOGNIX_DRAFT_STATE',nonce,hasText:!!draft.value.trim()},'*');
  {
    const command=/^\/([a-z\s-]{0,32})$/i.exec(draft.value);
    parent.postMessage({type:'INCOGNIX_SLASH_QUERY',nonce,query:command?command[1]:null},'*');
  }
}

function notifyManualEdit(){
  parent.postMessage({type:'INCOGNIX_MANUAL_EDIT',nonce},'*');
}
draft.addEventListener('beforeinput',e=>{
  if(e.isTrusted && /^(insert|delete|historyUndo|historyRedo)/.test(e.inputType||''))notifyManualEdit();
});
draft.addEventListener('keydown',e=>{
  if(e.isTrusted && !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey &&
     (e.key.length===1 || ['Backspace','Delete','Enter'].includes(e.key)))notifyManualEdit();
});
draft.addEventListener('input',publishState);

async function submit(){
  if(busy||!draft.value.trim())return;
  busy=true;inFlightText=draft.value;clearTimeout(previewTimer);showStatus('');
  parent.postMessage({type:'INCOGNIX_PROCESSING',nonce,busy:true},'*');
  try{
    // ── Step 1: Run the privacy pipeline ──────────────────────────────────
    showStatus('🔍 Scanning for sensitive info (first time takes a moment)…');
    const response=await chrome.runtime.sendMessage({type:'INCOGNIX_PROCESS',text:inFlightText,site,clientId:nonce});
    if(!response?.ok)throw Error(response?.error||'Privacy pipeline unavailable');

    let sanitizedText=response.sanitizedText;
    const sessionId=response.sessionId;
    activeSessionId=sessionId;
    let placeholderMap=response.placeholderMap||{};

    // ── Step 2: If entities need approval, show consent overlay ───────────
    if(response.needApproval?.length){
      showStatus(`⚠️ ${response.needApproval.length} field(s) may need sharing — reviewing…`);
      const decisions=await askApproval(response.needApproval);
      if(!decisions){
        // User cancelled send. Draft remains intact.
        showStatus('Send cancelled.',true);
        inFlightText=null;
        return;
      }
      // Re-run prepare with approved decisions.
      const applied=await chrome.runtime.sendMessage({type:'INCOGNIX_APPLY_DECISIONS',sessionId,decisions});
      if(!applied?.ok)throw Error(applied?.error||'Could not apply disclosure decisions');
      sanitizedText=applied.sanitizedText;
      if(applied.placeholderMap)placeholderMap=applied.placeholderMap;
    }

    if(typeof sanitizedText!=='string'||!sanitizedText.trim())throw Error('Sanitized prompt is empty');

    const replaced=response.replacements||0;
    if(replaced>0){
      showStatus(`🔒 ${replaced} value(s) hidden — sending sanitized prompt…`);
    }else{
      showStatus('No sensitive values detected — sending prompt…');
    }

    // Clear input box for ChatGPT/Gemini now that send is authorized.
    // Claude retains its native draft until delivery is confirmed.
    if(site!=='claude'){
      draft.value='';
      draft.dispatchEvent(new Event('input',{bubbles:true}));
    }

    // ── Step 3: Deliver sanitized text to the AI ──────────────────────────
    waiting=true;
    if(site!=='claude'){
      // No raw prompt or placeholder mapping on the page-visible postMessage bus.
      const relay=await chrome.runtime.sendMessage({type:'INCOGNIX_SECURE_SUBMIT',sessionId,clientId:nonce});
      if(!relay?.ok)throw Error(relay?.error||'Secure delivery failed');
    }else{
      parent.postMessage({
        type:'INCOGNIX_SUBMIT_SANITIZED',nonce,sanitizedText,
        originalText:inFlightText,map:placeholderMap
      },'*');
    }
  }catch(err){
    if(site!=='claude' && inFlightText && !draft.value){
      draft.value=inFlightText;
      draft.dispatchEvent(new Event('input',{bubbles:true}));
    }
    inFlightText=null;waiting=false;
    showStatus(err.message||'Message not sent',true);
  }
  finally{if(!waiting){busy=false;parent.postMessage({type:'INCOGNIX_PROCESSING',nonce,busy:false},'*');}focusDraft();}
}

draft.addEventListener('compositionstart',()=>composing=true);
draft.addEventListener('compositionend',()=>composing=false);
draft.addEventListener('keydown',e=>{
  if(true && /^\/[a-z\s-]{0,32}$/i.test(draft.value) &&
     ['Enter','ArrowDown','ArrowUp','Escape'].includes(e.key) && !e.isComposing){
    e.preventDefault();e.stopPropagation();
    parent.postMessage({type:'INCOGNIX_SLASH_KEY',nonce,key:e.key},'*');
    return;
  }
  if(e.key==='Enter'&&!e.shiftKey&&!composing&&!e.isComposing){
    e.preventDefault();
    if(draft.value.trim())submit();
    else parent.postMessage({type:'INCOGNIX_REQUEST_SEND_EMPTY',nonce},'*');
  }
});

// The parent only sends theme data after this iframe confirms its extension origin.
parent.postMessage({type:'INCOGNIX_READY',nonce},'*');publishState();

// Pasted/dropped images belong to the extension, not Claude's editor.
function captureFiles(e,files){
  const arr=Array.from(files||[]).filter(f=>f.type?.startsWith('image/'));
  if(!arr.length)return false;
  e.preventDefault();e.stopPropagation();
  if(site!=='claude'){
    // File objects posted to the host window are observable by page scripts.
    // Use the provider's + attachment picker, whose input is intercepted by
    // the isolated content script, instead of relaying raw pasted File objects.
    showStatus('For private images, use the + attachment button above.');
    return true;
  }
  parent.postMessage({type:'INCOGNIX_ADD_FILES',nonce,files:arr},'*');
  return true;
}
draft.addEventListener('paste',e=>captureFiles(e,[...e.clipboardData.items].filter(i=>i.kind==='file').map(i=>i.getAsFile()).filter(Boolean)));
draft.addEventListener('drop',e=>captureFiles(e,e.dataTransfer.files));
draft.addEventListener('dragover',e=>{if([...e.dataTransfer.items].some(x=>x.kind==='file'))e.preventDefault();});
