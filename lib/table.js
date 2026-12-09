import {blankLayers, validLayers, covers, drawGhost, elevationDrawing, shape, terrainNames, terrainAt, canSize, objectSizes, effects, effectPatterns, markName, markMeasure, coneDegrees} from './tactics.js';
import {initiativeTracker} from './initiative.js';
import {enemyDesk, validEnemyBook} from './enemy-desk.js';
import {manaWidget, nextMana} from './mana.js';
import { enemyIcons, raster, sceneFile, readPicture, importBackdrop, maskedBackdrop, matchPlayers } from './table-board.js?v=3';
import { demoEnabled } from './site-mode.js';

const $ = id => document.getElementById(id);
const allowed = [4, 6, 8, 12, 20];
const columns = 'АБВГДЕЖЗИКЛМНОПР';
const demo = demoEnabled && new URLSearchParams(location.search).has('demo');
const sceneEnabled = demo && new URLSearchParams(location.search).get('demo') === 'scene';
let scene;
let access, db, mode = 'free', selectedUser, busy = false;
let rolls = [], sharedDrafts = [], tokens = [], gridReady = false;
let recentRolls = {}, playerHistory = {}, shownRolls = [], historyId = null;
const expandedHistories = new Set();
let previousRolls, previousTokens, peersExpanded;
const drafts = { free: null, initiative: null };
let pendingMove = null;
let board = {name:'', background:null};
const clearFog={hidden:false,cells:[],revision:null};
let fog=clearFog;
const concealed=i=>fog.hidden || fog.cells.includes(i);
const art = new Map();
let zoom = 1;
let enemyPanel, enemyBooks={}, actionCounts={}, masterIds=[];
let memberNames = [], lastLedger, pickFirstToken = false;

function parsePool(value) {
    const dice = [];
    for (const part of value.trim().split(/\s*\+\s*/)) {
        const match = /^(\d{0,2})\s*[кkdд]\s*(4|6|8|12|20)$/i.exec(part.trim());
        const count = Number(match?.[1] || 1);
        if (!match || count < 1 || dice.length + count > 30) {
            throw new Error('Укажите от 1 до 30 кубов. Например, 3к6 + 1к8.');
        }
        dice.push(...Array(count).fill(Number(match[2])));
    }
    return dice;
}

function localFace(sides) {
    const byte = new Uint8Array(1);
    do { crypto.getRandomValues(byte); } while (byte[0] >= 256 - 256 % sides);
    return byte[0] % sides + 1;
}

function empty(text) {
    const box = document.createElement('div');
    box.className = 'empty';
    box.textContent = text;
    return box;
}

function myDraft() {
    return drafts[mode] ?? sharedDrafts.find(row => row.user_id === access.userId && row.mode === mode)?.sides ?? null;
}

function activePool() {
    const draft = myDraft();
    if (draft !== null) return draft;
    const roll = rolls.find(row => row.mode === mode && row.user_id === access.userId);
    if (!roll) return [];
    return mode === 'free' ? roll.sides.filter((_, index) => roll.faces[index] > 0) : roll.sides;
}

// Each type occupies a blank tile followed by its numbered and crossed-out faces.
const faceTiles = { 4: 0, 6: 9, 8: 22, 12: 39, 20: 64 };
function paintTile(element, tile) {
    element.style.backgroundPosition = (tile % 10) * 100 / 9 + '% ' + Math.floor(tile / 10) * 10 + '%';
}

function makeDie(sides, value, state, label, action, key) {
    const die = document.createElement(action ? 'button' : 'span');
    die.className = 'die d' + sides + ' ' + state;
    die.setAttribute('aria-label', label);
    die.title = label;
    if (action) {
        die.type = 'button';
        die.dataset.key = key;
        die.onclick = action;
    }
    const shape = document.createElement('span');
    shape.className = 'polyhedron';
    const number = Number(value) || 0;
    paintTile(shape, faceTiles[sides] + number + (state === 'spent' && number ? sides : 0));
    const numeral = document.createElement('b');
    numeral.textContent = value;
    const type = document.createElement('small');
    if (state !== 'unrolled') {
        const readout = document.createElement('strong');
        readout.className = 'readout';
        readout.textContent = value;
        type.append(readout);
    }
    type.append('к' + sides);
    die.append(shape, numeral, type);
    return die;
}

function rollGroup(userId, actor, detail, animate) {
    const group = document.createElement('article');
    group.className = animate ? 'roll reveal' : 'roll';
    const title = document.createElement('h3');
    const yours = userId === access.userId;
    group.dataset.user = userId;
    group.classList.toggle('own', yours);
    const seat = scene?.seats.find(person => person.id === userId);
    if (seat) group.style.setProperty('--seat-color', seat.color);
    title.textContent = actor;
    if (detail) {
        const tag = document.createElement('span');
        tag.textContent = detail;
        title.append(tag);
    }
    const dice = document.createElement('div');
    dice.className = 'dice';
    group.append(title, dice);
    return {group, dice};
}

function resultDie(row, index, compact = false, readOnly = false) {
    const face = row.faces[index];
    const editable = !readOnly && (access.isMaster || row.user_id === access.userId);
    const initiative = row.mode === 'initiative';
    if (!initiative && !face) return null;
    const sides = row.sides[index];
    const used = initiative && face <= 0;
    const value = Math.abs(face) || '—';
    let label = 'к' + sides + ' · ' + value;
    if (used) label += ' · зачёркнут';
    let action;
    if (editable && face !== 0) {
        const params = { p_roll: row.id, p_position: index + 1 };
        if (initiative) {
            label += used ? ' · восстановить' : ' · зачеркнуть';
            action = () => change('table_mark_initiative_die', {...params, p_used: !used});
        } else {
            label += ' · убрать';
            action = () => change('table_remove_die', params);
        }
    }
    const die = makeDie(sides, value, used ? 'spent' : 'rolled', label, action, row.id + '-' + index);
    if (compact) paintTile(die.querySelector('.polyhedron'), faceTiles[sides]);
    if (initiative && action) die.setAttribute('aria-pressed', String(used));
    return die;
}

function participants() {
    const people = new Map(memberNames);
    for (const item of [...tokens, ...rolls, ...sharedDrafts]) {
        if (item.enemy) continue;
        if (!people.has(item.user_id)) people.set(item.user_id, item.actor);
    }
    for(const id of masterIds)people.delete(id);
    people.delete(access.userId);
    return [...people];
}

function ledgerCell(id, kind) {
    const cell = document.createElement('div');
    cell.className = 'ledger-cell ' + kind;
    const draft = sharedDrafts.find(row => row.user_id === id && row.mode === kind);
    const roll = rolls.find(row => row.user_id === id && row.mode === kind);
    const caption = document.createElement('span');
    caption.className = 'cell-caption';
    caption.textContent = kind === 'free' ? 'Бросок' : 'Инициатива';
    cell.append(caption);
    const dice = document.createElement('div');
    dice.className = 'ledger-dice';
    if (draft) {
        for (const sides of draft.sides) dice.append(makeDie(sides, 'к' + sides, 'unrolled', 'В наборе · к' + sides));
    } else if (roll) {
        roll.faces.forEach((_, index) => {
            const die = resultDie(roll, index, true);
            if (die) dice.append(die);
        });
    }
    if (dice.childElementCount) cell.append(dice);
    if (draft || !dice.childElementCount || (kind === 'initiative' && roll?.stance)) {
        const detail = document.createElement('span');
        detail.className = 'roll-detail';
        if (draft) detail.textContent = draft.sides.length ? 'Набирает кубы' : 'Набор пуст';
        else if (!roll) detail.textContent = 'Ещё не бросал';
        else if (kind === 'initiative') detail.textContent = roll.stance;
        else detail.textContent = 'Кубы убраны';
        cell.append(detail);
    }
    return cell;
}

const firstRound=()=>({number:1,previous_rolls:[],waiting_enemies:[]});
let roundState=firstRound();
let ledgerView='players', tracker, initiativeQueue=Promise.resolve();
function drawInitiative(){
    if(ledgerView!=='initiative' || !access?.isMaster || $('gm-workspace').hidden)return;
    const names=new Map(participants().sort((a,b)=>a[1].localeCompare(b[1],'ru') || a[0].localeCompare(b[0])));
    const initiativeRolls=new Map(rolls.filter(r=>r.mode==='initiative').map(r=>[r.user_id,r]));
    const pools=new Map(sharedDrafts.filter(r=>r.mode==='initiative').map(r=>[r.user_id,r]));
    const placed=new Set(tokens.map(t=>t.user_id));
    const people=Array.from(names,([id,name])=>{
        const draft=pools.get(id), result=initiativeRolls.get(id);
        return {id,name,role:'player',actions:actionCounts[id],placed:placed.has(id),rollId:result?.id,waiting:roundState.previous_rolls.includes(result?.id),
            sides:draft?.sides || result?.sides || [],faces:draft?[]:result?.faces || [],stance:draft?'':result?.stance};
    });
    for(const t of tokens.filter(t=>t.enemy).sort((a,b)=>a.actor.localeCompare(b.actor,'ru') || a.user_id.localeCompare(b.user_id))){
        const pool=enemyBooks[t.user_id]?.initiative;
        people.push({id:t.user_id,name:t.actor,role:t.side==='ally'?'ally':'enemy',npc:true,actions:actionCounts[t.user_id],placed:true,waiting:roundState.waiting_enemies.includes(t.user_id),sides:pool?.sides || [],faces:pool?.faces || [],stance:pool?.stance});
    }
    tracker.update(people,roundState.number);
}
function closeInitiativeDrawer(){
    const drawer=$('initiative-drawer');
    if(drawer.hidden)return;
    drawer.hidden=true;
    $('initiative-slot').append($('initiative-tracker'));
    $('field-initiative').setAttribute('aria-expanded','false');
}
function setLedgerView(view){
    if(view!=='players' && !access?.isMaster)return;
    ledgerView=view;
    if(view!=='initiative')closeInitiativeDrawer();
    $('ledger').classList.toggle('init-side',view==='initiative');
    enemyPanel.show(view==='enemies');
    for(const key of ['players','enemies','initiative'])$('show-'+key).setAttribute('aria-pressed',String(key===view));
    $('initiative-tracker').hidden=view!=='initiative';
    document.querySelector('#gm-map .board-link').textContent={players:'Игроки ↓',enemies:'НПС ↓',initiative:'Инициатива ↓'}[view];
    if(view==='initiative')drawInitiative();
}
function resetInitiative(){
    roundState=firstRound();tracker.clear();
    setLedgerView('players');
    $('field-initiative').hidden=true;
}
function queueInitiativeAction(member,action){
    const actor=access, round=roundState.number;
    $('initiative-message').textContent='';
    initiativeQueue=initiativeQueue.then(async()=>{
        if(actor!==access || !actor?.isMaster)return;
        if(round!==roundState.number)throw Error('Раунд уже сменился.');
        if(typeof action==='object'){
            await writeAction('table_set_actions',{p_campaign:actor.campaign.id,p_user:member.id,p_round:round,p_roll:member.rollId??null,p_faces:member.faces.map(Math.abs),p_expected:member.actions??null,p_value:action.amount},actor);
            if(actor===access)await refresh();
        }else if(member.npc){
            await enemyPanel.settled();
            if(actor!==access)return;
            const current=enemyBooks[member.id]?.initiative;
            if(member.waiting!==roundState.waiting_enemies.includes(member.id) || !current || current.stance!==member.stance || !sameValue(current.sides,member.sides)
                || !sameValue(current.faces.map(Math.abs),member.faces.map(Math.abs)))throw Error('Бросок врага уже изменился.');
            const value={...current,faces:[...current.faces]};
            if(action==='roll')value.faces=current.sides.map(localFace);
            else value.faces[action]=-member.faces[action];
            await saveEnemySection(actor,member.id,'initiative',current,value,action==='roll');
        }else{
            await writeAction('table_mark_initiative_die',{p_roll:member.rollId,p_position:action+1,p_used:member.faces[action]>0},actor);
            if(actor===access)await refresh();
        }
    }).catch(error=>{if(actor===access){$('initiative-message').textContent=error.message;sync();}});
}
function initInitiative(){
    tracker=initiativeTracker({makeDie,setActions:(member,amount)=>queueInitiativeAction(member,{amount}),
        mark:(member,index)=>queueInitiativeAction(member,index),rollEnemy:member=>queueInitiativeAction(member,'roll'),
        focusToken:id=>selectMapToken(id,true),editEnemy:id=>{
            setExpanded(false);setLedgerView('enemies');selectMapToken(id);enemyPanel.setMode('initiative');
            $('enemy-add-dice').querySelector('button').focus();
        }
    });
    $('initiative-next').onclick=async()=>{
        const actor=access, expected=roundState.number;
        if(!actor?.isMaster || $('initiative-next').disabled)return;
        $('initiative-next').disabled=true;$('initiative-message').textContent='';
        try{
            await initiativeQueue;
            await enemyPanel.settled();
            if(access!==actor)return;
            await writeAction('table_next_round',{p_campaign:actor.campaign.id,p_expected:expected},actor);
            if(access===actor)await refresh();
        }catch(error){if(access===actor){$('initiative-message').textContent=error.message;sync();}}
        finally{$('initiative-next').disabled=false;}
    };
    $('show-initiative').onclick=()=>setLedgerView('initiative');
    $('show-players').onclick=()=>setLedgerView('players');
    $('show-enemies').onclick=()=>{
        setLedgerView('enemies');
        const id=$('enemy-roster').value;
        if(id)selectMapToken(id);
    };
    $('field-initiative').onclick=()=>{
        const drawer=$('initiative-drawer'), expanded=document.body.classList.contains('field-expanded');
        if(expanded && !drawer.hidden){closeInitiativeDrawer();return;}
        setLedgerView('initiative');
        if(expanded){
            drawer.hidden=false;drawer.append($('initiative-tracker'));
            $('field-initiative').setAttribute('aria-expanded','true');
            $('initiative-close').focus();
        }else{
            $('show-initiative').focus({preventScroll:true});$('ledger').scrollIntoView({block:'start'});
        }
    };
    $('initiative-close').onclick=()=>{closeInitiativeDrawer();$('field-initiative').focus();};
}

function drawLedger() {
    if ($('gm-workspace').hidden) return;
    const people = participants();
    const signature = JSON.stringify([people, rolls, sharedDrafts, tokens, sheets]);
    if (lastLedger !== signature) {
        lastLedger = signature;
        const rows = people.map(([id, name]) => {
            const row = document.createElement('article');
            row.className = 'ledger-row';
            row.dataset.user = id;
            const player = document.createElement('div');
            player.className = 'ledger-player';
            const heading = document.createElement('h3');
            heading.textContent = name;
            const color = scene?.seats.find(seat => seat.id === id)?.color;
            if (color) heading.style.setProperty('--seat-color', color);
            player.append(heading);
            const linked=sheets.filter(sheet=>sheet.owner===id);
            for(const sheet of linked){
                const entry=document.createElement('button');entry.type='button';entry.className='sheet-jump';
                entry.textContent=(linked.length>1?(sheet.name||'Лист'):'Лист')+(sheet.mana?.length?' · мана '+sheet.mana.reduce((a,b)=>a+b,0):'');
                entry.onclick=()=>{$('resource-sheet').value=sheet.id;selectMapToken(id);drawResources();$('table-mana').open=true;$('resources').scrollIntoView({block:'nearest'});};
                player.append(entry);
            }
            const token = tokens.find(t => t.user_id === id);
            if (token) {
                const image = art.get(token.image_key);
                if (image) {
                    heading.classList.add('has-portrait');
                    heading.style.setProperty('--portrait','url("' + image + '")');
                }
                const position = document.createElement('button');
                position.type = 'button';
                position.className = 'position';
                position.textContent = coord(token.x, token.y) + ' ↗';
                position.setAttribute('aria-label', 'Выбрать фишку · ' + name + ' · ' + coord(token.x, token.y));
                position.onclick = () => selectMapToken(id, true);
                player.append(position);
            }
            row.append(player, ledgerCell(id, 'free'), ledgerCell(id, 'initiative'));
            return row;
        });
        const focused = document.activeElement;
        const previous = focused.closest('.ledger-cell');
        const index = previous ? Array.from(previous.querySelectorAll('button')).indexOf(focused) : -1;
        const user = focused.closest('.ledger-row')?.dataset.user;
        const kind = previous?.classList.contains('free') ? 'free' : 'initiative';
        $('gm-rows').replaceChildren(...(rows.length ? rows : ['Пока нет игроков за столом.']));
        if (index >= 0) {
            const updated = rows.find(row => row.dataset.user === user);
            const buttons = updated?.querySelectorAll('.' + kind + ' button');
            const next = Array.from(buttons || []).find(button => button.dataset.key === focused.dataset.key)
                || buttons?.[Math.min(index, buttons.length - 1)] || updated?.querySelector('.position') || $('gm-token');
            next.focus({preventScroll: true});
        }
        const options = tokens.map(t => new Option(t.actor + ' · ' + coord(t.x, t.y), t.user_id));

        const placed=new Set(options.map(option=>option.value));
        for(const sheet of sheets){
            if(sheet.owner && !masterIds.includes(sheet.owner) && !placed.has(sheet.owner)){
                options.push(new Option((sheet.name || 'Персонаж')+' · вне поля',sheet.owner));
                placed.add(sheet.owner);
            }
        }
        $('gm-token').replaceChildren(...options);
    }
    $('gm-token').value = selectedUser;
    enemyPanel.update(access,tokens.filter(t=>t.enemy),enemyBooks,selectedUser);
    drawInitiative();
    $('enemy-edit').hidden = !tokens.some(t => t.user_id === selectedUser && t.enemy);
    for (const row of $('gm-rows').children) row.classList.toggle('tracked', row.dataset.user === selectedUser);
}

function selectMapToken(id, focusCell = false) {
    if (busy) return;
    selectedUser = id;
    if(access.isMaster) {
        const picker=$('resource-sheet');
        const linked=sheets.find(sheet=>sheet.owner===id && sheet.id===picker.value) || sheets.find(sheet=>sheet.owner===id);
        if(ledgerView!=='initiative')setLedgerView(tokens.some(t=>t.user_id===id && t.enemy)?'enemies':'players');
        if(linked){picker.value=linked.id;drawResources();}
    }
    pendingMove = null;
    previousTokens = undefined;
    drawField();
    if (focusCell) {
        const cell = $('grid').querySelector('.selected');
        cell?.focus({ preventScroll: true });
        cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
}

function showView(view) {
    setExpanded(false);
    const master = access.isMaster;
    const overview = master && view === 'group';
    const field = overview || view === 'field';
    $('gm-toggle').hidden = !master;
    $('field-toggle').hidden = !!master;
    $('tray-label').textContent = master ? 'Мои кубы' : 'Кубы';
    $('table-title').textContent = master ? 'Стол мастера' : 'Игровой стол';
    $('gm-workspace').hidden = !overview;
    $('player-desk').hidden = overview;
    if (overview) {
        if ($('field').parentNode !== $('gm-board-slot')) pickFirstToken = true;
        $('gm-board-slot').append($('field'));
        $('ledger').append($('resources'));
    }
    else {
        $('mat').insertBefore($('field'), $('rolls'));
        $('player-desk').after($('resources'));
    }
    if(!overview){tool='move';anchor=hoverCell=null;toolHelp();}
    $('field').hidden = !field;
    $('mat').classList.toggle('field-open', field && !overview);
    $('gm-toggle').setAttribute('aria-pressed', String(!!overview));
    $('tray-toggle').setAttribute('aria-pressed', String(view === 'tray'));
    $('field-toggle').setAttribute('aria-pressed', String(view === 'field'));
    if (!field) pendingMove = null;
    if (field) drawField();
    drawPool();
}

function drawRolls(newIds = []) {
    if ($('player-desk').hidden) return;
    const draft = myDraft();
    const live = rolls.find(row => row.user_id === access.userId && row.mode === mode);
    const past = (recentRolls[mode] || []).filter(row => draft !== null || row.id !== live?.id);
    const position = past.findIndex(row => row.id === historyId);
    const archived = past[position];
    if (!archived && historyId) { historyId = null; updateThrow(); }
    $('roll-history').hidden = !access.isMaster;
    $('roll-older').disabled = position + 1 >= past.length;
    $('roll-newer').disabled = !archived;
    $('roll-forget').disabled = !Object.values(recentRolls).some(rows => rows.length);
    $('roll-position').textContent = archived ? 'Бросок ' + (past.length - position) + ' из ' + past.length : 'Сейчас на столе';
    $('roll-older').onclick = () => { historyId = past[position + 1].id; drawPool(); };
    $('roll-newer').onclick = () => { historyId = past[position - 1]?.id ?? null; drawPool(); };

    const others = sharedDrafts.filter(row => row.mode === mode && row.user_id !== access.userId && row.sides.length);
    const published = shownRolls.filter(row => row.mode === mode && row.user_id !== access.userId);
    const visible = rolls.filter(row => row.mode === mode && row.user_id !== access.userId);
    for (const row of published) {
        if (!visible.some(current => current.user_id === row.user_id)) visible.push(row);
    }
    if (archived) visible.unshift(archived);
    else if (draft === null && live) visible.unshift(live);
    const signature = JSON.stringify([access.userId, access.isMaster, mode, historyId, draft, others, visible, published, playerHistory]);
    if (signature === previousRolls) return;
    previousRolls = signature;
    const nodes = [];
    if (!archived && draft?.length) {
        const {group, dice} = rollGroup(access.userId, scene ? access.name : 'Ваш набор', access.isMaster?'К броску · только вам':'К броску');
        draft.forEach((sides, index) => {
            dice.append(makeDie(sides, 'к' + sides, 'unrolled', 'Убрать к' + sides + ' из набора', () => {
                if (busy) return;
                preparePool(draft.filter((_, i) => i !== index));
            }, 'draft-' + index));
        });
        nodes.push(group);
    }
    for (const row of visible) {
        const open = published.some(shared => shared.id === row.id);
        const detail = [row === archived ? 'История' : open ? 'Открытый бросок' : '', row.stance].filter(Boolean).join(' · ');
        const {group, dice} = rollGroup(row.user_id, row.actor, detail, newIds.includes(row.id));
        row.faces.forEach((_, index) => {
            const die = resultDie(row, index, false, row === archived || open);
            if (die) dice.append(die);
        });
        if(access.isMaster && row.user_id===access.userId && row !== archived){
            const privacy=document.createElement('div');
            privacy.className='roll-privacy';
            const secret=row.is_private ?? demo;
            privacy.textContent=secret?'Только вам':'Виден группе';
            if(secret){
                const reveal=document.createElement('button');
                reveal.type='button';reveal.textContent='Показать группе';
                reveal.onclick=()=>change('table_reveal_roll',{p_roll:row.id});
                privacy.append(reveal);
            }
            group.append(privacy);
        }
        if (!dice.childElementCount) dice.textContent = 'Все кубы убраны';
        nodes.push(group);
    }
    for (const pool of others) {
        const existing = nodes.find(group => group.dataset.user === pool.user_id);
        const {group, dice} = rollGroup(pool.user_id, pool.actor, 'К броску');
        for (const sides of pool.sides) dice.append(makeDie(sides, 'к' + sides, 'unrolled', 'К броску · к' + sides));
        if (existing) {
            const caption = document.createElement('p');
            caption.className = 'peer-preparing';
            caption.textContent = 'Следующий набор';
            existing.append(caption, dice);
        } else nodes.push(group);
    }
    for (const group of nodes) {
        const id = group.dataset.user;
        const current = rolls.find(row => row.mode === mode && row.user_id === id);
        const pastRolls = playerHistory[id]?.[mode]?.filter(row => row.id !== current?.id);
        if (!pastRolls?.length) continue;
        const details = document.createElement('details');
        details.className = 'peer-history';
        details.open = expandedHistories.has(id);
        details.ontoggle = () => {
            if (!details.isConnected) return;
            if (details.open) expandedHistories.add(id);
            else expandedHistories.delete(id);
        };
        const summary = document.createElement('summary');
        summary.textContent = 'Прошлые броски · ' + pastRolls.length;
        details.append(summary);
        for (const row of pastRolls) {
            const line = document.createElement('div');
            line.className = 'dice';
            if (row.stance) line.append(document.createTextNode(row.stance));
            row.faces.forEach((_, i) => {
                const die = resultDie(row, i, false, true);
                if (die) line.append(die);
            });
            details.append(line);
        }
        group.append(details);
    }
    const own = nodes.find(group => group.classList.contains('own'));
    const peers = nodes.filter(group => group !== own);
    const layout = [];
    if (own) layout.push(own);
    else layout.push(empty('Добавьте кубы на стол'));
    if (peers.length) {
        const region = document.createElement('details');
        region.className = 'peers';
        region.open = peersExpanded ?? true;
        const summary = document.createElement('summary');
        summary.textContent = 'Другие участники · ' + peers.length;
        const list = document.createElement('div');
        list.className = 'peer-list';
        if (scene) {
            const order = scene.seats.map(person => person.id);
            peers.sort((a,b) => order.indexOf(a.dataset.user) - order.indexOf(b.dataset.user));
        }
        list.append(...peers);
        region.append(summary, list);
        region.addEventListener('toggle', () => { if (region.isConnected) peersExpanded = region.open; });
        layout.push(region);
    }
    if (own && !archived) {
        const hint = document.createElement('small');
        hint.textContent = draft ? 'Нажмите на куб, чтобы убрать его из набора.' :
            mode === 'initiative' ? 'Нажмите на куб, чтобы зачеркнуть или восстановить его.' : 'Нажмите на куб, чтобы убрать его.';
        own.append(hint);
    }
    const focused = document.activeElement;
    const buttons = Array.from($('rolls').querySelectorAll('button.die'));
    const index = buttons.indexOf(focused);
    $('rolls').replaceChildren(...layout);
    if (index >= 0) {
        const remaining = Array.from($('rolls').querySelectorAll('button.die'));
        const next = remaining.find(button => button.dataset.key === focused.dataset.key)
            || remaining[Math.min(index, remaining.length - 1)] || document.querySelector('[data-add="6"]');
        next.focus({ preventScroll: true });
    }
}

let tool='move', anchor=null, hoverCell=null, terrainKey='', heightKey='', markKey='', sheets=[], sheetKey='', manaRole, updateMana;
const requestedSheet=new URLSearchParams(location.search).get('sheet');
function layers(){return board.layers || blankLayers();}
function toolHelp() {
    updateHistory();
    const brush=['terrain','height'].includes(tool);
    const fill=brush && $('brush-size').value==='box';
    const drawing=['line','area','fog'].includes(tool) || fill;
    $('fog-option').hidden=tool!=='fog';
    $('fog-clear').hidden=tool!=='fog';
    $('brush-option').hidden=!brush;
    $('size-option').hidden=tool!=='terrain' || !canSize($('terrain-pick').value);
    $('mark-fields').hidden=tool!=='area' && tool!=='line';
    $('tac-help').textContent=fill || tool==='fog'?(anchor===null?'Выберите первый угол участка.':'Выберите противоположный угол участка.'):({move:'',style:'Выберите фигуру, чтобы изменить её цвет, эффект или подпись.',terrain:'Щёлкните по клетке, чтобы нанести местность.',height:'Щёлкните по клетке, чтобы задать отметку.',erase:'Щёлкните внутри разметки, чтобы снять верхнюю фигуру.',
        line:anchor===null?'Выберите начало линии.':'Выберите конец для публикации.',area:anchor===null?'Выберите центр или первый угол.':'Выберите край для публикации.'})[tool];
    $('tac-cancel').hidden=!drawing || anchor===null;
    for(const b of document.querySelectorAll('button[data-tool]'))b.setAttribute('aria-pressed',String(b.dataset.tool===tool));
    for(const key of ['terrain','height','area'])$(key+'-option').hidden=key!==tool;
}
function selectTool(value) {
    const fields=$('mark-fields');
    if(fields.querySelector('select')?.value==='plain'){
        const color=fields.querySelector('[type=color]');
        if(value==='line' && color.value===effects.plain.color)color.value='#385874';
        if(tool==='line' && value!=='line' && color.value==='#385874')color.value=effects.plain.color;
    }
    tool=value;anchor=hoverCell=null;pendingMove=null;previousTokens=undefined;toolHelp();
    if(access)drawField();
}
// A pending edit replaces the queued one while the worker draws the previous terrain.
let terrainWorker, workerUnavailable=false, rendering=false, terrainRequest=0, nextTerrain;
function queueTerrain(cells) {
    nextTerrain={id:++terrainRequest,cells};
    if (!Object.values(cells).some(cell=>cell.t)) {
        nextTerrain=null;
        $('tac-land').replaceChildren();
        return;
    }
    renderQueuedTerrain();
}
function renderQueuedTerrain() {
    if (rendering || !nextTerrain) return;
    const request=nextTerrain;
    nextTerrain=null;
    rendering=true;
    const finish=({id,svg})=>{
        if(id===terrainRequest)$('tac-land').innerHTML=svg;
        rendering=false;
        renderQueuedTerrain();
    };
    if(!terrainWorker && !workerUnavailable) {
        try {
            terrainWorker=new Worker(new URL('./table-terrain-worker.js', import.meta.url), {type:'module'});
            terrainWorker.onmessage=event=>finish(event.data);
            terrainWorker.onerror=()=>{
                terrainWorker.terminate();terrainWorker=null;workerUnavailable=true;rendering=false;
                queueTerrain(layers().cells);
            };
        } catch { workerUnavailable=true; }
    }
    if(terrainWorker) terrainWorker.postMessage(request);
    else import('./table-terrain.js').then(({terrainDrawing})=>finish({id:request.id,svg:terrainDrawing(request.cells)}))
        .catch(()=>{rendering=false;terrainKey='';$('status').textContent='Не удалось отобразить рельеф.';});
}
function encounterDefinitions() {
    // All footprints reference the same decoded sheet, including in the offline demo.
    const names = ['roots','shrub','oak','log','boulder','reeds','pine','slab'];
    const symbols = names.map((name, i) =>
        `<symbol id="land-${name}" viewBox="${i % 4} ${Math.floor(i / 4)} 1 1" overflow="hidden"><use href="#land-art"/></symbol>`
    ).join('');
    const materials = ['river','mud','scree','bedrock'].map((name, i) => {
        const size = [93,73,85,109][i];
        return `<pattern id="land-${name}" patternUnits="userSpaceOnUse" width="${size}" height="${size}" viewBox="${i%2} ${Math.floor(i/2)} 1 1"><use href="#land-materials"/></pattern>`;
    }).join('');
    return `<defs>
        <filter id="land-soft-edge" x="-.5" y="-.5" width="2" height="2"><feGaussianBlur stdDeviation="4.8"/></filter>
        <radialGradient id="land-shallow"><stop stop-color="#c5b989" stop-opacity=".76"/><stop offset="1" stop-color="#bdbb90" stop-opacity="0"/></radialGradient>
        <image id="effect-art" href="lib/table-effects.webp" width="5" height="1" preserveAspectRatio="none"/>
        <image id="land-materials" href="lib/table-materials.webp" width="2" height="2" preserveAspectRatio="none"/>
        <image id="land-art" href="lib/table-features.webp" width="4" height="2" preserveAspectRatio="none"/>
        <image id="land-soil" href="lib/table-ground.webp" width="1" height="1"/>
        <pattern id="land-ground" patternUnits="userSpaceOnUse" width="7" height="7"><use href="#land-soil" transform="scale(7)"/></pattern>
        ${materials}${symbols}${effectPatterns()}
    </defs><rect class="encounter-base" width="16" height="10" fill="url(#land-ground)"/>`;
}
function drawTactics() {
    let overlay=$('tac-overlay');
    if(!overlay) {
        overlay=document.createElementNS('http://www.w3.org/2000/svg','svg');overlay.id='tac-overlay';overlay.setAttribute('viewBox','0 0 16 10');
        overlay.setAttribute('preserveAspectRatio','none');overlay.setAttribute('aria-hidden','true');overlay.innerHTML=encounterDefinitions()+'<g id="tac-land"></g><g id="tac-heights"></g><g id="tac-ink"></g><g id="tac-preview"></g>';
        $('grid').append(overlay);
    }
    const {cells,marks}=layers();
    const ground=Array.from({length:160},(_,i)=>{
        const cell=cells[i];
        return cell?.t==='water'?'water:'+cell.h:[cell?.t,cell?.size].join(':');
    }).join('|');
    if(ground!==terrainKey){terrainKey=ground;queueTerrain(cells);}
    const elevations=JSON.stringify(Object.entries(cells).filter(([,c])=>c.h).map(([i,c])=>[i,c.h]));
    if(elevations!==heightKey){$('tac-heights').innerHTML=elevationDrawing(cells);heightKey=elevations;}
    const ink=JSON.stringify(marks);
    if(ink!==markKey){
        const zoneKey=$('zone-key');
        $('tac-ink').innerHTML=marks.map(mark=>shape(mark)).join('');
        const entries=marks.map((mark,i)=>{
            const button=document.createElement('button');
            const kind=coneDegrees[mark.kind]?'Конус '+coneDegrees[mark.kind]+'°':{line:'Линия',circle:'Круг',box:'Прямоугольник'}[mark.kind];
            button.textContent=mark.label || effects[mark.effect]?.name || kind;
            button.title=[markName(mark)||kind,markMeasure(mark),coord(mark.a%16,Math.floor(mark.a/16))].join(' · ');
            button.style.setProperty('--zone-color',mark.color || effects[mark.effect]?.color || (mark.kind==='line'?'#385874':effects.plain.color));
            button.onclick=()=>{
                const cell=$('grid').querySelectorAll('.cell')[mark.a];
                cell.focus({preventScroll:true});
                cell.scrollIntoView({block:'nearest',inline:'nearest'});
                inspectCell(mark.a,mark);
                $('tac-ink').children[i].classList.add('highlight');
            };
            return button;
        });
        zoneKey.replaceChildren(...entries);
        zoneKey.hidden=!entries.length;
        markKey=ink;
    }
    drawToolPreview();
    $('tac-editor').hidden=!access.isMaster;
    $('field').dataset.tool = tool;
    $('field').classList.toggle('drawing',!!access.isMaster && tool!=='move');
}
function configureMarkFields(host, mark={}, changed=()=>{}) {
    host.innerHTML='<label>Эффект <select data-field="effect"></select></label><label>Цвет <input type="color" data-field="color"></label><label>Подпись <input type="text" data-field="label" maxlength="48" autocomplete="off" placeholder="По желанию"></label>';
    const effect=host.querySelector('select'), color=host.querySelector('[type=color]'), label=host.querySelector('[type=text]');
    for(const [id, preset] of Object.entries(effects)) effect.add(new Option(preset.name,id));
    effect.value=Object.hasOwn(effects,mark.effect)?mark.effect:'plain';
    color.value=mark.color || (effect.value==='plain' && mark.kind==='line'?'#385874':effects[effect.value].color);
    label.value=mark.label || '';
    effect.onchange=()=>{color.value=effects[effect.value].color;changed();};
    color.oninput=label.oninput=changed;
}
function markStyle(host) {
    const value=key=>host.querySelector('[data-field="'+key+'"]').value;
    const label=value('label').trim(), effect=value('effect');
    return {color:value('color'),...(effect==='plain'?{}:{effect}),...(label?{label}:{})};
}
function drawToolPreview() {
    const preview=$('tac-preview');
    if(!preview)return;
    const ink=tool==='area' || tool==='line';
    const kind=tool==='area'?$('area-kind').value:tool==='line'?'line':'box';
    if(tool==='terrain' && anchor===null && hoverCell!==null && !$('size-option').hidden && $('object-size').value) {
        const width=Number($('object-size').value)/2.5;
        const x=hoverCell%16+.5, y=Math.floor(hoverCell/16)+.5;
        preview.innerHTML=`<rect class="size-preview" x="${x-width/2}" y="${y-width/2}" width="${width}" height="${width}"/>`;
    } else {
        preview.innerHTML=drawGhost(anchor,hoverCell,kind,ink?markStyle($('mark-fields')):{});
    }
}
function editMark(index, before) {
    const mark=before.marks[index];
    const originalOrder=JSON.stringify(before.marks.slice(0,index+1));
    boardDialog('Оформление фигуры','<div id="edit-mark-fields" class="mark-fields"></div><button type="button" id="save-mark" class="primary">Сохранить оформление</button>');
    const fields=$('edit-mark-fields');
    configureMarkFields(fields,mark);
    boardAction('save-mark', async()=>{
        const current=layers();
        if(JSON.stringify(current.marks.slice(0,index+1))!==originalOrder)
            throw Error('Разметка изменилась. Закройте окно и выберите фигуру ещё раз.');
        const after=structuredClone(current);
        after.marks[index]={kind:mark.kind,a:mark.a,b:mark.b,...markStyle(fields)};
        await commitBoard('layers',{expected:current,layers:after});
    });
}
function inspectCell(i,chosen) {
    for(const highlighted of document.querySelectorAll('#tac-ink .highlight'))highlighted.classList.remove('highlight');
    hoverCell=i;
    if(!access.isMaster && concealed(i)){
        $('cell-info').textContent=coord(i%16,Math.floor(i/16))+' · Скрыто мастером';
        return;
    }
    const data=layers().cells[i];
    const active=chosen || (anchor!==null && anchor!==i && tool==='area' ? {kind:$('area-kind').value,a:anchor,b:i,...markStyle($('mark-fields'))} :
        layers().marks.findLast(mark=>covers(mark,i)));
    const cell=$('grid').querySelectorAll('.cell')[i];
    if(cell){
        const description=[cell.dataset.address || cell.title,active && markName(active),active && markMeasure(active)].filter(Boolean).join(' · ');
        cell.title=description;
        cell.setAttribute('aria-label',description);
    }
    const entries=$('zone-key').children;
    const next=entries[layers().marks.indexOf(active)];
    const previous=$('zone-key').querySelector('[aria-current]');
    if(previous!==next){
        previous?.removeAttribute('aria-current');
        next?.setAttribute('aria-current','true');
    }
    let areaInfo='';
    if(active && active.kind!=='line'){
        const actors=tokens.filter(token=>covers(active,token.y*16+token.x)).map(token=>token.actor);
        areaInfo=actors.length?' · В области: '+actors.join(', '):' · В области никого';
    }
    $('cell-info').textContent=coord(i%16,Math.floor(i/16))+' · '+terrainAt(layers().cells,i,board.background)+(data?.size?' · габарит '+data.size.toLocaleString('ru')+' м':'')+' · '+(data?.h || 0)+' м'+(active?' · '+[markName(active),markMeasure(active)].filter(Boolean).join(' · '):'')+areaInfo;
    if(anchor!==null || tool==='terrain')drawToolPreview();
}
let editQueue=Promise.resolve(), pendingEdits=0;
const undoStack=[], redoStack=[];
function updateHistory() {
    $('undo').disabled=!undoStack.length && !pendingEdits && !pendingMove && anchor===null;
    $('redo').disabled=!redoStack.length;
}
function clearHistory(){
    undoStack.length=redoStack.length=0;
    updateHistory();
}
function remember(entry){
    undoStack.push(entry);
    if(undoStack.length>60)undoStack.shift();
    redoStack.length=0;
    updateHistory();
}
function sameValue(a,b){
    if(a===b)return true;
    if(!a || !b || typeof a!=='object' || typeof b!=='object')return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) && sameValue(a[k],b[k]));
}
function enqueueField(action){
    const owner=access, sceneName=board.name, background=board.background;
    pendingEdits++;
    updateHistory();
    editQueue=editQueue.then(async()=>{
        if(access!==owner || board.name!==sceneName || board.background!==background)
            throw Error('Сцена изменилась. Повторите действие на текущем поле.');
        await action();
    }).catch(error=>{$('status').textContent=error.message;}).finally(()=>{
        pendingEdits--;
        updateHistory();
        if(hoverCell!==null && !$('field').hidden)inspectCell(hoverCell);
    });
}
function queueLayerEdit(mutate) {
    enqueueField(async()=>{
        const expected=layers(), after=structuredClone(expected);
        mutate(after);
        if(sameValue(expected,after))return;
        await change('table_board_edit',{p_campaign:access.campaign.id,p_action:'layers',p_data:{expected,layers:after}},
            ()=>remember({type:'layers',before:expected,after}));
    });
}
// Apply just the local edit. Unrelated cells and subsequently appended figures survive.
function replayLayers(expected,source,target){
    const after=structuredClone(expected);
    const conflict=()=>{throw Error('Этот участок уже изменён. История сохранена.');};
    for(const key of new Set([...Object.keys(source.cells),...Object.keys(target.cells)])){
        if(sameValue(source.cells[key],target.cells[key]))continue;
        if(!sameValue(expected.cells[key],source.cells[key]))conflict();
        if(target.cells[key])after.cells[key]=target.cells[key];
        else delete after.cells[key];
    }
    if(!sameValue(source.marks,target.marks)){
        if(expected.marks.length<source.marks.length || !source.marks.every((m,i)=>sameValue(m,expected.marks[i])))conflict();
        after.marks=[...target.marks,...expected.marks.slice(source.marks.length)];
        if(after.marks.length>80)conflict();
    }
    return after;
}
function stepHistory(forward){
    if(!forward && !pendingEdits && !busy && (pendingMove || anchor!==null)){
        pendingMove=null;anchor=null;toolHelp();drawField();drawToolPreview();return;
    }
    enqueueField(async()=>{
        const from=forward?redoStack:undoStack, to=forward?undoStack:redoStack;
        const entry=from.at(-1);
        if(!entry)return;
        const source=forward?entry.before:entry.after, target=forward?entry.after:entry.before;
        const committed=()=>{from.pop();to.push(entry);pendingMove=null;anchor=null;toolHelp();updateHistory();};
        if(entry.type==='fog'){
            if(source.hidden!==fog.hidden || !sameValue(source.cells,fog.cells))throw Error('Видимость поля уже изменилась.');
            await saveFog(target);
            committed();
        }else if(entry.type==='enemy'){
            await change('table_enemy_piece',{p_campaign:access.campaign.id,p_user:entry.user,p_expected:source,p_target:target,p_book:entry.book},committed);
        }else if(entry.type==='move'){
            await change('table_restore_move',{p_campaign:access.campaign.id,p_user:entry.user,p_expected:source,p_target:target},committed);
        }else{
            const expected=layers(), after=replayLayers(expected,source,target);
            await change('table_board_edit',{p_campaign:access.campaign.id,p_action:'layers',p_data:{expected,layers:after}},committed);
        }
    });
}
const tokenPosition=t=>t?[t.x,t.y,t.from_x??null,t.from_y??null]:[];

function editCell(i) {
    if(busy && !pendingEdits){$('status').textContent='Дождитесь сохранения действия.';return;}
    if(tool==='fog'){
        if(anchor===null){anchor=hoverCell=i;toolHelp();drawToolPreview();return;}
        const from=anchor, hide=$('fog-mode').value==='hide';
        queueFog(current=>{
            const cells=new Set(current.hidden?Array.from({length:160},(_,n)=>n):current.cells);
            for(let y=Math.min(from>>4,i>>4);y<=Math.max(from>>4,i>>4);y++)
                for(let x=Math.min(from%16,i%16);x<=Math.max(from%16,i%16);x++){
                    if(hide)cells.add(y*16+x);else cells.delete(y*16+x);
                }
            return cells.size===160?{hidden:true,cells:[]}:{hidden:false,cells:[...cells].sort((a,b)=>a-b)};
        });
    }else if(tool==='terrain' || tool==='height'){
        const kind=tool, height=$('height-pick').valueAsNumber;
        if(kind==='height' && (!Number.isInteger(height)||Math.abs(height)>100)){$('status').textContent='Высота — целое число от −100 до 100 м.';return;}
        const fill=$('brush-size').value==='box';
        if(fill && anchor===null){anchor=hoverCell=i;toolHelp();drawToolPreview();return;}
        const from=fill?anchor:i, terrain=$('terrain-pick').value, size=Number($('object-size').value);
        queueLayerEdit(after=>{
            const startRow=Math.floor(from/16), endRow=Math.floor(i/16);
            for(let y=Math.min(startRow,endRow);y<=Math.max(startRow,endRow);y++) {
                for(let x=Math.min(from%16,i%16);x<=Math.max(from%16,i%16);x++) {
                    const pos=y*16+x, cell=after.cells[pos] || {t:'',h:0};
                    if(kind==='terrain'){
                        cell.t=terrain;
                        if(size && canSize(terrain))cell.size=size;
                        else delete cell.size;
                    } else cell.h=height;
                    if(cell.t || cell.h)after.cells[pos]=cell;else delete after.cells[pos];
                }
            }
        });
    }else if(tool==='erase' || tool==='style'){
        const before=layers(), n=before.marks.findLastIndex(m=>covers(m,i));
        if(n<0){$('status').textContent='На этой клетке нет разметки.';return;}
        if(tool==='style'){editMark(n,before);return;}
        queueLayerEdit(after=>{
            if(JSON.stringify(after.marks[n])!==JSON.stringify(before.marks[n]))throw Error('Фигура изменилась. Выберите её ещё раз.');
            after.marks.splice(n,1);
        });
    }else{
        if(anchor===null){anchor=i;hoverCell=i;toolHelp();drawToolPreview();return;}
        const kind=tool==='area'?$('area-kind').value:'line';
        if(i===anchor && kind!=='box')return;
        const mark={a:anchor,b:i,kind,...markStyle($('mark-fields'))};
        queueLayerEdit(after=>{
            if(after.marks.length>=80)throw Error('Снимите одну из 80 фигур.');
            after.marks.push(mark);
        });
    }
    anchor=null;hoverCell=i;toolHelp();drawToolPreview();
}
async function saveFog(next){
    const current=fog, source=board.background, owner=access;
    if(!next.hidden && next.cells.length && source && !art.has(source)) throw Error('Дождитесь загрузки фона.');
    const image=await maskedBackdrop(art.get(source),next.hidden,next.cells);
    if(owner!==access) throw Error('Участник изменился.');
    await writeAction('table_set_fog',{p_campaign:owner.campaign.id,p_expected:current.revision,p_source:source,
        p_hidden:next.hidden,p_cells:next.cells,p_image:image});
    await refresh();
}
function queueFog(update){
    enqueueField(async()=>{
        const current=fog;
        const next=update(current);
        if(next.hidden===current.hidden && sameValue(next.cells,current.cells))return;
        await saveFog(next);
        remember({type:'fog',before:{hidden:current.hidden,cells:current.cells},after:next});
    });
}
function initTactics(){
    $('scene-hide').onclick=()=>queueFog(current=>({hidden:!current.hidden,cells:current.cells}));
    $('fog-clear').onclick=()=>queueFog(()=>({hidden:false,cells:[]}));
    new ResizeObserver(() => {
        const width=$('grid').querySelector('.cell')?.getBoundingClientRect().width;
        if(width)$('field').style.setProperty('--scale-bar',2*width+'px');
    }).observe($('grid'));
    $('terrain-pick').add(new Option('Убрать отметку',''));
    for(const [code,name] of Object.entries(terrainNames))$('terrain-pick').add(new Option(name,code));
    $('terrain-pick').value='forest';
    $('object-size').add(new Option('По виду',''));
    for(const metres of objectSizes) $('object-size').add(new Option(metres.toLocaleString('ru')+' м',metres));
    $('object-size').onchange=drawToolPreview;
    $('terrain-pick').onchange=()=>{toolHelp();drawToolPreview();};
    configureMarkFields($('mark-fields'),{},drawToolPreview);
    initShortcuts();
    for(const b of document.querySelectorAll('button[data-tool]'))b.onclick=()=>selectTool(b.dataset.tool);
    $('tac-cancel').onclick=()=>selectTool(tool);
    $('brush-size').onchange=()=>selectTool(tool);
    $('area-kind').onchange=()=>selectTool('area');
    toolHelp();
}
const outsideField=[];
function setExpanded(open){
    if(!open)closeInitiativeDrawer();
    while(outsideField.length)outsideField.pop().inert=false;
    if(open){
        for(let node=$('field');node!==document.body;node=node.parentElement){
            for(const sibling of node.parentElement.children){
                if(sibling===node || sibling.inert || ['status','board-dialog'].includes(sibling.id) || sibling.tagName==='SCRIPT')continue;
                sibling.inert=true;outsideField.push(sibling);
            }
        }
        if(!$('field').contains(document.activeElement))$('field-expand').focus({preventScroll:true});
    }
    document.body.classList.toggle('field-expanded',open);
    $('field-expand').setAttribute('aria-pressed',String(open));
    $('field-expand').textContent=open?'Свернуть':'Развернуть';
}
function initFieldPan(){
    const viewport=$('field').querySelector('.scroll');
    let space=false, drag=null, suppressClick=false;
    const stop=()=>{
        space=false;drag=null;viewport.classList.remove('pan-ready','panning');
    };
    document.addEventListener('keydown',e=>{
        if(e.code!=='Space' || e.altKey || e.ctrlKey || e.metaKey || $('field').hidden || $('board-dialog').open)return;
        if(e.target!==document.body && !e.target.closest('#grid'))return;
        e.preventDefault();space=true;viewport.classList.add('pan-ready');
    });
    document.addEventListener('keyup',e=>{if(e.code==='Space')stop();});
    window.addEventListener('blur',stop);
    viewport.addEventListener('pointerdown',e=>{
        suppressClick=false;
        if(e.button!==1 && !(space && e.button===0))return;
        e.preventDefault();
        drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};
        viewport.setPointerCapture(e.pointerId);viewport.classList.add('panning');suppressClick=true;
    });
    viewport.addEventListener('pointermove',e=>{
        if(drag?.id!==e.pointerId)return;
        viewport.scrollTo(drag.left+drag.x-e.clientX,drag.top+drag.y-e.clientY);
    });
    viewport.addEventListener('lostpointercapture',()=>{drag=null;viewport.classList.remove('panning');});
    viewport.addEventListener('click',e=>{if(suppressClick){suppressClick=false;e.preventDefault();e.stopPropagation();}},true);
}
function initShortcuts() {
    initFieldPan();
    $('undo').onclick=()=>stepHistory(false);
    $('redo').onclick=()=>stepHistory(true);
    $('undo').setAttribute('aria-keyshortcuts','Control+z Meta+z');
    $('redo').setAttribute('aria-keyshortcuts','Control+y Control+Shift+z Meta+Shift+z');
    $('field-expand').onclick=()=>setExpanded(!document.body.classList.contains('field-expanded'));
    const buttons=[...document.querySelectorAll('button[data-tool]')];
    buttons.forEach((button, i)=>{
        const key=String(i+1), hint=document.createElement('kbd');
        hint.textContent=key;hint.setAttribute('aria-hidden','true');
        button.title=button.textContent+' ('+key+')';
        button.setAttribute('aria-keyshortcuts',key);
        button.append(hint);
    });
    const dice=[...document.querySelectorAll('[data-add]')];
    dice.forEach((button,i)=>{
        button.title='Добавить к'+button.dataset.add+' ('+(i+1)+')';
        button.setAttribute('aria-keyshortcuts',String(i+1));
    });
    $('hotkeys').onclick=()=>{
        const tools=access.isMaster ? '<dt>1–8</dt><dd>Фишки, рельеф, высоты, области, линия, ластик, правка, туман</dd><dt>[ / ]</dt><dd>Уменьшить или увеличить габарит объекта (Х / Ъ)</dd><dt>1–5 / R</dt><dd>В карточке врага добавить куб / бросить набор</dd><dt>I на поле</dt><dd>Открыть общую инициативу мастера (Ш)</dd>' : '';
        boardDialog('Горячие клавиши','<dl class="key-list">'+tools+'<dt>Ctrl / ⌘ Z</dt><dd>Отменить правку поля или ход</dd><dt>Ctrl / ⌘ Shift Z, Ctrl Y</dt><dd>Повторить действие</dd><dt>Delete</dt><dd>Убрать верхнюю фигуру на выбранной клетке (мастер)</dd><dt>Пробел + мышь</dt><dd>Сдвинуть увеличенное поле</dd><dt>F на поле</dt><dd>Развернуть или свернуть поле</dd><dt>Стрелки</dt><dd>Выбрать клетку на поле</dd><dt>Enter</dt><dd>Применить инструмент или подтвердить намеченный ход</dd><dt>Esc</dt><dd>Отменить выбор или закрыть окно</dd><dt>+ / − / 0</dt><dd>Изменить масштаб или вернуть по ширине</dd><dt>1–5</dt><dd>На столе кубов добавить к4, к6, к8, к12 или к20</dd><dt>F / I</dt><dd>Свободный бросок / инициатива (А / Ш)</dd><dt>R / К</dt><dd>Бросить активный набор</dd><dt>?</dt><dd>Открыть эту справку</dd></dl>');
    };
    document.addEventListener('keydown',event=>{
        if(!access || event.defaultPrevented || event.isComposing || event.repeat || event.altKey || $('board-dialog').open)return;
        if(event.key==='Escape' && !$('initiative-drawer').hidden){
            event.preventDefault();
            $('initiative-close').click();
            return;
        }
        const target=event.target;
        if(target.isContentEditable || target.closest('input,textarea,[role="textbox"]'))return;
        if(target.closest('select') && !(event.ctrlKey || event.metaKey))return;
        const field=!$('field').hidden, master=field && access.isMaster;
        const tray=!field && !$('player-desk').hidden && $('pool-edit').hidden;
        let action;
        if(event.ctrlKey || event.metaKey){
            if(!field || !['KeyZ','KeyY'].includes(event.code))return;
            action=()=>stepHistory(event.code==='KeyY' || event.shiftKey);
        }else if(master && event.code==='KeyI' && !event.shiftKey){
            action=()=>{
                if(document.body.classList.contains('field-expanded') || window.matchMedia('(max-width:850px)').matches)$('field-initiative').click();
                else{$('show-initiative').click();$('show-initiative').focus({preventScroll:true});}
            };
        }else if(master && target.closest('#enemy-desk') && !event.shiftKey && !$('enemy-fight').hidden && /^[1-5]$/.test(event.key)){
            action=()=>$('enemy-add-dice').children[Number(event.key)-1].click();
        }else if(master && target.closest('#enemy-desk') && !event.shiftKey && !$('enemy-fight').hidden && event.code==='KeyR'){
            action=()=>$('enemy-throw').click();
        }else if(field && event.code==='KeyF' && !event.shiftKey)action=()=>$('field-expand').click();
        else if(field && event.key==='Escape' && !pendingMove && anchor===null && document.body.classList.contains('field-expanded'))action=()=>$('field-expand').click();
        else if(event.key==='?' || (event.code==='Slash' && event.shiftKey))action=()=>$('hotkeys').click();
        else if(tray && event.code==='KeyR' && !event.shiftKey)action=()=>$('throw').click();
        else if(tray && !event.shiftKey && /^[1-5]$/.test(event.key))action=()=>dice[Number(event.key)-1].click();
        else if(tray && !event.shiftKey && ['KeyF','KeyI'].includes(event.code))action=()=>document.querySelector(event.code==='KeyI'?'[data-mode=initiative]':'[data-mode=free]').click();
        else if(field && ['+','=','-','0'].includes(event.key))action=()=>$(event.key==='0'?'zoom-fit':event.key==='-'?'zoom-out':'zoom-in').click();
        else if(field && event.key==='Escape' && (pendingMove || anchor!==null)) action=()=>{if(pendingMove)$('move-cancel').click();else selectTool(tool);};
        else if(field && pendingMove && event.key==='Enter' && (target.closest('.cell.target') || target===document.body))action=()=>$('move-confirm').click();
        else if(master && ['Delete','Backspace'].includes(event.key) && target.closest('.cell'))action=()=>{
            const i=Array.prototype.indexOf.call($('grid').querySelectorAll('.cell'),target.closest('.cell'));
            const marks=layers().marks, n=marks.findLastIndex(m=>covers(m,i));
            if(n<0)return;
            queueLayerEdit(after=>{
                if(!sameValue(after.marks[n],marks[n]))throw Error('Фигура уже изменилась.');
                after.marks.splice(n,1);
            });
        };
        else if(master && !event.shiftKey && /^[1-8]$/.test(event.key)) action=()=>buttons[Number(event.key)-1].click();
        else if(master && tool==='terrain' && !$('size-option').hidden && ['BracketLeft','BracketRight'].includes(event.code)){
            action=()=>{
                const select=$('object-size');
                select.selectedIndex=Math.max(0,Math.min(select.length-1,select.selectedIndex+(event.code==='BracketRight'?1:-1)));
                drawToolPreview();
            };
        }
        if(action){event.preventDefault();action();}
    });
}
function demoSheets(){return (scene?.seats || []).filter(s=>!s.isMaster).map(s=>({id:s.id,owner:s.id,name:s.name,mana:s.id==='iva'?[6,4,1]:[]}));}
function drawResources(){
    const visible=sheets.filter(s=>access.isMaster || s.owner===access.userId);
    $('resources').hidden=!visible.length;
    if(!visible.length)return;
    const select=$('resource-sheet');
    const key=JSON.stringify([access.userId,visible.map(s=>[s.id,s.name])]);
    if(sheetKey!==key){
        const prior=select.value;sheetKey=key;
        select.replaceChildren(...visible.map(s=>new Option(s.name||'Без имени',s.id)));
        select.value=[requestedSheet,prior,visible[0].id].find(id=>visible.some(s=>s.id===id));
    }
    const sheet=visible.find(s=>s.id===select.value);if(!sheet)return;
    const link=$('resource-open');link.hidden=demo;
    if(!demo)link.href=(window.matchMedia('(max-width:700px)').matches?'mobile':'index')+'.html?id='+encodeURIComponent(sheet.id)+'&campaign='+encodeURIComponent(access.campaign.id)+'#mana';
    if(!updateMana || manaRole!==!!access.isMaster){
        manaRole=!!access.isMaster;
        updateMana=manaWidget($('table-mana'),async(id,action,index,level,expected)=>{
            await writeAction('table_mana',{p_sheet:id,p_action:action,p_index:index,p_level:level??0,p_expected:expected});
            await refresh();
        },manaRole);
    }
    updateMana(sheet.id,sheet.mana);
}

function coord(x, y) { return columns[x] + (y + 1); }

function drawField() {
    if ($('field').hidden) return;
    const grid = $('grid');
    if (!gridReady) {
        function axis(text) {
            const label = document.createElement('span');
            label.className = 'axis';
            label.setAttribute('aria-hidden', 'true');
            label.textContent = text;
            grid.append(label);
        }
        axis('');
        for (const column of columns) axis(column);
        const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16 };
        for (let y = 0; y < 10; y++) {
            axis(String(y + 1));
            for (let x = 0; x < 16; x++) {
                const cell = document.createElement('button');
                cell.type = 'button';
                cell.className = 'cell';
                cell.tabIndex = x === 0 && y === 0 ? 0 : -1;
                cell.onclick = () => chooseCell(x, y);
                cell.onpointermove = () => { if(hoverCell!==y*16+x)inspectCell(y*16+x); };
                cell.onfocus = () => {
                    inspectCell(y*16+x);
                    const old = grid.querySelector('.cell[tabindex="0"]');
                    if (old) old.tabIndex = -1;
                    cell.tabIndex = 0;
                };
                cell.onkeydown = event => {
                    if (!(event.key in offsets)) return;
                    event.preventDefault();
                    if ((event.key === 'ArrowLeft' && x === 0) || (event.key === 'ArrowRight' && x === 15)) return;
                    const next = y * 16 + x + offsets[event.key];
                    grid.querySelectorAll('.cell')[next]?.focus();
                };
                grid.append(cell);
            }
        }
        gridReady = true;
    }
    if (access.isMaster && pickFirstToken && (tokens.length || sheets.length)) {
        const owner=sheets.find(sheet=>sheet.id===$('resource-sheet').value)?.owner;
        selectedUser = owner || tokens.find(t => !t.enemy && t.user_id !== access.userId)?.user_id || tokens[0]?.user_id || access.userId;
        pickFirstToken = false;
    }
    const selected = tokens.find(token => token.user_id === selectedUser);
    if (pendingMove && (pendingMove.fromX !== (selected?.x ?? null) || pendingMove.fromY !== (selected?.y ?? null)
        || tokens.some(t => t.x === pendingMove.x && t.y === pendingMove.y))) {
        pendingMove = null;
        $('status').textContent = 'Позиции на поле изменились. Выберите клетку ещё раз.';
    }
    const linked=sheets.find(sheet=>sheet.owner===selectedUser);
    if (!selected && !linked && selectedUser !== access.userId && access.isMaster) {
        selectedUser = access.userId;
        pendingMove = null;
    }
    $('field-initiative').hidden=!access.isMaster;
    $('open-enemy-sheet').hidden=!access.isMaster || !selected?.enemy;
    $('token-art').hidden = !selected || !!selected.enemy || (!access.isMaster && selected.user_id !== access.userId);
    drawLedger();
    drawTactics();
    $('scene-hide').hidden=!access.isMaster;
    $('scene-hide').textContent=fog.hidden?'Показать сцену':'Скрыть сцену';
    $('scene-hide').setAttribute('aria-pressed',String(fog.hidden));
    const signature = JSON.stringify([tokens, selectedUser, pendingMove, board,fog.revision,access.isMaster]);
    if (signature === previousTokens) return;
    previousTokens = signature;
    $('scene-name').textContent = board.name || '';
    $('map-heading').textContent = board.name || 'Поле';
    const backdrop = art.get(board.background);
    grid.classList.toggle('with-art', !!backdrop);
    if (backdrop) grid.style.setProperty('--board-image', 'url("' + backdrop + '")');
    else grid.style.removeProperty('--board-image');
    $('move-actions').hidden = !pendingMove;
    updateHistory();
    const from = selected ? coord(selected.x, selected.y) : '';
    if (pendingMove) {
        const to = coord(pendingMove.x, pendingMove.y);
        $('move-hint').textContent = selected ? selected.actor + ' · ' + from + ' → ' + to : 'Поставить фишку на ' + to + '?';
    } else {
        $('move-hint').textContent = !selected && linked && selectedUser!==access.userId ? (linked.name || 'Персонаж')+' пока вне поля. Игрок может поставить свою фишку.' : selected
            ? selected.actor + ' · ' + from + '. Выберите клетку для перемещения.'
            : access.isMaster?'Выберите фишку на поле или добавьте НПС.':'Выберите клетку, чтобы поставить свою фишку.';
    }
    const positions = new Map(tokens.map(t => [t.y * 16 + t.x, t]));
    const trails = new Map(tokens.filter(t => t.from_x != null && t.from_y != null && !(pendingMove && t.user_id === selectedUser))
        .map(t => [t.from_y * 16 + t.from_x, t]));
    grid.querySelectorAll('.cell').forEach((cell, i) => {
        cell.classList.toggle('fog-covered',!access.isMaster && concealed(i));
        cell.classList.toggle('fog-guide',access.isMaster && concealed(i));
        const token = positions.get(i);
        const origin = token && pendingMove && token.user_id === selectedUser;
        const trail = !token && trails.get(i);
        const target = pendingMove && i === pendingMove.y * 16 + pendingMove.x;
        const address = coord(i % 16, Math.floor(i / 16));
        cell.classList.toggle('occupied', Boolean(token));
        cell.classList.toggle('selected', !!token && token.user_id === selectedUser);
        cell.classList.toggle('origin', Boolean(origin || trail));
        cell.classList.toggle('target', Boolean(target));
        if(origin || trail){
            const dx=(origin?pendingMove.x:trail.x)-i%16, dy=(origin?pendingMove.y:trail.y)-Math.floor(i/16);
            cell.style.setProperty('--step-direction',Math.atan2(dy,dx)+'rad');
        }
        const seat = scene?.seats.find(person => person.id === (target ? selectedUser : token?.user_id));
        const shown = target ? selected : token;
        const portrait = art.get(shown?.image_key);
        cell.classList.toggle('enemy', !!shown?.enemy);
        cell.classList.toggle('ally',shown?.side==='ally');
        cell.classList.toggle('has-art', !!portrait);
        if (portrait) cell.style.setProperty('--portrait', 'url("' + portrait + '")');
        else cell.style.removeProperty('--portrait');
        cell.dataset.token = shown?.enemy ? (enemyIcons[shown.icon]?.[0] || '☠') : seat?.mark ?? (shown?.actor || 'Я').slice(0, 2);
        if (seat) cell.style.setProperty('--seat-color', seat.color);
        else cell.style.removeProperty('--seat-color');
        if (target) cell.title = address + ' · выбранная клетка';
        else if (origin || trail) cell.title = address + ' · предыдущая позиция · ' + (token || trail).actor;
        else cell.title = token ? token.actor + (token.enemy?(token.side==='ally'?' · союзник':' · противник'):'')+' · ' + address : address;
        cell.dataset.address=cell.title;
        cell.setAttribute('aria-label', cell.title);
    });
    if(hoverCell!==null)inspectCell(hoverCell);
}

function chooseCell(x, y) {
    if(!access.isMaster && concealed(y*16+x))return;
    inspectCell(y*16+x);
    if(access.isMaster && tool!=='move'){editCell(y*16+x);return;}
    if (busy) return;
    const token = tokens.find(t => t.x === x && t.y === y);
    if (token) {
        if (access.isMaster || token.user_id === access.userId) {
            selectMapToken(token.user_id);
        } else {
            $('status').textContent = 'Клетка занята · ' + token.actor;
        }
        return;
    }
    $('status').textContent = '';
    const from = tokens.find(t => t.user_id === selectedUser);
    if(!from && (access.isMaster || selectedUser!==access.userId))return;
    pendingMove = { x, y, fromX: from?.x ?? null, fromY: from?.y ?? null };
    drawField();
}

const localKey = sceneEnabled ? 'gempire.table.five-seats.v1' : 'gempire.table.demo.v1';
// A downloaded HTML can run in a viewer that disables browser storage.
const demoStore = {
    memory: new Map(),
    get(key, storage = 'sessionStorage') {
        try { return window[storage].getItem(key) ?? this.memory.get(key); }
        catch { return this.memory.get(key); }
    },
    set(key, value, storage = 'sessionStorage') {
        try { window[storage].setItem(key, value); }
        catch (error) {
            if (error.name === 'QuotaExceededError') throw new Error('Хранилище браузера заполнено. Выберите изображение меньшего размера.');
        }
        this.memory.set(key, value);
    }
};
function newBoardId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes,b => b.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

function editLocalBoard(state, action, data, participant) {
    const token = state.tokens.find(t => t.user_id === data.id);
    if (!participant.isMaster && !(action === 'portrait' && token && !token.enemy && token.user_id === participant.userId)) throw new Error('Нет доступа к этой фишке.');
    state.art ??= {};
    function store(value) {
        if (!value) return null;
        const existing = Object.keys(state.art).find(id => state.art[id] === value);
        if (existing) return existing;
        const id = newBoardId();
        state.art[id] = value;
        return id;
    }
    function enemy(e,id) {
        return {enemy:true,side:e.side||'enemy',user_id:id,actor:e.name,icon:e.icon,image_key:store(e.image),x:e.x,y:e.y};
    }
    if(action==='layers'){
        if(JSON.stringify(state.board?.layers || blankLayers())!==JSON.stringify(data.expected))throw Error('Разметка уже изменилась.');
        state.board={...state.board,layers:validLayers(data.layers)};
    } else if (action === 'portrait') {
        if (!token || token.enemy) throw new Error('Фишка уже изменилась.');
        token.image_key = store(data.image);
    } else if (action === 'enemy') {
        if (data.create ? token : !token?.enemy) throw new Error('Фишка уже изменилась.');
        if (state.tokens.some(t => t !== token && t.x === data.x && t.y === data.y)) throw new Error('Клетка уже занята.');
        if (token) Object.assign(token,enemy(data,data.id),token.x === data.x && token.y === data.y ? {} : {from_x:token.x, from_y:token.y});
        else state.tokens.push(enemy(data,data.id));
    } else if (action === 'delete') {
        if (!token?.enemy) throw new Error('Враг уже удалён.');
        state.tokens = state.tokens.filter(t => t !== token);
    } else if (action === 'settings') {
        state.board = {...state.board,name:data.name,background:store(data.background)};
    } else if (action === 'load') {
        const file = sceneFile(data);
        const matched = matchPlayers(file,state.tokens,scene?.seats.filter(s=>s.isMaster).map(s=>s.id) || []);
        state.tokens = state.tokens.filter(t => !t.enemy).map(t => {
            const at = matched.find(p => p.id === t.user_id);
            return {...t,x:at?.x ?? t.x,y:at?.y ?? t.y,from_x:null,from_y:null};
        });
        state.enemy_books={};state.actions={};delete state.round;
        for(const e of file.enemies){
            const previous=Object.values(state.library||{}).find(n=>n.name===e.name && n.side===e.side && n.icon===e.icon && !state.tokens.some(t=>t.user_id===n.id));
            const token=enemy(e,e.id || previous?.id || newBoardId());
            state.tokens.push(token);
            const book=e.book??state.library?.[token.user_id]?.book;
            if(book)state.enemy_books[token.user_id]=structuredClone(book);
        }
        state.board = {layers:file.layers,name:file.name,background:store(file.background)};
    } else throw new Error('Неизвестное действие.');
    const used = new Set([state.board?.background,...state.tokens.map(t => t.image_key)]);
    for (const key of Object.keys(state.art)) if (!used.has(key)) delete state.art[key];
}

function boardDialog(title, html) {
    $('board-heading').textContent = title;
    $('board-content').innerHTML = html; // Only static form templates enter this function.
    $('board-message').textContent = '';
    if (!$('board-dialog').open) $('board-dialog').showModal();
}
function boardAction(id, handler) {
    $(id).onclick = async event => {
        const button = event.currentTarget;
        if (button.disabled || (busy && !pendingEdits)) return;
        button.disabled = true;
        try {
            await editQueue;
            await enemyPanel.settled();
            if (!button.isConnected || !$('board-dialog').open || busy) return;
            $('board-message').textContent = '';
            await handler();
        }
        catch (error) { $('board-message').textContent = error.message; }
        finally { button.disabled = false; }
    };
}
async function commitBoard(action, data, before, loadHidden=false) {
    if (busy) return;
    busy = true;
    updateThrow();
    try {
        if(action==='enemy' || action==='delete'){
            const {id,name,icon,x,y,image}=data;
            const moved=before && (before.x!==x || before.y!==y);
            const after=action==='delete'?null:{name,icon,side:data.side || 'enemy',x,y,image:image??null,
                from_x:moved?before.x:before?.from_x??null,from_y:moved?before.y:before?.from_y??null};
            const book=enemyBooks[id] || {};
            await writeAction('table_enemy_piece',{p_campaign:access.campaign.id,p_user:id,p_expected:before,p_target:after,p_book:book});
            if(!sameValue(before,after))remember({type:'enemy',user:id,before,after,book});
        }else if((action==='load'||action==='settings') && (loadHidden || fog.hidden || fog.cells.length)){
            const current=fog, image=await maskedBackdrop(data.background,loadHidden || current.hidden,current.cells);
            await writeAction('table_fog_scene',{p_campaign:access.campaign.id,p_action:loadHidden?'load_hidden':action,p_data:data,
                p_expected:current.revision,p_image:image});
        }else if(action==='load')await writeAction('table_load_encounter',{p_campaign:access.campaign.id,p_data:data});
        else await writeAction('table_board_edit',{p_campaign:access.campaign.id,p_action:action,p_data:data});
        if(action==='layers' && !sameValue(data.expected,data.layers))remember({type:'layers',before:data.expected,after:data.layers});
        if(action==='load' || action==='settings')clearHistory();
        if (action === 'load') { anchor=null;tool='move';toolHelp();pendingMove = null; pickFirstToken = true; }
        if (action === 'enemy') selectedUser = data.id;
        await refresh();
        if(action==='enemy' && ledgerView!=='initiative')setLedgerView('enemies');
        $('board-dialog').close();
    } finally { busy = false; updateThrow(); }
}

function pictureInput(initial, backdrop = false, missing = '', fallback = null) {
    let value = initial || null;
    let pending = Promise.resolve();
    const file = $('picture-file'), preview = $('picture-preview');
    function paint() {
        preview.hidden = !value;
        if (value) preview.src = value; else preview.removeAttribute('src');
    }
    paint();
    file.onchange = () => {
        const chosen = file.files[0];
        if (!chosen) return;
        const job = readPicture(chosen,backdrop);
        pending = job;
        job.then(image => { if (file.isConnected && pending === job) { value=image; missing=''; paint(); $('board-message').textContent=''; } })
            .catch(error => { if (file.isConnected && pending === job) $('board-message').textContent=error.message; });
    };
    function reset(next) {
        pending=Promise.resolve(); missing=''; value=next; file.value=''; paint(); $('board-message').textContent='';
    }
    $('picture-clear').onclick = () => reset(null);
    const reuse=$('reuse-background');
    if(reuse) {
        reuse.hidden=!fallback || fallback===initial;
        reuse.onclick=()=>reset(fallback);
    }
    return async () => { await pending; if (missing) throw Error(missing); return value; };
}
const pictureFields = '<label>Изображение<input type="file" id="picture-file" accept="image/jpeg,image/png,image/webp"></label><div class="file-line"><img class="art-preview" id="picture-preview" alt="Предпросмотр" hidden><button id="picture-clear" type="button">Без картинки</button></div>';
function editPortrait() {
    const token = tokens.find(t => t.user_id === selectedUser);
    if (!token || token.enemy || (!access.isMaster && token.user_id !== access.userId)) return;
    boardDialog('Портрет · ' + token.actor,pictureFields+'<button class="primary" id="portrait-save">Сохранить портрет</button>');
    const image = pictureInput(art.get(token.image_key));
    boardAction('portrait-save',async () => commitBoard('portrait',{id:token.user_id,image:await image()}));
}
function enemyState(t,image){
    return t?{name:t.actor,side:t.side||'enemy',icon:t.icon,x:t.x,y:t.y,from_x:t.from_x??null,from_y:t.from_y??null,image:image??null}:null;
}
async function loadNpcOptions(){
    const picker=$('npc-pool'), owner=access;
    picker.onchange=()=>{$('npc-fields').hidden=!!picker.value;};
    try{
        let records;
        if(demo)records=Object.values(localState().library||{});
        else {
            const result=await db.from('table_npc_library').select('id,name,side').eq('campaign_id',owner.campaign.id).order('name');
            if(result.error)throw Error('Не удалось загрузить пул кампании.');
            records=result.data;
        }
        if(owner!==access || !picker.isConnected)return;
        for(const npc of records.sort((a,b)=>a.name.localeCompare(b.name,'ru'))){
            const placed=tokens.some(t=>t.user_id===npc.id);
            const option=new Option(npc.name+' · '+(npc.side==='ally'?'союзник':'противник')+(placed?' · на поле':''),npc.id);
            option.disabled=placed;picker.add(option);
        }
    }catch(error){if(picker.isConnected)$('board-message').textContent=error.message;}
}
function editEnemy(token) {
    const before=enemyState(token,art.get(token?.image_key));
    if (!access.isMaster) return;
    boardDialog(token ? 'Изменить НПС' : 'Добавить на поле',
        (token?'':'<label>Пул кампании<select id="npc-pool"><option value="">Создать нового НПС</option></select></label>')+
        '<div id="npc-fields"><label>Сторона<select id="npc-side"><option value="enemy">Противник</option><option value="ally">Союзник</option></select></label><label>Название<input id="enemy-name" maxlength="64" placeholder="Например, страж моста"></label><div class="file-line"><label>Пиктограмма<select id="enemy-icon"></select></label></div>'+pictureFields+'</div><label>Клетка<select id="enemy-position"></select></label>'
        +'<div class="dialog-actions"><button id="enemy-save" class="primary"></button><button id="enemy-remove" class="danger" hidden>Снять с поля</button></div>');
    $('npc-side').value=token?.side || 'enemy';
    $('enemy-save').textContent=token?'Сохранить':'Поставить на поле';
    if(!token)loadNpcOptions();
    $('enemy-name').value = token?.actor || '';
    for (const [id,[symbol,name]] of Object.entries(enemyIcons)) $('enemy-icon').add(new Option(symbol+' '+name,id));
    $('enemy-icon').value = token?.icon || 'beast';
    for (let i=0;i<160;i++) {
        const x=i%16,y=Math.floor(i/16);
        if (tokens.some(t => t!==token && t.x===x && t.y===y)) continue;
        $('enemy-position').add(new Option(coord(x,y),String(i)));
    }
    if (token) $('enemy-position').value=String(token.y*16+token.x);
    const image=pictureInput(art.get(token?.image_key));
    boardAction('enemy-save', async () => {
        const name=$('enemy-name').value.trim(), position=$('enemy-position').value;
        if(!position)throw Error('На поле нет свободной клетки.');
        const saved=$('npc-pool')?.value;
        if(saved){
            await writeAction('table_place_npc',{p_campaign:access.campaign.id,p_user:saved,p_x:Number(position)%16,p_y:Math.floor(Number(position)/16)});
            selectedUser=saved;await refresh();
            const placed=tokens.find(t=>t.user_id===saved);
            if(placed)remember({type:'enemy',user:saved,before:null,after:enemyState(placed,art.get(placed.image_key)),book:enemyBooks[saved]||{}});
            $('board-dialog').close();return;
        }
        if(!name)throw Error('Укажите название НПС.');
        await commitBoard('enemy',{id:token?.user_id || newBoardId(),create:!token,name,side:$('npc-side').value,icon:$('enemy-icon').value,
            x:Number(position)%16,y:Math.floor(Number(position)/16),image:await image()},before);
    });
    if (token) {
        $('enemy-remove').hidden=false;
        boardAction('enemy-remove',() => {
            boardDialog('Снять «'+token.actor+'» с поля?','<p>Персонаж и его лист сохранятся в пуле кампании.</p><button id="confirm-delete" class="danger">Снять с поля</button>');
            boardAction('confirm-delete',() => commitBoard('delete',{id:token.user_id},before));
        });
    }
}
function currentScene(name,background,privateSheets=false) {
    return sceneFile({format:'gempire-scene',version:1,layers:layers(),name,background,
        enemies:tokens.filter(t=>t.enemy).map(t=>({id:t.user_id,side:t.side||'enemy',name:t.actor,icon:t.icon,image:art.get(t.image_key),x:t.x,y:t.y,...(privateSheets && enemyBooks[t.user_id]?{book:enemyBooks[t.user_id]}:{})})),
        players:tokens.filter(t=>!t.enemy).map(t=>({id:t.user_id,name:t.actor,x:t.x,y:t.y}))});
}
function downloadScene(file,privateSheets=false) {
    const url=URL.createObjectURL(new Blob([JSON.stringify(file)],{type:'application/json'}));
    const a=document.createElement('a'); a.href=url; a.download=file.name.replace(/[^\p{L}\p{N} _-]/gu,'')+(privateSheets?'.gm':'')+'.gempire.json'; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function previewScene(file, fallback, missing) {
    const players=matchPlayers(file,tokens,masterIds);
    boardDialog('Открыть сцену?', '<div class="scene-preview" id="scene-preview"></div>'+pictureFields+'<button id="reuse-background" hidden>Взять фон из предыдущего окна</button><p>Открытие заменит фон, НПС, рельеф, высоты, линии и области на общем поле. Фишки игроков из файла займут сохранённые клетки.</p><button id="scene-apply" class="primary">Открыть на общем поле</button>');
    const preview=$('scene-preview');
    $('picture-preview').className='scene-thumb';
    const image=pictureInput(file.background,true,missing,fallback);
    $('board-message').textContent=missing || (file.background?'':'В этой сцене нет фона. Можно выбрать картинку.');
    const name=document.createElement('strong'); name.textContent=file.name;preview.append(name);
    const list=document.createElement('p');
    list.textContent=file.enemies.map(e=>e.name+' · '+coord(e.x,e.y)).join(', ') || 'Без врагов';
    preview.append(list);
    const placement=document.createElement('p'); placement.textContent=players.length ? 'Расстановка игроков: '+players.map(p=>p.name+' · '+coord(p.x,p.y)).join(', ') : 'Игроки остаются на своих клетках.';
    preview.append(placement);
    const details=document.createElement('p');
    details.textContent='Клеток с местностью или высотой — '+Object.keys(file.layers.cells).length+' · линий и областей — '+file.layers.marks.length;
    preview.append(details);
    const hiddenButton=document.createElement('button');
    hiddenButton.id='scene-apply-hidden';
    hiddenButton.textContent='Открыть скрытой';
    $('scene-apply').after(hiddenButton);
    boardAction('scene-apply-hidden',async()=>commitBoard('load',{...file,background:await image()},null,true));
    boardAction('scene-apply',async()=>commitBoard('load',{...file,background:await image(),players}));
}
function sceneLibrary() {
    if (!access.isMaster) return;
    boardDialog('Подготовленные сцены','<label>Открыть из файла<input type="file" id="scene-file" accept=".json,application/json"></label><button id="scene-example">Пример · Засада у моста</button><hr><label>Название текущей сцены<input id="current-name" maxlength="64"></label>'+pictureFields+'<div class="dialog-actions"><button class="primary" id="scene-update">Применить фон и название</button><button id="scene-export">Скачать сцену</button><button id="scene-export-private">Скачать с закрытыми листами</button></div>');
    $('current-name').value=board.name || 'Игровая сцена';
    const missingCurrent=board.background && !art.has(board.background) ? 'Фон поля ещё не загружен. Выберите картинку или снова откройте сцены после загрузки.' : '';
    const image=pictureInput(art.get(board.background),true,missingCurrent);
    const picker=$('scene-file');
    let selection=0;
    async function openScene(read) {
        const id=++selection;
        const active=()=>id===selection && picker.isConnected && $('board-dialog').open;
        try {
            const raw=await read();
            if (!active()) return;
            const scene=sceneFile({...raw,background:null});
            const picked=!!$('picture-file').files.length;
            let missing='';
            let fallback;
            try { fallback=await image(); }
            catch(error) { if (!raw.background && (picked || raw.background===undefined)) missing=error.message; }
            if (raw.background) {
                try { scene.background=await importBackdrop(raw.background); }
                catch { missing='Не удалось прочитать фон из JSON. Выберите картинку или нажмите «Без картинки».'; }
            } else if (picked || raw.background===undefined) scene.background=fallback || null;
            if (active()) previewScene(scene,fallback,missing);
        } catch(error) {
            if (active()) $('board-message').textContent=error instanceof SyntaxError?'Не удалось прочитать JSON сцены.':error.message;
        }
    }
    picker.onchange=()=>{
        const file=picker.files[0]; if(!file)return;
        picker.value='';
        openScene(async()=>{
            if(file.size>12*1024*1024)throw new Error('Файл сцены больше 12 МБ.');
            return JSON.parse((await file.text()).replace(/^\uFEFF/,''));
        });
    };
    boardAction('scene-example',() => openScene(async () => {
        const response = await fetch(new URL('./table-pass.json', import.meta.url));
        if (!response.ok) throw new Error('Не удалось загрузить пример сцены.');
        return response.json();
    }));
    boardAction('scene-update',async()=>{
        const name=$('current-name').value.trim();if(!name)throw new Error('Укажите название сцены.');
        await commitBoard('settings',{name,background:await image()});
    });
    boardAction('scene-export-private',async()=>{
        downloadScene(currentScene($('current-name').value,await image(),true),true);
        $('board-message').textContent='Файл мастера включает закрытые листы и броски врагов.';
    });
    boardAction('scene-export',async()=>{
        downloadScene(currentScene($('current-name').value,await image())); $('board-message').textContent='Файл сцены подготовлен.';
    });
}
function initBoardTools() {
    $('board-close').onclick=()=>$('board-dialog').close();
    $('token-art').onclick=editPortrait;
    $('open-enemy-sheet').onclick=()=>{
        setExpanded(false);setLedgerView('enemies');$('enemy-roster').focus();
        $('enemy-desk').scrollIntoView({block:'nearest'});
    };
    $('enemy-add').onclick=()=>editEnemy(null);
    $('enemy-edit').onclick=()=>{const t=tokens.find(t=>t.user_id===selectedUser && t.enemy);if(t)editEnemy(t);};
    $('scene-library').onclick=sceneLibrary;
    function setZoom(value) {
        zoom=Math.max(.5,Math.min(3,value));
        $('grid').style.setProperty('--board-width',zoom*100+'%');
        $('grid').style.setProperty('--zoom',zoom);
        $('field').classList.toggle('zoomed-in',zoom>1);
        $('zoom-fit').textContent=zoom===1?'По ширине':Math.round(zoom*100)+'%';
        $('zoom-in').disabled=zoom===3; $('zoom-out').disabled=zoom===.5;
    }
    $('zoom-in').onclick=()=>setZoom(zoom+.25);$('zoom-out').onclick=()=>setZoom(zoom-.25);$('zoom-fit').onclick=()=>setZoom(1);
}

function updateLocalLibrary(state){
    state.library??={};
    for(const t of state.tokens.filter(t=>t.enemy)){
        const book=structuredClone(state.enemy_books?.[t.user_id] || {});
        for(const kind of ['initiative','free'])if(book[kind])book[kind].faces=[];
        state.library[t.user_id]={id:t.user_id,name:t.actor,side:t.side||'enemy',icon:t.icon,image:state.art?.[t.image_key]??null,book};
    }
}
function localState() {
    const saved = demoStore.get(localKey, 'localStorage');
    if(saved){
        const state=JSON.parse(saved);
        state.tokens=state.tokens.filter(t=>t.enemy || !scene?.seats.some(s=>s.id===t.user_id && s.isMaster));
        if(!state.library)updateLocalLibrary(state);
        return state;
    }
    if(!scene)return {rolls:[],tokens:[]};
    const initial=scene.initialState();
    if(scene.preparedScene){
        editLocalBoard(initial,'load',scene.preparedScene,{isMaster:true});
        updateLocalLibrary(initial);
        demoStore.set(localKey,JSON.stringify(initial),'localStorage');
    }
    return initial;
}
function demoDiceArchive(state, participant) {
    const owners = state.dice_records ||= {};
    if (!owners[participant.userId]) {
        const own = state.rolls.filter(r => r.user_id === participant.userId);
        owners[participant.userId] = {
            recent: Object.fromEntries(own.map(r => [r.mode, [structuredClone(r)]])),
            shown: Object.fromEntries(own.filter(r => participant.isMaster && r.is_private === false).map(r => [r.mode, structuredClone(r)]))
        };
    }
    return owners[participant.userId];
}

function localChange(action, p, participant) {
    const state = localState();
    if(!participant.isMaster && state.fog && ['table_restore_move','table_confirm_move'].includes(action)){
        const token=state.tokens.find(t=>t.user_id===p.p_user);
        const target=p.p_target || [p.p_x,p.p_y];
        if(state.fog.hidden || state.fog.cells.includes(target[1]*16+target[0]) ||
           (token && state.fog.cells.includes(token.y*16+token.x)))throw Error('Клетка скрыта мастером.');
    }
    const actor = participant.name || 'Игрок';
    state.drafts ??= [];
    state.actions??={};
    if(action==='table_set_actions'){
        const roll=p.p_roll?state.rolls.find(r=>r.id===p.p_roll && r.user_id===p.p_user && r.mode==='initiative'):state.enemy_books?.[p.p_user]?.initiative;
        if(!participant.isMaster || (state.round?.number??1)!==p.p_round || !roll || !roll.faces.length || !sameValue(roll.faces.map(Math.abs),p.p_faces)
            || (state.actions[p.p_user]??null)!==p.p_expected || (p.p_value!==null && (!Number.isInteger(p.p_value)||p.p_value<0||p.p_value>30)))throw Error('Инициатива уже изменилась.');
        if(p.p_value===null)delete state.actions[p.p_user];else state.actions[p.p_user]=p.p_value;
    }else if(action==='table_place_npc'){
        const npc=state.library?.[p.p_user];
        if(!participant.isMaster || !npc)throw Error('Нет доступа к НПС.');
        editLocalBoard(state,'enemy',{...npc,x:p.p_x,y:p.p_y,create:true},participant);
        state.enemy_books??={};state.enemy_books[npc.id]=structuredClone(npc.book);
    }else if(action==='table_mana'){
        state.sheets ??= demoSheets();
        const sheet=state.sheets.find(s=>s.id===p.p_sheet);
        if(!sheet || (!participant.isMaster && (sheet.owner!==participant.userId || ['heal','grow'].includes(p.p_action))))throw Error('Нет доступа к листу.');
        if(JSON.stringify(sheet.mana)!==JSON.stringify(p.p_expected))throw Error('Запас уже изменился.');
        sheet.mana=nextMana(sheet.mana,p.p_action,p.p_index,p.p_level);
    } else if(action==='table_set_fog' || action==='table_fog_scene'){
        if(!participant.isMaster)throw Error('Туман доступен мастеру.');
        const current=state.fog || clearFog;
        if(current.revision!==p.p_expected || (action==='table_set_fog' && (state.board?.background || null)!==p.p_source))throw Error('Сцена изменилась.');
        const hideLoaded=p.p_action==='load_hidden';
        if(action==='table_fog_scene')editLocalBoard(state,hideLoaded?'load':p.p_action,p.p_data,participant);
        state.fog={hidden:hideLoaded || (p.p_hidden??current.hidden),cells:hideLoaded?[]:p.p_cells??current.cells,revision:newBoardId(),image:p.p_image};
    } else if (action === 'table_board_edit') {
        editLocalBoard(state,p.p_action,p.p_data,participant);
    } else if(action==='table_load_encounter'){
        editLocalBoard(state,'load',p.p_data,participant);
    } else if(action==='table_next_round'){
        if(!participant.isMaster)throw Error('Сменить раунд может только мастер.');
        if((state.round?.number??1)!==p.p_expected)throw Error('Раунд уже сменился.');
        state.actions={};
        state.round={number:p.p_expected+1,previous_rolls:state.rolls.filter(r=>r.mode==='initiative').map(r=>r.id),
            waiting_enemies:Object.keys(state.enemy_books||{}).filter(id=>state.enemy_books[id].initiative?.faces.length)};
    } else if(action==='table_enemy_write' || action==='table_cast_enemy_initiative'){
        if(action==='table_cast_enemy_initiative'){
            p={...p,p_section:'initiative'};delete state.actions[p.p_user];
            if(!p.p_value.faces.length || !p.p_value.faces.every(v=>v>0) || !sameValue(p.p_expected?.sides,p.p_value.sides) || p.p_expected?.stance!==p.p_value.stance)throw Error('Проверьте набор инициативы.');
            if(state.round)state.round.waiting_enemies=state.round.waiting_enemies.filter(id=>id!==p.p_user);
        }
        if(!participant.isMaster || !state.tokens.some(t=>t.enemy && t.user_id===p.p_user))throw Error('Нет доступа к листу врага.');
        state.enemy_books??={};
        const book=state.enemy_books[p.p_user] || {};
        if(!sameValue(book[p.p_section]??null,p.p_expected))throw Error('Лист или бросок уже изменён в другом окне.');
        state.enemy_books[p.p_user]=validEnemyBook({...book,[p.p_section]:p.p_value});
    } else if(action==='table_enemy_piece'){
        const token=state.tokens.find(t=>t.user_id===p.p_user);
        if(!participant.isMaster || (token && !token.enemy))throw Error('Нет доступа к этой фишке.');
        if(!sameValue(enemyState(token,state.art?.[token?.image_key]),p.p_expected))throw Error('Фишка уже изменилась.');
        state.enemy_books??={};
        if(!p.p_target){
            if(!sameValue(state.enemy_books[p.p_user]||{},p.p_book))throw Error('Лист врага уже изменился.');
            editLocalBoard(state,'delete',{id:p.p_user},participant);
            delete state.enemy_books[p.p_user];delete state.actions[p.p_user];
        }
        else{
            editLocalBoard(state,'enemy',{...p.p_target,id:p.p_user,create:!token},participant);
            if(!token && Object.keys(p.p_book).length)state.enemy_books[p.p_user]=validEnemyBook(p.p_book);
            const updated=state.tokens.find(t=>t.user_id===p.p_user);
            updated.from_x=p.p_target.from_x;updated.from_y=p.p_target.from_y;
        }
    } else if(action==='table_clear_roll_history'){
        if (!participant.isMaster) throw Error('История доступна мастеру.');
        demoDiceArchive(state, participant).recent = {};
    } else if(action==='table_reveal_roll'){
        const row=state.rolls.find(r=>r.id===p.p_roll && r.user_id===participant.userId);
        if(!participant.isMaster || !row)throw Error('Бросок уже изменился.');
        row.is_private=false;
        demoDiceArchive(state, participant).shown[row.mode] = structuredClone(row);
    } else if(action==='table_restore_move'){
        const token=state.tokens.find(t=>t.user_id===p.p_user);
        if((p.p_user!==participant.userId && !participant.isMaster) || !sameValue(tokenPosition(token),p.p_expected))throw Error('Исходная клетка изменилась.');
        if(!p.p_target.length){
            if(!token || token.enemy || token.image_key || token.from_x!=null || p.p_user!==participant.userId)throw Error('Фишка изменилась.');
            state.tokens=state.tokens.filter(t=>t!==token);
        }else{
            const [x,y,from_x,from_y]=p.p_target;
            if(state.tokens.some(t=>t!==token && t.x===x && t.y===y))throw Error('Клетка уже занята.');
            if(token)Object.assign(token,{x,y,from_x,from_y});
            else if(p.p_user===participant.userId)state.tokens.push({user_id:p.p_user,actor,x,y,from_x,from_y});
            else throw Error('Фишка изменилась.');
        }
    } else if (action === 'table_prepare_pool') {
        const base = state.rolls.find(r => r.mode === p.p_mode && r.user_id === participant.userId);
        if ((base?.id ?? null) !== p.p_base) return;
        state.drafts = state.drafts.filter(d => d.mode !== p.p_mode || d.user_id !== participant.userId);
        state.drafts.push({ mode: p.p_mode, user_id: participant.userId, is_private:!!participant.isMaster, actor, sides: p.p_sides });
    } else if (action === 'table_roll' || action === 'table_reroll_free') {
        if(p.p_stance)delete state.actions[participant.userId];
        if (action === 'table_reroll_free') {
            const roll = state.rolls.find(r => r.mode === 'free' && r.user_id === participant.userId && r.id === p.p_roll);
            if (!roll || state.drafts.some(d => d.mode === 'free' && d.user_id === participant.userId)) throw new Error('Набор уже изменился.');
            const sides = roll.sides.filter((_, i) => roll.faces[i] > 0);
            if (!sides.length) throw new Error('Все кубы убраны. Добавьте куб для нового броска.');
            p = { p_sides: sides, p_stance: null };
        }
        const kind = p.p_stance ? 'initiative' : 'free';
        const archive = demoDiceArchive(state, participant);
        state.drafts = state.drafts.filter(d => d.mode !== kind || d.user_id !== participant.userId);
        state.rolls = state.rolls.filter(r => r.mode !== kind || r.user_id !== participant.userId);
        state.rolls.unshift({ id: crypto.getRandomValues(new Uint32Array(4)).join('-'), user_id: participant.userId, actor, mode: kind, is_private:!!participant.isMaster,
            stance: p.p_stance, sides: p.p_sides, faces: p.p_sides.map(localFace) });
        archive.recent[kind] = [structuredClone(state.rolls[0]), ...(archive.recent[kind] || [])].slice(0, participant.isMaster ? 20 : 5);
    } else if (action === 'table_remove_die' || action === 'table_mark_initiative_die') {
        const row = state.rolls.find(r => r.id === p.p_roll);
        if (row && row.user_id !== participant.userId && !participant.isMaster) throw new Error('Это куб другого участника.');
        if (!row) throw new Error('Бросок уже изменился.');
        const index = p.p_position - 1;
        row.faces[index] = action === 'table_remove_die' ? 0 : Math.abs(row.faces[index]) * (p.p_used ? -1 : 1);
        const archive = state.dice_records?.[row.user_id];
        if (archive && scene?.seats.some(seat => seat.id === row.user_id && seat.isMaster) && row.is_private === false) archive.shown[row.mode] = structuredClone(row);
    } else {
        if (p.p_user !== participant.userId && !participant.isMaster) throw new Error('Это фишка другого участника.');
        const from = state.tokens.find(t => t.user_id === p.p_user);
        if ((from?.x ?? null) !== p.p_from_x || (from?.y ?? null) !== p.p_from_y) throw new Error('Исходная клетка изменилась.');
        if (state.tokens.some(t => t.x === p.p_x && t.y === p.p_y)) throw new Error('Клетка уже занята.');
        state.tokens = state.tokens.filter(t => t.user_id !== p.p_user);
        state.tokens.push({ ...from, user_id: p.p_user, actor: from?.actor || actor, x: p.p_x, y: p.p_y, from_x: p.p_from_x, from_y: p.p_from_y });
    }
    updateLocalLibrary(state);
    demoStore.set(localKey, JSON.stringify(state), 'localStorage');
}

let version = 0;
function demoFogView(state) {
    const f=state.fog;
    if(!f || (!f.hidden && !f.cells.length))return;
    const covered=i=>f.hidden || f.cells.includes(i);
    state.tokens=state.tokens.filter(t=>!covered(t.y*16+t.x)).map(t=>
        t.from_x!=null && covered(t.from_y*16+t.from_x)?{...t,from_x:null,from_y:null}:t);
    const layers=state.board?.layers || blankLayers();
    const key=f.image?'fog:'+f.revision:null;
    if(key){state.art??={};state.art[key]=f.image;}
    state.board={name:f.hidden?'Сцена скрыта':state.board?.name,background:key,layers:{
        cells:Object.fromEntries(Object.entries(layers.cells).filter(([i])=>!covered(+i))),
        marks:layers.marks.filter(m=>!covered(m.a) && !covered(m.b))}};
}
let refreshing = 0;
async function refresh() {
    refreshing++;
    try { await refreshState(++version); }
    finally { refreshing--; }
}
async function refreshState(current) {
    let state;
    if (demo){
        state=localState();
        if (access.isMaster) {
            state.recent_rolls = demoDiceArchive(state, access).recent;
            state.player_history = Object.fromEntries((scene?.seats || []).filter(seat => !seat.isMaster)
                .map(seat => [seat.id, demoDiceArchive(state, {userId: seat.id}).recent]));
        }
        state.shown_rolls = Object.entries(state.dice_records || {}).filter(([id]) => id !== access.userId)
            .flatMap(([, archive]) => Object.values(archive.shown));
        if(!access.isMaster){delete state.enemy_books;delete state.round;delete state.library;delete state.actions;demoFogView(state);}
        const visible=row=>row.user_id===access.userId || !(row.is_private ?? scene?.seats.some(s=>s.id===row.user_id && s.isMaster));
        state.rolls=state.rolls.filter(visible);
        state.drafts=(state.drafts || []).filter(visible);
    }
    else {
        const {data, error} = await db.rpc(access.isMaster?'table_gm_snapshot':'table_board_snapshot', { p_campaign: access.campaign.id, p_field: !!access.isMaster || !$('field').hidden });
        if (current !== version) return;
        if(error){
            if(error.code==='42501'){enemyBooks={};enemyPanel.reset();resetInitiative();}
            throw Error('Не удалось обновить стол. Проверьте доступ, связь и миграцию игрового стола.');
        }
        state = data;
    }
    const nextBoard = state.board === undefined ? board : state.board || {name:'', background:null};
    const nextFog = state.board===undefined && !demo ? fog : state.fog || clearFog;
    const visibilityChanged=nextFog.revision!==fog.revision;
    fog={hidden:nextFog.hidden,cells:nextFog.cells,revision:nextFog.revision};
    if(visibilityChanged && !access.isMaster && state.tokens){
        pendingMove=null; board=nextBoard; tokens=state.tokens; previousTokens=undefined;
        drawField();
    }
    const visibleArt = new Set([nextBoard.background, ...(state.tokens ?? tokens).map(t => t.image_key)].filter(Boolean));
    const keys = [...visibleArt].filter(key => !art.has(key));
    let artError;
    if (keys.length) {
        let pictures;
        if (demo) pictures = keys.map(id => ({id,data:state.art?.[id]}));
        else {
            const ordinary=keys.filter(k=>!k.startsWith('fog:')), masked=keys.find(k=>k.startsWith('fog:'));
            const [normal,projection]=await Promise.all([
                ordinary.length?db.from('table_art').select('id,data').eq('campaign_id',access.campaign.id).in('id',ordinary):{data:[]},
                masked?db.rpc('table_fog_image',{p_campaign:access.campaign.id,p_key:masked}):{data:null}
            ]);
            if (current !== version) return;
            if (normal.error || projection.error) artError='Не удалось получить изображения поля.';
            pictures = normal.data || [];
            if(projection.data)pictures.push({id:masked,data:projection.data});
        }
        for (const picture of pictures) if (picture.data) {
            try { art.set(picture.id,raster(picture.data,1400000)); }
            catch { artError='Не удалось прочитать изображение поля.'; }
        }
        previousTokens = undefined;
    }
    if (nextBoard.background && !art.has(nextBoard.background)) artError='Не удалось загрузить фон сцены. Стол повторит загрузку.';
    if (state.tokens) for (const id of art.keys()) if (!visibleArt.has(id)) art.delete(id);
    if(board.name && (board.name!==nextBoard.name || board.background!==nextBoard.background))clearHistory();
    board=nextBoard;
    if(access.isMaster) $('scene-library').disabled=false;
    masterIds=demo?(scene?.seats.filter(s=>s.isMaster).map(s=>s.id)||[]):state.masters || [];
    actionCounts=access.isMaster?(state.actions||{}):{};
    sheets=state.sheets || (demo?demoSheets():[]);
    if(!demo && access.isMaster) {
        const names = new Map();
        for(const sheet of sheets) if(sheet.owner && sheet.name && !names.has(sheet.owner)) names.set(sheet.owner,sheet.name);
        memberNames=[...names];
    }
    drawResources();
    sharedDrafts = state.drafts || [];
    recentRolls = access.isMaster ? state.recent_rolls || {} : {};
    playerHistory = access.isMaster ? state.player_history || {} : {};
    shownRolls = state.shown_rolls || [];
    const newIds = state.rolls.filter(row => !rolls.some(old => old.id === row.id)).map(row => row.id);
    rolls = state.rolls;
    roundState=access.isMaster && state.round?state.round:firstRound();
    enemyBooks=access.isMaster?(state.enemy_books || {}):{};
    tokens = state.tokens ?? tokens;
    drawPool(newIds);
    drawField();
    if (artError) {
        $('status').dataset.syncError='1';
        $('status').textContent=artError;
    } else if ($('status').dataset.syncError) {
        $('status').textContent = '';
        delete $('status').dataset.syncError;
    }
}

function sync() {
    refresh().catch(error => {
        $('status').dataset.syncError = '1';
        $('status').textContent = error.message;
    });
}

async function writeAction(action, params, participant = access) {
    if (demo) {
        if (navigator.locks) await navigator.locks.request(localKey, () => localChange(action, params, participant));
        else localChange(action, params, participant);
    } else {
        const { error } = await db.rpc(action, params);
        if(['table_fog_scene','table_set_fog'].includes(action) && error?.code==='40001') {
            sync(); throw Error('Видимость или фон уже изменились. Повторите действие после обновления.');
        }
        if (action === 'table_board_edit' && error?.code === '22023') throw new Error('Сцена или фишка изменилась. Проверьте имя, клетки и изображения.');
        if(action==='table_next_round' && error?.code==='40001')throw Error('Раунд уже сменился.');
        if(['table_enemy_write','table_cast_enemy_initiative'].includes(action) && error?.code==='40001')throw Error('Лист или бросок уже изменён в другом окне.');
        if(action==='table_enemy_piece' && error?.code==='40001')throw Error('Фишка уже изменилась.');
        if (error?.code === '23505') throw new Error('Клетка уже занята.');
        if(error?.code==='40001' && (action==='table_mana' || params.p_action==='layers')) throw Error('Данные уже изменились. Повторите действие после обновления.');
        if (action === 'table_reroll_free' && error?.code === '22023') throw new Error('Все кубы убраны. Добавьте куб для нового броска.');
        if (error?.code === '40001') throw new Error(action === 'table_reroll_free' ? 'Набор уже изменился.' : 'Исходная клетка изменилась.');
        if (error) throw new Error('Изменение не удалось. Проверьте связь и доступ к кампании.');
    }
}

// Keep rapid taps immediate on this device and send the final pool in order.
const pendingSaves = Object.fromEntries(['free','initiative'].map(kind =>
    [kind, { timer: null, queue: Promise.resolve() }]));

function preparePool(sides) {
    historyId = null;
    const kind = mode;
    const save = pendingSaves[kind];
    const base = rolls.find(r => r.user_id === access.userId && r.mode === kind)?.id ?? null;
    drafts[kind] = sides;
    drawPool();
    if (scene) {
        const participant = access;
        writeAction('table_prepare_pool', { p_campaign: participant.campaign.id, p_mode: kind, p_base: base, p_sides: sides }, participant)
            .then(() => {
                if (access === participant && drafts[kind] === sides) drafts[kind] = null;
                return refresh();
            }).catch(error => { $('status').textContent = error.message; });
        return;
    }
    clearTimeout(save.timer);
    save.timer = setTimeout(() => {
        save.queue = save.queue.then(async () => {
            if (drafts[kind] !== sides) return;
            await writeAction('table_prepare_pool', { p_campaign: access.campaign.id, p_mode: kind, p_base: base, p_sides: sides });
            if (drafts[kind] !== sides) return;
            await refresh();
            if (drafts[kind] === sides) {
                drafts[kind] = null;
                drawPool();
            }
        }).catch(() => { $('status').textContent = 'Не удалось показать набор другим игрокам.'; });
    }, 140);
}

async function change(action, params, committed) {
    if (busy) return;
    busy = true;
    updateThrow();
    $('status').textContent = '';
    try {
        await writeAction(action, params);
        committed?.();
        await refresh();
    } catch (error) { $('status').textContent = error.message; }
    finally { busy = false; updateThrow(); }
}

function groups() {
    return allowed.map(sides => [sides, activePool().filter(value => value === sides).length])
        .filter(([, count]) => count > 0);
}

function updateThrow() {
    const count = activePool().length;
    if (scene) {
        $('seat-select').disabled = busy;
        for (const button of $('seat-buttons').children) button.disabled = busy;
    }
    $('move-confirm').disabled = busy;
    $('move-cancel').disabled = busy;
    $('gm-token').disabled = busy;
    $('throw-count').textContent = count;
    $('throw-label').textContent = myDraft() !== null || !count ? 'Бросить' : 'Перебросить';
    $('throw').disabled = busy || historyId !== null || (!count && $('pool-edit').hidden);
    $('throw').setAttribute('aria-label', $('throw-label').textContent + (mode === 'free' ? ' кубы' : ' инициативу'));
}

function editPool(open) {
    $('pool-edit').hidden = !open;
    $('pool-summary').hidden = open;
    $('edit-pool').textContent = open ? 'Отмена' : 'Формула';
    $('edit-pool').setAttribute('aria-expanded', String(open));
    if (open) {
        $('pool').value = groups().map(([s, n]) => n + 'к' + s).join(' + ');
        $('pool').focus();
        $('pool').select();
    }
    updateThrow();
}

function drawPool(newIds) {
    const summary = groups().map(([sides, count]) => count + 'к' + sides).join(' + ') || 'Пусто';
    if ($('pool-summary').textContent !== summary) $('pool-summary').textContent = summary;
    updateThrow();
    drawRolls(newIds);
}

function applyFormula() {
    if ($('pool-edit').hidden) return true;
    try {
        preparePool(parsePool($('pool').value));
        editPool(false);
        $('status').textContent = '';
        return true;
    } catch (error) {
        $('status').textContent = error.message;
        $('pool').focus();
        return false;
    }
}

function initScene() {
    const bar = $('seat-buttons');
    const select = $('seat-select');
    const selectSeat = id => {
        if (busy) return;
        clearHistory();enemyBooks={};actionCounts={};masterIds=[];enemyPanel.reset();resetInitiative();
        rolls=[];sharedDrafts=[];recentRolls={};playerHistory={};expandedHistories.clear();shownRolls=[];historyId=null;peersExpanded=undefined;
        const wasMaster = access?.isMaster;
        const seat = scene.seats.find(person => person.id === id) || scene.seats.find(person => person.isMaster);
        const view = seat.isMaster ? 'group' : !wasMaster && !$('field').hidden ? 'field' : 'tray';
        access = { userId: seat.id, name: seat.name, isMaster: !!seat.isMaster, campaign: { id: 'scene', name: scene.name } };
        demoStore.set(localKey + '.seat', seat.id);
        select.value = seat.id;
        for (const button of bar.children) button.setAttribute('aria-pressed', String(button.dataset.seat === seat.id));
        const savedStance = demoStore.get(localKey + '.stance.' + seat.id) ||
            localState().rolls.find(row => row.user_id === seat.id && row.mode === 'initiative')?.stance || seat.stance;
        for (const radio of document.querySelectorAll('[name=stance]')) radio.checked = radio.value === savedStance;
        selectedUser = seat.id;
        pendingMove = null;
        drafts.free = drafts.initiative = null;
        $('status').textContent = '';
        editPool(false);
        showView(view);
        sync();
    };
    for (const seat of scene.seats) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.seat = seat.id;
        button.style.setProperty('--seat-color', seat.color);
        button.textContent = seat.name;
        button.onclick = () => selectSeat(seat.id);
        bar.append(button);
        select.add(new Option(seat.name, seat.id));
    }
    select.onchange = () => selectSeat(select.value);
    for (const radio of document.querySelectorAll('[name=stance]')) {
        radio.onchange = () => demoStore.set(localKey + '.stance.' + access.userId, radio.value);
    }
    memberNames = scene.seats.map(seat => [seat.id, seat.name]);
    $('demo-seats').hidden = false;
    selectSeat(demoStore.get(localKey + '.seat'));
}

async function saveEnemySection(actor,id,section,expected,value,cast=false){
    if(actor!==access || !actor.isMaster)throw Error('Нет доступа к листу врага.');
    try{
        const params={p_campaign:actor.campaign.id,p_user:id,p_expected:expected,p_value:value};
        if(!cast)params.p_section=section;
        await writeAction(cast?'table_cast_enemy_initiative':'table_enemy_write',params,actor);
    }catch(error){
        if(actor===access)await refresh();
        throw error;
    }
    if(actor!==access)return;
    // The next queued click can build on this commit even during a concurrent polling request.
    if(cast)delete actionCounts[id];
    if(cast)roundState={...roundState,waiting_enemies:roundState.waiting_enemies.filter(key=>key!==id)};
    if(sameValue(enemyBooks[id]?.[section]??null,expected)){
        enemyBooks={...enemyBooks,[id]:{...enemyBooks[id],[section]:value}};
        enemyPanel.update(actor,tokens.filter(t=>t.enemy),enemyBooks,selectedUser);
        drawInitiative();
    }
    sync();
}

async function start() {
    enemyPanel=enemyDesk({makeDie,face:localFace,selectToken:id=>selectMapToken(id),openMap:id=>selectMapToken(id,true),save:saveEnemySection});
    initInitiative();
    initBoardTools();initTactics();$('resource-sheet').onchange=()=>{
        drawResources();
        const id=sheets.find(s=>s.id===$('resource-sheet').value)?.owner;
        if(access.isMaster && id)selectMapToken(id);
    };
    $('gm-token').onchange = () => selectMapToken($('gm-token').value);
    if (sceneEnabled) {
        scene = await import('./table-scene.js');
        initScene();
    } else if (demo) access = { userId: 'demo', campaign: { id: 'demo', name: 'Локальный стол' } };
    else {
        const { requireGameAccess } = await import('./access.js');
        access = await requireGameAccess({ chooseCampaign: true });
        if (!access) return;
        db = (await import('./backend.js')).supabase;
        const {error}=await db.from('table_npc_library').select('id').limit(0);
        if(error){
            $('app').hidden=false;
            $('status').textContent='Стол кампании пока недоступен. Проверьте соединение и установку обновления «Пул НПС и действия».';
            return;
        }

    }
    if(!demo){
        const nav=$('game-links');nav.hidden=false;
        for(const [page,title] of (access.isMaster?[['master.html','Пульт'],['master-map.html','Карта похода']]:[['map.html','Карта похода']])){
            const a=document.createElement('a');a.href=page+'?campaign='+encodeURIComponent(access.campaign.id);a.textContent=title;nav.append(a);
        }
    }
    if (!scene) selectedUser = access.userId;
    $('campaign').textContent = scene ? 'Тестовая сцена · ' + scene.name : access.campaign.name;
    for (const button of document.querySelectorAll('[data-add]')) paintTile(button.querySelector('i'), faceTiles[button.dataset.add]);
    $('app').hidden = false;
    for (const button of document.querySelectorAll('[data-mode]')) {
        button.onclick = () => {
            historyId = null;
            mode = button.dataset.mode;
            for (const tab of document.querySelectorAll('[data-mode]')) tab.setAttribute('aria-pressed', String(tab === button));
            $('stances').hidden = mode !== 'initiative';
            $('quick-d6').hidden=mode!=='initiative';
            $('status').textContent = '';
            editPool(false);
            drawPool();
        };
    }
    $('roll-forget').onclick = () => change('table_clear_roll_history', {p_campaign: access.campaign.id}, () => { historyId = null; });
    $('edit-pool').onclick = () => editPool($('pool-edit').hidden);
    $('apply-pool').onclick = () => { if (applyFormula()) $('edit-pool').focus(); };
    $('pool').onkeydown = event => {
        if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault();
            if (event.key === 'Enter' && !applyFormula()) return;
            editPool(false);
            $('edit-pool').focus();
        }
    };
    $('controls').onsubmit = event => {
        event.preventDefault();
        if (busy || historyId !== null || !applyFormula() || !activePool().length) return;
        historyId = null;
        const rolledMode = mode;
        const stance = mode === 'initiative' ? document.querySelector('[name=stance]:checked').value : null;
        if (mode === 'free' && myDraft() === null) {
            const roll = rolls.find(row => row.mode === 'free' && row.user_id === access.userId);
            if (roll) change('table_reroll_free', { p_campaign: access.campaign.id, p_roll: roll.id });
        } else {
            change('table_roll', { p_campaign: access.campaign.id, p_sides: [...activePool()], p_stance: stance }, () => { drafts[rolledMode] = null; });
        }
    };
    for (const button of document.querySelectorAll('[data-add],#quick-d6')) {
        button.onclick = () => {
            if (busy || !applyFormula()) return;
            const extra=button.id==='quick-d6'?[6,6,6]:[Number(button.dataset.add)];
            if (activePool().length+extra.length > 30) {
                $('status').textContent = 'В одном броске до 30 кубов.';
                return;
            }
            preparePool([...activePool(), ...extra]);
            $('status').textContent = '';
        };
    }
    $('move-cancel').onclick = () => { pendingMove = null; drawField(); };
    $('move-confirm').onclick = () => {
        if (!pendingMove || busy) return;
        const { x, y, fromX, fromY } = pendingMove;
        const user=selectedUser, before=tokenPosition(tokens.find(t=>t.user_id===user));
        enqueueField(()=>change('table_confirm_move', { p_campaign: access.campaign.id, p_user: user, p_x: x, p_y: y,
            p_from_x: fromX, p_from_y: fromY }, () => { remember({type:'move',user,before,after:[x,y,fromX,fromY]});pendingMove=null; }));
    };
    $('field-toggle').onclick = () => { showView('field'); sync(); };
    $('tray-toggle').onclick = () => showView('tray');
    $('gm-toggle').onclick = () => { showView('group'); sync(); };
    showView(access.isMaster ? 'group' : 'tray');
    if(access.isMaster && (location.hash==='#initiative' || document.body.dataset.initialPanel==='initiative'))setLedgerView('initiative');
    if (demo) window.addEventListener('storage', e => { if (e.key === localKey) sync(); });
    else setInterval(() => { if (!document.hidden && !busy && !refreshing) sync(); }, 3000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
    sync();
}
start().catch(() => { $('app').hidden = false; $('status').textContent = 'Не удалось открыть игровой стол.'; });
