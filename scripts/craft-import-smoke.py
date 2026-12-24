"""Optional actual Chromium smoke for the graphics notebook import.
pip install playwright; playwright install chromium
FEDERWERK_CHROMIUM=/path/to/chromium python scripts/craft-import-smoke.py
"""
import functools, http.server, os, struct, tempfile, threading, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=Path(__file__).resolve().parents[1]))
threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory() as d:
    p=Path(d)
    p.joinpath('test.psd').write_bytes(b'8BPS'+struct.pack('>H',1)+bytes(6)+struct.pack('>HIIHH',3,2,2,8,3)+bytes(12)+struct.pack('>H',0)+bytes([255,0,0,255,0,255,0,255,0,0,255,255]))
    p.joinpath('test.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="red"/></svg>')
    p.joinpath('evil.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="window.unexpected=1"><rect width="100" height="100"/></svg>')
    with zipfile.ZipFile(p/'test.idml','w') as z:
        z.writestr('mimetype','application/vnd.adobe.indesign-idml-package')
        z.writestr('Stories/Story_u1.xml','<?xml version="1.0"?><idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story><ParagraphStyleRange><CharacterStyleRange><Content>QA DesignCraft Text</Content></CharacterStyleRange></ParagraphStyleRange></Story></idPkg:Story>')
    with sync_playwright() as pw:
        opts={'args':['--no-sandbox']}
        if os.environ.get('FEDERWERK_CHROMIUM'): opts['executable_path']=os.environ['FEDERWERK_CHROMIUM']
        browser=pw.chromium.launch(**opts)
        for file in ['test.psd','test.svg','test.idml','evil.svg']:
            page=browser.new_page(viewport={'width':1363,'height':936})
            msgs=[];errs=[]
            page.on('dialog',lambda dialog:(msgs.append(dialog.message),dialog.accept()))
            page.on('pageerror',lambda e:errs.append(str(e)))
            page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
            page.locator('#createMenu summary').click()
            page.get_by_role('button',name='Notizbuch',exact=True).click()
            page.locator('.ink-page-add').click()
            with page.expect_file_chooser() as info:
                page.get_by_role('button',name='Dateien als Seiten importieren').click()
            info.value.set_files(str(p/file))
            page.wait_for_function("documentImportRunning===false")
            if file=='evil.svg':
                assert page.locator('.ink-pages span').text_content()=='1 / 1'
                assert any('aktive Attribute' in msg for msg in msgs),msgs
            else:
                assert page.locator('.ink-pages span').text_content()=='2 / 2'
                if file=='test.idml': assert page.get_by_text('QA DesignCraft Text',exact=False).count()>0
            assert not page.evaluate('window.unexpected===1')
            assert not errs,errs
            print('PASS',file,msgs)
            page.close()
        browser.close()
