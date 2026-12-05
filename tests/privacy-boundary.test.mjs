import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('Claude provider-page messages never receive originals or placeholder mappings', async()=>{
  const source=await readFile(new URL('../composer.js',import.meta.url),'utf8');
  const providerMessages=[];
  const extensionMessages=[];
  const handlers=new Map();
  const original='My name is Mira Example.';
  const token='[PRIVATE_PERSON_1_A1B2C3]';
  const draft={
    value:'',
    selectionStart:0,
    selectionEnd:0,
    addEventListener(type,handler){
      if(!handlers.has(type))handlers.set(type,[]);
      handlers.get(type).push(handler);
    },
    dispatchEvent(){},
    focus(){}
  };
  const status={textContent:''};
  const parent={postMessage(message){providerMessages.push(message);}};
  let secureSubmit;
  const context={
    URLSearchParams,
    location:{search:'?site=claude&nonce=private-test'},
    document:{documentElement:{dataset:{}},querySelector(selector){
      return selector==='#draft'?draft:selector==='#status'?status:null;
    }},
    parent,
    window:{addEventListener(){}},
    chrome:{
      storage:{
        local:{get(_defaults,callback){callback({incognixEngineMode:'fast'});}},
        onChanged:{addListener(){}}
      },
      runtime:{sendMessage:async message=>{
        extensionMessages.push(message);
        if(message.type==='INCOGNIX_PROCESS'){
          return {ok:true,sanitizedText:token,sessionId:'private-session',
            placeholderMap:{[token]:'Mira Example'},replacements:1,needApproval:[]};
        }
        if(message.type==='INCOGNIX_SECURE_SUBMIT')secureSubmit=message;
        return {ok:true};
      }}
    },
    Event,
    setTimeout,
    clearTimeout
  };

  runInNewContext(source,context);
  draft.value=original;
  for(const handler of handlers.get('keydown')||[]){
    handler({key:'Enter',shiftKey:false,isComposing:false,preventDefault(){},stopPropagation(){}});
  }
  for(let attempt=0;attempt<20&&!secureSubmit;attempt++){
    await new Promise(resolve=>setImmediate(resolve));
  }

  assert.ok(secureSubmit,'Claude submission should use the extension broker');
  assert.equal(secureSubmit.type,'INCOGNIX_SECURE_SUBMIT');
  assert.equal(secureSubmit.sessionId,'private-session');
  assert.equal(secureSubmit.clientId,'private-test');
  assert.deepEqual(Object.keys(secureSubmit).sort(),['clientId','sessionId','type']);
  const providerBus=JSON.stringify(providerMessages);
  assert.equal(providerBus.includes(original),false);
  assert.equal(providerBus.includes(token),false);
  assert.equal(providerBus.includes('placeholderMap'),false);
  assert.equal(providerBus.includes('Mira Example'),false);
  assert.equal(providerBus.includes('INCOGNIX_SUBMIT_SANITIZED'),false);
});
