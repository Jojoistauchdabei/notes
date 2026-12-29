import os, threading, functools, http.server, tempfile
from pathlib import Path
import fitz
from playwright.sync_api import sync_playwright
class Handler(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=Path(__file__).resolve().parents[1]))
threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory() as d:
 path=Path(d)/'lesson.pdf'
 pdf=fitz.open()
 for colour in ((1,0,0),(0,0,1)):
  page=pdf.new_page(width=400,height=600)
  page.draw_rect(fitz.Rect(20,20,380,100),color=colour,fill=colour)
  page.insert_text((30,200),'PDF workspace QA')
 pdf.save(path);pdf.close()
 with sync_playwright() as pw:
  opts={'args':['--no-sandbox']}
  if os.environ.get('FEDERWERK_CHROMIUM'): opts['executable_path']=os.environ['FEDERWERK_CHROMIUM']
  browser=pw.chromium.launch(**opts)
  page=browser.new_page(viewport={'width':1363,'height':936},accept_downloads=True)
  page.route('**/*',lambda route:route.continue_() if route.request.url.startswith('http://127.0.0.1:') else route.abort())
  errs=[];msgs=[];page.on('pageerror',lambda e:errs.append(str(e)));page.on('dialog',lambda dialog:(msgs.append(dialog.message),dialog.accept()))
  page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
  page.locator('#createMenu').click();page.locator('#newFolderAction').click();page.locator('#fwDlgInput').fill('PDF QA Projekt');page.locator('#fwDlgOk').click()
  page.locator('#createMenu').click()
  with page.expect_file_chooser() as info:
   page.locator('#creationWheel button',has_text='Import').click()
  info.value.set_files(str(path));page.locator('#fwDlgOk').click()
  page.wait_for_function("openBook()?.kind==='pdf' && openBook()?.pages.length===2", timeout=60000)
  data=page.evaluate("({id:openBook().id,kind:openBook().kind,folder:openBook().folderId,pages:openBook().pages.map(p=>({bg:!!p.bg,id:p.id}))})")
  assert data['folder'] and all(p['bg'] for p in data['pages']),data
  page.locator('[data-tool=pen]').click()
  page.keyboard.press('Escape')
  canvas=page.locator('#overlayCanvas');canvas.scroll_into_view_if_needed()
  box=canvas.bounding_box();x=box['x']+box['width']*.45;y=box['y']+100
  page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+50,y+30,steps=6);page.mouse.up()
  assert page.evaluate('openBook().pages[0].strokes.length')>0
  page.wait_for_timeout(700)
  page.reload(wait_until='domcontentloaded')
  page.wait_for_function("state.books.some(b=>b.kind==='pdf' && b.pages.length===2 && b.pages[0].strokes.length>0)")
  page.evaluate('showLibrary(); openCraftOverlay()')
  page.locator('[data-craft-open][data-craft-open="'+data['id']+'"]').click()
  page.locator('.ink-share summary').click()
  with page.expect_download(timeout=60000) as dl:
   page.get_by_role('button',name='Notizbuch als Raster-PDF exportieren').click()
  out=Path(d)/'export.pdf';dl.value.save_as(out)
  result=fitz.open(out)
  assert len(result)==2 and len(result[0].get_images()) and len(result[1].get_images())
  rgb=result[0].get_pixmap().pixel(40,40);assert rgb[0]>180 and rgb[1]<75,rgb
  assert not msgs and not errs,(msgs,errs)
  print('PASS PDF project folder, two pages, actual pen stroke, reload, catalogue reopen, downloaded valid 2-page PDF containing original red raster',data,result[0].rect)
  browser.close()
