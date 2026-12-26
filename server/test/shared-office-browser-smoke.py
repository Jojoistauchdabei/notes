# Optional: npm ci && npm run build
# CHROMIUM_PATH=/path/to/chromium python server/test/shared-office-browser-smoke.py
import os, tempfile, subprocess, socket, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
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
            try: urllib.request.urlopen(url+'api/health',timeout=.5); break
            except Exception:time.sleep(.1)
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
            owner_ctx=browser.new_context()
            original=owner_ctx.new_page()
            original.goto(url,wait_until='domcontentloaded')
            original.wait_for_function('window.FederwerkApi && window.state')
            with original.expect_navigation(wait_until='load'):
                original.evaluate("() => { void FederwerkApi.register('owner@example.org','test-password-123','Owner'); }")
            original.evaluate("async () => { await window.federwerkReady; await FederwerkSync.syncNow(); }")
            # Shared plain text is a Writer action. New documents now open in ArtCraft.
            original.wait_for_function('window.FederwerkScope?.id')
            original.evaluate("""async () => {
                await window.federwerkReady;
                const book = FederwerkOfficeDoc.create('doc','QA');
                window.state.books.unshift(book);
                persistNow();
                FederwerkOfficeWriter.openBook(book.id);
            }""")
            original.locator('#officeBlocks [contenteditable=true]').first.fill('Ausgangstext')
            original.locator('.office-actions summary').click()
            original.get_by_role('button',name='Geteilte Textkopie (WordCraft)').click()
            modal=original.get_by_role('dialog',name='Geteilte Textkopie (WordCraft)')
            expect(modal.get_by_role('textbox',name='Vorschau der freizugebenden Textkopie')).to_have_value('Ausgangstext')
            modal.get_by_role('combobox',name='Gastrolle').select_option('edit')
            modal.get_by_role('button',name='Textkopie und Gastlink erstellen').click()
            guest_link=modal.get_by_role('textbox',name='Textkopie-Gastlink')
            expect(guest_link).to_be_visible(timeout=10000)
            share=guest_link.input_value()
            ownlink=modal.get_by_role('link',name='Revision 1')
            expect(ownlink).to_be_visible()
            owner=owner_ctx.new_page();owner.goto(url.rstrip('/')+ownlink.get_attribute('href'),wait_until='domcontentloaded')
            od=owner.get_by_role('textbox',name='Geteilter Text')
            expect(od).to_have_value('Ausgangstext')
            guest_ctx=browser.new_context(viewport={'width':393,'height':852},has_touch=True,is_mobile=True)
            guest=guest_ctx.new_page();guest.goto(share,wait_until='domcontentloaded')
            guest.get_by_role('button',name='Gastlink öffnen').click()
            gd=guest.get_by_role('textbox',name='Geteilter Text')
            expect(gd).to_have_value('Ausgangstext')
            assert not guest_ctx.cookies() and '#guest=' not in guest.url
            od.fill('Owner Entwurf')
            gd.fill('Gast gewinnt')
            guest.get_by_role('button',name='Revision speichern').click()
            expect(guest.locator('#sharedStatus')).to_contain_text('Revision 2')
            # Owner's dirty draft conflicts via polling or stale CAS, without overwrite.
            owner.get_by_role('button',name='Revision speichern').click(timeout=1500) if owner.get_by_role('button',name='Revision speichern').is_enabled() else None
            expect(owner.get_by_role('textbox',name='Aktuelle Server-Fassung')).to_have_value('Gast gewinnt',timeout=15000)
            expect(od).to_have_value('Owner Entwurf')
            owner.get_by_role('button',name='Aktuellen Stand übernehmen, Entwurf separat behalten').click()
            expect(owner.get_by_role('textbox',name='Vorheriger eigener Entwurf')).to_have_value('Owner Entwurf')
            expect(od).to_have_value('Gast gewinnt')
            od.fill('Gemeinsam abgeglichen')
            owner.get_by_role('button',name='Revision speichern').click()
            expect(gd).to_have_value('Gemeinsam abgeglichen',timeout=15000)
            print('PASS: owner + accountless guest share one copy, conflict preserves draft, explicit reconciliation syncs',flush=True)
            owner.get_by_text('Einladungen verwalten',exact=True).click()
            owner.get_by_role('combobox',name='Gastrolle').select_option('read')
            owner.get_by_role('button',name='Weiteren Gastlink erzeugen').click()
            newlink=owner.get_by_role('textbox',name='Gastlink')
            expect(newlink).to_be_visible(timeout=10000)
            reader_ctx=browser.new_context()
            reader=reader_ctx.new_page();reader.goto(newlink.input_value(),wait_until='domcontentloaded')
            reader.get_by_role('button',name='Gastlink öffnen').click()
            expect(reader.get_by_role('textbox',name='Geteilter Text')).to_have_value('Gemeinsam abgeglichen')
            assert reader.get_by_role('textbox',name='Geteilter Text').get_attribute('readonly') is not None
            expect(reader.get_by_role('button',name='Revision speichern')).to_be_disabled()
            owner.locator('#sharedLinks p').filter(has_text='Bearbeiten').get_by_role('button',name='Einladung widerrufen').click()
            expect(guest.locator('#sharedStatus')).to_contain_text('Freigabe beendet',timeout=15000)
            assert not guest.locator('#sharedEditor').is_visible()
            expect(reader.get_by_role('textbox',name='Geteilter Text')).to_have_value('Gemeinsam abgeglichen')
            modal.get_by_role('button',name='Schließen').click()
            assert original.locator('#officeBlocks').inner_text()=='Ausgangstext'
            print('PASS: independent read-only guest, revocation only one link, original WordCraft document untouched',flush=True)
            browser.close()
    finally:
        server.terminate()
        try:server.wait(timeout=5)
        except subprocess.TimeoutExpired:server.kill()
