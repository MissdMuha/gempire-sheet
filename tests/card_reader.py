"""Exercise sheet card entry points with the real UI and a local, read-only REST fixture."""
from functools import partial
from http.server import ThreadingHTTPServer
from shutil import which
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from table_editor import QuietHandler, ROOT


def check(browser, url, *, master, embedded):
    page = browser.new_page(viewport={"width": 1280, "height": 720})
    sheet = {"id": "hero", "campaign_id": "campaign", "char_name": "Герой",
             "equip_1": "[[Мантия]]", "t2_1": "[[Алхимия]]"}
    issued = {"id": "a", "owner_id": "hero", "card_title": "Навык",
              "card_description": "См. [[Мантия]]"}
    mantle = {"id": "b", "owner_id": "pool", "card_title": "Мантия",
              "card_description": "Описание снаряжения. " * 21}
    alchemy = {"id": "c", "owner_id": "pool", "card_title": "Алхимия",
               "card_description": "Доступно мастеру"}
    page.route("**/lib/access.js", lambda route: route.fulfill(
        content_type="text/javascript", body="""
        export const requireGameAccess = async () => ({
            isMaster: MASTER, campaign: {id: 'campaign'}, campaigns: []
        });
        export const campaignUrl = path => path;
        export const addAccountControls = () => document.body.insertBefore(
            document.createElement('nav'), document.body.firstChild);
        export const showGameLobby = () => {};
        export const showSheetUnavailable = () => {};
        """.replace("MASTER", str(master).lower())))
    pool_requests = []

    def read(route):
        parts = urlsplit(route.request.url)
        query = parse_qs(parts.query)
        resource = parts.path.split("/")[-1]
        result = []
        if resource == "characters":
            result = [sheet]
        elif resource == "character_reference_cards":
            args = route.request.post_data_json
            if args.get("p_title") == mantle["card_title"]:
                result = [mantle]
        elif resource == "campaign_master_cards":
            result = [issued, mantle, alchemy]
        elif resource == "cards":
            owner = query["owner_id"][0]
            if owner == "eq.pool":
                pool_requests.append(owner)
            result = [issued] if owner == "eq.hero" else [mantle, alchemy] if master else []
            if "card_title" in query:
                title = query["card_title"][0].removeprefix("ilike.")
                result = [card for card in result if card["card_title"] == title]
        route.fulfill(json=result)

    page.route("**/rest/v1/**", read)
    if embedded:
        page.goto(url + "master.html")
        page.locator('[data-view="players"]').click()
        page.locator('[data-action="open"]').click()
        sheet_view = page.frame_locator("#sheet-frame")
    else:
        page.goto(url + "index.html?id=hero")
        sheet_view = page
    find = sheet_view.locator
    reader = find(".card-reader")

    def opened(text):
        expect(reader).to_be_visible()
        expect(find(".reader-text")).to_contain_text(text)

    field_link = find("#equip_1_display button")
    field_link.focus()
    field_link.evaluate("el => window.updateInputDisplay('equip_1')")
    expect(field_link).to_be_focused()
    field_link.press("Enter")
    opened("Описание снаряжения")
    assert reader.evaluate("el => el.scrollHeight === el.clientHeight")
    find(".reader-close").click()
    expect(field_link).to_be_focused()

    preview = find("#cards-container .card")
    preview.locator(".card-footer").click()
    opened("См.")
    find(".reader-text button").click()
    opened("Описание снаряжения")
    find(".reader-back").click()
    opened("См.")
    reader.press("Escape")
    expect(reader).to_be_hidden()

    find("#compact-toggle-btn").click()
    title = preview.locator("button.card-title-display")
    # Keyboard activation must still work when a selection exists elsewhere on the sheet.
    title.evaluate("""el => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector('.cards-view-section h2'));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        el.focus();
    }""")
    title.press("Enter")
    opened("См.")
    find(".reader-close").click()
    find("#t2_1_display button").click()
    opened("Доступно мастеру" if master else "недоступна в этом листе")
    assert bool(pool_requests) == master
    page.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=ROOT)) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=which("chromium"))
        url = f"http://127.0.0.1:{server.server_port}/"
        check(browser, url, master=False, embedded=False)
        check(browser, url, master=True, embedded=True)
        browser.close()
        print("Sheet and GM panel card reader checks passed")
