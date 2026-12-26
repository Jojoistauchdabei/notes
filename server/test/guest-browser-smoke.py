import os, tempfile, subprocess, socket, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
repo=str(Path(__file__).resolve().parents[2])
with tempfile.TemporaryDirectory() as d:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    url=f'http://127.0.0.1:{port}/'
    env=dict(os.environ,FW_PORT=str(port),FW_HOST='127.0.0.1',FW_APP_DIR=repo,FW_DATA_DIR=d,FW_FILES_DIR=d+'/files',FW_ARCHIVE_DIR=d+'/archive',FW_SESSION_SECRET='test-only')
    server=subprocess.Popen(['node','server/index.js'],cwd=repo,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for i in range(100):
            try:
                urllib.request.urlopen(url+'api/health',timeout=.5); break
            except Exception: time.sleep(.1)
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
            owner_ctx=browser.new_context()
            owner=owner_ctx.new_page()
            owner.goto(url,wait_until='domcontentloaded')
            owner.wait_for_function('window.FederwerkLive && window.FederwerkApi && window.state')
            with owner.expect_navigation(wait_until='load'):
                owner.evaluate("() => { void FederwerkApi.register('owner@example.org','test-password-123','Owner'); }")
            owner.evaluate("async () => { await window.federwerkReady; await FederwerkSync.syncNow(); }")
            owner.locator('#createMenu').click()
            owner.locator('#creationWheel button',has_text='Notizbuch').click()
            owner.wait_for_function('openBook() && currentPage()')
            orig=owner.evaluate('openBook().id')
            owner.evaluate("FederwerkLive.openDialog('host')")
            owner.locator('#liveAllowGuest').check()
            owner.locator('#liveMode').select_option('edit')
            owner.locator('#liveExpiry').select_option('1')
            owner.get_by_role('button',name='Freigabe starten').click()
            owner.wait_for_function("document.querySelector('#liveLink').value.includes('#guest=')")
            link=owner.locator('#liveLink').input_value()
            assert '#guest=' in link
            guest_ctx=browser.new_context()
            guest=guest_ctx.new_page()
            guest.goto(link,wait_until='domcontentloaded')
            guest.wait_for_function("document.querySelector('#liveCode').value.startsWith('#guest=')")
            assert not guest_ctx.cookies()
            assert '#guest=' not in guest.url
            guest.get_by_role('button',name='Live-Session beitreten').click()
            guest.wait_for_function('FederwerkLive.activeShare() && openBook()?._guestSession===true')
            assert guest.evaluate("FederwerkLive._state.me.userId.startsWith('g_')")
            assert guest.evaluate("FederwerkLive.isReadonlyGuest()") is False
            # Actual canvas pointer stroke.
            guest.locator("#liveOverlay").wait_for(state="hidden")
            canvas=guest.locator('#stage').bounding_box()
            assert canvas and canvas['width']>0
            x,y=canvas['x']+canvas['width']*.45,canvas['y']+min(canvas['height'], guest.viewport_size['height']-canvas['y'])*.4
            guest.mouse.move(x,y);guest.mouse.down();guest.mouse.move(x+55,y+20,steps=6);guest.mouse.up()
            guest.wait_for_function('currentPage().strokes.length>=1')
            owner.wait_for_function("(bookId)=>state.books.find(b=>b.id===bookId).pages[0].strokes.length>=1",arg=orig,timeout=20000)
            # Guest copy must not be persisted and not allowed to use account APIs.
            guest.wait_for_timeout(600)
            assert guest.evaluate("Object.values(localStorage).every(v=>!v.includes('live-'+FederwerkLive.activeShare().shareId) || !v.includes('strokes'))")
            assert guest.evaluate("async()=> (await fetch('/api/docs')).status") == 401
            print('PASS: real isolated accountless guest joined, drew a stroke and owner received it; no normal account access',flush=True)
            owner.evaluate('FederwerkLive.revoke()')
            guest.wait_for_function('!FederwerkLive.activeShare()',timeout=15000)
            assert guest.evaluate("state.books.every(b=>!b._guestSession)")
            print('PASS: revocation closed guest view and removed temporary book',flush=True)
            owner.evaluate("FederwerkLive.openDialog('host')")
            owner.locator('#liveAllowGuest').check()
            owner.locator('#liveMode').select_option('read')
            owner.get_by_role('button',name='Freigabe starten').click()
            owner.wait_for_function("document.querySelector('#liveLink').value.includes('#guest=')")
            second=browser.new_context()
            reader=second.new_page()
            reader.goto(owner.locator('#liveLink').input_value(),wait_until='domcontentloaded')
            reader.wait_for_function("document.querySelector('#liveCode').value.startsWith('#guest=')")
            reader.get_by_role('button',name='Live-Session beitreten').click()
            reader.wait_for_function('FederwerkLive.activeShare() && openBook()?._guestSession===true')
            reader.locator('#liveOverlay').wait_for(state='hidden')
            assert reader.evaluate('FederwerkLive.isReadonlyGuest()')
            n=reader.evaluate('currentPage().strokes.length')
            box=reader.locator('#stage').bounding_box(); x,y=box['x']+box['width']*.45, box['y']+min(box['height'], reader.viewport_size['height']-box['y'])*.4
            reader.mouse.move(x,y);reader.mouse.down();reader.mouse.move(x+50,y+25,steps=6);reader.mouse.up()
            assert reader.evaluate('currentPage().strokes.length')==n
            print('PASS: read guest sees content and canvas rejects a stroke',flush=True)
            owner.reload(wait_until='domcontentloaded')
            owner.wait_for_function('window.FederwerkLive && window.state')
            owner.evaluate("FederwerkLive.openDialog('host')")
            owner.locator('#liveGuestShares').get_by_role('button',name='Widerrufen').click(timeout=15000)
            reader.wait_for_function('!FederwerkLive.activeShare()',timeout=15000)
            print('PASS: owner reload can revoke a persisted guest link without its secret',flush=True)
            browser.close()
    finally:
        server.terminate()
        try:server.wait(timeout=5)
        except subprocess.TimeoutExpired:server.kill()
