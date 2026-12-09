"""Exercise full and rectangular concealment from two open seats."""
from functools import partial
from http.server import ThreadingHTTPServer
from shutil import which
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from table_editor import QuietHandler, ROOT


def check(browser, url):
    ctx = browser.new_context(viewport={"width": 1400, "height": 900})
    gm, player = ctx.new_page(), ctx.new_page()
    errors = []
    for page in (gm, player):
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(url)
    g, p = gm.locator, player.locator
    p("[data-seat=iva]").click()
    p("#field-toggle").click()
    g("#scene-library").click()
    g("#scene-example").click()
    g("#scene-apply").click()
    expect(p("#grid.with-art")).to_be_visible()
    expect(p("#scene-hide")).to_be_hidden()
    g("#scene-hide").click()
    expect(p(".fog-covered")).to_have_count(160)
    expect(p("#grid.with-art")).to_have_count(0)
    expect(p("#grid .occupied")).to_have_count(0)
    expect(g("#grid.with-art")).to_be_visible()
    expect(g(".fog-guide")).to_have_count(160)
    g("[data-tool=fog]").click()
    g("#fog-mode").select_option("show")
    cells = g("#grid .cell")
    cells.nth(0).click()
    cells.nth(17).click()
    expect(p(".fog-covered")).to_have_count(156)
    expect(p("#grid.with-art")).to_be_visible()
    # Inspect the actual delivered bitmap: concealed pixels have been painted out.
    pixels = p("#grid").evaluate("""async el=>{
        const img=new Image();img.src=getComputedStyle(el).backgroundImage.slice(5,-2);
        await img.decode();const c=document.createElement('canvas');c.width=1024;c.height=640;
        const ctx=c.getContext('2d');ctx.drawImage(img,0,0,1024,640);
        return [32,480].map(x=>Array.from(ctx.getImageData(x,32,1,1).data).slice(0,3));
    }""")
    assert max(abs(a-b) for a,b in zip(pixels[1], [54,59,57])) < 6
    assert pixels[0] != pixels[1]
    g("#scene-hide").click()
    expect(p(".fog-covered")).to_have_count(160)
    g("#scene-hide").click()
    expect(p(".fog-covered")).to_have_count(156)
    gm.reload()
    expect(g(".fog-guide")).to_have_count(156)
    g("[data-tool=fog]").click()
    g("#fog-clear").click()
    expect(p(".fog-covered")).to_have_count(0)
    g("#undo").click()
    expect(p(".fog-covered")).to_have_count(156)
    p("#tray-toggle").click()
    expect(p("#throw")).to_be_visible()
    assert not errors, errors
    ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=ROOT)) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser=pw.chromium.launch(executable_path=which("chromium"))
        check(browser,f"http://127.0.0.1:{server.server_port}/table.html?demo=scene")
        browser.close()
        print("Full hide, partial reveal, masked pixels, reload and undo passed")
