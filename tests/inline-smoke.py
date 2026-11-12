"""Synthetic inline viewer smoke test; no provider login or network."""
from pathlib import Path
from playwright.sync_api import sync_playwright
base=Path(__file__).parent.parent
source=(base/'inline.js').read_text().replace("const id=new URLSearchParams(location.search).get('id');", "const id='11111111-2222-4333-8444-555555555555';")
css=(base/'inline.css').read_text()
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':700,'height':400})
    page.set_content(f'<style>{css}</style><div id="mirror"></div>')
    page.evaluate('''() => {window.chrome={runtime:{sendMessage:async() => ({ok:true,data:{tree:{tag:'p',children:[{text:'Dear Mira, your PAN is ABCDE1234F; <script>window.__bad=true</script>'}]},style:{fontFamily:'Arial',fontSize:'16px',lineHeight:'24px',color:'rgb(11, 11, 11)'}}})}}}''')
    page.add_script_tag(content=source)
    page.wait_for_function("document.querySelector('#mirror').textContent.includes('Dear Mira')")
    assert 'ABCDE1234F' in page.locator('#mirror').inner_text()
    assert page.locator('#mirror script').count()==0
    assert page.evaluate('window.__bad') is None
    print('inline extension view smoke test: PASS (data rendered as text, markup inert)')
    browser.close()
