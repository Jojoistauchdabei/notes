"""Optional actual-browser import smoke; only synthetic fixtures.

pip install playwright python-docx openpyxl python-pptx Pillow reportlab
playwright install chromium
python scripts/ui-import-smoke.py
Set FEDERWERK_CHROMIUM for a local Chromium executable.
"""
import functools
import http.server
import os
from pathlib import Path
import subprocess
import tempfile
import threading
from zipfile import ZipFile

from docx import Document
from openpyxl import Workbook
from pptx import Presentation
from pptx.util import Inches
from PIL import Image
from reportlab.pdfgen import canvas
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

def make_fixtures(d):
    doc=Document()
    doc.add_paragraph('QA Word Text 12345678')
    doc.save(d/'test.docx')
    wb=Workbook()
    wb.active['A1']='QA Excel Text 12345678'
    wb.save(d/'test.xlsx')
    deck=Presentation()
    slide=deck.slides.add_slide(deck.slide_layouts[6])
    slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1)).text='QA PowerPoint Text 12345678'
    deck.save(d/'test.pptx')
    Image.new('RGB',(100,80),(180,210,200)).save(d/'test.png')
    pdf=canvas.Canvas(str(d/'test.pdf'))
    pdf.drawString(72,720,'QA PDF text 12345678')
    pdf.save()
    (d/'test.html').write_text('<html><body><p>QA HTML Text 12345678</p><script>window.unexpected=1</script></body></html>',encoding='utf-8')
    (d/'test.txt').write_text('QA Text 12345678',encoding='utf-8')
    with ZipFile(d/'test.zip','w') as archive:
        archive.writestr('folder/test.md','QA ZIP Text 12345678')
    g=d/'test.goodnotes'
    subprocess.run(['node','-e',"""
const B=require('./tests/build-gn'),fs=require('fs');
const id='aaaaaaaa-0000-4000-8000-aaaaaaaa0001'
const page=B.delimited([B.msg([[1,2,B.str(id)],[7,2,B.strokeField7(id,{quads:[[100,100,150,150]],width:3})]])]);
fs.writeFileSync(process.argv[1],B.zipStore([['index.notes.pb',B.delimited([B.msg([[1,2,B.str(id)],[2,2,B.str('notes/page1')]])])],['notes/page1',page],['index.events.pb',B.eventsWithTitle('QA')]]));
""",str(g)],cwd=ROOT,check=True)
    # The original synthetic ZIP builder uses zero CRC placeholders; produce a
    # standard ZIP for browser import with correct CRCs.
    raw=g.read_bytes()
    with ZipFile(g) as archive:
        members={}
        for info in archive.infolist():
            off=info.header_offset
            start=off+30+int.from_bytes(raw[off+26:off+28],'little')+int.from_bytes(raw[off+28:off+30],'little')
            members[info.filename]=raw[start:start+info.compress_size]
    with ZipFile(g,'w') as archive:
        for name,data in members.items():
            archive.writestr(name,data)

class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

def main():
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    url=f'http://127.0.0.1:{server.server_port}/'
    failed=[]
    try:
        with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
            d=Path(tmp);make_fixtures(d)
            options={'args':['--no-sandbox']}
            if os.environ.get('FEDERWERK_CHROMIUM'):
                options['executable_path']=os.environ['FEDERWERK_CHROMIUM']
            browser=pw.chromium.launch(**options)
            for ext,expected in [('txt','QA Text'),('html','QA HTML Text'),('docx','QA Word Text'),('xlsx','QA Excel Text'),('pptx','QA PowerPoint Text'),('zip','QA ZIP Text'),('png',None),('goodnotes',None),('pdf',None)]:
                page=browser.new_page(viewport={'width':1363,'height':936})
                page.set_default_timeout(12000)
                msgs=[];errs=[]
                page.on('dialog',lambda dialog:(msgs.append(dialog.message),dialog.accept()))
                page.on('pageerror',lambda e:errs.append(str(e)))
                try:
                    page.goto(url,wait_until='domcontentloaded')
                    page.locator('#createMenu summary').click()
                    page.get_by_role('button',name='Notizbuch',exact=True).click()
                    page.locator('.ink-page-add').click()
                    with page.expect_file_chooser() as info:
                        page.get_by_role('button',name='Dateien als Seiten importieren').click()
                    info.value.set_files(str(d/('test.'+ext)))
                    page.wait_for_function("document.querySelector('.ink-pages span').textContent==='2 / 2'")
                    if expected:
                        assert page.get_by_text(expected,exact=False).count()>0
                    assert not page.evaluate('window.unexpected===1')
                    assert not errs,errs
                    print(f'PASS {ext}: imported through browser chooser, page count 2/2; {msgs}',flush=True)
                except Exception as e:
                    failed.append(ext)
                    print(f'FAIL {ext}: {type(e).__name__} {e}; alerts={msgs}; errors={errs}',flush=True)
                finally:
                    page.close()
            browser.close()
    finally:
        server.shutdown()
    if failed:
        raise SystemExit('Failed formats: '+', '.join(failed))

if __name__ == '__main__':
    main()
