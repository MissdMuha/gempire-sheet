"""Check the GM's cross-participant initiative tracker in two live seats and a second GM tab."""
import json
from functools import partial
from http.server import ThreadingHTTPServer
from shutil import which
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from table_editor import QuietHandler, ROOT


def check(browser,url):
    ctx=browser.new_context(viewport={'width':1440,'height':960})
    gm=ctx.new_page()
    player=ctx.new_page()
    errors=[]
    for page in (gm,player):
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.goto(url)
    q=gm.locator
    v=player.locator
    v('[data-seat=iva]').click()
    v('[data-mode=initiative]').click()
    fight={'format':'gempire-scene','version':1,'name':'Караул','players':[], 'enemies':[
        {'name':'Страж','icon':'blade','x':13,'y':4,'book':{'initiative':{'sides':[6,6,8],'faces':[6,6,-4],'stance':'Плоть'}}},
        {'name':'Дозорная','side':'ally','icon':'star','x':14,'y':4,'book':{'initiative':{'sides':[4,8],'faces':[],'stance':'Метод'}}},
        {'name':'Гончая','icon':'beast','x':15,'y':4}]}
    q('#scene-library').click()
    q('#scene-file').set_input_files({'name':'guard.json','mimeType':'application/json','buffer':json.dumps(fight).encode()})
    q('#scene-apply').click()
    q('#show-initiative').click()
    expect(q('#initiative-count')).to_have_text('Бросили 5 из 7')
    expect(q('#initiative-wait-count')).to_have_text('Ожидание · 2')
    expect(q('#gm-token option[value=gm]')).to_have_count(0)
    expect(q('.init-person')).to_have_count(5)
    guard=q('.init-person.enemy').filter(has_text='Страж')
    expect(guard.locator('.die .polyhedron')).to_have_count(3)
    expect(guard.locator('.init-stance')).to_have_text('Плоть')
    nums=[int(n.split()[-1]) for n in q('.init-sum').all_text_contents()]
    assert nums==sorted(nums,reverse=True)
    q('.init-person[data-actor=sever] select').select_option('2')
    expect(q('.init-person').first).to_have_attribute('data-actor','sever')
    q('[data-init-order=sum]').click()
    assert q('.init-person').first.get_attribute('data-actor')!='sever'
    q('[data-init-order=actions]').click()
    expect(guard.locator('.spent')).to_have_count(1)
    guard.evaluate("""row=>{for(const b of row.querySelectorAll('.die[aria-pressed=false]'))b.click();}""")
    expect(guard.locator('.spent')).to_have_count(3)
    guard.locator('.spent').first.click()
    expect(guard.locator('.spent')).to_have_count(2)
    q('.init-person[data-actor=iva] .rolled').first.click()
    expect(v('.roll.own .spent')).to_have_count(2)
    q('#initiative-unspent').check()
    expect(q('.init-person .spent')).to_have_count(0)
    guard.locator('.init-locate').click()
    expect(q('#initiative-tracker')).to_be_visible()
    q('#initiative-pending').get_by_role('button',name='Бросить · Дозорная').click()
    expect(q('#initiative-count')).to_have_text('Бросили 6 из 7')
    q('#initiative-pending').get_by_role('button',name='Собрать пул · Гончая').click()
    expect(q('#enemy-desk')).to_be_visible()
    expect(q('#enemy-stance-row')).to_be_visible()
    q('#npc-quick-d6').click()
    expect(q('#enemy-dice .d6')).to_have_count(3)
    q('#show-initiative').click()
    q('#initiative-pending').get_by_role('button',name='Бросить · Гончая').click()
    expect(q('#initiative-count')).to_have_text('Бросили 7 из 7')
    # Another master's tab sees the live round while player dice and private enemy results remain separate.
    other=ctx.new_page();other.goto(url);other.locator('[data-seat=gm]').click();other.locator('#show-initiative').click()
    expect(other.locator('.init-person[data-actor=sever] select')).to_have_value('2')
    q('#initiative-next').click()
    expect(q('#initiative-round')).to_have_text('Раунд 2')
    expect(q('#initiative-count')).to_have_text('Бросили 0 из 7')
    expect(other.locator('#initiative-round')).to_have_text('Раунд 2')
    expect(v('#initiative-list')).to_be_empty()
    expect(v('#initiative-tracker')).to_be_hidden()
    expect(v('.roll.own .spent')).to_have_count(2)
    v('#throw').click()
    expect(q('#initiative-count')).to_have_text('Бросили 1 из 7')
    q('#initiative-pending').get_by_role('button',name='Бросить · Страж').click()
    expect(other.locator('#initiative-count')).to_have_text('Бросили 2 из 7')
    q('#show-enemies').click()
    opt=q('#enemy-roster option').filter(has_text='Дозорная')
    q('#enemy-roster').select_option(opt.get_attribute('value'))
    q('[data-enemy-mode=initiative]').click()
    q('#enemy-throw').click()
    expect(other.locator('#initiative-count')).to_have_text('Бросили 3 из 7')
    gm.reload();q('#show-initiative').click()
    expect(q('#initiative-count')).to_have_text('Бросили 3 из 7')
    expect(q('#initiative-round')).to_have_text('Раунд 2')
    q('#field-expand').click();q('#field-initiative').click()
    expect(q('#initiative-drawer #initiative-tracker')).to_be_visible()
    q('#initiative-unspent').focus()
    gm.keyboard.press('Escape')
    expect(q('#initiative-drawer')).to_be_hidden()
    gm.keyboard.press('Escape')
    q('#enemy-add').click();q('#npc-side').select_option('ally')
    q('#enemy-name').fill('Проводник');q('#enemy-position').select_option('155');q('#enemy-save').click()
    expect(q('.cell.ally[title*="Проводник"]')).to_have_count(1)
    q('#show-enemies').click();q('[data-enemy-mode=sheet]').click()
    q('[name=notes]').fill('Знает дорогу');q('#enemy-sheet button[type=submit]').click()
    q('#enemy-edit').click();q('#enemy-remove').click();q('#confirm-delete').click()
    expect(q('.cell[title*="Проводник"]')).to_have_count(0)
    gm.reload();q('#enemy-add').click()
    option=q('#npc-pool option').filter(has_text='Проводник')
    q('#npc-pool').select_option(option.get_attribute('value'));q('#enemy-save').click()
    expect(q('.cell.ally[title*="Проводник"]')).to_have_count(1)
    q('#show-enemies').click();q('[data-enemy-mode=sheet]').click()
    expect(q('[name=notes]')).to_have_value('Знает дорогу')
    q('[data-seat=iva]').click()
    expect(q('#initiative-list')).to_be_empty()
    expect(q('#initiative-pending')).to_be_empty()
    assert not errors,errors
    ctx.close()


if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory=ROOT)) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as w:
                b=w.chromium.launch(executable_path=which('chromium'))
                check(b,f'http://127.0.0.1:{server.server_port}/table.html?demo=scene')
                b.close()
                print('Initiative order, ties, shared actions, round boundaries, persistence and privacy passed.')
        finally:
            server.shutdown()
