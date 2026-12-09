"""Import scene artwork via the GM UI; reload both seats with delayed artwork."""
import json
from base64 import b64decode
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from table_editor import QuietHandler, ROOT


def check(browser, url):
    saved = {"name": "Старт", "background": None}
    art = {}
    errors = []
    ctx = browser.new_context()
    ctx.on("page", lambda p: p.on("pageerror", lambda e: errors.append(str(e))))
    ctx.route("**/lib/access.js", lambda route: route.fulfill(content_type="text/javascript", body="""
        export const requireGameAccess=async()=>({userId:'tester', campaign:{id:'test', name:'Тест'},
            isMaster:!location.search.includes('player')});
    """))

    def respond(route):
        resource = urlsplit(route.request.url).path.split("/")[-1]
        result = []
        if resource in ("table_board_snapshot", "table_gm_snapshot"):
            result = {"rolls": [], "tokens": [], "board": saved}
        elif resource == "table_load_encounter":
            scene = route.request.post_data_json["p_data"]
            key = str(len(art)+1) if scene["background"] else None
            if key:
                art[key] = scene["background"]
            saved.update(name=scene["name"], background=key, layers=scene["layers"])
        elif resource == "table_art":
            result = [{"id": saved["background"], "data": art[saved["background"]]}]
        route.fulfill(json=result)
    ctx.route("**/rest/v1/**", respond)
    gm = ctx.new_page()
    gm.goto(url)
    red = gm.evaluate("""() => {const c=document.createElement('canvas'); c.width=48; c.height=30;
        const g=c.getContext('2d');g.fillStyle='red';g.fillRect(0,0,48,30);return c.toDataURL();}""")
    png = {"name": "карта.png", "mimeType": "image/png", "buffer": b64decode(red.split(",")[1])}

    def import_json(**options):
        scene = dict(format="gempire-scene", version=1, name="Лес", players=[], enemies=[], **options)
        gm.locator("#scene-file").set_input_files({"name": "лес.json", "mimeType": "application/json",
                                                  "buffer": json.dumps(scene).encode()})
        expect(gm.locator("#scene-apply")).to_be_visible()

    def apply():
        gm.locator("#scene-apply").click()
        expect(gm.locator("#board-dialog")).to_be_hidden()

    gm.locator("#scene-library").click()
    import_json(background=red)
    expect(gm.locator("#picture-preview")).to_have_attribute("src", red)
    apply()
    assert art[saved["background"]] == red

    # Simulate downloading an image taking longer than the three-second polling interval.
    ctx.add_init_script("""const fetchOriginal=window.fetch;
        window.fetch=async (...args)=>{
            if(String(args[0]).includes('/rest/v1/table_art?')) {
                window.artDownloads=(window.artDownloads || 0)+1;
                await new Promise(resolve=>setTimeout(resolve,3600));
            }
            return fetchOriginal(...args);
        };""")
    gm.reload()
    player = ctx.new_page()
    player.goto(url + "?player")
    player.locator("#field-toggle").click()
    for page in (gm, player):
        page.wait_for_function("""data=>getComputedStyle(document.querySelector('#grid')).backgroundImage.includes(data)""",
                               arg=red, timeout=9500)
        assert page.evaluate("window.artDownloads") in (1, 2)
    expect(gm.locator("#scene-library")).to_be_enabled()
    gm.locator("#scene-library").click()
    with gm.expect_download() as downloaded:
        gm.locator("#scene-export").click()
    assert json.loads(Path(downloaded.value.path()).read_bytes())["background"] == red
    import_json()
    expect(gm.locator("#picture-preview")).to_have_attribute("src", red)
    gm.locator("#board-close").click()

    gm.locator("#scene-library").click()
    import_json(background="карта.png")
    gm.locator("#scene-apply").click()
    expect(gm.locator("#board-message")).to_contain_text("Выберите картинку")
    assert saved["background"] == "1"
    gm.locator("#picture-file").set_input_files(png)
    apply()
    assert art[saved["background"]].startswith("data:image/")

    gm.locator("#scene-library").click()
    gm.locator("#picture-file").set_input_files(png)
    import_json(background=None)
    apply()
    assert saved["background"] is not None

    gm.locator("#scene-library").click()
    import_json(background=None)
    expect(gm.locator("#picture-preview")).to_be_hidden()
    apply()
    assert saved["background"] is None
    assert not errors, errors
    ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=ROOT)) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser, f"http://127.0.0.1:{server.server_port}/table.html")
        browser.close()
        print("Scene background import and slow GM/player reload passed")
