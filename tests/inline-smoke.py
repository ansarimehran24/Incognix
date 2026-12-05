"""Synthetic inline viewer smoke test; no provider login or network."""
from pathlib import Path
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from shutil import which
from playwright.sync_api import sync_playwright
base=Path(__file__).parent.parent
def server():
    handler=partial(SimpleHTTPRequestHandler,directory=str(base))
    instance=ThreadingHTTPServer(('127.0.0.1',0),handler)
    Thread(target=instance.serve_forever,daemon=True).start()
    return instance

extension_server=server()
provider_server=None
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True,executable_path=which('chromium') or '/usr/bin/chromium',args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':700,'height':400})
    page.add_init_script('''window.chrome={runtime:{sendMessage:async message=>message.type==='INCOGNIX_DISPLAY_GET'
      ? {ok:true,data:{tree:{tag:'p',children:[{text:'Dear Mira, your PAN is ABCDE1234F; <script>window.__bad=true</script>'}]},style:{fontFamily:'Arial',fontSize:'16px',lineHeight:'24px',color:'rgb(11, 11, 11)'}}}
      : {ok:true}}}''')
    display_id='11111111-2222-4333-8444-555555555555'
    capability='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    page.goto(f'http://127.0.0.1:{extension_server.server_port}/inline.html?id={display_id}')
    page.evaluate("""({id,capability}) => window.postMessage(
      {type:'INCOGNIX_INLINE_AUTH',id,capability},location.origin)""",{'id':display_id,'capability':capability})
    page.wait_for_function("document.querySelector('#mirror').textContent.includes('Dear Mira')")
    assert 'ABCDE1234F' in page.locator('#mirror').inner_text()
    assert page.locator('#mirror script').count()==0
    assert page.evaluate('window.__bad') is None
    print('inline extension view smoke test: PASS (data rendered as text, markup inert)')

    # A provider page and the extension-owned renderer on different origins:
    # the fictional original must appear only inside the isolated frame.
    provider_server=server()
    try:
        context=browser.new_context()
        context.add_init_script("""window.chrome={
          runtime:{sendMessage:async message=>message.type==='INCOGNIX_DISPLAY_GET'
            ? {ok:true,data:{tree:{tag:'p',children:[{text:'Fictional customer: Mira Example; code: DEMO-4821'}]},style:{fontFamily:'Arial',fontSize:'16px',lineHeight:'24px',color:'rgb(11, 11, 11)'}}}
            : {ok:true}}
        };""")
        isolated=context.new_page()
        isolated.goto(f'http://127.0.0.1:{provider_server.server_port}/README.md')
        isolated.set_content('<main>Provider-visible redacted value: [PRIVATE_PERSON_1_ABCDEF]</main>')
        isolated.evaluate("""({url,id,capability}) => {
          const frame=document.createElement('iframe');
          frame.id='private-renderer';
          frame.setAttribute('sandbox','allow-scripts allow-same-origin');
          frame.referrerPolicy='strict-origin';
          frame.addEventListener('load',()=>{
            frame.contentWindow.postMessage({type:'INCOGNIX_INLINE_AUTH',id,capability},new URL(url).origin);
          });
          frame.src=url;
          document.body.appendChild(frame);
        }""",{'url':f'http://127.0.0.1:{extension_server.server_port}/inline.html?id={display_id}',
              'id':display_id,'capability':capability})
        isolated.frame_locator('#private-renderer').locator('#mirror').wait_for()
        # The top-level page itself never contains the restored fictional values.
        assert 'Mira Example' not in isolated.locator('body').inner_text()
        assert 'Mira Example' in isolated.frame_locator('#private-renderer').locator('#mirror').inner_text()
        # Provider scripts cannot inspect the cross-origin extension frame.
        assert isolated.evaluate("""() => {
          try{return !!document.querySelector('#private-renderer').contentDocument?.body}
          catch{return false}
        }""") is False
        print('Claude-style isolated restoration smoke test: PASS (fictional value stays in cross-origin extension frame)')
        context.close()
    finally:
        if provider_server:provider_server.shutdown()
        extension_server.shutdown()
    browser.close()
