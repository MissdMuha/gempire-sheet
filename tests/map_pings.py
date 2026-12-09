"""Exercise the hosted map transport in two independent Chromium sessions."""
from functools import partial
from http.server import ThreadingHTTPServer
from shutil import which
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from table_editor import QuietHandler, ROOT


def check(browser, base):
    events = []
    campaign = "00000000-0000-4000-8000-000000000001"
    current = {"id": "test-map", "name": "Карта", "is_current": True, "data": {"cols": 10, "rows": 10}}
    errors = []

    def seat(gm):
        ctx = browser.new_context(has_touch=not gm)
        ctx.route("**/lib/access.js", lambda route: route.fulfill(content_type="text/javascript", body=f"""
            export const requireGameAccess=async()=>({{userId:'tester',campaign:{{id:'{campaign}'}}}});
            export const campaignUrl=path=>path;
        """))
        ctx.add_init_script(f"localStorage.setItem('gempire-map-author:{campaign}:tester','Лада')")
        ctx.route("https://fonts.*/**", lambda route: route.abort())

        def api(route):
            resource = urlsplit(route.request.url).path.split("/")[-1]
            result = []
            if resource in ("maps", "campaign_player_map"):
                result = [current]
            elif resource in ("map_send_ping", "map_recent_pings"):
                body = route.request.post_data_json
                assert body["p_campaign"] == campaign and body["p_map"] == current["id"]
                if resource == "map_send_ping":
                    events.append((body["p_client"], dict(id=str(uuid4()), gm=gm, who=body["p_name"],
                                                          x=body["p_x"], y=body["p_y"])))
                else:
                    result = [event for client, event in events if body["p_client"] != client]
            route.fulfill(json=result)

        ctx.route("**/rest/v1/**", api)
        page = ctx.new_page()
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.goto(base + ("master-map.html" if gm else "map.html"), wait_until="domcontentloaded")
        page.wait_for_function("window.__gempireMap?.st.mapRow?.is_current")
        return ctx, page

    master_ctx, master = seat(True)
    player_ctx, player = seat(False)
    try:
        labels = "#L-ui .ping-name"
        master.locator("#gm-svg").dblclick(position={"x": 400, "y": 300})
        for page in (master, player):
            expect(page.locator(labels)).to_have_text(["Мастер"])
        assert master.locator(labels).locator("..").get_attribute("transform") == (
            player.locator(labels).locator("..").get_attribute("transform"))

        touch = player_ctx.new_cdp_session(player)
        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 300, "y": 330}]})
        expect(player.locator(labels).filter(has_text="Лада")).to_be_visible()
        touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(master.locator(labels).filter(has_text="Лада")).to_be_visible()
        assert len(events) == 2 and events[0][0] != events[1][0]
        # The fixture keeps returning both events, even after the visible rings expire.
        for page in (master, player):
            expect(page.locator(labels)).to_have_count(0, timeout=8000)

        master.route("**/rpc/map_send_ping", lambda route: route.fulfill(status=403, json={"message": "denied"}))
        master.locator("#gm-svg").dblclick(position={"x": 350, "y": 310})
        expect(master.locator("#gm-toast")).to_contain_text("Не удалось отправить пинг")
        assert not errors, errors
    finally:
        master_ctx.close()
        player_ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=ROOT)) as srv, sync_playwright() as pw:
        Thread(target=srv.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser, f"http://127.0.0.1:{srv.server_port}/")
        browser.close()
        print("GM double-click and player long-press delivered across sessions without echoes")
