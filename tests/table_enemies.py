"""Browser checks for private enemy sheets, encounter exports, cone coverage and the player dice column."""
import json
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from table_editor import ROOT, QuietHandler


def add_enemy(page, name, cell):
    page.locator('#enemy-add').click()
    page.locator('#enemy-name').fill(name)
    page.locator('#enemy-position').select_option(str(cell))
    page.locator('#enemy-save').click()
    expect(page.locator('#board-dialog')).to_be_hidden()
    expect(page.locator('#enemy-active')).to_be_visible()


def export_scene(page, private=False):
    page.locator('#scene-library').click()
    with page.expect_download() as download:
        page.locator('#scene-export-private' if private else '#scene-export').click()
    data=json.loads(Path(download.value.path()).read_text())
    page.locator('#board-close').click()
    return data


def check(browser,url):
    context=browser.new_context(viewport={'width':1440,'height':1000})
    gm=context.new_page()
    peer=context.new_page()
    errors=[]
    for page in (gm,peer):
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(url)
    q=gm.locator
    v=peer.locator
    v('[data-seat=iva]').click()
    v('#field-toggle').click()
    add_enemy(gm,'Дозорный',157)
    q('[data-enemy-mode=sheet]').click()
    form=q('#enemy-sheet')
    for name,value in {'stat_flesh':'3','stat_will':'2','stat_method':'4','hp_current':'8','hp_max':'9','armor':'1',
                       'abilities':'Щит','notes':'Секрет дозорного'}.items():
        form.locator('[name='+name+']').fill(value)
    form.locator('[type=submit]').click()
    expect(q('#enemy-message')).to_have_text('Лист сохранён.')
    q('[data-enemy-mode=free]').click()
    q('#enemy-damage').click()
    expect(q('#enemy-health')).to_have_text('ХП 7 / 9')
    for n in [6,6,8]:
        q('#enemy-add-dice').get_by_role('button',name=f'Добавить к{n} врагу').click()
    expect(q('#enemy-dice .unrolled')).to_have_count(3)
    q('#enemy-throw').click()
    expect(q('#enemy-dice .rolled')).to_have_count(3)
    q('#enemy-dice button').nth(1).click()
    q('#enemy-throw').click()
    expect(q('#enemy-dice .rolled')).to_have_count(2)
    q('[data-enemy-mode=initiative]').click()
    q('#enemy-stance').select_option('Метод')
    for n in [4,12]:
        q('#enemy-add-dice').get_by_role('button',name=f'Добавить к{n} врагу').click()
    q('#enemy-throw').click()
    q('#enemy-dice button').last.click()
    expect(q('#enemy-dice .spent')).to_have_count(1)
    expect(q('#enemy-roster option:checked')).to_contain_text('Метод 1/2')
    add_enemy(gm,'Гончая',158)
    expect(q('#enemy-dice button')).to_have_count(0)
    q('#enemy-roster').select_option(index=0)
    expect(q('#enemy-dice .spent')).to_have_count(1)
    q('#enemy-dice .spent').click()
    expect(q('#enemy-dice .rolled')).to_have_count(2)
    # A player's tray includes no enemy rolls; neither the roster nor the sheet contains private values.
    expect(v('#grid .enemy')).to_have_count(2)
    expect(v('#enemy-desk')).to_be_hidden()
    expect(v('#enemy-sheet [name=notes]')).to_have_value('')
    expect(v('#enemy-roster option')).to_have_count(0)
    expect(v('#rolls')).not_to_contain_text('Дозорный')
    gm.reload()
    q('#show-enemies').click()
    q('[data-enemy-mode=sheet]').click()
    expect(q('#enemy-sheet [name=notes]')).to_have_value('Секрет дозорного')
    # A conflicting edit in a second GM tab cannot silently replace an unsaved sheet.
    v('[data-seat=gm]').click()
    v('#show-enemies').click()
    v('[data-enemy-mode=sheet]').click()
    q('#enemy-sheet [name=notes]').fill('Черновик')
    v('#enemy-sheet [name=notes]').fill('Новая запись')
    v('#enemy-sheet [type=submit]').click()
    expect(v('#enemy-message')).to_have_text('Лист сохранён.')
    q('#enemy-sheet [type=submit]').click()
    expect(q('#enemy-message')).to_contain_text('уже измен')
    expect(q('#enemy-sheet [name=notes]')).to_have_value('Черновик')
    q('#enemy-revert').click()
    expect(q('#enemy-sheet [name=notes]')).to_have_value('Новая запись')
    private=export_scene(gm,True)
    ordinary=export_scene(gm)
    assert all('book' not in e for e in ordinary['enemies'])
    guard=next(e for e in private['enemies'] if e['name']=='Дозорный')
    assert guard['book']['sheet']['hp_current']==7 and guard['book']['initiative']['stance']=='Метод'
    q('#enemy-edit').click()
    q('#enemy-remove').click()
    q('#confirm-delete').click()
    expect(q('#grid .enemy')).to_have_count(1)
    q('#undo').click()
    expect(q('#grid .enemy')).to_have_count(2)
    guard_option=q('#enemy-roster option').filter(has_text='Дозорный')
    q('#enemy-roster').select_option(guard_option.get_attribute('value'))
    expect(q('#enemy-sheet [name=notes]')).to_have_value('Новая запись')
    q('#scene-library').click()
    q('#scene-file').set_input_files({'name':'ford.gm.gempire.json','mimeType':'application/json','buffer':json.dumps(private).encode()})
    q('#scene-apply').click()
    expect(q('#board-dialog')).to_be_hidden()
    q('#show-enemies').click()
    expect(q('#enemy-sheet [name=notes]')).to_have_value('Новая запись')
    v('[data-seat=iva]').click()
    expect(v('#enemy-sheet [name=notes]')).to_have_value('')
    v('#field-toggle').click()
    # Geometry and labels agree before placement, on the field, and after scene export.
    for kind,deg in [('cone30',30),('cone',60),('cone90',90)]:
        q('button[data-tool=area]').click()
        q('#area-kind').select_option(kind)
        q('.cell').nth(82).click()
        q('.cell').nth(88).focus()
        expect(q('#tac-preview title')).to_contain_text(f'{deg}°')
        q('.cell').nth(88).click()
        expect(v('#tac-ink .'+kind+' title')).to_contain_text(f'{deg}°')
    result=gm.evaluate("""async()=>{
        const {covers}=await import('./lib/tactics.js');
        return ['cone30','cone','cone90'].map(kind=>[116,117,118].map(i=>covers({kind,a:82,b:88},i)));
    }""")
    assert result==[[False,False,False],[False,False,True],[True,True,True]],result
    assert [m['kind'] for m in export_scene(gm)['layers']['marks'][-3:]]==['cone30','cone','cone90']
    # The peers list grows with its contents at the screenshot's proportions and on small screens.
    for width in (1440,1024,390):
        peer.set_viewport_size({'width':width,'height':980})
        v('#rolls details').evaluate("d=>d.open=true")
        for selector in ('#rolls','.peer-list','.peer-list .dice','#rolls .own .dice'):
            assert v(selector).first.evaluate("e=>getComputedStyle(e).overflowY==='visible' && e.scrollHeight<=e.clientHeight+2"), selector
        assert peer.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert not errors,errors
    context.close()


if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory=ROOT)) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as w:
                b=w.chromium.launch(executable_path=which('chromium'))
                check(b,f'http://127.0.0.1:{server.server_port}/table.html?demo=scene')
                b.close()
                print('Private enemy sheets, dice, restore, exports, three cone angles and dice layout passed.')
        finally:
            server.shutdown()
