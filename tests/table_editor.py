"""Run with Python, Playwright and Chromium installed: python tests/table_editor.py."""
import json
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check_editor(browser, url, width):
    context = browser.new_context(viewport={"width": width, "height": 900})
    try:
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url)
        field = page.locator("#grid")
        def cell(i):
            return field.locator(".cell").nth(i)
        field.locator(".cell").first.wait_for()
        cell(0).focus()
        page.keyboard.press("2")
        page.locator("#terrain-pick").select_option("mountains")
        page.locator("#object-size").select_option("1.25")
        # Hold the first persistence operation while the GM sizes and places the next rock.
        page.evaluate("""() => {
            const locks=navigator.locks, original=locks.request.bind(locks);
            locks.request=(key, task)=>{
                locks.request=original;
                return original(key, async()=>{
                    await new Promise(finish=>{window.releasePaint=finish;});
                    return task();
                });
            };
        }""")
        cell(96).click()
        page.wait_for_function("typeof window.releasePaint==='function'")
        page.keyboard.press("BracketRight")
        expect(page.locator("#object-size")).to_have_value("2.5")
        page.keyboard.press("BracketRight")
        page.keyboard.press("BracketRight")
        cell(99).click()
        page.evaluate("window.releasePaint()")
        # The larger boulder occupies two cells in the same world-space SVG.
        for x, size in ((.5, .5), (3.5, 2)):
            page.wait_for_function("""([x,size]) => [...document.querySelectorAll('#tac-land use[href="#land-boulder"]')]
                .some(el=>Number(el.getAttribute('width'))===size && el.parentNode.transform.baseVal[0].matrix.e===x
                    && el.parentNode.transform.baseVal[0].matrix.f===6.5)""", arg=[x,size])
        page.keyboard.press("4")
        controls = page.locator("#mark-fields")
        effect = controls.locator("select")
        label = controls.locator("[type=text]")
        shapes = page.locator("#tac-ink .tac-mark")
        cases = [
            ("fire", "circle", 70, 72), ("frost", "box", 43, 60),
            ("poison", "cone", 87, 84), ("smoke", "box", 117, 117),
            ("lightning", "cone", 98, 100)
        ]
        for n, (preset, kind, start, end) in enumerate(cases):
            page.locator("#area-kind").select_option(kind)
            effect.select_option(preset)
            label.fill("Зона " + str(n))
            cell(start).click()
            cell(end).focus()
            if start != end:
                expect(page.locator("#tac-preview .ghost")).to_have_count(1)
                expect(shapes).to_have_count(n)
            cell(end).click()
            expect(shapes).to_have_count(n+1)
            expect(shapes.nth(n).locator(f'[fill="url(#zone-{preset})"]')).to_have_count(1)
        cell(0).focus()
        page.keyboard.press("7")
        cell(117).click()
        editor = page.locator("#edit-mark-fields")
        editor.locator("select").select_option("plain")
        editor.locator("[type=color]").fill("#257658")
        title = "Мост <A & Б>"
        editor.locator("[type=text]").fill(title)
        editor.locator("[type=text]").press("End")
        editor.locator("[type=text]").press("7")
        expect(editor.locator("[type=text]")).to_have_value(title + "7")
        page.locator("#save-mark").click()
        expect(shapes.nth(3).locator("title")).to_contain_text(title+"7")
        page.locator("#scene-library").click()
        with page.expect_download() as download:
            page.locator("#scene-export").click()
        saved = json.loads(Path(download.value.path()).read_text())
        assert [saved["layers"]["cells"][i]["size"] for i in ("96","99")] == [1.25,5]
        mark = saved["layers"]["marks"][3]
        assert mark["label"] == title+"7" and mark["color"] == "#257658" and "effect" not in mark
        page.locator("#scene-file").set_input_files({
            "name":"editor.json", "mimeType":"application/json", "buffer":json.dumps(saved).encode()
        })
        page.locator("#scene-apply").click()
        page.reload()
        expect(shapes).to_have_count(5)
        expect(shapes.nth(3).locator("title")).to_contain_text(title+"7")
        peer = context.new_page()
        peer.goto(url)
        expect(peer.locator(".ledger-row")).to_have_count(4)
        bar = peer.locator("#seat-select")
        if bar.is_visible():
            bar.select_option("iva")
        else:
            peer.locator('[data-seat="iva"]').click()
        peer.locator("#field-toggle").click()
        expect(peer.locator("#tac-ink .tac-mark")).to_have_count(5)
        peer.locator(".cell").nth(117).focus()
        peer.keyboard.press("7")
        expect(peer.locator("#tac-editor")).to_be_hidden()
        expect(peer.locator("#cell-info")).to_contain_text(title+"7")
        cell(0).focus()
        page.keyboard.press("6")
        cell(117).click()
        expect(peer.locator("#tac-ink .tac-mark")).to_have_count(4)
        page.keyboard.press("5")
        cell(10).click()
        page.keyboard.press("Escape")
        expect(page.locator("#tac-preview .tac-pin")).to_have_count(0)
        expect(shapes).to_have_count(4)
        page.keyboard.press("+")
        expect(page.locator("#zoom-fit")).to_have_text("125%")
        page.keyboard.press("0")
        expect(page.locator("#zoom-fit")).to_have_text("По ширине")
        page.keyboard.press("?")
        expect(page.locator("#board-heading")).to_have_text("Горячие клавиши")
        page.keyboard.press("Escape")
        expect(page.locator("#board-dialog")).not_to_be_visible()
        page.keyboard.press("1")
        cell(80).click()
        page.keyboard.press("Escape")
        expect(page.locator("#move-actions")).to_be_hidden()
        cell(80).click()
        page.keyboard.press("Enter")
        expect(cell(80)).to_have_class(re.compile("occupied"))
        page.locator("#tray-toggle").click()
        page.keyboard.press("i")
        expect(page.locator("#stances")).to_be_visible()
        page.keyboard.press("f")
        expect(page.locator("#stances")).to_be_hidden()
        page.keyboard.press("2")
        expect(page.locator(".own .unrolled.d6").first).to_be_visible()
        page.keyboard.press("r")
        expect(page.locator("#throw-label")).to_have_text("Перебросить")
        assert not errors, errors
    finally:
        context.close()


def check_shared_history(browser, url):
    ctx=browser.new_context(viewport={'width':1440,'height':900})
    gm=ctx.new_page(); gm.goto(url)
    peer=ctx.new_page();peer.goto(url)
    q=gm.locator; v=peer.locator
    v('[data-seat=iva]').click()
    gmdice=v('#rolls [data-user=gm]')
    expect(gmdice).to_have_count(0)
    q('#tray-toggle').click()
    q('[data-add="8"]').click()
    expect(q('.own .unrolled').first).to_be_visible()
    expect(gmdice).to_have_count(0)
    q('#throw').click()
    expect(q('.roll-privacy')).to_contain_text('Только вам')
    expect(gmdice).to_have_count(0)
    q('.roll-privacy button').click()
    expect(gmdice).to_have_count(1)
    shown=gmdice.locator('.readout').all_text_contents()
    q('#throw').click()
    expect(q('.roll-privacy')).to_contain_text('Только вам')
    expect(gmdice.locator('.readout')).to_have_text(shown)
    current=q('.own .readout').all_text_contents()
    q('#roll-older').click()
    expect(q('.own .readout')).to_have_text(shown)
    expect(q('.own button.die')).to_have_count(0)
    expect(q('.roll-privacy button')).to_have_count(0)
    q('#roll-newer').click()
    expect(q('.own .readout')).to_have_text(current)
    gm.reload();q('#tray-toggle').click();q('#roll-older').click()
    expect(q('.own .readout')).to_have_text(shown)
    q('#roll-forget').click()
    expect(q('#roll-older')).to_be_disabled()
    expect(q('.own .readout')).to_have_text(current)
    expect(gmdice.locator('.readout')).to_have_text(shown)
    expect(v('#roll-history')).to_be_hidden()
    v('#throw').click()
    playerdice=q('.peer-list [data-user=iva]')
    expect(playerdice.locator('.peer-history')).to_have_count(1)
    v('[data-add="6"]').click()
    expect(playerdice.locator('.rolled').first).to_be_visible()
    expect(playerdice.locator('.unrolled').first).to_be_visible()
    playerdice.locator('.peer-history summary').click()
    expect(playerdice.locator('.peer-history .die').first).to_be_visible()
    q('[data-mode=initiative]').click();q('#throw').click()
    v('[data-mode=initiative]').click();expect(gmdice).to_have_count(0)
    q('#gm-toggle').click();v('#field-toggle').click()
    cell=lambda i:q('.cell').nth(i)
    other=lambda i:v('.cell').nth(i)
    q('[data-tool=area]').click()
    q('#area-kind').select_option('box')
    q('#mark-fields [data-field=label]').fill('Тлеющий мох')
    q('#mark-fields [data-field=effect]').select_option('fire')
    cell(116).click();cell(117).click()
    expect(v('#zone-key button')).to_have_text('Тлеющий мох')
    expect(q('#tac-ink text')).to_have_count(0)
    cell(116).focus();gm.keyboard.press('Control+z')
    expect(v('#zone-key button')).to_have_count(0)
    gm.keyboard.press('Control+Shift+z');expect(v('#zone-key button')).to_have_count(1)
    gm.keyboard.press('Delete'); expect(v('#zone-key button')).to_have_count(0)
    q('#undo').click(); expect(v('#zone-key button')).to_have_count(1)
    q('#zone-key button').click()
    expect(q('#tac-ink .highlight')).to_have_count(1)
    expect(q('#cell-info')).to_contain_text('Тлеющий мох')
    # Edits in separate tabs at unrelated cells survive a local undo.
    v('[data-seat=gm]').click()
    q('[data-tool=height]').click();q('#height-pick').fill('9');cell(119).click()
    v('[data-tool=height]').click();v('#height-pick').fill('8');other(121).click()
    cell(119).focus();gm.keyboard.press('Control+z')
    expect(q('#cell-info')).to_contain_text('0 м')
    cell(121).focus();expect(q('#cell-info')).to_contain_text('8 м')
    gm.keyboard.press('Control+y');cell(119).focus();expect(q('#cell-info')).to_contain_text('9 м')
    v('#height-pick').fill('6');other(119).click()
    gm.keyboard.press('Control+z');expect(q('#status')).to_contain_text('уже измен')
    expect(q('#cell-info')).to_contain_text('6 м')
    # Change branch and test guarded movement history and full board mode.
    q('[data-tool=move]').click();q('#gm-token').select_option('iva')
    cell(51).click();expect(cell(50)).to_have_class(re.compile('origin'))
    expect(cell(51)).to_have_class(re.compile('target'))
    q('#move-confirm').click();expect(cell(51)).to_have_class(re.compile('occupied'))
    q('#undo').click();expect(cell(50)).to_have_class(re.compile('occupied'));expect(cell(51)).not_to_have_class(re.compile('origin'))
    cell(50).focus();gm.keyboard.press('Meta+Shift+z');expect(cell(51)).to_have_class(re.compile('occupied'))
    gm.keyboard.press('f');expect(q('#field-expand')).to_have_attribute('aria-pressed','true')
    frame=q('#field').bounding_box(); assert frame['width']>1400 and frame['height']>=898,frame
    gm.keyboard.press('Escape');expect(q('#field-expand')).to_have_attribute('aria-pressed','false')
    widths={}
    for width in [320,390,768,1024,1440]:
        gm.set_viewport_size({'width':width,'height':900}); assert gm.evaluate('document.body.scrollWidth<=innerWidth'),width
        field=q('#grid').bounding_box(); widths[width]=round(field['width'])
    q('#field-expand').click();q('#zoom-in').click();q('#zoom-in').click();q('#zoom-in').click()
    cell(58).focus();viewport=q('#field .scroll');bounds=viewport.bounding_box()
    before=viewport.evaluate('v=>v.scrollLeft')
    gm.mouse.move(bounds['x']+bounds['width']*.7,bounds['y']+bounds['height']*.5)
    gm.keyboard.down('Space');gm.mouse.down();gm.mouse.move(bounds['x']+bounds['width']*.4,bounds['y']+bounds['height']*.4,steps=5);gm.mouse.up();gm.keyboard.up('Space')
    assert viewport.evaluate('v=>v.scrollLeft')>before
    expect(q('#move-actions')).to_be_hidden()
    q('#field-expand').click()
    q('#enemy-add').click()
    q('#enemy-name').fill('Страж')
    q('#enemy-position').select_option('159')
    q('#enemy-save').click()
    expect(cell(159)).to_have_class(re.compile('enemy'))
    q('#undo').click()
    expect(cell(159)).not_to_have_class(re.compile('enemy'))
    q('#redo').click()
    expect(cell(159)).to_have_class(re.compile('enemy'))
    cell(159).click()
    q('#enemy-edit').click()
    q('#enemy-name').fill('Часовой')
    q('#enemy-save').click()
    expect(cell(159)).to_have_attribute('title',re.compile('Часовой'))
    q('#undo').click()
    expect(cell(159)).to_have_attribute('title',re.compile('Страж'))
    q('#enemy-edit').click()
    q('#enemy-remove').click()
    q('#confirm-delete').click()
    expect(cell(159)).not_to_have_class(re.compile('enemy'))
    q('#undo').click()
    expect(cell(159)).to_have_class(re.compile('enemy'))
    ctx.close()
    print('Verified master dice, peer view, undo and redo, conflicts, trails, field focus and pan. Board widths:',widths)


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=ROOT)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as w:
                browser = w.chromium.launch(executable_path=which("chromium"))
                for width in (1366,390):
                    check_editor(browser, f"http://127.0.0.1:{server.server_port}/table.html?demo=scene", width)
                    print(f"Passed scene editor at {width}px", flush=True)
                check_shared_history(browser, f"http://127.0.0.1:{server.server_port}/table.html?demo=scene")
                browser.close()
        finally:
            server.shutdown()
