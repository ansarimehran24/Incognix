(() => {
  'use strict';
  if (window.__incognixClaude458) return;
  window.__incognixClaude458 = true;
  const extensionOrigin = new URL(chrome.runtime.getURL('/')).origin;
  const nonce = crypto.randomUUID();
  const storageKey = 'incognix-private-overlay-claude';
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
  // Hiding Claude's own placeholder is important when the independent
  // iframe editor is transparent: otherwise both placeholders can overlap.
  const nativeMuteClass = 'incognix-claude-native-editor-muted';

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rect = el => el?.getBoundingClientRect();
  const isVisible = el => {
    if (!el?.isConnected || el.closest?.('#incognix-claude-root')) return false;
    const r=rect(el), cs=getComputedStyle(el);
    return r.width>80 && r.height>10 && cs.display!=='none' && cs.visibility!=='hidden' && r.bottom>0 && r.top<innerHeight;
  };
  function findEditor() {
    const candidates = [...document.querySelectorAll('[contenteditable="true"].ProseMirror, [data-testid="chat-input"] [contenteditable="true"], fieldset [contenteditable="true"]')]
      .filter(isVisible);
    return candidates.sort((a,b)=>b.getBoundingClientRect().top-a.getBoundingClientRect().top)[0] || null;
  }
  function findComposer(el) {
    // Claude has changed its DOM several times; prefer the smallest enclosing
    // fieldset/form that contains the editor and its action controls.
    return el.closest('fieldset') || el.closest('form') || el.parentElement?.parentElement || el.parentElement;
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
    return buttonsInComposer().find(isSubmitControl) || null;
  }
  function findAction() {
    const send=findSend();
    if(send) return send;
    const cr=rect(composer);
    const buttons=buttonsInComposer().filter(b=>{
      const r=rect(b);
      return r.left>cr.left+cr.width*.55 && r.bottom<=cr.bottom+12 && r.top>=cr.top-12;
    });
    // The main action is the rightmost button, not a smaller microphone on its left.
    buttons.sort((a,b)=>rect(b).right-rect(a).right);
    return buttons[0] || null;
  }
  function emit(payload) {
    if(ready && iframe?.contentWindow) iframe.contentWindow.postMessage({...payload,nonce},extensionOrigin);
  }
  function requestPrivateSend(){
    if(!enabled || delivering || processing)return;
    if(hasText){
      if(!ready)showNotice('Private input is still initializing');
      else emit({type:'INCOGNIX_REQUEST_SEND'});
    }else if(privateImages.length){
      // A photo without a caption is a valid private message. Do not send
      // it through the iframe's text-only processor.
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
    if(!composer || !root)return cachedComposerBg||solidBackground(composer);
    const previous=root.style.visibility;
    const pageBg=solidBackground(document.body);
    // The wide editor itself (or an inner text wrapper) can be page-black,
    // even though the visible shell behind it is composer-gray. Never sample
    // the editor's painted color. Probe *the exposed inner rim* of the shell.
    const xInsets=[11,18,27], yFractions=[.40,.57,.72];
    let best=null,bestScore=-Infinity;
    root.style.visibility='hidden';
    try{
      for(const inset of xInsets)for(const side of ['left','right'])for(const yf of yFractions){
        const x=side==='left'?cr.left+inset:cr.right-inset;
        const y=cr.top+cr.height*yf;
        if(x<0 || x>=innerWidth || y<0 || y>=innerHeight)continue;
        const hit=document.elementFromPoint(x,y);
        if(!(hit instanceof Element))continue;
        for(let node=hit;node&&node!==document.body&&node!==document.documentElement;node=node.parentElement){
          if(node===editor || editor?.contains(node)) continue;
          const r=rect(node);
          if(!r || r.width<cr.width*.68 || r.height<Math.min(35,cr.height*.52))continue;
          const bg=getComputedStyle(node).backgroundColor;
          if(!isOpaqueColor(bg))continue;
          // A full-page background must never take priority over the smaller
          // composer surface, especially after /new -> /chat route changes.
          const distance=colorDifference(bg,pageBg);
          const pageSized=r.width>innerWidth*.87 && r.height>innerHeight*.65;
          if(pageSized || distance<7)continue;
          const widthFit=Math.max(0,1-Math.abs(r.width-cr.width)/Math.max(cr.width,1));
          const heightFit=Math.max(0,1-Math.abs(r.height-cr.height)/Math.max(cr.height,1));
          const score=10*widthFit+3*heightFit+Math.min(distance/30,4);
          if(score>bestScore){bestScore=score;best=bg;}
        }
      }
    }finally{root.style.visibility=previous;}
    const darkPage=(()=>{const p=rgbChannels(pageBg);return !!p && p[0]+p[1]+p[2]<330;})();
    // Claude dark composer uses a charcoal surface (usually #303030). Do not
    // accept a light popup/menu or page-black color as the native composer.
    function composerColor(value){
      if(!isOpaqueColor(value))return false;
      const p=rgbChannels(value);
      return !darkPage || (p && p.every(v=>v>=32 && v<=110));
    }
    if(best && composerColor(best)) return best;
    // Keep the last real composer color rather than adopting body/page black.
    if(composerColor(cachedComposerBg))return cachedComposerBg;
    // If there was no valid rim sample, prefer the shell's *own* background.
    const shell=getComputedStyle(composer).backgroundColor;
    if(composerColor(shell)&&colorDifference(shell,pageBg)>7)return shell;
    // Some versions paint the background on an inner shell; use the site's
    // theme variables before making a theme-sensitive neutral fallback.
    for(const cssName of ['--bg-300','--bg-200','--color-bg-300','--color-bg-200']){
      for(const source of [composer,document.documentElement]){
        const token=getComputedStyle(source).getPropertyValue(cssName).trim();
        if(!token)continue;
        const swatch=document.createElement('span');
        swatch.style.cssText='position:fixed;visibility:hidden;pointer-events:none';
        swatch.style.backgroundColor=token;
        (document.body||document.documentElement).appendChild(swatch);
        const value=getComputedStyle(swatch).backgroundColor;swatch.remove();
        if(composerColor(value)&&colorDifference(value,pageBg)>7)return value;
      }
    }
    const p=rgbChannels(pageBg);
    return p&&p[0]+p[1]+p[2]<380?'rgb(48, 48, 48)':'rgb(243, 242, 240)';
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
    root=document.createElement('div');root.id='incognix-claude-root';
    root.style.cssText='position:fixed;z-index:2147483640;pointer-events:none;overflow:visible;';
    shadow=root.attachShadow({mode:'closed'});
    const hostMuteStyle=document.createElement('style');
    hostMuteStyle.textContent='.'+nativeMuteClass+'{opacity:0!important}';
    document.documentElement.appendChild(hostMuteStyle);
    const style=document.createElement('style');
    style.textContent=`*{box-sizing:border-box}.switch{position:fixed;z-index:3;pointer-events:auto;display:flex;align-items:center;gap:5px;border:1px solid #8885;border-radius:20px;padding:5px 9px;background:var(--bg,#fff);color:var(--fg,#222);font:500 11px system-ui;cursor:pointer;box-shadow:0 1px 4px #0002;white-space:nowrap}.dot{height:8px;width:8px;border-radius:50%;background:#16896b}.switch[aria-pressed=false] .dot{background:#999}iframe{position:relative;z-index:2;display:block;border:0;width:100%;height:100%;pointer-events:auto;background:var(--bg,rgb(48,48,48))}iframe[hidden]{display:none}.send{position:fixed;z-index:4;pointer-events:auto;border:0;border-radius:11px;display:grid;place-items:center;cursor:pointer;background:var(--send-bg,#303030);color:var(--send-fg,#eee);box-shadow:none}.send:hover{filter:brightness(.95)}.send[hidden]{display:none}.notice{position:fixed;z-index:5;max-width:min(440px,80vw);padding:8px 12px;border-radius:9px;background:#713c29;color:#fff;font:12px/1.4 system-ui;box-shadow:0 3px 12px #0004;pointer-events:none}.notice[hidden]{display:none}.images{position:fixed;z-index:1;display:flex;gap:8px;align-items:flex-start;pointer-events:none;background:var(--bg,#303030);border:1px solid #8883;border-bottom:0;border-radius:15px 15px 0 0;padding:12px;box-shadow:0 -1px 2px #0001}.image-card{position:relative;width:122px;height:122px;flex:none;pointer-events:auto;border:1px solid #8886;border-radius:9px;overflow:hidden;background:#252525;color:white;box-shadow:0 2px 8px #0003}.image-card img{width:100%;height:100%;object-fit:cover}.image-card button{position:absolute;top:2px;right:2px;width:21px;height:21px;border:0;border-radius:50%;background:#111d;color:white;cursor:pointer;font:16px/20px system-ui}.image-card .filename{display:none;position:absolute;bottom:0;left:0;right:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#0009;font:10px/15px system-ui;padding:1px 4px}.image-card:hover .filename{display:block}.private-voice{position:fixed;z-index:4;cursor:pointer;border:0;background:transparent;pointer-events:auto;padding:0;border-radius:50%}.private-voice.active{outline:2px solid #28a987;outline-offset:2px}.private-voice[hidden],.images[hidden],.slash-menu[hidden]{display:none}.slash-menu{position:fixed;z-index:9;pointer-events:auto;min-width:226px;max-width:340px;max-height:265px;overflow:auto;padding:6px;border:1px solid #8884;border-radius:12px;background:var(--bg,#303030);color:var(--fg,#eee);box-shadow:0 8px 25px #0006;font:13px/1.5 system-ui}.slash-row{display:flex;align-items:center;gap:12px;text-align:left;width:100%;padding:9px 10px;background:transparent;color:inherit;border:0;border-radius:8px;cursor:pointer;font:inherit}.slash-row:hover,.slash-row[aria-selected=true]{background:#8883}.slash-title{flex:1;font-weight:600}.slash-hint{opacity:.67;font-size:11px}.slash-empty{padding:8px 10px;opacity:.75}`;
    toggle=document.createElement('button');toggle.className='switch';toggle.type='button';toggle.setAttribute('aria-label','Toggle Incognix');toggle.innerHTML='<span class="dot"></span><span>Incognix ON</span>';
    toggle.addEventListener('click',switchMode);
    iframe=document.createElement('iframe');iframe.title='Incognix private message input';
    iframe.setAttribute('sandbox','allow-scripts allow-same-origin');
    iframe.src=chrome.runtime.getURL('composer.html')+'?'+new URLSearchParams({site:'claude',nonce});
    // INCOGNIX_READY is sent before the iframe load event can fire. Do not
    // reset ready here: that used to discard delivery confirmations forever.
    iframe.addEventListener('load',()=>{lastLayout='';schedule();});
    sendButton=document.createElement('button');sendButton.type='button';sendButton.className='send';sendButton.setAttribute('aria-label','Send message through Incognix');
    sendButton.addEventListener('click',requestPrivateSend);
    notice=document.createElement('div');notice.className='notice';notice.hidden=true;notice.setAttribute('role','status');
    // Match Claude's return-shaped Send glyph (the icon supplied by user).
    sendButton.innerHTML='<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 4v8a4 4 0 0 1-4 4H4"/><path d="m10 10-6 6 6 6"/></svg>';
    imagesPanel=document.createElement('div');imagesPanel.className='images';imagesPanel.hidden=true;
    // Only the small microphone is captured for private dictation. The
    // far-right voice-mode control is NEVER given an Incognix click overlay.
    const privateMic=document.createElement('button');
    privateMic.className='private-voice';privateMic.type='button';
    privateMic.setAttribute('aria-label','Incognix private microphone');
    privateMic.title='Incognix microphone (browser speech service may process audio)';
    privateMic.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();toggleDictation();});
    privateVoiceButtons=[privateMic];
    slashMenu=document.createElement('div');slashMenu.className='slash-menu';
    slashMenu.hidden=true;slashMenu.setAttribute('role','listbox');
    slashMenu.setAttribute('aria-label','Incognix slash commands');
    shadow.append(style,toggle,iframe,sendButton,notice,imagesPanel,slashMenu,...privateVoiceButtons);
    document.documentElement.appendChild(root);
  }
  // Claude slash palette: added independently of its existing composer,
  // image transfer, dictation, Send and mode switching implementations.
  function slashItems(){
    const items=[
      {id:'attach',name:'Attach image',desc:'Choose an image privately'},
      {id:'newline',name:'New line',desc:'Insert a line break'}
    ];
    const tools=[
      {id:'search',name:'Web search',match:/^(web search|search the web|search)$/i},
      {id:'research',name:'Research',match:/^(research|deep research)$/i}
    ];
    const buttons=[...document.querySelectorAll('button,[role="menuitem"]')]
      .filter(el=>!root?.contains(el)&&el.getBoundingClientRect().width>10&&el.getBoundingClientRect().height>10);
    for(const tool of tools){
      const matched=buttons.find(b=>[b.getAttribute('aria-label'),b.getAttribute('title'),
        (b.textContent||'').trim()].filter(Boolean).some(label=>tool.match.test(label)));
      if(matched)items.push({id:tool.id,name:tool.name,desc:'Claude tool',element:matched});
    }
    return items;
  }
  function updateSlashMenu(){
    if(!slashMenu)return;
    slashOptions=enabled&&slashQuery!==null?slashItems().filter(a=>a.name.toLowerCase().includes(slashQuery.trim().toLowerCase())):[];
    slashSelected=Math.min(slashSelected,Math.max(0,slashOptions.length-1));
    slashMenu.replaceChildren();
    if(!enabled||slashQuery===null){slashMenu.hidden=true;return;}
    if(!slashOptions.length){const e=document.createElement('div');e.className='slash-empty';e.textContent='No matching commands';slashMenu.appendChild(e);}
    for(const [index,item] of slashOptions.entries()){
      const button=document.createElement('button');button.type='button';button.className='slash-row';
      button.setAttribute('role','option');button.setAttribute('aria-selected',String(index===slashSelected));
      const title=document.createElement('span');title.className='slash-title';title.textContent='/'+item.name.toLowerCase().replaceAll(' ','-');
      const hint=document.createElement('span');hint.className='slash-hint';hint.textContent=item.desc;
      button.append(title,hint);button.addEventListener('pointerdown',e=>e.preventDefault());
      button.addEventListener('click',()=>executeSlash(index));slashMenu.appendChild(button);
    }
    slashMenu.hidden=false;
    const r=rect(composer),fr=rect(iframe);
    if(r&&fr){const h=Math.min(265,slashOptions.length*47+20);
      Object.assign(slashMenu.style,{left:Math.max(8,Math.min(innerWidth-240,fr.left))+'px',
        top:Math.max(8,Math.min(innerHeight-h-8,r.top-h-7))+'px'});}
  }
  function executeSlash(index=slashSelected){
    const item=slashOptions[index];if(!item)return;
    slashQuery=null;updateSlashMenu();
    emit({type:'INCOGNIX_SLASH_CONSUME',command:item.id});
    if(item.id==='attach')findAttachTrigger()?.click();
    else if(item.element?.isConnected)item.element.click();
  }
  function processSlashKey(key){
    if(slashQuery===null)return;
    if(key==='Escape'){slashQuery=null;updateSlashMenu();emit({type:'INCOGNIX_SLASH_CLOSE'});return;}
    if(key==='ArrowDown'||key==='ArrowUp'){
      if(slashOptions.length)slashSelected=(slashSelected+(key==='ArrowDown'?1:-1)+slashOptions.length)%slashOptions.length;
      updateSlashMenu();return;
    }
    if(key==='Enter'){
      if(slashOptions.length)executeSlash();
      else{slashQuery=null;updateSlashMenu();emit({type:'INCOGNIX_SLASH_NO_MATCH'});}
    }
  }
  function switchMode(){
    slashQuery=null;updateSlashMenu();
    if(delivering || processing){showNotice('Finish sending the current message before switching modes');return;}
    stopDictation();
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
        showNotice('Remove Claude’s existing native attachment before switching ON. Previously uploaded files cannot be isolated.');
        return;
      }
      // ON: first capture the exact text typed while OFF, then clear Claude's
      // ProseMirror state. Claude must not retain an enabled native Send button
      // for text that the user can no longer see behind the private overlay.
      if(native?.isConnected){
        const draft=hostText(native);
        if(!writeHost(native,'')){
          showNotice('Could not isolate Claude’s existing draft. Incognix remains OFF.');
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
    const expandPreview=enabled && privateImages.length>0 && cr.height<135;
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
    // One composer surface color for the private editor AND image panel.
    // Freeze the sampled composer surface while Claude's add/select menu is open
    // so the private surface does not flash to a different shade.
    let bg;
    if(visibleMenu() && cachedComposerBg) bg=cachedComposerBg;
    else {
      bg=nativeComposerBackground(cr);
      // Every rendering surface is painted with the matched color, including
      // the extension-origin iframe. Never propagate an invalid bright sample
      // into the dark composer following a route change.
      const pageRgb=rgbChannels(solidBackground(document.body));
      const dark=pageRgb && pageRgb.reduce((a,b)=>a+b,0)<330;
      const colorRgb=rgbChannels(bg);
      const valid=isOpaqueColor(bg) && (!dark || (colorRgb && colorRgb.every(v=>v>=32 && v<=110)));
      if(valid) cachedComposerBg=bg;
      else bg=cachedComposerBg || (dark?'rgb(48, 48, 48)':'rgb(243, 242, 240)');
    }
    const fg=cs.color;
    const actionGood=ar && ar.width>=26 && ar.width<=90 && ar.height>=26 && ar.height<=90;
    const size=actionGood?ar.width:36;
    const ax=actionGood?ar.left:cr.right-size-9;
    const ay=actionGood?ar.top:cr.bottom-size-7;
    const switchWidth=Math.max(113,toggle.getBoundingClientRect().width||113);
    // Align the toggle to the visible rounded right edge of Claude's composer.
    const tx=Math.max(4,Math.min(innerWidth-switchWidth-4,cr.right-switchWidth+9));
    const toggleHeight=toggle.getBoundingClientRect().height||28;
    // The pill now touches (slightly overlaps) Claude's top composer border.
    const ty=Math.max(0,Math.round(cr.top-(expandPreview?180:0)-toggleHeight+1));
    const state=JSON.stringify({area,bg,fg,tx,ty,ax,ay,size,enabled,hasText,imageCount:privateImages.length,expandPreview,placeholder:cs.fontSize});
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
      emit({type:'INCOGNIX_THEME',fg,bg,placeholderColor:placeholderColor(editor,cs),placeholder:editor.getAttribute('data-placeholder')||editor.getAttribute('aria-placeholder')||'How can I help you today?',fontFamily:cs.fontFamily,fontSize:cs.fontSize,lineHeight:cs.lineHeight,fontWeight:cs.fontWeight,letterSpacing:cs.letterSpacing,textAlign:cs.textAlign});
      lastLayout=state;
    }
    iframe.hidden=!enabled;
    positionPrivateVoice();
    positionImagesPanel(cr);
    toggle.setAttribute('aria-pressed',String(enabled));toggle.lastElementChild.textContent='Incognix '+(enabled?'ON':'OFF');
    // A queued private image is sendable even when the text field is empty.
    // Only an entirely empty Incognix composer leaves native Voice Mode visible.
    sendButton.hidden=!enabled||(!hasText && !privateImages.length)||!Number.isFinite(ax)||!Number.isFinite(ay);
    // Always put the private composer (including the fixed iframe and toggle)
    // behind an active Claude modal. A z-index alone is insufficient because
    // our extension root intentionally sits above the normal Claude composer.
    const modal=visibleModal();
    root.style.display=modal?'none':'';
  }
  function schedule(){if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;render();});}
  function positionImagesPanel(cr){
    if(!imagesPanel)return;
    imagesPanel.hidden=!enabled||!privateImages.length;
    if(imagesPanel.hidden)return;
    // Claude's native composer expands vertically when attachments are added.
    // These images are deliberately NOT in Claude yet, so paint the upper
    // expanded portion privately without modifying Claude's DOM or uploader.
    const compact=cr.height<135;
    const top=compact?Math.max(4,cr.top-180):cr.top+8;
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
    imagesPanel.hidden=!enabled||!privateImages.length;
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
    const semantic=[...document.querySelectorAll(dialogSelectors)].find(d=>
      visibleDialog(d) && /upload or add files|drag files or photos|choose files|upload files/i.test(d.textContent||''));
    return semantic || uploadDialogFromTitle();
  }
  // Claude normally dismisses its upload modal in its React file-change
  // handler. We block that handler to prevent an early upload, so we must
  // explicitly dismiss just this upload dialog after saving the File objects.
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
    (dialog.contains(active)?active:dialog).dispatchEvent(new KeyboardEvent('keydown',{
      key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true
    }));
    schedule();
  }
  function closeUploadDialogSoon(){
    // A file input can fire input AND change; defer until both have been
    // captured. The File objects are already stored in privateImages.
    setTimeout(dismissCapturedUploadDialog,0);
    setTimeout(dismissCapturedUploadDialog,180);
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
      return r.left>cr.left+cr.width*.64 && !/attach|upload|add|plus|dropdown|menu|more/i.test(
        [b.getAttribute('aria-label'),b.getAttribute('title'),b.getAttribute('data-testid')].join(' '));
    }).sort((a,b)=>rect(a).left-rect(b).left);
    // Main voice mode is the far-right native action, while the mic is to its
    // left. Explicit microphone labels take priority over positional fallback.
    const main=right[right.length-1]||null;
    let mic=right.find(b=>b!==main && isMicControl(b))||null;
    if(!mic && right.length>=2)mic=right[right.length-2];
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
    if(!Speech){showNotice('Private dictation is not supported in this Chrome context. Claude microphone was not activated.');return;}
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
      showNotice('Incognix dictation active. Audio may be processed by your browser speech provider, not Claude.');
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
      showNotice('Claude inserted text outside Incognix; moved the transcript into your private editor.');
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
  function hostText(el){return (el.innerText??el.textContent??'').replace(/\r/g,'').trimEnd();}
  function writeHost(el,text){
    if(!el?.isConnected)return false;
    // ProseMirror manages an editor model separate from its DOM. Direct DOM
    // replacement makes the words appear on screen without entering that model;
    // submitting an image can then send ONLY the image. Use browser editing
    // commands and require an actual native input event instead.
    if(normalized(hostText(el))===normalized(text))return true;
    injecting=true;
    let observedInput=false;
    const onInput=()=>{observedInput=true;};
    el.addEventListener('input',onInput,true);
    try{
      el.focus();
      const selection=window.getSelection(),range=document.createRange();
      range.selectNodeContents(el);selection.removeAllRanges();selection.addRange(range);
      const success=text ? document.execCommand('insertText',false,text)
        : document.execCommand('delete',false,null);
      // No replaceChildren/textContent or synthetic input as a fallback: those
      // changes do not reliably update Claude's internal ProseMirror state.
      return !!success && observedInput && normalized(hostText(el))===normalized(text);
    }catch(_){return false;}
    finally{el.removeEventListener('input',onInput,true);injecting=false;}
  }
  // Claude's user-message testid is nested in the message bubble (not the turn).
  // Rely on a new posted user message first; do not clear the draft simply
  // because clicking Send or putting text in ProseMirror succeeded.
  const USER_SELECTORS=[
    '[data-testid="user-message"]',
    '[data-testid="human-message"]',
    '[data-testid="message-human"]',
    '[data-message-author-role="user"]',
    '[class*="font-user-message"]'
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
  function seenUserMessages(){return new Map(userMessages().map(el=>[el,normalized(el.innerText||el.textContent)]));}
  function newPostedMessage(baseline,text){
    const expected=normalized(text);
    return userMessages().some(el=>{
      const value=normalized(el.innerText||el.textContent);
      // Attachments may add image/file labels to the same user-message bubble.
      // Confirm the text appears inside the NEW posted message rather than
      // accepting an image-only message as successful text delivery.
      return (value===expected || value.includes(expected)) && baseline.get(el)!==value;
    });
  }
  function assistantState(){
    const assistant=document.querySelectorAll('.font-claude-response, [data-testid="assistant-message"]').length;
    const working=[...document.querySelectorAll('button[aria-label]')].some(b=>
      /stop (generating|response|generation)/i.test(b.getAttribute('aria-label')||''));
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
    return candidates.find(i=>i.accept?.includes('image'))||candidates.find(i=>!i.accept)||candidates[0]||null;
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
  async function deliver(text, originalText, map){
    if(delivering)return;
    if(!enabled){emit({type:'INCOGNIX_DELIVERY_RESULT',ok:false,message:'Incognix is OFF; private text was not sent'});return;}
    if(!text?.trim() && !privateImages.length){
      emit({type:'INCOGNIX_DELIVERY_RESULT',ok:false,message:'Nothing to send'});return;
    }
    if(map&&typeof map==='object')Object.assign(activePlaceholderMap,map);
    delivering=true;
    const report=(ok,message='')=>{
      if(!ok)showNotice(message||'Message could not be confirmed');
      else showNotice('');
      emit({type:'INCOGNIX_DELIVERY_RESULT',ok,message});
    };
    try{
      const original=findEditor();
      if(!original)throw Error('Claude editor is unavailable');
      const baseline=seenUserMessages();
      const assistantBefore=assistantState();
      const originalPath=location.pathname;
      const imagesBeingSent=[...privateImages];
      let withAttachments=imagesBeingSent.length>0||hasComposerAttachment(original);
      if(imagesBeingSent.length){
        // Select images only NOW, after explicit Send. Before this point the
        // File objects and previews have never entered Claude's uploader.
        const input=await pickerForDelivery();
        if(!input)throw Error('Claude image picker not available. Private images and message were NOT sent.');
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
        if(!staged)throw Error('Claude did not register the queued image. Draft and private preview retained.');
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
        if(!writeHost(original,text))throw Error('Claude did not accept private text. Send cancelled; check staged image in Claude.');
        await wait(350);
        if(normalized(hostText(original))!==normalized(text))
          throw Error('Claude replaced the text while staging images. Send cancelled.');
      }else if(normalized(hostText(original))){
        // Never include any stale OFF-mode draft in an image-only send.
        if(!writeHost(original,''))throw Error('Could not clear Claude’s native draft before sending the image.');
      }
      let button=null;
      for(let i=0;i<32;i++){
        if(!enabled)throw Error('Incognix switched off');
        if(!original.isConnected)throw Error('Claude composer changed before submission');
        button=findSend();
        if(normalized(hostText(original))===normalized(text) && button && !button.disabled && button.getAttribute('aria-disabled')!=='true')break;
        if(normalized(hostText(original))!==normalized(text)){
          if(!writeHost(original,text))break;
        }
        await wait(100);
      }
      if(normalized(hostText(original))!==normalized(text))throw Error('Claude input did not match the private draft. Nothing sent.');
      if(!button||button.disabled||button.getAttribute('aria-disabled')==='true')throw Error('Claude Send was not ready. Nothing sent.');
      // Stop only our own interception during the authorized native click.
      // The user has explicitly submitted Incognix text, and ProseMirror now
      // holds that exact text; the OFF draft is stored separately.
      button.click();
      let confirmed=false;
      for(let i=0;i<110;i++){
        await wait(100);
        if(text?.trim() && newPostedMessage(baseline,text)){confirmed=true;break;}
        if(!text?.trim() && imagesBeingSent.length && userMessages().some(el=>!baseline.has(el))){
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
          /^\/chat\//.test(location.pathname) && cleared && (!withAttachments || (!text?.trim() && imagesBeingSent.length && !hasComposerAttachment(original)))){confirmed=true;break;}
      }
      if(!confirmed)throw Error(withAttachments && text?.trim()
        ? 'Claude did not confirm that your TEXT accompanied the attachment. Draft kept; check the chat before retrying.'
        : 'Claude did not confirm image delivery. Private image retained; check the chat before retrying.');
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
      report(true);
      // The provider receives the postfixed formatting guide, but the user
      // should only see the exact prompt they authored in this conversation.
      if(text?.trim() && typeof originalText==='string')rememberClaudeSentText(text,originalText);
      if(map&&typeof map==='object')Object.assign(activePlaceholderMap,map);
      // Immediately restore placeholders in the user's posted prompt on screen
      restoreAllPlaceholdersInPage(activePlaceholderMap);
      setTimeout(()=>restoreAllPlaceholdersInPage(activePlaceholderMap),200);
      setTimeout(()=>restoreAllPlaceholdersInPage(activePlaceholderMap),600);
      setTimeout(()=>restoreAllPlaceholdersInPage(activePlaceholderMap),1200);
      // Kick off response watcher so we can restore placeholders once Claude replies.
      watchForAssistantReply(assistantBefore.assistant);
    }catch(e){report(false,e.message||'Unable to send');}
    finally{delivering=false;schedule();}
  }
  window.addEventListener('message',e=>{
    if(e.source!==iframe?.contentWindow||e.origin!==extensionOrigin||e.data?.nonce!==nonce)return;
    if(e.data.type==='INCOGNIX_READY'){ready=true;lastLayout='';render();}
    if(e.data.type==='INCOGNIX_PIPELINE_UI' && e.data.isError){showNotice(String(e.data.message||'Privacy scan failed'));}
    if(e.data.type==='INCOGNIX_DRAFT_STATE'){hasText=!!e.data.hasText;if(!hasText)showNotice('');schedule();}
    if(e.data.type==='INCOGNIX_MANUAL_EDIT' && enabled && listening){stopDictation();showNotice('');}
    if(e.data.type==='INCOGNIX_SLASH_QUERY'){slashQuery=e.data.query===null?null:String(e.data.query||'').slice(0,32);slashSelected=0;updateSlashMenu();}
    if(e.data.type==='INCOGNIX_SLASH_KEY')processSlashKey(e.data.key);
    if(e.data.type==='INCOGNIX_PROCESSING'){processing=!!e.data.busy;}
    if(e.data.type==='INCOGNIX_ADD_FILES' && enabled) addPrivateImages(e.data.files);
    if(e.data.type==='INCOGNIX_REQUEST_REMOVE_IMAGES' && enabled)clearPrivateImages();
    if(e.data.type==='INCOGNIX_REQUEST_SEND_EMPTY' && enabled && privateImages.length)requestPrivateSend();
    // User consent review requested from composer iframe.
    if(e.data.type==='INCOGNIX_REQUEST_APPROVAL'){
      showApprovalModal(e.data.needApproval||[],(decisions)=>{
        if(iframe?.contentWindow){
          iframe.contentWindow.postMessage({type:'INCOGNIX_APPROVAL_RESPONSE',nonce,decisions},extensionOrigin);
        }
      });
    }
  });
  // Restored values arrive only through extension IPC. The window message
  // path carries no response text or restoration map.
  chrome.runtime.onMessage.addListener((msg)=>{
    if(msg?.type==='INCOGNIX_SECURE_REVIEW' && typeof msg.requestId==='string'){
      showSecureClaudeReview(msg.requestId);
      return;
    }
    if(msg?.type==='INCOGNIX_SECURE_SUBMIT' && typeof msg.sanitizedText==='string'){
      if(msg.map&&typeof msg.map==='object')Object.assign(activePlaceholderMap,msg.map);
      void deliver(msg.sanitizedText,msg.originalText,msg.map);
      return;
    }
    if(msg?.type==='INCOGNIX_SECURE_RESTORED'){
      if(msg.map&&typeof msg.map==='object')Object.assign(activePlaceholderMap,msg.map);
      restoreAllPlaceholdersInPage(activePlaceholderMap);
      return;
    }
    if(msg?.type==='INCOGNIX_STATUS' && ready && iframe?.contentWindow){
      iframe.contentWindow.postMessage({type:'INCOGNIX_STATUS',nonce,message:msg.message},extensionOrigin);
    }
  });

  // Use the same isolated privacy review as ChatGPT and Gemini. The frame
  // fetches the field values via extension IPC, never window.postMessage.
  function showSecureClaudeReview(requestId){
    document.getElementById('incognix-claude-private-review-frame')?.remove();
    const frame=document.createElement('iframe');
    frame.id='incognix-claude-private-review-frame';
    frame.title='Incognix private disclosure review';
    frame.setAttribute('sandbox','allow-scripts allow-same-origin');
    frame.src=chrome.runtime.getURL('review.html')+'?id='+encodeURIComponent(requestId);
    frame.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483647;pointer-events:auto;background:transparent;';
    const listener=event=>{
      if(event.source!==frame.contentWindow || event.origin!==extensionOrigin || event.data?.id!==requestId)return;
      if(event.data.type==='INCOGNIX_REVIEW_DONE'){
        window.removeEventListener('message',listener);
        frame.remove();
      }
    };
    window.addEventListener('message',listener);
    document.documentElement.appendChild(frame);
  }

  // ── Approval Modal (centered, full-page dialog) ───────────────────────────
  function optionForPartial(type){
    if(type==='DOB')return ['YEAR','🌓 Share birth year only'];
    if(type==='PERSON')return ['PARTIAL','🌓 Share first name / initial only'];
    if(type==='EMAIL')return ['PARTIAL','🌓 Share domain only'];
    if(type==='PHONE')return ['PARTIAL','🌓 Share last 4 digits only'];
    if(type==='AGE')return ['PARTIAL','🌓 Share 5-year age range'];
    if(type==='IP')return ['PARTIAL','🌓 Share network without last octet'];
    if(type==='USERNAME')return ['PARTIAL','🌓 Share initial only'];
    return null;
  }

  function showApprovalModal(items, onComplete){
    const existing=document.getElementById('incognix-approval-modal');
    if(existing)existing.remove();
    if(!items||!items.length){onComplete(null);return;}

    const overlay=document.createElement('div');
    overlay.id='incognix-approval-modal';
    overlay.style.cssText='position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.65);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:16px;font:14px/1.5 system-ui,-apple-system,sans-serif;pointer-events:auto;';

    const card=document.createElement('div');
    card.style.cssText='background:#1b1b26;color:#e2e4f0;border-radius:14px;border:1px solid rgba(255,255,255,0.15);box-shadow:0 16px 48px rgba(0,0,0,0.6);max-width:520px;width:100%;max-height:85vh;display:flex;flex-direction:column;overflow:hidden;';

    const head=document.createElement('div');
    head.style.cssText='padding:18px 22px 14px;border-bottom:1px solid rgba(255,255,255,0.1);';
    const badge=document.createElement('div');
    badge.textContent='INCOGNIX PRIVACY REVIEW';
    badge.style.cssText='font-size:11px;font-weight:700;letter-spacing:.08em;color:#6ba4ff;margin-bottom:3px;';
    const title=document.createElement('h3');
    title.textContent='Sensitive Information Approval';
    title.style.cssText='margin:0;font-size:17px;font-weight:600;color:#fff;';
    head.append(badge,title);

    const body=document.createElement('div');
    body.style.cssText='padding:16px 22px;overflow-y:auto;flex:1;';
    const desc=document.createElement('p');
    desc.textContent='The AI may need the following info to answer properly. All values default to Do Not Share (hidden with an anonymous placeholder). Choose what you permit to disclose:';
    desc.style.cssText='margin:0 0 16px;color:#a4a8c0;font-size:13px;line-height:1.45;';
    body.append(desc);

    const selects=new Map();
    for(const item of items){
      const row=document.createElement('div');
      row.style.cssText='margin-bottom:12px;padding:12px 14px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);';

      const rowTop=document.createElement('div');
      rowTop.style.cssText='display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;';
      const tag=document.createElement('span');
      tag.textContent=item.type;
      tag.style.cssText='background:#2a364f;color:#90cdf4;font-size:11px;font-weight:700;padding:2px 8px;border-radius:6px;';
      const snippet=document.createElement('code');
      snippet.textContent=item.text.length>36?item.text.slice(0,33)+'…':item.text;
      snippet.style.cssText='background:rgba(0,0,0,0.35);color:#fbd38d;padding:2px 7px;border-radius:4px;font-size:12px;';
      rowTop.append(tag,snippet);

      const why=document.createElement('div');
      why.textContent=item.reason||'AI may require this information to perform the task.';
      why.style.cssText='color:#94a3b8;font-size:12px;margin-bottom:8px;';

      const sel=document.createElement('select');
      sel.style.cssText='width:100%;background:#13131c;color:#e2e8f0;border:1px solid #4a5568;border-radius:7px;padding:7px 10px;font-size:13px;outline:none;cursor:pointer;';

      const opts=[
        ['HIDE','🔒 Do not share — replace with placeholder (Default)'],
      ];
      const partial=optionForPartial(item.type);
      if(partial && (item.recommendation==='PARTIAL'||item.recommendation==='EXACT')){
        opts.push(partial);
      }
      opts.push(['EXACT','🔓 Share exact value with AI']);

      for(const [val,label] of opts){
        const opt=document.createElement('option');
        opt.value=val;opt.textContent=label;
        sel.append(opt);
      }
      selects.set(item.id,sel);
      row.append(rowTop,why,sel);
      body.append(row);
    }

    const foot=document.createElement('div');
    foot.style.cssText='padding:14px 22px;border-top:1px solid rgba(255,255,255,0.1);display:flex;justify-content:flex-end;gap:12px;background:rgba(0,0,0,0.15);';

    function closeAndCancel(){
      window.removeEventListener('keydown',onKeyDown);
      overlay.remove();
      onComplete(null);
    }

    function onKeyDown(e){
      if(e.key==='Escape')closeAndCancel();
    }
    window.addEventListener('keydown',onKeyDown);

    overlay.addEventListener('click',e=>{
      if(e.target===overlay)closeAndCancel();
    });

    const cancelBtn=document.createElement('button');
    cancelBtn.textContent='Cancel Send';
    cancelBtn.style.cssText='background:transparent;color:#cbd5e0;border:1px solid #4a5568;padding:8px 16px;border-radius:8px;font-size:13px;cursor:pointer;font-weight:500;';
    cancelBtn.addEventListener('click',closeAndCancel);

    const sendBtn=document.createElement('button');
    sendBtn.textContent='Send Prompt';
    sendBtn.style.cssText='background:#3182ce;color:#fff;border:0;padding:8px 20px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 2px 8px rgba(49,130,206,0.4);';
    sendBtn.addEventListener('click',()=>{
      window.removeEventListener('keydown',onKeyDown);
      const decisions={};
      for(const [id,sel] of selects) decisions[id]={mode:sel.value};
      overlay.remove();
      onComplete(decisions);
    });

    foot.append(cancelBtn,sendBtn);
    card.append(head,body,foot);
    overlay.append(card);
    document.body.append(overlay);
  }

  // ── Replace placeholders in both user prompt and Claude response DOM ────
  const activePlaceholderMap={};
  const claudeSentDrafts=[];
  const privateMirrors=new Map();
  const CLAUDE_NOTE_MARKER='INCOGNIX_INTERNAL_FORMAT_GUIDE:';
  function rememberClaudeSentText(providerText,originalText){
    claudeSentDrafts.push({providerText,originalText,when:Date.now()});
    if(claudeSentDrafts.length>40)claudeSentDrafts.shift();
  }
  function hideClaudeInternalGuide(message){
    const raw=message?.textContent||'';
    if(!raw.includes(CLAUDE_NOTE_MARKER))return;
    const normalized=t=>String(t||'').replace(/\s+/g,' ').trim();
    // Only alter Incognix-authored, confirmed messages. A user-origin
    // message coincidentally containing this marker is not ours.
    const related=claudeSentDrafts.some(d=>{
      const head=normalized(d.providerText.split('\n\n'+CLAUDE_NOTE_MARKER)[0]);
      return head && (normalized(raw).includes(head.slice(0,Math.min(28,head.length))) ||
        normalized(raw).includes(normalized(d.originalText).slice(0,28)));
    });
    if(!related)return;
    const walk=document.createTreeWalker(message,NodeFilter.SHOW_TEXT);
    let node,after=false;
    while((node=walk.nextNode())){
      if(node.parentElement?.closest('button,[role="button"],svg'))continue;
      const at=node.nodeValue.indexOf(CLAUDE_NOTE_MARKER);
      if(at>=0){
        node.nodeValue=node.nodeValue.slice(0,at).replace(/\s+$/,'');
        after=true;
      }else if(after){
        node.nodeValue='';
      }
      // Remove the now-empty instruction paragraphs from layout, preserving
      // earlier message content and attached-file controls.
      if(after && !node.nodeValue.trim() && /^(P|DIV|SPAN)$/.test(node.parentElement?.tagName||'') &&
        !node.parentElement?.textContent?.trim())node.parentElement.style.display='none';
    }
  }
  const TOKEN_REGEX=/\[PRIVATE_[A-Z]+_\d+_[0-9A-F]{6}\]/g;
  const ALLOWED_INLINE_TAGS=new Set(['b','strong','em','i','u','s','del','code','pre','span','p','div','br','a','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','small','mark']);
  const maskStyle=document.createElement('style');
  maskStyle.textContent='.incognix-private-text-mask,.incognix-private-text-mask *{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}';
  document.documentElement.appendChild(maskStyle);
  let mirrorTimer=null,positionQueued=false;
  const restoreValue=value=>String(value).replace(TOKEN_REGEX,token=>
    Object.prototype.hasOwnProperty.call(activePlaceholderMap,token)?activePlaceholderMap[token]:token);
  const ownsToken=value=>{
    TOKEN_REGEX.lastIndex=0;
    for(const match of String(value).matchAll(TOKEN_REGEX)){
      if(Object.prototype.hasOwnProperty.call(activePlaceholderMap,match[0]))return true;
    }
    return false;
  };
  function claudeDraftFor(message){
    const raw=(message?.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
    if(!raw.includes(CLAUDE_NOTE_MARKER))return null;
    for(let i=claudeSentDrafts.length-1;i>=0;i--){
      const draft=claudeSentDrafts[i];
      if(Date.now()-draft.when>3*60*60*1000)continue;
      const lead=draft.providerText.split('\n\n'+CLAUDE_NOTE_MARKER)[0].replace(/\s+/g,' ').trim();
      if(lead&&raw.includes(lead.slice(0,Math.min(35,lead.length))))return draft;
    }
    return null;
  }
  function draftTextTarget(message,draft){
    const lead=draft.providerText.split('\n\n'+CLAUDE_NOTE_MARKER)[0].replace(/\s+/g,' ').trim();
    const candidates=[message,...message.querySelectorAll('div,article,section,p,span,blockquote')].filter(el=>{
      if(el.closest?.('#incognix-claude-root'))return false;
      const text=(el.textContent||'').replace(/\s+/g,' ');
      if(!text.includes(CLAUDE_NOTE_MARKER)||!text.includes(lead.slice(0,Math.min(35,lead.length))))return false;
      const r=el.getBoundingClientRect();
      return r.width>15&&r.height>7&&!el.querySelector('button,input,textarea,[contenteditable="true"]');
    });
    const inline=el=>/^(inline|contents)/.test(getComputedStyle(el).display)?1:0;
    candidates.sort((a,b)=>inline(a)-inline(b)||(a.textContent||'').length-(b.textContent||'').length);
    return candidates[0]||message;
  }
  function textIsland(node,section){
    let el=node.parentElement;
    while(el&&el!==section){
      if(/^(P|LI|PRE|BLOCKQUOTE|H[1-6])$/.test(el.tagName))return el;
      el=el.parentElement;
    }
    el=node.parentElement;
    while(el&&el!==section){
      const r=el.getBoundingClientRect();
      if(r.width>10&&r.height>8&&r.height<440&&!el.querySelector('button,input,textarea,[contenteditable="true"]'))return el;
      el=el.parentElement;
    }
    return section;
  }
  function inlineTree(node,depth=0){
    if(depth>30)return {text:''};
    if(node.nodeType===Node.TEXT_NODE)return {text:restoreValue(node.nodeValue||'')};
    if(node.nodeType!==Node.ELEMENT_NODE)return {text:''};
    if(/^(SCRIPT|STYLE|SVG|BUTTON|INPUT|TEXTAREA|IFRAME|IMG)$/.test(node.tagName))return {text:''};
    const tag=node.tagName.toLowerCase();
    return {tag:ALLOWED_INLINE_TAGS.has(tag)?tag:'span',
      children:[...node.childNodes].slice(0,220).map(child=>inlineTree(child,depth+1))};
  }
  function readableStyle(el){
    const wasMasked=el.classList.contains('incognix-private-text-mask');
    if(wasMasked)el.classList.remove('incognix-private-text-mask');
    const computed=getComputedStyle(el);
    const keys=['color','fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','textAlign','textTransform','direction','paddingTop','paddingBottom','paddingLeft','paddingRight'];
    const style={};for(const key of keys)style[key]=computed[key];
    if(wasMasked)el.classList.add('incognix-private-text-mask');
    return style;
  }
  function mirrorData(target,tree){
    return {tree,style:readableStyle(target)};
  }
  function removePrivateMirror(target){
    const entry=privateMirrors.get(target);if(!entry)return;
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
  function ensurePrivateMirror(target,tree,userDraft=false){
    if(!target?.isConnected)return;
    const data=mirrorData(target,tree);
    const fingerprint=JSON.stringify(data);
    let entry=privateMirrors.get(target);
    if(entry&&entry.fingerprint===fingerprint)return;
    if(!entry){
      const id=crypto.randomUUID();
      const capability=crypto.randomUUID();
      const frame=document.createElement('iframe');
      frame.title='Incognix privately restored text';
      frame.setAttribute('sandbox','allow-scripts allow-same-origin');
      frame.setAttribute('aria-label','Privately restored chat text');
      frame.referrerPolicy='strict-origin';
      frame.src=chrome.runtime.getURL('inline.html')+'?id='+encodeURIComponent(id);
      frame.addEventListener('load',()=>{
        frame.contentWindow?.postMessage({type:'INCOGNIX_INLINE_AUTH',id,capability},extensionOrigin);
      });
      frame.style.cssText='position:fixed;left:0;top:0;z-index:2147483638;border:0;background:transparent;overflow:hidden;pointer-events:none;visibility:hidden;';
      entry={id,capability,frame,fingerprint:'',revision:0,ready:false,userDraft,
        originalMinHeight:target.style.minHeight,originalHeight:target.style.height,
        originalMaxHeight:target.style.maxHeight,originalOverflow:target.style.overflow};
      privateMirrors.set(target,entry);
    }
    entry.fingerprint=fingerprint;entry.userDraft=userDraft;entry.ready=false;entry.frame.style.visibility='hidden';
    const revision=++entry.revision;
    chrome.runtime.sendMessage({type:'INCOGNIX_DISPLAY_PUT',id:entry.id,capability:entry.capability,data}).then(result=>{
      if(!result?.ok||!privateMirrors.has(target)||entry.revision!==revision)return;
      if(!entry.frame.isConnected)document.documentElement.appendChild(entry.frame);
      else entry.frame.contentWindow?.postMessage({type:'INCOGNIX_INLINE_REFRESH',id:entry.id},extensionOrigin);
      queueMirrorPositions();
    }).catch(()=>{/* Keep the tokenized provider text visible if the private renderer fails. */});
  }
  function scanPrivateMirrors(){
    mirrorTimer=null;
    const found=new Set();
    for(const message of userMessages().slice(-30)){
      const draft=claudeDraftFor(message);
      if(!draft)continue;
      const target=draftTextTarget(message,draft);
      found.add(target);
      ensurePrivateMirror(target,{tag:'div',children:[{text:draft.originalText}]},true);
    }
    if(Object.keys(activePlaceholderMap).length){
      const assistantNodes=document.querySelectorAll('.font-claude-response,[data-testid="assistant-message"],.standard-markdown,[class*="font-claude"]');
      for(const section of assistantNodes){
        if(!section.isConnected||!ownsToken(section.textContent||''))continue;
        const walker=document.createTreeWalker(section,NodeFilter.SHOW_TEXT);
        let node,count=0;
        while((node=walker.nextNode())&&++count<750){
          if(!ownsToken(node.nodeValue||''))continue;
          const target=textIsland(node,section);
          if(target&&!found.has(target)){
            found.add(target);
            ensurePrivateMirror(target,inlineTree(target));
          }
        }
      }
    }
    for(const target of privateMirrors.keys())if(!target.isConnected)removePrivateMirror(target);
    queueMirrorPositions();
  }
  function schedulePrivateMirrors(){
    if(mirrorTimer!==null)return;
    mirrorTimer=setTimeout(scanPrivateMirrors,85);
  }
  function restoreAllPlaceholdersInPage(map){
    if(map&&typeof map==='object')Object.assign(activePlaceholderMap,map);
    // The provider page keeps only opaque tokens; all restored display text is
    // rendered by an extension-origin iframe fetched through extension IPC.
    schedulePrivateMirrors();
  }
  function resizePrivateMirrors(){
    positionQueued=false;
    for(const [target,entry] of privateMirrors){
      if(!target.isConnected){removePrivateMirror(target);continue;}
      const r=target.getBoundingClientRect();
      if(!r.width||!r.height||r.bottom<0||r.top>innerHeight){entry.frame.style.visibility='hidden';continue;}
      let left=Math.max(0,-r.left),right=Math.max(0,r.right-innerWidth);
      let top=Math.max(0,-r.top),bottom=Math.max(0,r.bottom-innerHeight);
      for(let anc=target.parentElement;anc&&anc!==document.documentElement;anc=anc.parentElement){
        const style=getComputedStyle(anc);
        if(!/(auto|scroll|hidden|clip)/.test(style.overflowY+style.overflowX))continue;
        const ar=anc.getBoundingClientRect();
        if(ar.width&&ar.height){top=Math.max(top,ar.top-r.top);bottom=Math.max(bottom,r.bottom-ar.bottom);left=Math.max(left,ar.left-r.left);right=Math.max(right,r.right-ar.right);}
      }
      entry.frame.style.visibility=(!entry.ready||top+bottom>=r.height||left+right>=r.width)?'hidden':'visible';
      entry.frame.style.left=r.left+'px';entry.frame.style.top=r.top+'px';
      entry.frame.style.width=Math.max(1,r.width)+'px';entry.frame.style.height=Math.max(1,r.height)+'px';
      entry.frame.style.clipPath=`inset(${Math.max(0,top)}px ${Math.max(0,right)}px ${Math.max(0,bottom)}px ${Math.max(0,left)}px)`;
    }
  }
  function queueMirrorPositions(){
    if(positionQueued)return;positionQueued=true;requestAnimationFrame(resizePrivateMirrors);
  }
  window.addEventListener('message',event=>{
    if(event.origin!==extensionOrigin||event.data?.type!=='INCOGNIX_INLINE_MEASURE')return;
    const found=[...privateMirrors.entries()].find(([,entry])=>entry.id===event.data.id&&entry.frame.contentWindow===event.source);
    if(!found)return;
    const [target,entry]=found;
    entry.ready=true;
    const height=Number(event.data.height);
    if(Number.isFinite(height)&&height>0&&height<18000){
      const nativeHeight=target.getBoundingClientRect().height;
      if(entry.userDraft){
        const compactHeight=Math.max(height,parseFloat(getComputedStyle(target).lineHeight)||16);
        target.style.height=Math.ceil(compactHeight)+'px';
        target.style.maxHeight=Math.ceil(compactHeight)+'px';
        target.style.overflow='hidden';
      }else if(height>nativeHeight+2)target.style.minHeight=Math.ceil(height)+'px';
    }
    target.classList.add('incognix-private-text-mask');
    queueMirrorPositions();
  });
  const privateMirrorObserver=new MutationObserver(mutations=>{
    if(mutations.some(m=>m.type==='characterData'||m.addedNodes?.length||m.removedNodes?.length))schedulePrivateMirrors();
  });
  if(document.body)privateMirrorObserver.observe(document.body,{subtree:true,childList:true,characterData:true});
  document.addEventListener('scroll',queueMirrorPositions,true);
  window.addEventListener('resize',queueMirrorPositions);

  // ── Robust response watcher ───────────────────────────────────────────────
  let watchingForResponse=false;
  function latestAssistantText(){
    const nodes=[...document.querySelectorAll('.font-claude-response, [data-testid="assistant-message"]')];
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
      if(Object.keys(activePlaceholderMap).length || claudeSentDrafts.length){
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
          showNotice('Could not isolate Claude’s native editor');
        }
      }else enabled=true;
    }else enabled=false;
    render();
  });
  new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true});
  addEventListener('scroll',schedule,true);addEventListener('resize',schedule);
  setInterval(render,500);
})();
