(() => {
  'use strict';
  if (window.__incognixMulti464) return;
  window.__incognixMulti464 = true;
  const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
  const nonce = crypto.randomUUID();
  const site = location.hostname.includes('gemini.google.com') ? 'gemini' : 'chatgpt';
  const provider = site === 'gemini' ? 'Gemini' : 'ChatGPT';
  const storageKey = 'incognix-private-overlay-' + site;
  let enabled = false, modeLoaded = false, editor = null, composer = null, hostAction = null;
  let root, iframe, toggle, sendButton, notice, shadow, slashMenu;
  let slashQuery=null, slashSelected=0, slashOptions=[];
  let ready = false, hasText = false, injecting = false, delivering = false;
  let processing = false;
  // User-selected images stay in the extension (not Claude's uploader) until
  // the user explicitly sends the private draft.
  let privateImages=[], privateImagePicker=null, transferringImages=false;
  let imagesPanel, privateVoiceButtons=[], recognition=null, listening=false;
  const imageMaxBytes=20*1024*1024, maxImages=8;
  // Keep Claude's OFF draft separate from Incognix's ON draft. Never let an
  // old native draft become the message sent on behalf of the private editor.
  let savedNativeDraft = '', hasSavedNativeDraft = false;
  let activeNativeEditor = null;
  let voiceControlFocusUntil = 0;
  let lastLayout = '', scheduled = false, noticeTimeout;
  let cachedComposerBg = '';
  let mutedNativeEditor = null;
  let sendPending = false; // Keep images privately until confirmed, but hide the submitted draft immediately.
  // Hiding Claude's own placeholder is important when the independent
  // iframe editor is transparent: otherwise both placeholders can overlap.
  const nativeMuteClass = 'incognix-' + site + '-native-editor-muted';

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rect = el => el?.getBoundingClientRect();
  const isVisible = el => {
    if (!el?.isConnected || el.closest?.('#incognix-multisite-root')) return false;
    const r=rect(el), cs=getComputedStyle(el);
    return r.width>80 && r.height>10 && cs.display!=='none' && cs.visibility!=='hidden' && r.bottom>0 && r.top<innerHeight;
  };
  function findEditor() {
    const selectors = site === 'chatgpt' ? [
      '#prompt-textarea[contenteditable="true"]',
      '#prompt-textarea:not([contenteditable="false"]):not(textarea)',
      'form [contenteditable="true"].ProseMirror',
      'form [contenteditable="true"][role="textbox"]',
      'textarea#prompt-textarea',
      'textarea[name="prompt-textarea"]',
      'textarea#mobile-composer-prompt'
    ] : [
      'rich-textarea .ql-editor[contenteditable="true"]',
      '.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      '.input-area [contenteditable="true"]',
      '[data-placeholder][contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      'textarea[aria-label*="prompt" i]'
    ];
    // Search by specificity first and reject off-screen editable document panes.
    for(const selector of selectors){
      const candidates=[...document.querySelectorAll(selector)].filter(el=>{
        if(!isVisible(el))return false;
        const r=rect(el);
        // Don't inject into a full-screen Gemini document/Canvas editor.
        return r.width>=180 && r.height<Math.min(innerHeight*.66,430);
      });
      if(candidates.length) return candidates.sort((a,b)=>rect(b).top-rect(a).top)[0];
    }
    return null;
  }
  function findComposer(el) {
    // Find the tightest surrounding native composer with toolbar actions.
    const direct=site==='chatgpt' ? el.closest('#composer-background') :
      el.closest('rich-textarea')?.parentElement;
    const candidates=[];
    for(let p=el.parentElement,i=0;p && i<9;p=p.parentElement,i++){
      const r=rect(p);
      if(!r || r.width<180 || r.height>560 || r.width>innerWidth*.98)continue;
      const buttons=[...p.querySelectorAll('button')].filter(b=>{
        const br=rect(b);const cs=getComputedStyle(b);
        return br.width>=23 && br.width<=90 && br.height>=23 && br.height<=90 &&
          cs.display!=='none' && cs.visibility!=='hidden';
      });
      if(buttons.length>=2){candidates.push({el:p,buttons:buttons.length,area:r.width*r.height});}
    }
    const fit=candidates.sort((a,b)=>a.area-b.area)[0]?.el;
    if(direct && fit){
      const dr=rect(direct),fr=rect(fit);
      if(dr.height>46 && direct.querySelectorAll('button').length>=2 && dr.height<=fr.height+5)return direct;
    }
    return fit || el.closest('form') || el.parentElement?.parentElement || el.parentElement;
  }
  function buttonsInComposer() {
    return [...(composer?.querySelectorAll('button') || [])].filter(b=>{
      const r=rect(b),cs=getComputedStyle(b);
      return r.width>=24 && r.height>=24 && r.width<=100 && r.height<=100 && cs.visibility!=='hidden' && cs.display!=='none';
    });
  }
  function isVoiceControl(button) {
    const label=[button.getAttribute('aria-label'),button.getAttribute('title'),
      button.getAttribute('data-testid'),button.getAttribute('data-tooltip')]
      .filter(Boolean).join(' ').toLowerCase();
    // Never confuse dictation, audio recording, or voice-mode controls with Send.
    return /voice|microphone|mic\b|dictat|record|audio|speech|talk|transcrib|listen|waveform/.test(label);
  }
  // Native voice MODE and the dedicated dictation MIC are different actions.
  // Only the mic is intercepted to fill Incognix's private input. Voice mode
  // remains Claude's original action when Incognix has no text to submit.
  function isMicControl(button) {
    if(!button)return false;
    const label=[button.getAttribute('aria-label'),button.getAttribute('title'),
      button.getAttribute('data-testid'),button.getAttribute('data-tooltip')]
      .filter(Boolean).join(' ').toLowerCase();
    return /microphone|(^|[\s_-])mic([\s_-]|$)|dictat|transcrib|speech[- ]to[- ]text/.test(label);
  }
  function isSubmitControl(button) {
    if(!button || isVoiceControl(button)) return false;
    const label=(button.getAttribute('aria-label')||'').trim().toLowerCase();
    const testid=(button.getAttribute('data-testid')||'').trim().toLowerCase();
    const title=(button.getAttribute('title')||'').trim().toLowerCase();
    return /^(send|send message|send prompt|submit|submit message|send now)$/.test(label)
      || /^(send|send message|send prompt)$/.test(title)
      || /(^|[-_])(send|submit)([-_]button)?$/.test(testid)
      || (button.type==='submit' && button.closest('form') && !isVoiceControl(button));
  }
  function findSend() {
    if(!composer)return null;
    const selectors = site==='chatgpt' ? [
      '[data-testid="send-button"]','#composer-submit-button',
      'button[aria-label="Send prompt"]','button[aria-label="Send message"]',
      'button[type="submit"]'
    ] : [
      'button.send-button','button[aria-label="Send message"]',
      'button[aria-label="Send"]','.send-button button',
      'button[type="submit"]'
    ];
    for(const selector of selectors){
      const btn=composer.querySelector(selector);
      if(btn && buttonsInComposer().includes(btn) && !isVoiceControl(btn))return btn;
    }
    return buttonsInComposer().find(isSubmitControl)||null;
  }
  function findAction() {
    const send=findSend();if(send && !send.disabled)return send;
    const cr=rect(composer);
    if(!cr)return null;
    const right=buttonsInComposer().filter(b=>{
      const r=rect(b);
      return r.left>cr.left+cr.width*.57 && r.bottom<=cr.bottom+14 && r.top>=cr.top-14 &&
        !/attach|upload|add files|menu|model|tools/i.test(
          [b.getAttribute('aria-label'),b.getAttribute('title')].join(' '));
    }).sort((a,b)=>rect(b).right-rect(a).right);
    return right[0]||send||null;
  }
  function emit(payload) {
    if(ready && iframe?.contentWindow) iframe.contentWindow.postMessage({...payload,nonce},extensionOrigin);
  }
  function requestPrivateSend(){
    if(!enabled || delivering || processing || sendPending)return;
    if(hasText){
      if(!ready){showNotice('Private input is still initializing');return;}
      sendPending=true;renderPrivateImages();schedule();
      emit({type:'INCOGNIX_REQUEST_SEND'});
    }else if(privateImages.length){
      sendPending=true;renderPrivateImages();schedule();
      void deliver('');
    }
  }
  function solidBackground(el) {
    for(let n=el;n instanceof Element;n=n.parentElement){
      const v=getComputedStyle(n).backgroundColor;
      if(v && v!=='transparent'){
        const m=v.match(/rgba?\(([^)]+)\)/);
        if(!m || m[1].split(',').length<4 || Number(m[1].split(',')[3])>.95) return v;
      }
    }
    return getComputedStyle(document.body).colorScheme.includes('dark')?'rgb(35,35,35)':'rgb(255,255,255)';
  }
  // Claude may paint the visible composer inside a child surface while the
  // enclosing fieldset/form is transparent. Walking upward from the form then
  // accidentally returns the PAGE background (#191919 in dark mode). Sample
  // the native toolbar beneath our overlay instead: that is the surface the
  // user can actually see, even while private image previews are mounted.
  function isOpaqueColor(value){
    if(!value || value==='transparent')return false;
    const comma=/^rgba?\([^)]*?,\s*([\d.]+)\s*\)$/i.exec(value);
    if(comma && Number(comma[1])<.99)return false;
    const slash=/\/\s*([\d.]+)%?\s*\)$/i.exec(value);
    if(slash && Number(slash[1])<(slash[0].includes('%')?99:0.99))return false;
    return true;
  }
  function rgbChannels(value){
    const match=/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value||'');
    return match?[Number(match[1]),Number(match[2]),Number(match[3])]:null;
  }
  function colorDifference(a,b){
    const ac=rgbChannels(a),bc=rgbChannels(b);
    return ac&&bc?Math.hypot(...ac.map((v,i)=>v-bc[i])):100;
  }
  function nativeComposerBackground(cr){
    if(!composer)return cachedComposerBg||solidBackground(document.body);
    // Prefer the real styled shell; do not borrow Claude's dark-mode
    // assumptions (which caused incorrect shades in both other providers).
    const candidates=[];
    if(site==='chatgpt'){
      for(const el of [editor.closest('#composer-background'),document.querySelector('#composer-background'),composer])if(el)candidates.push(el);
    }else{
      for(const el of [editor.closest('.input-area-container'),editor.closest('rich-textarea')?.parentElement,
        editor.closest('.input-area'),composer])if(el)candidates.push(el);
    }
    for(let p=editor?.parentElement,i=0;p&&i<7;p=p.parentElement,i++){
      const r=rect(p);if(r&&r.width>=cr.width*.60&&r.height>=25)candidates.push(p);
    }
    let best=null,score=-Infinity;
    const page=solidBackground(document.body);
    for(const n of [...new Set(candidates)]){
      const r=rect(n);if(!r||r.height<24)continue;
      const cs=getComputedStyle(n);
      for(const bg of [cs.backgroundColor,getComputedStyle(n,'::before').backgroundColor,getComputedStyle(n,'::after').backgroundColor]){
        if(!isOpaqueColor(bg))continue;
        // A small, composer-sized colored surface is more trustworthy than a
        // page-wide opaque ancestor or a transient popup.
        const fit=Math.max(0,1-Math.abs(r.width-cr.width)/cr.width)+Math.max(0,1-Math.abs(r.height-cr.height)/Math.max(cr.height,1));
        const sizePenalty=r.height>innerHeight*.65?6:0;
        const value=fit*5+Math.min(colorDifference(bg,page)/25,3)-sizePenalty;
        if(value>score){score=value;best=bg;}
      }
    }
    if(best)return best;
    for(const name of site==='chatgpt'
      ? ['--main-surface-secondary','--main-surface-tertiary','--composer-background']
      : ['--gem-sys-color-surface-container','--gm3-sys-color-surface-container','--mat-sys-surface-container']){
      const token=getComputedStyle(composer).getPropertyValue(name).trim()||getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      if(!token)continue;
      const el=document.createElement('span');el.style.backgroundColor=token;el.style.cssText+=';position:fixed;visibility:hidden;pointer-events:none';
      document.documentElement.appendChild(el);const bg=getComputedStyle(el).backgroundColor;el.remove();
      if(isOpaqueColor(bg))return bg;
    }
    return cachedComposerBg||solidBackground(composer);
  }
  function syncNativePlaceholderVisibility(){
    if(mutedNativeEditor && (mutedNativeEditor!==editor || !enabled)){
      mutedNativeEditor.classList.remove(nativeMuteClass);
      mutedNativeEditor=null;
    }
    if(enabled && editor?.isConnected && mutedNativeEditor!==editor){
      editor.classList.add(nativeMuteClass);
      mutedNativeEditor=editor;
    }
  }
  function placeholderColor(el,cs){
    // Claude typically styles the ProseMirror empty-state placeholder via a
    // pseudo-element. Read that computed color first, then fall back to tokens.
    for(const pseudo of ['::before','::after']) {
      try {
        const p=getComputedStyle(el,pseudo);
        if(p.content && p.content!=='none' && p.content!=='normal' && p.color && p.color!==cs.color) return p.color;
      }catch(_){}
    }
    const nodes=[el,composer,document.documentElement];
    for(const n of nodes)for(const name of ['--text-tertiary','--text-muted','--color-text-300','--color-text-400']){
      const v=getComputedStyle(n).getPropertyValue(name).trim();
      if(v) return v;
    }
    const color=cs.color.match(/[\d.]+/g)?.slice(0,3).map(Number)||[70,70,70];
    return color.reduce((a,b)=>a+b,0)>390?'rgba(235,235,235,.50)':'rgba(65,65,65,.52)';
  }
  function mount() {
    root=document.createElement('div');root.id='incognix-multisite-root';
    root.style.cssText='position:fixed;z-index:2147483640;pointer-events:none;overflow:visible;';
    shadow=root.attachShadow({mode:'closed'});
    const hostMuteStyle=document.createElement('style');
    hostMuteStyle.textContent='.'+nativeMuteClass+',.'+nativeMuteClass+' *{color:transparent!important;-webkit-text-fill-color:transparent!important;caret-color:transparent!important;text-shadow:none!important}.'+nativeMuteClass+'::before,.'+nativeMuteClass+'::after,.'+nativeMuteClass+' *::before{opacity:0!important}';
    document.documentElement.appendChild(hostMuteStyle);
    const style=document.createElement('style');
    style.textContent=`*{box-sizing:border-box}.switch{position:fixed;z-index:3;pointer-events:auto;display:flex;align-items:center;gap:5px;border:1px solid #8885;border-radius:20px;padding:5px 9px;background:var(--bg,#fff);color:var(--fg,#222);font:500 11px system-ui;cursor:pointer;box-shadow:0 1px 4px #0002;white-space:nowrap}.dot{height:8px;width:8px;border-radius:50%;background:#16896b}.switch[aria-pressed=false] .dot{background:#999}iframe{position:relative;z-index:2;display:block;border:0;width:100%;height:100%;pointer-events:auto;background:var(--bg,rgb(47,47,47))}iframe[hidden]{display:none}.send{position:fixed;z-index:4;pointer-events:auto;border:0;border-radius:11px;display:grid;place-items:center;cursor:pointer;background:var(--send-bg,#303030);color:var(--send-fg,#eee);box-shadow:none}.send:hover{filter:brightness(.95)}.send[hidden]{display:none}.notice{position:fixed;z-index:5;max-width:min(440px,80vw);padding:8px 12px;border-radius:9px;background:#713c29;color:#fff;font:12px/1.4 system-ui;box-shadow:0 3px 12px #0004;pointer-events:none}.notice[hidden]{display:none}.images{position:fixed;z-index:1;display:flex;gap:8px;align-items:flex-start;pointer-events:none;background:var(--bg,#303030);border:1px solid #8883;border-bottom:0;border-radius:15px 15px 0 0;padding:12px;box-shadow:0 -1px 2px #0001}.image-card{position:relative;width:122px;height:122px;flex:none;pointer-events:auto;border:1px solid #8886;border-radius:9px;overflow:hidden;background:#252525;color:white;box-shadow:0 2px 8px #0003}.image-card img{width:100%;height:100%;object-fit:cover}.image-card button{position:absolute;top:2px;right:2px;width:21px;height:21px;border:0;border-radius:50%;background:#111d;color:white;cursor:pointer;font:16px/20px system-ui}.image-card .filename{display:none;position:absolute;bottom:0;left:0;right:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#0009;font:10px/15px system-ui;padding:1px 4px}.image-card:hover .filename{display:block}.private-voice{position:fixed;z-index:4;cursor:pointer;border:0;background:transparent;pointer-events:auto;padding:0;border-radius:50%}.private-voice.active{outline:2px solid #28a987;outline-offset:2px}.private-voice[hidden],.images[hidden],.slash-menu[hidden]{display:none}.slash-menu{position:fixed;z-index:9;pointer-events:auto;min-width:235px;max-width:360px;max-height:260px;overflow:auto;padding:6px;border:1px solid color-mix(in srgb,var(--fg) 20%,transparent);border-radius:13px;background:var(--bg,#303030);color:var(--fg,#eee);box-shadow:0 8px 22px #0005;font:13px/1.5 system-ui}.slash-row{display:flex;align-items:center;width:100%;gap:10px;text-align:left;border:0;border-radius:9px;background:transparent;color:inherit;padding:8px 10px;cursor:pointer;font:inherit}.slash-row[aria-selected=true],.slash-row:hover{background:color-mix(in srgb,var(--fg) 12%,transparent)}.slash-name{font-weight:600;flex:1}.slash-desc{opacity:.65;font-size:11px}.slash-empty{padding:8px 10px;opacity:.6}.images[data-site="gemini"] .image-card{width:112px;height:112px;border-radius:14px}.switch[data-site="gemini"],.notice[data-site="gemini"],.slash-menu[data-site="gemini"]{font-family:"Google Sans","Google Sans Text",Arial,sans-serif}`;
    style.textContent += `.ix-pipeline-badge{position:fixed;z-index:6;max-width:min(370px,calc(100vw - 25px));height:25px;display:flex;align-items:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none;background:var(--bg,#303030);color:var(--fg,#eee);border:1px solid color-mix(in srgb,var(--fg) 20%,transparent);border-radius:16px;padding:3px 10px;font:500 11px/17px system-ui,-apple-system,sans-serif;box-shadow:0 3px 10px #0002;opacity:.96}.ix-pipeline-badge::before{content:"";display:inline-block;flex:none;width:6px;height:6px;margin-right:7px;border-radius:50%;background:#28ae88}.ix-pipeline-badge[data-error="true"]::before{background:#e9a24c}.ix-pipeline-badge[data-site="gemini"]{font-family:"Google Sans","Google Sans Text",Roboto,Arial,sans-serif}.ix-pipeline-badge[data-working="true"]::before{animation:ixPulse 1.15s ease-in-out infinite}@keyframes ixPulse{0%,100%{opacity:.35;transform:scale(.78)}50%{opacity:1;transform:scale(1.12)}}.ix-pipeline-badge[hidden]{display:none!important}`;
    toggle=document.createElement('button');toggle.className='switch';toggle.type='button';toggle.setAttribute('aria-label','Toggle Incognix');toggle.innerHTML='<span class="dot"></span><span>Incognix ON</span>';
    toggle.addEventListener('click',switchMode);
    iframe=document.createElement('iframe');iframe.title='Incognix private message input';
    iframe.setAttribute('sandbox','allow-scripts allow-same-origin');
    iframe.src=chrome.runtime.getURL('composer.html')+'?'+new URLSearchParams({site,nonce});
    // INCOGNIX_READY is sent before the iframe load event can fire. Do not
    // reset ready here: that used to discard delivery confirmations forever.
    iframe.addEventListener('load',()=>{lastLayout='';schedule();});
    sendButton=document.createElement('button');sendButton.type='button';sendButton.className='send';sendButton.setAttribute('aria-label','Send message through Incognix');
    sendButton.addEventListener('click',requestPrivateSend);
    notice=document.createElement('div');notice.className='notice';notice.hidden=true;notice.setAttribute('role','status');
    // Each site uses its own Send icon. The bent-return arrow belongs to
    // Claude, not to ChatGPT/Gemini.
    sendButton.innerHTML=site==='chatgpt'
      ? '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4"/><path d="m5 11 7-7 7 7"/></svg>'
      : '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h15"/><path d="m12 5 7 7-7 7"/></svg>';
    imagesPanel=document.createElement('div');imagesPanel.className='images';imagesPanel.dataset.site=site;imagesPanel.hidden=true;
    toggle.dataset.site=site;notice.dataset.site=site;
    // Only the small microphone is captured for private dictation. The
    // far-right voice-mode control is NEVER given an Incognix click overlay.
    const privateMic=document.createElement('button');
    privateMic.className='private-voice';privateMic.type='button';
    privateMic.setAttribute('aria-label','Incognix private microphone');
    privateMic.title='Incognix microphone (browser speech service may process audio)';
    privateMic.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();toggleDictation();});
    privateVoiceButtons=[privateMic];
    slashMenu=document.createElement('div');slashMenu.className='slash-menu';slashMenu.hidden=true;slashMenu.setAttribute('role','listbox');slashMenu.setAttribute('aria-label','Incognix slash commands');
    slashMenu.dataset.site=site;
    // No pipeline status bubble above the composer.
    shadow.append(style,toggle,iframe,sendButton,notice,imagesPanel,slashMenu,...privateVoiceButtons);
    document.documentElement.appendChild(root);
  }
  // Private slash palette: a native slash menu would require placing the draft in
  // ChatGPT/Gemini's own editor. Only expose actions we can perform privately,
  // plus site tool buttons that genuinely exist in the current composer.
  function slashItems(){
    const actions=[
      {id:'attach',name:'Attach image',description:'Open the site attachment picker'},
      {id:'newline',name:'New line',description:'Insert a line break into Incognix'}
    ];
    const tools=[
      {id:'search',name:'Search',pattern:/^(search|web search|search the web)$/i},
      {id:'canvas',name:'Canvas',pattern:/^(canvas|open canvas|create canvas)$/i},
      {id:'study',name:'Study',pattern:/^(study|study and learn|study mode)$/i},
      {id:'deepresearch',name:'Deep research',pattern:/^(deep research|research)$/i}
    ];
    const candidates=[...document.querySelectorAll('button,[role="menuitem"]')].filter(el=>{
      if(root?.contains(el))return false;
      const r=rect(el),cs=getComputedStyle(el);
      return r.width>12&&r.height>12&&r.top>=0&&r.bottom<innerHeight&&cs.display!=='none'&&cs.visibility!=='hidden';
    });
    for(const t of tools){
      const button=candidates.find(b=>t.pattern.test([b.getAttribute('aria-label'),b.getAttribute('title'),b.getAttribute('data-testid'),(b.textContent||'').trim()].filter(Boolean).join(' ').trim()) ||
        [b.getAttribute('aria-label'),b.getAttribute('title'),(b.textContent||'').trim()].filter(Boolean).some(label=>t.pattern.test(label)));
      if(button)actions.push({id:t.id,name:t.name,description:'Use '+provider+' tool',element:button});
    }
    return actions;
  }
  function updateSlashMenu(){
    if(!slashMenu)return;
    slashOptions=enabled&&slashQuery!==null?slashItems().filter(item=>
      item.name.toLowerCase().includes(slashQuery.toLowerCase().trim())):[];
    slashSelected=Math.min(slashSelected,Math.max(0,slashOptions.length-1));
    slashMenu.replaceChildren();
    if(slashQuery===null||!enabled){slashMenu.hidden=true;return;}
    if(!slashOptions.length){
      const empty=document.createElement('div');empty.className='slash-empty';empty.textContent='No matching commands';slashMenu.appendChild(empty);
    }
    for(const [index,item] of slashOptions.entries()){
      const btn=document.createElement('button');btn.className='slash-row';btn.type='button';
      btn.setAttribute('role','option');btn.setAttribute('aria-selected',String(index===slashSelected));
      const title=document.createElement('span');title.className='slash-name';title.textContent='/'+item.name.toLowerCase().replaceAll(' ','-');
      const desc=document.createElement('span');desc.className='slash-desc';desc.textContent=item.description;
      btn.append(title,desc);
      btn.addEventListener('pointerdown',e=>e.preventDefault());
      btn.addEventListener('click',()=>executeSlash(index));slashMenu.appendChild(btn);
    }
    slashMenu.hidden=false;
    const frame=rect(iframe),bar=rect(composer);
    if(frame&&bar){
      const h=Math.min(260,slashOptions.length*48+18);
      Object.assign(slashMenu.style,{
        left:Math.max(8,Math.min(innerWidth-245,frame.left))+'px',
        top:Math.max(8,Math.min(innerHeight-h-8,bar.top-h-8))+'px'
      });
    }
  }
  function executeSlash(index=slashSelected){
    const item=slashOptions[index];if(!item)return;
    slashQuery=null;slashOptions=[];slashMenu.hidden=true;
    emit({type:'INCOGNIX_SLASH_CONSUME',command:item.id});
    if(item.id==='attach'){
      // Opens the existing native picker; selected images are still intercepted
      // into the extension queue until explicitly sent.
      findAttachTrigger()?.click();
    }else if(item.element?.isConnected){item.element.click();}
  }
  function processSlashKey(key){
    if(slashQuery===null)return false;
    if(key==='Escape'){slashQuery=null;updateSlashMenu();emit({type:'INCOGNIX_SLASH_CLOSE'});return true;}
    if(key==='ArrowDown'||key==='ArrowUp'){
      if(slashOptions.length){slashSelected=(slashSelected+(key==='ArrowDown'?1:-1)+slashOptions.length)%slashOptions.length;updateSlashMenu();}
      return true;
    }
    if(key==='Enter'){
      if(slashOptions.length)executeSlash();
      else{slashQuery=null;updateSlashMenu();emit({type:'INCOGNIX_SLASH_NO_MATCH'});}
      return true;
    }
    return false;
  }
  function switchMode(){
    if(delivering || processing){showNotice('Finish sending the current message before switching modes');return;}
    stopDictation();
    slashQuery=null;updateSlashMenu();
    const native=findEditor();
    if(enabled){
      // OFF: return the isolated native draft to Claude, leaving the private
      // Incognix draft untouched for the next time the user switches ON.
      enabled=false;
      if(hasSavedNativeDraft && native?.isConnected){
        writeHost(native,savedNativeDraft);
      }
      hasSavedNativeDraft=false;
      savedNativeDraft='';
      activeNativeEditor=null;
    }else{
      // An attachment created while OFF already belongs to Claude and cannot
      // be made private retroactively. Keep OFF until the user removes it.
      if(native?.isConnected && hasComposerAttachment(native)){
        showNotice('Remove '+(site==='gemini'?'Gemini’s':'Claude’s')+' existing native attachment before switching ON. Previously uploaded files cannot be isolated.');
        return;
      }
      // ON: first capture the exact text typed while OFF, then clear Claude's
      // ProseMirror state. Claude must not retain an enabled native Send button
      // for text that the user can no longer see behind the private overlay.
      if(native?.isConnected){
        const draft=hostText(native);
        if(!writeHost(native,'')){
          showNotice('Could not isolate '+(site==='gemini'?'Gemini’s':'Claude’s')+' existing draft. Incognix remains OFF.');
          return;
        }
        savedNativeDraft=draft;
        hasSavedNativeDraft=true;
        activeNativeEditor=native;
      }
      enabled=true;
    }
    chrome.storage.local.set({[storageKey]:enabled});
    lastLayout='';render();
    if(enabled)focusPrivate();
    else if(native?.isConnected)native.focus();
  }
  function showNotice(message) {
    if(!notice)return;
    clearTimeout(noticeTimeout);
    notice.textContent=message||'';notice.hidden=!message;
    if(message)noticeTimeout=setTimeout(()=>{notice.hidden=true;},6000);
  }
  function render() {
    if(!root)return;
    if(!modeLoaded){root.style.display='none';return;}
    const found=findEditor();
    if(!found){root.style.display='none';if(mutedNativeEditor){mutedNativeEditor.classList.remove(nativeMuteClass);mutedNativeEditor=null;}return;}
    editor=found;composer=findComposer(editor);hostAction=findAction();
    syncNativePlaceholderVisibility();
    if(enabled && !delivering && !processing && editor!==activeNativeEditor){
      // SPA route changes can replace ProseMirror. Clear any restored native
      // draft before accepting private input against the new composer.
      activeNativeEditor=editor;
      // If Claude's editor appeared after extension initialization, capture
      // the native draft before isolating it (activeNativeEditor was just set).
      if(!hasSavedNativeDraft && hostText(editor)){
        savedNativeDraft=hostText(editor);hasSavedNativeDraft=true;
      }
      if(hostText(editor))writeHost(editor,'');
    }
    const r=rect(editor),cr=rect(composer),ar=rect(hostAction),cs=getComputedStyle(editor);
    if(!r || r.width<100)return;
    // Native toolbar remains clickable. Clip the private iframe to editable area.
    const area={left:Math.max(0,r.left),top:Math.max(0,r.top),width:Math.min(r.width,innerWidth-r.left),height:r.height};
    // With queued private images, mirror Claude's expanded composer layout:
    // keep the native toolbar in place but move the private text above it.
    const expandPreview=enabled && privateImages.length>0 && !sendPending && cr.height<135;
    const previewRise=site==='gemini'?166:180;
    // Reserve every native toolbar button's hit-area. On certain layouts the
    // left attachment control slightly intersects ProseMirror's rectangle, so
    // clipping ONLY the right edge would leave the + button unclickable.
    const overlapping=buttonsInComposer().map(rect).filter(b=>
      b.left<area.left+area.width && b.right>area.left &&
      b.top<area.top+area.height && b.bottom>area.top);
    const leftControls=overlapping.filter(b=>
      b.left<area.left+area.width*.20 && b.right<area.left+area.width*.48);
    if(leftControls.length){
      const oldRight=area.left+area.width;
      area.left=Math.min(oldRight-100,Math.max(area.left,...leftControls.map(b=>b.right+7)));
      area.width=oldRight-area.left;
    }
    const rightControls=overlapping.filter(b=>
      b.left>area.left+Math.min(90,area.width*.20));
    if(rightControls.length){
      area.width=Math.max(90,Math.min(area.width,Math.min(...rightControls.map(b=>b.left))-area.left-7));
    }
    // For any full-width bottom toolbar, stop the iframe above that row.
    const bottomControls=overlapping.filter(b=>
      b.left<=area.left+6 && b.right>=area.left+area.width-6 && b.top>area.top+24);
    if(bottomControls.length)
      area.height=Math.max(22,Math.min(area.height,Math.min(...bottomControls.map(b=>b.top))-area.top-4));
    // When Gemini has private images, place the text field INSIDE the private
    // preview surface below its thumbnail (as Gemini itself does while OFF).
    // Do not overlay the native toolbar, or alter Claude/ChatGPT positioning.
    if(site==='gemini' && expandPreview){
      // Keep the Ask Gemini input immediately above the native toolbar,
      // not raised into the image-preview area. The image itself remains
      // in the extension-owned panel and the right-side tools stay native.
      area.left=Math.round(cr.left+23);
      area.top=Math.round(cr.top+4);
      area.width=Math.round(Math.max(120,cr.width-46));
      area.height=30;
    }
    // The editable layer itself is transparent; read this color only for
    // extension-owned popup/attachments, never paint it over the host editor.
    let bg=visibleMenu()&&cachedComposerBg ? cachedComposerBg : nativeComposerBackground(cr);
    // Opaque, theme-matched pixels in iframe are mandatory. A light popup
    // accidentally sampled on dark ChatGPT/Gemini produces a white rectangle.
    const bodyBg=solidBackground(document.body);
    const bodyRGB=rgbChannels(bodyBg);
    const mode=getComputedStyle(document.documentElement).colorScheme;
    const dark=(mode.includes('dark') || document.documentElement.classList.contains('dark') ||
      document.body.classList.contains('dark') || (bodyRGB && bodyRGB.reduce((a,b)=>a+b,0)<360));
    const channels=rgbChannels(bg);
    const plausible=isOpaqueColor(bg) && channels &&
      (dark ? channels.every(v=>v<165) : channels.every(v=>v>105));
    if(plausible)cachedComposerBg=bg;
    else if(cachedComposerBg){bg=cachedComposerBg;}
    else bg=dark?(site==='chatgpt'?'rgb(47, 47, 47)':'rgb(31, 31, 31)'):'rgb(245, 245, 245)';
    // The native editor text is muted *visually* while Incognix is ON.
    // Read its actual unmuted typography before propagating it to the iframe;
    // otherwise computed `color: transparent` would hide Incognix text too.
    const temporarilyMuted=editor.classList.contains(nativeMuteClass);
    if(temporarilyMuted)editor.classList.remove(nativeMuteClass);
    const unmuted=getComputedStyle(editor);
    const fg=unmuted.color;
    // Gemini's rich-textarea frequently inherits a generic fallback font.
    // Prefer the native Google Sans family when present; never apply this to ChatGPT or Claude.
    const geminiFont=site==='gemini' ? (()=>{
      const nodes=[editor,editor.closest('rich-textarea'),editor.closest('.input-area-container'),composer,document.body];
      for(const node of nodes){
        if(!node)continue;
        const value=getComputedStyle(node).fontFamily;
        if(/google sans|roboto/i.test(value||''))return value;
      }
      return '"Google Sans", "Google Sans Text", Roboto, Arial, sans-serif';
    })() : null;
    const theme={placeholderColor:placeholderColor(editor,unmuted),fontFamily:geminiFont||unmuted.fontFamily,
      fontSize:unmuted.fontSize,lineHeight:unmuted.lineHeight,fontWeight:unmuted.fontWeight,
      letterSpacing:unmuted.letterSpacing,textAlign:unmuted.textAlign};
    if(temporarilyMuted)editor.classList.add(nativeMuteClass);
    const actionGood=ar && ar.width>=26 && ar.width<=90 && ar.height>=26 && ar.height<=90;
    const size=actionGood?ar.width:36;
    const ax=actionGood?ar.left:cr.right-size-9;
    const ay=actionGood?ar.top:cr.bottom-size-7;
    const switchWidth=Math.max(113,toggle.getBoundingClientRect().width||113);
    // Align the toggle to the visible rounded right edge of Claude's composer.
    const tx=Math.max(4,Math.min(innerWidth-switchWidth-4,cr.right-switchWidth));
    const toggleHeight=toggle.getBoundingClientRect().height||28;
    // The pill now touches (slightly overlaps) Claude's top composer border.
    const ty=Math.max(0,Math.round(cr.top-(expandPreview?previewRise:0)-toggleHeight+1));
    const state=JSON.stringify({area,bg,fg,tx,ty,ax,ay,size,enabled,hasText,imageCount:privateImages.length,expandPreview,placeholder:theme.fontSize});
    if(state!==lastLayout){
      Object.assign(root.style,{left:area.left+'px',top:area.top+'px',width:area.width+'px',height:area.height+'px',display:''});
      root.style.setProperty('--bg',bg);root.style.setProperty('--fg',fg);
      Object.assign(toggle.style,{left:tx+'px',top:ty+'px'});
      Object.assign(sendButton.style,{left:ax+'px',top:ay+'px',width:size+'px',height:(actionGood?ar.height:size)+'px'});
      Object.assign(notice.style,{left:Math.max(6,Math.min(innerWidth-370,cr.left+8))+'px',top:Math.max(4,cr.top-53)+'px'});
      const actionStyle=hostAction?getComputedStyle(hostAction):null;
      // Screenshot-like return arrow: preserve Claude's native action surface
      // instead of drawing a separate filled circular up-arrow button.
      root.style.setProperty('--send-bg',isOpaqueColor(actionStyle?.backgroundColor)?actionStyle.backgroundColor:bg);
      root.style.setProperty('--send-fg',actionStyle?.color||fg);
      emit({type:'INCOGNIX_THEME',fg,bg,placeholderColor:theme.placeholderColor,placeholder:editor.getAttribute('data-placeholder')||editor.getAttribute('aria-placeholder')||(site==='gemini'?'Ask Gemini':'Ask anything'),fontFamily:theme.fontFamily,fontSize:theme.fontSize,lineHeight:theme.lineHeight,fontWeight:theme.fontWeight,letterSpacing:theme.letterSpacing,textAlign:theme.textAlign});
      lastLayout=state;
    }
    iframe.hidden=!enabled;
    positionPrivateVoice();
    positionImagesPanel(cr);
    toggle.setAttribute('aria-pressed',String(enabled));toggle.lastElementChild.textContent='Incognix '+(enabled?'ON':'OFF');
    // A queued private image is sendable even when the text field is empty.
    // Only an entirely empty Incognix composer leaves native Voice Mode visible.
    sendButton.hidden=!enabled||sendPending||(!hasText && !privateImages.length)||!Number.isFinite(ax)||!Number.isFinite(ay);
    // Always put the private composer (including the fixed iframe and toggle)
    // behind an active Claude modal. A z-index alone is insufficient because
    // our extension root intentionally sits above the normal Claude composer.
    const modal=visibleModal();
    root.style.display=modal?'none':'';
    if(!slashMenu.hidden){const fr=rect(iframe),c=rect(composer);if(fr&&c){const h=Math.min(260,slashOptions.length*48+18);slashMenu.style.left=Math.max(8,Math.min(innerWidth-245,fr.left))+'px';slashMenu.style.top=Math.max(8,Math.min(innerHeight-h-8,c.top-h-8))+'px';}}
  }
  function schedule(){if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;render();});}
  function positionImagesPanel(cr){
    if(!imagesPanel)return;
    imagesPanel.hidden=!enabled||!privateImages.length||sendPending;
    if(imagesPanel.hidden)return;
    // Claude's native composer expands vertically when attachments are added.
    // These images are deliberately NOT in Claude yet, so paint the upper
    // expanded portion privately without modifying Claude's DOM or uploader.
    const compact=cr.height<135;
    const top=compact?Math.max(4,cr.top-(site==='gemini'?166:180)):cr.top+8;
    Object.assign(imagesPanel.style,{
      left:Math.max(4,cr.left)+'px',top:top+'px',
      width:Math.max(160,cr.width)+'px',
      height:compact?(cr.top-top+13)+'px':'145px',
      padding:'12px',
      border:compact?'1px solid #8883':'0',
      borderBottom:'0',
      borderRadius:compact?'15px 15px 0 0':'0',
      // Exactly the same color as the native composer and private textarea.
      background:'var(--bg)',
      boxShadow:compact?'0 -1px 2px #0001':'none'
    });
  }
  function renderPrivateImages(){
    if(!imagesPanel)return;
    imagesPanel.replaceChildren();
    for(const item of privateImages){
      const card=document.createElement('div');card.className='image-card';
      const img=document.createElement('img');img.src=item.url;img.alt='Private image preview';
      const label=document.createElement('span');label.className='filename';label.textContent=item.file.name||'Image';
      const remove=document.createElement('button');remove.textContent='×';
      remove.type='button';remove.title='Remove private image';remove.addEventListener('click',()=>{
        privateImages=privateImages.filter(p=>p!==item);URL.revokeObjectURL(item.url);
        renderPrivateImages();schedule();
      });
      card.append(img,label,remove);imagesPanel.appendChild(card);
    }
    imagesPanel.hidden=!enabled||!privateImages.length||sendPending;
    schedule();
  }
  // Claude's upload window is not guaranteed to have aria-modal="true".
  // Treat visible dialogs of any supported shape as top-level modal UI. This
  // also keeps Incognix from painting over file pickers and confirmation dialogs.
  const dialogSelectors='[role="dialog"], [aria-modal="true"], dialog[open], [data-radix-dialog-content], [data-slot="dialog-content"]';
  function visibleDialog(el){
    if(!el?.isConnected || root?.contains(el))return false;
    const r=rect(el);
    if(!r || r.width<190 || r.height<130 || r.bottom<=0 || r.top>=innerHeight)return false;
    const cs=getComputedStyle(el);
    if(cs.display==='none'||cs.visibility==='hidden'||Number(cs.opacity)<.08 ||
      el.getAttribute('data-state')==='closed')return false;
    for(let p=el.parentElement;p && p!==document.documentElement;p=p.parentElement){
      const st=getComputedStyle(p);
      if(st.display==='none'||st.visibility==='hidden')return false;
    }
    return true;
  }
  function uploadDialogFromTitle(){
    // Fallback for Claude's non-semantic upload overlay. Find the *actual*
    // title text, then locate its centered enclosing panel (not the body or
    // the full-screen backdrop). This avoids broad, page-wide text matches.
    if(!document.body)return null;
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let textNode,examined=0;
    while((textNode=walker.nextNode()) && ++examined<16000){
      if(!/^upload or add files$/i.test((textNode.nodeValue||'').trim()))continue;
      for(let panel=textNode.parentElement;panel && panel!==document.body;panel=panel.parentElement){
        if(!visibleDialog(panel))continue;
        const r=rect(panel);
        if(r.width>Math.min(1100,innerWidth*.96) || r.height>innerHeight*.96)continue;
        if(Math.abs((r.left+r.right)/2-innerWidth/2)>innerWidth*.35)continue;
        if(!/choose files|drag files or photos/i.test(panel.textContent||''))continue;
        const buttons=[...panel.querySelectorAll('button')];
        // The complete upload panel has both Choose files and Close controls.
        if(buttons.length>=2)return panel;
      }
    }
    return null;
  }
  function visibleModal(){
    const semantic=[...document.querySelectorAll(dialogSelectors)].find(visibleDialog);
    return semantic || uploadDialogFromTitle();
  }
  function visibleMenu(){
    return [...document.querySelectorAll('[role="menu"], [data-radix-popper-content-wrapper], [data-slot="dropdown-menu-content"]')]
      .find(el=>visibleDialog(el) || (()=>{ const r=rect(el); const cs=getComputedStyle(el); return !!r && r.width>100 && r.height>40 && cs.display!=='none' && cs.visibility!=='hidden' && Number(cs.opacity||1)>.05; })());
  }
  function activeUploadDialog(){
    const uploadPattern=/upload or add files|drag files or photos|choose files|upload files|upload files|upload images|upload photos|upload files from drive|upload files to gemini|add from drive|more uploads/i;
    const semantic=[...document.querySelectorAll(dialogSelectors)].find(d=>
      visibleDialog(d) && uploadPattern.test(d.textContent||''));
    if(semantic)return semantic;
    const titled=uploadDialogFromTitle();
    if(titled)return titled;
    const menus=[...document.querySelectorAll('[role="menu"], [data-radix-popper-content-wrapper], [data-slot="dropdown-menu-content"]')]
      .filter(el=>{
        const r=rect(el), cs=getComputedStyle(el);
        const visible=(visibleDialog(el) || (!!r && r.width>100 && r.height>40 && cs.display!=='none' && cs.visibility!=='hidden' && Number(cs.opacity||1)>.05));
        return visible && uploadPattern.test(el.textContent||'');
      });
    return menus.at(-1)||null;
  }
  // Claude normally dismisses its upload modal in its React file-change
  // handler. We block that handler to prevent an early upload, so we must
  // explicitly dismiss just this upload UI after saving the File objects.
  function dismissCapturedUploadDialog(){
    const dialog=activeUploadDialog();
    if(!dialog)return;
    const buttons=[...dialog.querySelectorAll('button')];
    const labeled=buttons.find(b=>/^(close|close dialog|dismiss|cancel|×|✕|x)$/i.test(
      [b.getAttribute('aria-label'),b.getAttribute('title'),b.textContent].filter(Boolean).join(' ').trim()));
    const dr=rect(dialog);
    const upperRight=buttons.filter(b=>{
      const r=rect(b);
      return r?.width>=12 && r.width<=64 && r.height>=12 && r.height<=64 &&
        r.right>dr.right-115 && r.top<dr.top+75;
    }).sort((a,b)=>rect(b).right-rect(a).right)[0];
    const close=labeled||upperRight;
    if(close){close.click();schedule();setTimeout(schedule,120);return;}
    if(dialog instanceof HTMLDialogElement){dialog.close();schedule();setTimeout(schedule,120);return;}
    const active=document.activeElement;
    const target=dialog.contains(active)?active:dialog;
    // Gemini's picker/menu often has no close button, but it collapses on Escape.
    for(let i=0;i<2;i++)target.dispatchEvent(new KeyboardEvent('keydown',{
      key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true
    }));
    setTimeout(()=>{
      if(!dialog.isConnected)return;
      const latest=activeUploadDialog();
      if(latest!==dialog && latest?.contains?.(dialog))return;
      if(latest===dialog){
        document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,clientX:8,clientY:8}));
        document.body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,clientX:8,clientY:8}));
        document.body.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:8,clientY:8}));
      }
      schedule();
    },60);
    schedule();
  }
  function closeUploadDialogSoon(){
    // A file input can fire input AND change; defer until both have been
    // captured. The File objects are already stored in privateImages.
    setTimeout(dismissCapturedUploadDialog,0);
    setTimeout(dismissCapturedUploadDialog,180);
    setTimeout(dismissCapturedUploadDialog,420);
  }
  function addPrivateImages(files){
    let added=0,ignored=0;
    for(const f of Array.from(files||[])){
      if(!(f instanceof File) || !f.type.startsWith('image/') || !f.size || f.size>imageMaxBytes || privateImages.length>=maxImages){ignored++;continue;}
      const url=URL.createObjectURL(f);
      privateImages.push({file:f,url});added++;
    }
    if(ignored)showNotice('Only images up to 20 MB (maximum 8) can be kept privately in this build.');
    if(added){renderPrivateImages();showNotice('');closeUploadDialogSoon();}
    return !!added;
  }
  function clearPrivateImages(){
    privateImages.forEach(x=>URL.revokeObjectURL(x.url));privateImages=[];renderPrivateImages();
  }
  function voiceCandidates(){
    if(!composer)return [null,null];
    const cr=rect(composer);
    const right=buttonsInComposer().filter(b=>{
      const r=rect(b);
      return r.left>cr.left+cr.width*.58 &&
        !/attach|upload|add files|more options|tools|model|select/i.test(
          [b.getAttribute('aria-label'),b.getAttribute('title'),b.getAttribute('data-testid')].join(' '));
    }).sort((a,b)=>rect(a).left-rect(b).left);
    let mic=right.find(isMicControl)||null;
    const voice=right.filter(isVoiceControl).filter(b=>b!==mic).at(-1)||null;
    const main=voice || right.at(-1)||null;
    // A sole microphone does not have a separate Voice Mode. It is handled
    // by private dictation while empty and replaced by Send when text exists.
    if(mic===main && right.length>=2)mic=right.at(-2);
    return [mic,main];
  }
  function positionPrivateVoice(){
    const mic=enabled?voiceCandidates()[0]:null;
    const b=privateVoiceButtons[0];
    if(!b)return;
    const r=rect(mic);
    b.hidden=!enabled||!r||!mic;
    if(!b.hidden)Object.assign(b.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
    b.classList.toggle('active',listening);
  }
  function stopDictation(){
    // Invalidate this session before stopping: Chrome may still dispatch a
    // buffered final transcript after SpeechRecognition.stop() returns.
    const old=recognition;
    recognition=null;
    listening=false;
    if(old){try{old.abort();}catch(_){try{old.stop();}catch(__){}}}
    privateVoiceButtons.forEach(b=>b.classList.remove('active'));
    schedule();
  }
  function toggleDictation(){
    if(!enabled)return;
    if(listening){stopDictation();showNotice('Private dictation stopped');return;}
    const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Speech){showNotice('Private dictation is not supported in this Chrome context. '+(site==='gemini'?'Gemini':'Claude')+' microphone was not activated.');return;}
    try{
      recognition=new Speech();recognition.lang=document.documentElement.lang||'en-IN';
      recognition.continuous=true;recognition.interimResults=false;
      const session=recognition;
      recognition.onresult=e=>{
        // Do not append a late speech transcript after manual typing stopped
        // the session. Dictation may use a remote browser speech service.
        if(!enabled || !listening || recognition!==session)return;
        let text='';
        for(let i=e.resultIndex;i<e.results.length;i++)if(e.results[i].isFinal)text+=e.results[i][0].transcript+' ';
        if(text)emit({type:'INCOGNIX_APPEND_TEXT',text});
      };
      recognition.onerror=e=>{
        if(recognition!==session)return;
        recognition=null;listening=false;
        showNotice('Private dictation error: '+(e.error||'unknown'));schedule();
      };
      recognition.onend=()=>{
        if(recognition!==session)return;
        recognition=null;listening=false;schedule();
      };
      recognition.start();listening=true;schedule();
      showNotice('Incognix dictation active. Audio may be processed by your browser speech provider, not '+(site==='gemini'?'Gemini':'Claude')+'.');
    }catch(err){listening=false;showNotice('Could not start private dictation: '+err.message);}
  }
  function isEditorTarget(target){return !!editor?.isConnected && target instanceof Node && (target===editor||editor.contains(target));}
  function focusPrivate(){if(!enabled||injecting)return;iframe?.focus();emit({type:'INCOGNIX_FOCUS'});}
  document.addEventListener('pointerdown',e=>{
    const btn=e.target instanceof Element ? e.target.closest('button') : null;
    if(enabled && !delivering && btn && composer?.contains(btn)){
      const [mic,main]=voiceCandidates();
      if(btn===mic){
        // Mic is intercepted by its private overlay; a native click must not
        // insert a dictation transcript into Claude's hidden editor.
        e.preventDefault();e.stopImmediatePropagation();return;
      }
      if(btn===main && !hasText && !privateImages.length){
        // Native Voice Mode remains Claude-controlled on an empty private draft.
        voiceControlFocusUntil=Date.now()+4000;
        return;
      }
    }
    if(!enabled||injecting||delivering||!isEditorTarget(e.target))return;
    e.preventDefault();e.stopImmediatePropagation();focusPrivate();
  },true);
  document.addEventListener('focusin',e=>{
    if(!enabled||injecting||delivering||!isEditorTarget(e.target))return;
    if(Date.now()<voiceControlFocusUntil)return;
    editor.blur();focusPrivate();
  },true);
  // Stop native attachment ingestion while ON. React typically listens for
  // change/input at its root, so document-capture runs before its uploader.
  for(const kind of ['input','change'])document.addEventListener(kind,e=>{
    if(!enabled||transferringImages||!(e.target instanceof HTMLInputElement)||e.target.type!=='file')return;
    if(e.target.files?.length){
      privateImagePicker=e.target;addPrivateImages(e.target.files);
      // Avoid a subsequent event exposing this FileList to Claude.
      try{e.target.value='';}catch(_){}
    }
    e.preventDefault();e.stopImmediatePropagation();
  },true);
  document.addEventListener('drop',e=>{
    if(!enabled||transferringImages||!composer||!e.dataTransfer?.files?.length)return;
    if(e.target instanceof Node && (composer.contains(e.target)||root.contains(e.target))){
      e.preventDefault();e.stopImmediatePropagation();addPrivateImages(e.dataTransfer.files);focusPrivate();
    }
  },true);
  document.addEventListener('paste',e=>{
    if(!enabled||injecting||delivering||!composer||!e.clipboardData)return;
    if(!(e.target instanceof Node) || !(composer.contains(e.target)||root.contains(e.target)))return;
    const fileItems=[...e.clipboardData.items].filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);
    if(fileItems.length){e.preventDefault();e.stopImmediatePropagation();addPrivateImages(fileItems);focusPrivate();return;}
    if(isEditorTarget(e.target)){
      e.preventDefault();e.stopImmediatePropagation();
      const t=e.clipboardData.getData('text/plain');if(t)emit({type:'INCOGNIX_APPEND_TEXT',text:t});
      focusPrivate();
    }
  },true);
  for(const type of ['beforeinput','paste','drop'])document.addEventListener(type,e=>{
    if(!enabled||injecting||delivering||!isEditorTarget(e.target))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(type==='beforeinput' && typeof e.data==='string' && e.data && /insertText|insertFromDictation|insertReplacementText/i.test(e.inputType||''))
      emit({type:'INCOGNIX_APPEND_TEXT',text:e.data});
    focusPrivate();
  },true);
  // Native voice may bypass beforeinput and mutate the editor directly. This
  // recovery path is deliberately best-effort, NOT a local privacy guarantee.
  document.addEventListener('input',e=>{
    if(!enabled||injecting||delivering||!isEditorTarget(e.target))return;
    const leaked=hostText(editor);
    if(leaked){
      emit({type:'INCOGNIX_APPEND_TEXT',text:leaked});
      writeHost(editor,'');
      showNotice(provider+' inserted text outside Incognix; moved the transcript into your private editor.');
    }
  },true);
  document.addEventListener('click',e=>{
    if(!enabled||injecting||delivering||!editor?.isConnected)return;
    const button=e.target instanceof Element?e.target.closest('button'):null;
    if(button && composer?.contains(button) && button===voiceCandidates()[0]){
      e.preventDefault();e.stopImmediatePropagation();toggleDictation();return;
    }
    // Do not intercept the far-right native voice-mode button with an empty
    // private draft. It should run Claude's own voice-mode click handler.
    if(button && composer?.contains(button) && button===voiceCandidates()[1] && !hasText && !privateImages.length){
      voiceControlFocusUntil=Date.now()+4000;
      return;
    }
    // If a queued image is the only content, the rightmost control is our
    // Send action, not native Voice Mode. The visual overlay handles pointer
    // clicks; this fallback also covers accessibility/programmatic clicks.
    if(button && composer?.contains(button) && button===voiceCandidates()[1] && !hasText && privateImages.length){
      e.preventDefault();e.stopImmediatePropagation();requestPrivateSend();return;
    }
    // Intercept ONLY an identified native Submit control. The rightmost button
    // is often Claude's voice-note button, and MUST remain fully native.
    const submit=findSend();
    if(!submit || !(submit===e.target||submit.contains(e.target)))return;
    if(!hasText){
      // Preserve attachment-only native sending, but never send a stray hidden
      // text draft accidentally while the private composer is enabled.
      if(!normalized(hostText(editor)))return;
      e.preventDefault();e.stopImmediatePropagation();
      focusPrivate();return;
    }
    e.preventDefault();e.stopImmediatePropagation();
    emit({type:'INCOGNIX_REQUEST_SEND'});
  },true);
  document.addEventListener('keydown',e=>{
    if(!enabled||injecting||delivering||!isEditorTarget(e.target))return;
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
      e.preventDefault();e.stopImmediatePropagation();
      if(hasText || privateImages.length)requestPrivateSend();
      else focusPrivate();
    }
  },true);
  function hostText(el){
    if(!el)return '';
    if(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)return (el.value||'').replace(/\r/g,'').trimEnd();
    return (el.innerText??el.textContent??'').replace(/\r/g,'').trimEnd();
  }
  function writeHost(el,text){
    if(!el?.isConnected)return false;
    if(normalized(hostText(el))===normalized(text))return true;
    injecting=true;
    let observedInput=false;
    const onInput=()=>{observedInput=true;};
    el.addEventListener('input',onInput,true);
    try{
      el.focus();
      if(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement){
        // React-backed plain textarea: use the native setter for state tracking.
        const setter=Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(el),'value')?.set;
        if(!setter)return false;
        setter.call(el,text);
        el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
        return observedInput && normalized(hostText(el))===normalized(text);
      }
      const selection=window.getSelection(),range=document.createRange();
      range.selectNodeContents(el);selection.removeAllRanges();selection.addRange(range);
      const success=text ? document.execCommand('insertText',false,text)
        : document.execCommand('delete',false,null);
      // Avoid direct textContent mutation: that leaves React/Quill/ProseMirror
      // internal state stale and can send attachments without captions.
      return !!success && observedInput && normalized(hostText(el))===normalized(text);
    }catch(_){return false;}
    finally{el.removeEventListener('input',onInput,true);injecting=false;}
  }
  // Claude's user-message testid is nested in the message bubble (not the turn).
  // Rely on a new posted user message first; do not clear the draft simply
  // because clicking Send or putting text in ProseMirror succeeded.
  const USER_SELECTORS=site==='chatgpt' ? [
    '[data-message-author-role="user"]',
    '[data-testid="user-message"]',
    '[data-role="user"]'
  ] : [
    'user-query .query-text',
    'user-query',
    '.user-query',
    '.conversation-turn-user',
    '[data-message-author="user"]'
  ];
  function userMessages(){
    for(const selector of USER_SELECTORS){
      const nodes=[...document.querySelectorAll(selector)].filter(n=>
        !composer?.contains(n) && !root?.contains(n) && n.isConnected
      );
      if(nodes.length)return nodes;
    }
    return [];
  }
  function normalized(text){return (text||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();}
  function postedTextLeaves(){
    // Gemini can render a user query without the historical `user-query` tag.
    // Read only text LEAVES outside composer and Incognix (never their parent
    // containers, otherwise an entire page can appear to include the draft).
    const main=document.querySelector('main')||document.body;
    return [...main.querySelectorAll('p,span,div,article,[data-testid]')].filter(el=>{
      if(!el.isConnected || composer?.contains(el) || root?.contains(el) || el.querySelector('p,span,div,article'))return false;
      const r=rect(el);
      return r && r.width>5 && r.height>4 && r.height<230 && r.top>=0 && r.top<innerHeight;
    });
  }
  function seenUserMessages(){
    return {users:new Map(userMessages().map(el=>[el,normalized(el.innerText||el.textContent)])),
      leaves:new Map(postedTextLeaves().map(el=>[el,normalized(el.textContent||'')]))};
  }
  function newPostedMessage(baseline,text){
    const expected=normalized(text);
    if(!expected)return false;
    const posted=userMessages().find(el=>{
      const value=normalized(el.innerText||el.textContent);
      return (value===expected || value.includes(expected)) && baseline.users.get(el)!==value;
    });
    if(posted)return posted;
    // More conservative fallback for a DOM change: require a NEW exact-match
    // leaf in the conversation outside all compose/popup controls.
    return postedTextLeaves().find(el=>{
      const value=normalized(el.textContent||'');
      return value===expected && baseline.leaves.get(el)!==value;
    })||null;
  }
  function assistantState(){
    const nodes=site==='chatgpt'
      ? '[data-message-author-role="assistant"], [data-testid="assistant-message"], .agent-turn'
      : 'model-response, .model-response-text, [data-message-author="model"]';
    const assistant=document.querySelectorAll(nodes).length;
    const working=[...document.querySelectorAll('button[aria-label]')].some(b=>
      /stop (generating|response|generation)|stop responding/i.test(b.getAttribute('aria-label')||''));
    return {assistant,working};
  }
  function hasComposerAttachment(el){
    // Count VISIBLE attachment previews only; the attach-button DOM and
    // hidden image templates must not be mistaken for uploaded images.
    const host=el.closest('form')||composer||el.parentElement;
    if(!host)return false;
    const markers=[
      '[data-testid*="attachment-preview" i]',
      '[data-testid*="upload-preview" i]',
      '[data-testid*="uploaded-file" i]',
      '[data-testid*="file-attachment" i]',
      '[data-testid*="file-chip" i]',
      '[aria-label*="remove attachment" i]',
      '[aria-label*="remove image" i]',
      '[aria-label*="remove file" i]',
      'img[src^="blob:"]','img[src^="data:"]'
    ].join(',');
    return [...host.querySelectorAll(markers)].some(n=>{
      const r=rect(n);
      if(r.width<4 || r.height<4)return false;
      for(let p=n;p && p!==host.parentElement;p=p.parentElement){
        const cs=getComputedStyle(p);
        if(cs.display==='none'||cs.visibility==='hidden'||cs.opacity==='0')return false;
      }
      return true;
    });
  }
  function uploadingAttachment(el){
    const host=el.closest('form')||composer;
    if(!host)return false;
    return [...host.querySelectorAll('[role="progressbar"], [aria-label*="uploading" i], [data-testid*="uploading" i]')]
      .some(n=>{const r=rect(n);return r.width>3 && r.height>3 && getComputedStyle(n).display!=='none';});
  }
  function findConnectedFileInput(){
    const candidates=[...document.querySelectorAll('input[type="file"]')];
    // Prefer the selected composer’s own input; avoid picking a profile/avatar
    // upload field elsewhere on ChatGPT or Gemini.
    const local=candidates.filter(i=>composer?.contains(i));
    const usable=local.length?local:candidates;
    return usable.find(i=>/image|\*/i.test(i.accept||'')) ||
      usable.find(i=>!i.accept) || usable[0] || null;
  }
  function findAttachTrigger(){
    const buttons=buttonsInComposer();
    const byName=buttons.find(b=>/attach|upload|add files|add content|add photo|add image|add attachment|insert image/i.test(
      [b.getAttribute('aria-label'),b.getAttribute('title'),b.getAttribute('data-testid')].filter(Boolean).join(' ')));
    if(byName)return byName;
    // In Claude the attachment '+' is typically the leftmost small control.
    const cr=rect(composer);
    return buttons.filter(b=>{const r=rect(b);return r.left<cr.left+cr.width*.22;})
      .sort((a,b)=>rect(a).left-rect(b).left)[0]||null;
  }
  async function pickerForDelivery(){
    if(privateImagePicker?.isConnected)return privateImagePicker;
    let input=findConnectedFileInput();
    if(input)return input;
    const attach=findAttachTrigger();
    if(!attach)return null;
    // Reopen the uploader just for authorized delivery. The picker that
    // captured the original file may have unmounted when its modal closed.
    attach.click();
    for(let i=0;i<24;i++){
      await wait(100);
      input=findConnectedFileInput();
      if(input)return input;
      // Some layouts open a menu before the actual upload dialog.
      if(i===4){
        const item=[...document.querySelectorAll('[role="menuitem"], [role="option"], button')].find(el=>
          !composer?.contains(el) && /upload (files|images|photos)|choose files|add files/i.test(el.textContent||''));
        item?.click();
      }
    }
    return null;
  }
  async function deliver(text, originalText, map, displayText=''){
    if(delivering)return;
    if(!enabled){emit({type:'INCOGNIX_DELIVERY_RESULT',ok:false,message:'Incognix is OFF; private text was not sent'});return;}
    if(!text?.trim() && !privateImages.length){
      emit({type:'INCOGNIX_DELIVERY_RESULT',ok:false,message:'Nothing to send'});return;
    }
    if(map&&typeof map==='object')Object.assign(activePlaceholderMap,map);
    delivering=true;
    slashQuery=null;updateSlashMenu();
    const report=(ok,message='')=>{
      sendPending=false;
      renderPrivateImages();schedule();
      if(!ok)showNotice(message||'Message could not be confirmed');
      else showNotice('');
      emit({type:'INCOGNIX_DELIVERY_RESULT',ok,message});
    };
    try{
      const original=findEditor();
      if(!original)throw Error(provider+' editor is unavailable');
      const baseline=seenUserMessages();
      const assistantBefore=assistantState();
      const originalPath=location.pathname;
      const imagesBeingSent=[...privateImages];
      let postedSection=null;
      let withAttachments=imagesBeingSent.length>0||hasComposerAttachment(original);
      if(imagesBeingSent.length){
        // Select images only NOW, after explicit Send. Before this point the
        // File objects and previews have never entered Claude's uploader.
        const input=await pickerForDelivery();
        if(!input)throw Error(provider+' image picker not available. Private images and message were NOT sent.');
        const dt=new DataTransfer();imagesBeingSent.forEach(x=>dt.items.add(x.file));
        transferringImages=true;
        try{
          input.files=dt.files;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          input.dispatchEvent(new Event('change',{bubbles:true}));
        }finally{transferringImages=false;}
        // Wait for Claude's own attachment preview/state to appear. If it does
        // not appear, NEVER send only text nor silently lose the image.
        let staged=false;
        for(let k=0;k<150;k++){
          if(hasComposerAttachment(original)){staged=true;break;}
          await wait(100);
        }
        if(!staged)throw Error(provider+' did not register the queued image. Draft and private preview retained.');
        dismissCapturedUploadDialog();
        // If Claude exposes an upload-progress marker, do not click Send while
        // the file is still uploading. Hidden image templates are ignored.
        for(let k=0;k<120 && uploadingAttachment(original);k++)await wait(100);
        if(uploadingAttachment(original))
          throw Error('Image upload still in progress. Send cancelled; private draft retained.');
        await wait(450);
      }
      // Stage private text LAST, after upload state has been established.
      // The native ProseMirror model must observe input, not only DOM markup.
      if(text?.trim()){
        if(!writeHost(original,text))throw Error(provider+' did not accept private text. Send cancelled; check staged image in '+provider+'.');
        await wait(350);
        if(normalized(hostText(original))!==normalized(text))
          throw Error(provider+' replaced the text while staging images. Send cancelled.');
      }else if(normalized(hostText(original))){
        // Never include any stale OFF-mode draft in an image-only send.
        if(!writeHost(original,''))throw Error('Could not clear '+(site==='gemini'?'Gemini’s':'Claude’s')+' native draft before sending the image.');
      }
      let button=null;
      for(let i=0;i<32;i++){
        if(!enabled)throw Error('Incognix switched off');
        if(!original.isConnected)throw Error(provider+' composer changed before submission');
        button=findSend();
        if(normalized(hostText(original))===normalized(text) && button && !button.disabled && button.getAttribute('aria-disabled')!=='true')break;
        if(normalized(hostText(original))!==normalized(text)){
          if(!writeHost(original,text))break;
        }
        await wait(100);
      }
      if(normalized(hostText(original))!==normalized(text))throw Error(provider+' input did not match the private draft. Nothing sent.');
      if(!button||button.disabled||button.getAttribute('aria-disabled')==='true')throw Error(provider+' Send was not ready. Nothing sent.');
      // Stop only our own interception during the authorized native click.
      // The user has explicitly submitted Incognix text, and ProseMirror now
      // holds that exact text; the OFF draft is stored separately.
      button.click();
      let confirmed=false;
      for(let i=0;i<110;i++){
        await wait(100);
        if(text?.trim()){
          const posted=newPostedMessage(baseline,text);
          if(posted){postedSection=posted;confirmed=true;break;}
        }
        if(!text?.trim() && imagesBeingSent.length && userMessages().some(el=>!baseline.users.has(el))){
          confirmed=true;break;
        }
        // Fallback if Claude changes user-message selectors: require BOTH
        // an emptied composer and clear evidence Claude began responding.
        const current=findEditor();
        const cleared=(!original.isConnected || !hostText(original)) &&
          (!current || !hostText(current));
        const after=assistantState();
        const responseStarted=after.assistant>assistantBefore.assistant ||
          (!assistantBefore.working && after.working);
        // With a file/image attached, Claude may respond even if it sent ONLY
        // that attachment. Do not clear the user's unsent private text unless
        // the newly posted user message actually includes it.
        if((!withAttachments || (!text?.trim() && imagesBeingSent.length && !hasComposerAttachment(original))) && cleared && responseStarted){
          confirmed=true;break;
        }
        // On brand new chats, Claude changes from /new to /chat/<id> and
        // replaces the composer. Use this only when the editor is empty.
        if(i>5 && originalPath!==location.pathname &&
          (site==='chatgpt'?/^\/c\//.test(location.pathname):/^\/app\//.test(location.pathname)) && cleared && (!withAttachments || (!text?.trim() && imagesBeingSent.length && !hasComposerAttachment(original)))){confirmed=true;break;}
      }
      if(!confirmed)throw Error(withAttachments && text?.trim()
        ? provider+' did not confirm that your TEXT accompanied the attachment. Draft kept; check the chat before retrying.'
        : provider+' did not confirm image delivery. Private image retained; check the chat before retrying.');
      // Clean up any obsolete native ProseMirror draft left by a route change.
      // The private iframe then receives confirmation and clears its own draft.
      for(const el of [original,findEditor()]){
        if(el?.isConnected && normalized(hostText(el))===normalized(text)){
          writeHost(el,'');
        }
      }
      if(imagesBeingSent.length){
        for(const item of imagesBeingSent){
          const ix=privateImages.indexOf(item);
          if(ix!==-1){privateImages.splice(ix,1);URL.revokeObjectURL(item.url);}
        }
        renderPrivateImages();
      }
      if(site==='chatgpt'){
        const latest=postedSection?.isConnected?postedSection:
          userMessages().find(el=>!baseline.users.has(el)&&normalized(el.innerText||el.textContent).includes(normalized(text)));
        if(latest){
          postedSection=latest;
          // A newly posted message can appear directly against the fixed
          // composer. Align it inside the conversation rather than the bar.
          const scroller=(()=>{for(let n=latest.parentElement;n;n=n.parentElement){const st=getComputedStyle(n);if(/auto|scroll/.test(st.overflowY)&&n.scrollHeight>n.clientHeight+20)return n;}return null;})();
          if(scroller){const box=rect(latest),sr=rect(scroller);if(box&&sr&&box.bottom>sr.bottom-65){scroller.scrollTop+=Math.min(130,box.bottom-sr.bottom+120);}}
        }
      }
      report(true);
      // Preserve the exact user-authored draft in extension-isolated memory.
      // The provider still receives `text` (sanitized + internal protocol note).
      // The local mirror paints `originalText` over that provider-owned text.
      if(text?.trim() && typeof originalText==='string' && originalText.trim()){
        rememberPrivateSentText(originalText,displayText,postedSection);
      }
      if(map&&typeof map==='object')Object.assign(activePlaceholderMap,map);
      // Immediately restore placeholders in the user's posted prompt on screen
      restoreAllPlaceholdersInPage(activePlaceholderMap);
      setTimeout(()=>restoreAllPlaceholdersInPage(activePlaceholderMap),200);
      setTimeout(()=>restoreAllPlaceholdersInPage(activePlaceholderMap),600);
      setTimeout(()=>restoreAllPlaceholdersInPage(activePlaceholderMap),1200);
      // Kick off response watcher so we can restore placeholders once the AI replies.
      watchForAssistantReply(assistantBefore.assistant);
    }catch(e){report(false,e.message||'Unable to send');}
    finally{delivering=false;schedule();}
  }
  window.addEventListener('message',e=>{
    if(e.source!==iframe?.contentWindow||e.origin!==extensionOrigin||e.data?.nonce!==nonce)return;
    if(e.data.type==='INCOGNIX_READY'){ready=true;lastLayout='';render();}
    if(e.data.type==='INCOGNIX_PIPELINE_UI'){
      // Only failures are actionable. Normal statuses are intentionally silent.
      if(e.data.isError && e.data.message)showNotice(String(e.data.message).slice(0,180));
    }
    if(e.data.type==='INCOGNIX_DRAFT_STATE'){hasText=!!e.data.hasText;if(!hasText)showNotice('');schedule();}
    if(e.data.type==='INCOGNIX_MANUAL_EDIT' && enabled && listening){stopDictation();showNotice('');}
    if(e.data.type==='INCOGNIX_SLASH_QUERY'){slashQuery=e.data.query===null?null:String(e.data.query||'').slice(0,32);slashSelected=0;updateSlashMenu();}
    if(e.data.type==='INCOGNIX_SLASH_KEY')processSlashKey(e.data.key);
    if(e.data.type==='INCOGNIX_PROCESSING'){
      processing=!!e.data.busy;
      if(processing){sendPending=true;renderPrivateImages();schedule();}
      else if(sendPending && !delivering){ // local processor failed before reaching native Send
        sendPending=false;renderPrivateImages();schedule();
      }
    }
    if(e.data.type==='INCOGNIX_ADD_FILES' && enabled) addPrivateImages(e.data.files);
    if(e.data.type==='INCOGNIX_REQUEST_REMOVE_IMAGES' && enabled)clearPrivateImages();
    if(e.data.type==='INCOGNIX_REQUEST_SEND_EMPTY' && enabled && privateImages.length)requestPrivateSend();
  });
  // Sensitive review/delivery data travels through extension messaging,
  // NEVER through window.postMessage (observable by the provider page).
  chrome.runtime.onMessage.addListener((msg)=>{
    if(msg?.type==='INCOGNIX_SECURE_REVIEW'){
      showSecureApproval(msg.requestId);
    }
    if(msg?.type==='INCOGNIX_SECURE_SUBMIT'){
      if(msg.map&&typeof msg.map==='object')Object.assign(activePlaceholderMap,msg.map);
      void deliver(msg.sanitizedText,msg.originalText,msg.map,msg.displayText);
    }
    if(msg?.type==='INCOGNIX_SECURE_RESTORED'){
      if(msg.map&&typeof msg.map==='object')Object.assign(activePlaceholderMap,msg.map);
      restoreAllPlaceholdersInPage(activePlaceholderMap);
      // Restored text stays inside aligned, extension-origin text islands.
      // Do not create a second response box under the assistant output.
      schedulePrivateMirrors();
    }
  });
  // Forward non-sensitive pipeline status to the composer iframe.
  chrome.runtime.onMessage.addListener((msg)=>{
    if(msg?.type==='INCOGNIX_STATUS' && ready && iframe?.contentWindow){
      iframe.contentWindow.postMessage({type:'INCOGNIX_STATUS',nonce,message:msg.message,mode:msg.mode,revision:msg.revision},extensionOrigin);
    }
  });

  // Extension-origin review fetches sensitive data directly from the broker.
  // Host-page messages cannot substitute review items or approve disclosure.
  function showSecureApproval(requestId){
    document.getElementById('incognix-private-review-frame')?.remove();
    const frame=document.createElement('iframe');
    frame.id='incognix-private-review-frame';
    frame.title='Incognix private disclosure review';
    frame.setAttribute('sandbox','allow-scripts allow-same-origin');
    frame.src=chrome.runtime.getURL('review.html')+'?id='+encodeURIComponent(requestId);
    frame.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483647;pointer-events:auto;background:transparent;';
    const listener=event=>{
      if(event.source!==frame.contentWindow||event.origin!==extensionOrigin||event.data?.id!==requestId)return;
      if(event.data.type==='INCOGNIX_REVIEW_DONE'){
        window.removeEventListener('message',listener);
        frame.remove();
      }
    };
    window.addEventListener('message',listener);
    document.documentElement.appendChild(frame);
  }

  // ── Private text islands: same visual message, separate security origin ──
  // The provider gets only placeholders. We mask the matching native text
  // element and render a safe copy with restored text INSIDE a cross-origin
  // extension iframe anchored to exactly that element's rectangle. Neither
  // values nor serialized text are inserted into provider DOM or page messages.
  const activePlaceholderMap={};
  const privateMirrors=new Map();
  // Local opt-in only; fixed labels, no payloads/IDs/capabilities, no telemetry.
  const MIRROR_DIAGNOSTICS=false;
  let mirrorDiagnosticCount=0;
  function mirrorDiagnostic(stage,category='ok'){
    if(MIRROR_DIAGNOSTICS&&mirrorDiagnosticCount++<60)
      console.debug('[Incognix renderer]',stage,category);
  }
  const MIRROR_RETRY_DELAYS=[250,500,1000,2000,4000];
  const sentDrafts=[]; // private browser-process records, never copied into the host page DOM
  const NOTE_MARKER='INCOGNIX_INTERNAL_FORMAT_GUIDE:';
  function authoredPromptTree(originalText){
    return {tag:'div',children:[{text:originalText}]};
  }
  function rememberPrivateSentText(originalText,displayText,section){
    sentDrafts.push({displayText,originalText,section,when:Date.now(),path:location.pathname});
    if(sentDrafts.length>40)sentDrafts.splice(0,sentDrafts.length-40);
  }
  const normalizeDisplayText=value=>String(value||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
  function displayedByProvider(node){
    return normalizeDisplayText(node?.innerText || node?.textContent || '');
  }
  function findSentDraft(section){
    if(!section?.isConnected || !section.textContent?.includes(NOTE_MARKER))return null;
    const candidates=[section,...section.querySelectorAll('div,article,section,p,span,blockquote')];
    for(let i=sentDrafts.length-1;i>=0;i--){
      const draft=sentDrafts[i];
      if(Date.now()-draft.when>3*60*60*1000)continue;
      if(draft.section===section)return draft;
      const expected=normalizeDisplayText(draft.displayText);
      if(expected && candidates.some(candidate=>{
        const full=displayedByProvider(candidate);
        const markerAt=full.lastIndexOf(NOTE_MARKER);
        return markerAt>=0 && normalizeDisplayText(full.slice(0,markerAt))===expected;
      }))return draft;
    }
    return null;
  }
  function sentTextTarget(section,draft){
    // ChatGPT's bubble is usually an inner .whitespace-pre-wrap element;
    // other layouts use a nested div wrapping multiple formatted paragraphs.
    // Prefer the captured posted-message node. Re-rendered/older nodes fall
    // back to an exact sanitized prompt prefix and the appended guide marker.
    const expected=normalizeDisplayText(draft.displayText);
    const sectionIsBound=draft.section===section;
    const candidates=[section,...section.querySelectorAll('div,article,section,p,span,blockquote')];
    const eligible=candidates.filter(el=>{
      if(el.closest?.('#incognix-multisite-root'))return false;
      const text=displayedByProvider(el);
      const markerAt=text.lastIndexOf(NOTE_MARKER);
      const promptPrefix=markerAt<0?'':normalizeDisplayText(text.slice(0,markerAt));
      const matchesPrompt=expected&&promptPrefix===expected;
      if(markerAt<0 || (!matchesPrompt && !(sectionIsBound&&el===section)))return false;
      const r=el.getBoundingClientRect();
      return r.width>15 && r.height>7 && !el.querySelector('button,input,textarea,[contenteditable="true"]');
    });
    // Prefer block-level text containers so shrinking the hidden protocol
    // note genuinely collapses its layout. Inline spans ignore CSS height.
    const inline=el=>/^(inline|contents)/.test(getComputedStyle(el).display)?1:0;
    eligible.sort((a,b)=>inline(a)-inline(b) || displayedByProvider(a).length-displayedByProvider(b).length);
    return eligible[0]||null;
  }
  const tokenPattern=/\[PRIVATE_[A-Z]+_\d+_[0-9A-F]{6}\]/g;
  const allowedTags=new Set(['b','strong','em','i','u','s','del','code','pre','span','p','div','br','a','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','small','mark']);
  const maskStyle=document.createElement('style');
  maskStyle.textContent='.incognix-private-text-mask,.incognix-private-text-mask *{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}';
  document.documentElement.appendChild(maskStyle);
  let mirrorTimer=null;
  let positionQueued=false;
  const ownsToken=value=>{
    tokenPattern.lastIndex=0;
    for(const match of String(value).matchAll(tokenPattern))if(Object.prototype.hasOwnProperty.call(activePlaceholderMap,match[0]))return true;
    return false;
  };
  const restoredValue=value=>String(value).replace(tokenPattern,t=>
    Object.prototype.hasOwnProperty.call(activePlaceholderMap,t)?activePlaceholderMap[t]:t);

  function findTextIsland(node,section){
    // Use the smallest native text block, not an entire ChatGPT turn/card.
    let el=node.parentElement;
    while(el&&el!==section){
      if(/^(P|LI|PRE|BLOCKQUOTE|H[1-6])$/.test(el.tagName))return el;
      el=el.parentElement;
    }
    el=node.parentElement;
    while(el&&el!==section){
      const bounds=el.getBoundingClientRect();
      if(bounds.width>10&&bounds.height>8&&bounds.height<440 &&
        !el.querySelector('button,input,textarea,[contenteditable="true"]'))return el;
      el=el.parentElement;
    }
    return section;
  }
  function islandTree(node,depth=0){
    if(depth>30)return {text:''};
    if(node.nodeType===Node.TEXT_NODE)return {text:restoredValue(node.textContent||'')};
    if(node.nodeType!==Node.ELEMENT_NODE)return {text:''};
    if(/^(SCRIPT|STYLE|SVG|BUTTON|INPUT|TEXTAREA|IFRAME|IMG)$/.test(node.tagName))return {text:''};
    const tag=node.tagName.toLowerCase();
    return {tag:allowedTags.has(tag)?tag:'span',
      children:[...node.childNodes].slice(0,220).map(child=>islandTree(child,depth+1))};
  }
  function collectVisibleText(node,parts=[],depth=0){
    if(depth>30)return parts;
    if(node.nodeType===Node.TEXT_NODE){parts.push(node.textContent||'');return parts;}
    if(node.nodeType!==Node.ELEMENT_NODE||/^(SCRIPT|STYLE|SVG|BUTTON|INPUT|TEXTAREA|IFRAME|IMG)$/.test(node.tagName))return parts;
    for(const child of [...node.childNodes].slice(0,220))collectVisibleText(child,parts,depth+1);
    return parts;
  }
  function flattenTreeText(tree){
    if(typeof tree.text==='string')return tree.text;
    return (tree.children||[]).map(flattenTreeText).join('');
  }
  function privateIslandTree(target){
    const leaves=collectVisibleText(target);
    const visibleText=leaves.join('');
    tokenPattern.lastIndex=0;
    const hasSplitOwnedToken=[...visibleText.matchAll(tokenPattern)].some(match=>
      Object.prototype.hasOwnProperty.call(activePlaceholderMap,match[0])&&
      !leaves.some(leaf=>leaf.includes(match[0])));
    const tree=islandTree(target);
    return hasSplitOwnedToken
      ? {tag:'div',children:[{text:restoredValue(flattenTreeText(tree))}]}
      : tree;
  }
  function readableStyle(el){
    // Read unmasked typography. Important: a re-render can overwrite styles.
    const wasMasked=el.classList.contains('incognix-private-text-mask');
    if(wasMasked)el.classList.remove('incognix-private-text-mask');
    const c=getComputedStyle(el);
    const keys=['color','fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','textAlign','textTransform','direction','paddingTop','paddingBottom','paddingLeft','paddingRight'];
    const result={};for(const key of keys)result[key]=c[key];
    if(wasMasked)el.classList.add('incognix-private-text-mask');
    return result;
  }
  function privateMessageRoots(){
    const user=userMessages().slice(-30);
    const posted=sentDrafts.map(draft=>draft.section).filter(section=>section?.isConnected);
    const assistant=site==='chatgpt'
      ? [...document.querySelectorAll('[data-message-author-role="assistant"],[data-testid="assistant-message"],.agent-turn')].slice(-30)
      : [...document.querySelectorAll('model-response,[data-message-author="model"],[data-testid="model-response"]')].slice(-30);
    return [...new Set([...user,...posted,...assistant])];
  }
  function resizeMirrorPositions(){
    positionQueued=false;
    const blocked=!!visibleModal();
    for(const [target,entry] of privateMirrors){
      if(!target.isConnected){removePrivateMirror(target);continue;}
      const r=target.getBoundingClientRect();
      if(!r.width||!r.height||r.bottom<0||r.top>innerHeight||blocked){entry.frame.style.visibility='hidden';continue;}
      let leftClip=Math.max(0,-r.left),rightClip=Math.max(0,r.right-innerWidth);
      let topClip=Math.max(0,-r.top),bottomClip=Math.max(0,r.bottom-innerHeight);
      for(let anc=target.parentElement;anc&&anc!==document.documentElement;anc=anc.parentElement){
        const st=getComputedStyle(anc);
        if(!/(auto|scroll|hidden|clip)/.test(st.overflowY+st.overflowX))continue;
        const ar=anc.getBoundingClientRect();
        if(ar.width>0&&ar.height>0){
          topClip=Math.max(topClip,ar.top-r.top);
          bottomClip=Math.max(bottomClip,r.bottom-ar.bottom);
          leftClip=Math.max(leftClip,ar.left-r.left);
          rightClip=Math.max(rightClip,r.right-ar.right);
        }
      }
      const frame=entry.frame;
      frame.style.visibility=(!entry.ready || topClip+bottomClip>=r.height || leftClip+rightClip>=r.width)?'hidden':'visible';
      if(entry.positionState!==frame.style.visibility){
        entry.positionState=frame.style.visibility;
        mirrorDiagnostic('position',entry.positionState);
      }
      frame.style.left=r.left+'px';frame.style.top=r.top+'px';
      frame.style.width=Math.max(1,r.width)+'px';frame.style.height=Math.max(1,r.height)+'px';
      frame.style.clipPath=`inset(${Math.max(0,topClip)}px ${Math.max(0,rightClip)}px ${Math.max(0,bottomClip)}px ${Math.max(0,leftClip)}px)`;
    }
  }
  function queueMirrorPositions(){
    if(positionQueued)return;positionQueued=true;requestAnimationFrame(resizeMirrorPositions);
  }
  function removePrivateMirror(target){
    const entry=privateMirrors.get(target);if(!entry)return;
    clearTimeout(entry.retryTimer);
    entry.frame.remove();
    if(target.isConnected){
      target.classList.remove('incognix-private-text-mask');
      target.style.minHeight=entry.originalMinHeight;
      target.style.height=entry.originalHeight;
      target.style.maxHeight=entry.originalMaxHeight;
      target.style.overflow=entry.originalOverflow;
    }
    privateMirrors.delete(target);
    chrome.runtime.sendMessage({type:'INCOGNIX_DISPLAY_REMOVE',id:entry.id}).catch(()=>{});
  }
  function authorizePrivateMirror(entry){
    if(!entry?.frame?.isConnected||!entry.frame.contentWindow)return;
    entry.frame.contentWindow.postMessage({
      type:'INCOGNIX_INLINE_AUTH',id:entry.id,capability:entry.capability,revision:entry.revision
    },extensionOrigin);
  }
  function currentPrivateMirror(target,entry,revision){
    if(privateMirrors.get(target)!==entry||entry.revision!==revision)return false;
    if(!target.isConnected||(entry.attached&&!entry.frame.isConnected)){
      removePrivateMirror(target);
      return false;
    }
    return true;
  }
  function attemptPrivateMirror(target,entry){
    const revision=entry.revision;
    if(!currentPrivateMirror(target,entry,revision)||
       entry.readyRevision===revision||entry.attempts>=MIRROR_RETRY_DELAYS.length)return;
    const attempt=++entry.attempts;
    // A timer also bounds a hung IPC/ack attempt. Scans cannot multiply attempts.
    entry.retryTimer=setTimeout(()=>{
      entry.retryTimer=null;
      if(!currentPrivateMirror(target,entry,revision)||entry.readyRevision===revision)return;
      if(entry.attempts>=MIRROR_RETRY_DELAYS.length){
        mirrorDiagnostic('ready-ack','retry-exhausted');
        return;
      }
      attemptPrivateMirror(target,entry);
    },MIRROR_RETRY_DELAYS[attempt-1]);
    mirrorDiagnostic('display-put','attempt');
    chrome.runtime.sendMessage({
      type:'INCOGNIX_DISPLAY_PUT',id:entry.id,capability:entry.capability,data:entry.data
    }).then(result=>{
      if(!currentPrivateMirror(target,entry,revision)||entry.attempts!==attempt)return;
      if(!result?.ok){mirrorDiagnostic('display-put','rejected');return;}
      mirrorDiagnostic('display-put','accepted');
      if(!entry.frame.isConnected)document.documentElement.appendChild(entry.frame);
      entry.attached=true;
      authorizePrivateMirror(entry);
      queueMirrorPositions();
    }).catch(()=>{mirrorDiagnostic('display-put','ipc-error');});
  }
  function ensurePrivateMirror(target,originalUserText=null){
    const text=target.textContent||'';
    if(originalUserText===null && !ownsToken(text))return;
    const style=readableStyle(target);
    // Outbound prompts are shown EXACTLY as typed. This also hides the appended
    // protocol note, including when no sensitive entity was detected at all.
    const tree=originalUserText!==null
      ? authoredPromptTree(originalUserText) : privateIslandTree(target);
    const data={tree,style};
    const fingerprint=JSON.stringify(data);
    let entry=privateMirrors.get(target);
    if(entry?.attached && !entry.frame.isConnected){
      // A detached/recreated iframe gets a new capability and record ID so the
      // broker can bind the replacement to its new browser-assigned frame ID.
      removePrivateMirror(target);
      entry=null;
    }
    if(entry && entry.fingerprint===fingerprint){
      if(entry.readyRevision===entry.revision){
        target.classList.add('incognix-private-text-mask');
        return;
      }
      if(entry.retryTimer==null)attemptPrivateMirror(target,entry);
      return;
    }
    if(!entry){
      const id=crypto.randomUUID();
      const capability=crypto.randomUUID();
      const frame=document.createElement('iframe');
      frame.title='Incognix privately restored text';
      frame.setAttribute('sandbox','allow-scripts allow-same-origin');
      frame.setAttribute('aria-label','Privately restored chat text');
      frame.referrerPolicy='strict-origin';
      frame.style.cssText='position:fixed;left:0;top:0;z-index:2147483638;border:0;background:transparent;overflow:hidden;pointer-events:none;visibility:hidden;';
      entry={id,capability,frame,fingerprint:'',revision:0,ready:false,readyRevision:0,attached:false,
        attempts:0,retryTimer:null,
        userDraft:originalUserText!==null,
        originalMinHeight:target.style.minHeight,originalHeight:target.style.height,
        originalMaxHeight:target.style.maxHeight,originalOverflow:target.style.overflow};
      frame.addEventListener('load',()=>{
        if(!currentPrivateMirror(target,entry,entry.revision))return;
        mirrorDiagnostic('iframe-load');
        authorizePrivateMirror(entry);
      });
      frame.src=chrome.runtime.getURL('inline.html')+'?id='+encodeURIComponent(id);
      privateMirrors.set(target,entry);
    }
    entry.fingerprint=fingerprint;
    entry.userDraft=originalUserText!==null;
    mirrorDiagnostic('target-found');
    // Keep an authenticated mirror painted while a streamed revision is in
    // flight; do not flash the provider's placeholder text between updates.
    if(!entry.ready){
      target.classList.remove('incognix-private-text-mask');
      entry.frame.style.visibility='hidden';
    }
    clearTimeout(entry.retryTimer);
    entry.retryTimer=null;
    entry.attempts=0;
    const revision=++entry.revision;
    entry.data={...data,revision};
    attemptPrivateMirror(target,entry);
  }
  function scanPrivateMirrors(){
    mirrorTimer=null;
    if(!Object.keys(activePlaceholderMap).length && !sentDrafts.length)return;
    const found=new Set();
    for(const section of privateMessageRoots()){
      if(!section.isConnected)continue;
      if(site==='chatgpt' || site==='gemini'){
        const draft=findSentDraft(section);
        if(draft){
          const target=sentTextTarget(section,draft);
          if(target){found.add(target);ensurePrivateMirror(target,draft.originalText);continue;}
        }
      }
      if(!ownsToken(section.textContent||''))continue;
      const walker=document.createTreeWalker(section,NodeFilter.SHOW_TEXT);
      let node,scanned=0;
      while((node=walker.nextNode())&&++scanned<750){
        const target=findTextIsland(node,section);
        if(target && !found.has(target) && ownsToken(target.textContent||'')){
          found.add(target);
          ensurePrivateMirror(target);
        }
      }
    }
    // Old assistant bubbles are allowed to remain visible if a virtualized
    // page temporarily unmounts; remove their stale DOM anchors and records.
    for(const target of privateMirrors.keys())if(!target.isConnected)removePrivateMirror(target);
    queueMirrorPositions();
  }
  function schedulePrivateMirrors(){
    if(mirrorTimer!==null)return;
    mirrorTimer=setTimeout(scanPrivateMirrors,85);
  }
  function restoreAllPlaceholdersInPage(map){
    if(map&&typeof map==='object')Object.assign(activePlaceholderMap,map);
    schedulePrivateMirrors();
  }
  window.addEventListener('message',event=>{
    if(event.origin!==extensionOrigin || event.data?.type!=='INCOGNIX_INLINE_MEASURE')return;
    const entry=[...privateMirrors.entries()].find(([,value])=>value.id===event.data.id&&value.frame.contentWindow===event.source);
    if(!entry)return;
    const [target,record]=entry;
    if(!currentPrivateMirror(target,record,record.revision)||
       event.data.revision!==record.revision)return;
    const h=Number(event.data.height);
    if(!Number.isFinite(h)||h<=0||h>=18000)return;
    record.ready=true;
    record.readyRevision=record.revision;
    clearTimeout(record.retryTimer);
    record.retryTimer=null;
    mirrorDiagnostic('ready-ack','accepted');
    if(Number.isFinite(h)&&h>0&&h<18000){
      const nativeHeight=target.getBoundingClientRect().height;
      if(record.userDraft){
        // Collapse the provider's extra hidden instruction lines: simply
        // painting original text over a tall native bubble leaves blank space.
        // We change ONLY layout, not page text or its React model.
        const compactHeight=Math.max(h,parseFloat(getComputedStyle(target).lineHeight)||16);
        target.style.height=Math.ceil(compactHeight)+'px';
        target.style.maxHeight=Math.ceil(compactHeight)+'px';
        target.style.overflow='hidden';
      }else if(h>nativeHeight+2){target.style.minHeight=Math.ceil(h)+'px';}
    }
    target.classList.add('incognix-private-text-mask');
    queueMirrorPositions();
  });
  // A native assistant response may stream over multiple text nodes. Re-scan
  // only when its text changes; reading the page DOM never exposes originals.
  const mirrorObserver=new MutationObserver(mutations=>{
    if(!Object.keys(activePlaceholderMap).length && !sentDrafts.length)return;
    if(mutations.some(m=>m.type==='characterData'||m.addedNodes?.length||m.removedNodes?.length))schedulePrivateMirrors();
  });
  if(document.body)mirrorObserver.observe(document.body,{subtree:true,childList:true,characterData:true});
  document.addEventListener('scroll',queueMirrorPositions,true);
  window.addEventListener('resize',queueMirrorPositions);

  // ── Robust response watcher ───────────────────────────────────────────────
  let watchingForResponse=false;
  function latestAssistantText(){
    const selector=site==='chatgpt'
      ? '[data-message-author-role="assistant"], [data-testid="assistant-message"], .agent-turn'
      : 'model-response, .model-response-text, [data-message-author="model"], message-content, [data-testid="model-response"]';
    const nodes=[...document.querySelectorAll(selector)];
    const last=nodes.at(-1);
    return last?(last.innerText||last.textContent||'').trim():'';
  }

  function watchForAssistantReply(startCount){
    if(watchingForResponse||!enabled||!ready)return;
    watchingForResponse=true;
    let foundStart=false;
    let lastLen=0, stableChecks=0;
    let attempts=0;
    const maxAttempts=240; // up to 120s

    const timer=setInterval(()=>{
      attempts++;
      if(attempts>maxAttempts){clearInterval(timer);watchingForResponse=false;return;}
      const s=assistantState();

      if(!foundStart){
        if(s.working || s.assistant>startCount){
          foundStart=true;
        }else{
          return;
        }
      }

      // Restore placeholders in real time as AI streams response
      if(Object.keys(activePlaceholderMap).length){
        restoreAllPlaceholdersInPage(activePlaceholderMap);
      }

      const text=latestAssistantText();
      if(!s.working){
        if(text && text.length===lastLen){
          stableChecks++;
          if(stableChecks>=2){
            clearInterval(timer);
            watchingForResponse=false;
            restoreAllPlaceholdersInPage(activePlaceholderMap);
            if(iframe?.contentWindow){
              iframe.contentWindow.postMessage({type:'INCOGNIX_AI_RESPONSE',nonce,text},extensionOrigin);
            }
          }
        }else{
          lastLen=text.length;
          stableChecks=0;
        }
      }else{
        lastLen=text.length;
        stableChecks=0;
      }
    },500);
  }


  mount();
  chrome.storage.local.get({[storageKey]:true},data=>{
    modeLoaded=true;
    if(data[storageKey]!==false){
      const native=findEditor();
      if(native?.isConnected){
        const draft=hostText(native);
        if(writeHost(native,'')){
          savedNativeDraft=draft;
          hasSavedNativeDraft=!!draft;
          activeNativeEditor=native;
          enabled=true;
        }else{
          enabled=false;
          showNotice('Could not isolate '+provider+' native editor');
        }
      }else enabled=true;
    }else enabled=false;
    render();
  });
  new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true});
  addEventListener('scroll',schedule,true);addEventListener('resize',schedule);
  setInterval(render,500);
})();
