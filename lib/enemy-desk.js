// Private encounter data shares names and units with the character sheet.
const stats=[
    ['stat_flesh','Плоть',1,5],['stat_method','Метод',1,5],['stat_will','Воля',1,5],
    ['hp_current','ХП',-9999,9999],['hp_max','Макс. ХП',0,9999],['armor','Броня',0,9999],
    ['willpower_current','Очки воли',0,9999],['willpower_max','Макс. ОВ',0,9999]
];
const diceTypes=[4,6,8,12,20];
const stances=['Плоть','Метод','Воля'];
export function validEnemyBook(book){
    const fail=()=>{throw Error('Проверьте характеристики, стойку и кубы в листе врага.');};
    const object=v=>v && typeof v==='object' && !Array.isArray(v);
    if(!object(book))fail();
    for(const [key,value] of Object.entries(book)){
        if(!object(value))fail();
        if(key==='sheet'){
            for(const [field,v] of Object.entries(value)){
                if(['notes','abilities'].includes(field)){if(typeof v!=='string'||[...v].length>4000)fail();continue;}
                const stat=stats.find(s=>s[0]===field);
                if(!stat || !Number.isInteger(v) || v<stat[2] || v>stat[3])fail();
            }
        }else{
            const {sides,faces,stance}=value;
            if(!['free','initiative'].includes(key) || Object.keys(value).some(k=>!['sides','faces','stance'].includes(k))
                || (key==='initiative'?!stances.includes(stance):'stance' in value) || !Array.isArray(sides) || sides.length>30
                || !sides.every(n=>diceTypes.includes(n)) || !Array.isArray(faces) || (faces.length && faces.length!==sides.length)
                || faces.some((n,i)=>!Number.isInteger(n)||!n||Math.abs(n)>sides[i]||(key==='free'&&n<0)))fail();
        }
    }
    return book;
}
const emptyPool=kind=>kind==='initiative'?{sides:[],faces:[],stance:'Плоть'}:{sides:[],faces:[]};

// Keep the editor mounted across polling so text selection and unsaved notes survive updates.
export function enemyDesk({makeDie,face,save,selectToken,openMap}){
    const $=id=>document.getElementById(id);
    let id=null, mode='free', roster=[], books={}, open=false, owner=null;
    let formKey='', diceKey='', rosterKey='', queue=Promise.resolve();
    const edits=new Map();
    const form=$('enemy-sheet');
    function sheetValues(){
        const result={};
        for(const [key,v] of new FormData(form))if(v!=='')result[key]=['notes','abilities'].includes(key)?v:Number(v);
        return result;
    }
    for(const [key,title,min,max] of stats){
        const label=document.createElement('label'),input=document.createElement('input');
        label.textContent=title;input.type='number';input.name=key;input.min=min;input.max=max;input.placeholder='—';
        label.append(input);$('enemy-stats').append(label);
    }
    function write(section,transform,finish,base,cast=false){
        const enemy=id, actor=owner;
        queue=queue.then(async()=>{
            if(!actor || actor!==owner || !roster.some(t=>t.user_id===enemy))return;
            const expected=base===undefined?(books[enemy]?.[section]??null):base;
            const value=transform(structuredClone(expected));
            validEnemyBook({[section]:value});
            await save(actor,enemy,section,expected,value,cast);
            if(actor!==owner)return;
            if(finish)finish(enemy);
            draw();
        }).catch(e=>{if(actor===owner && id===enemy)$('enemy-message').textContent=e.message;});
    }
    function usePool(transform,cast=false){
        const kind=mode;
        write(kind,current=>transform(current || emptyPool(kind)),null,undefined,cast);
    }
    $('npc-quick-d6').onclick=()=>usePool(pool=>{
        if(pool.sides.length>27)throw Error('В одном броске до 30 кубов.');
        return {...pool,sides:[...pool.sides,6,6,6],faces:[]};
    });
    for(const n of diceTypes){
        const button=document.createElement('button');button.type='button';button.textContent='+ к'+n;button.dataset.sides=n;
        button.setAttribute('aria-label','Добавить к'+n+' врагу');
        button.onclick=()=>usePool(pool=>{
            if(pool.sides.length>=30)throw Error('В одном броске до 30 кубов.');
            return {...pool,sides:[...pool.sides,n],faces:[]};
        });
        $('enemy-add-dice').append(button);
    }
    $('enemy-throw').onclick=()=>usePool(pool=>({...pool,faces:pool.sides.map(face)}),mode==='initiative');
    $('enemy-clear').onclick=()=>usePool(pool=>({...pool,sides:[],faces:[]}));
    $('enemy-stance').onchange=e=>{
        const stance=e.target.value;
        usePool(pool=>({...pool,stance,faces:[]}));
    };
    for(const [key,delta] of [['enemy-damage',-1],['enemy-heal',1]]){
        $(key).onclick=()=>write('sheet',sheet=>{
            if(!Number.isInteger(sheet?.hp_current))throw Error('Укажите ХП в листе.');
            if(delta>0 && sheet.hp_current>=(sheet.hp_max??9999))return sheet;
            return {...sheet,hp_current:Math.max(-9999,sheet.hp_current+delta)};
        });
    }
    form.oninput=()=>{
        const draft=edits.get(id);
        edits.set(id,{base:draft?draft.base:(books[id]?.sheet??null),value:sheetValues()});
        $('enemy-revert').hidden=false;$('enemy-message').textContent='Есть несохранённые изменения.';
    };
    form.onsubmit=e=>{
        e.preventDefault();
        if(!form.reportValidity())return;
        const draft=edits.get(id);
        if(!draft)return;
        write('sheet',()=>draft.value,enemy=>{
            if(edits.get(enemy)===draft)edits.delete(enemy);
            if(enemy===id)$('enemy-message').textContent=edits.has(id)?'Есть несохранённые изменения.':'Лист сохранён.';
        },draft.base);
    };
    $('enemy-revert').onclick=()=>{edits.delete(id);formKey='';$('enemy-message').textContent='';draw();};
    function setMode(next){mode=next;$('enemy-message').textContent='';draw();}
    for(const b of document.querySelectorAll('[data-enemy-mode]'))b.onclick=()=>setMode(b.dataset.enemyMode);
    $('enemy-roster').onchange=e=>selectToken(e.target.value);
    $('enemy-locate').onclick=()=>openMap(id);
    $('enemy-first').onclick=()=>$('enemy-add').click();
    function show(visible){
        open=visible;$('ledger').classList.toggle('enemy-side',open);
        $('enemy-desk').hidden=!open;
        draw();
    }
    function draw(){
        if(!open || !owner)return;
        $('enemy-empty').hidden=!!id;$('enemy-active').hidden=!id;
        if(!id)return;
        const options=roster.map(t=>{
            const init=books[t.user_id]?.initiative;
            const count=init?.faces.length;
            return [t.user_id,t.actor+' · '+(t.side==='ally'?'Союзник':'Противник')+(count?' · '+init.stance+' '+init.faces.filter(n=>n>0).length+'/'+count:'')];
        });
        const key=JSON.stringify(options);
        if(key!==rosterKey){$('enemy-roster').replaceChildren(...options.map(([value,name])=>new Option(name,value)));rosterKey=key;}
        $('enemy-roster').value=id;
        const book=books[id] || {}, sheet=book.sheet || {};
        for(const b of document.querySelectorAll('[data-enemy-mode]'))b.setAttribute('aria-pressed',String(b.dataset.enemyMode===mode));
        form.hidden=mode!=='sheet';$('enemy-fight').hidden=!form.hidden;
        if(mode==='sheet'){
            const data=edits.get(id)?.value || sheet;
            const sig=JSON.stringify([id,data]);
            if(formKey!==sig){
                for(const input of form.querySelectorAll('[name]'))if(input.value!==String(data[input.name]??''))input.value=data[input.name]??'';
                formKey=sig;
            }
            $('enemy-revert').hidden=!edits.has(id);
            return;
        }
        $('enemy-health').textContent='ХП '+(sheet.hp_current??'—')+' / '+(sheet.hp_max??'—');
        $('enemy-armor').textContent='Броня '+(sheet.armor??'—');
        $('enemy-damage').disabled=sheet.hp_current===undefined || sheet.hp_current<=-9999;
        $('enemy-heal').disabled=sheet.hp_current===undefined || sheet.hp_current>=(sheet.hp_max??9999);
        const pool=book[mode] || emptyPool(mode);
        $('npc-quick-d6').hidden=mode!=='initiative';
        $('enemy-stance-row').hidden=mode!=='initiative';$('enemy-stance').value=pool.stance || stances[0];
        $('enemy-throw').disabled=$('enemy-clear').disabled=!pool.sides.length;
        $('enemy-throw').textContent=(pool.faces.length?'Перебросить':'Бросить')+(pool.sides.length?' · '+pool.sides.length:'');
        const sig=JSON.stringify([id,mode,pool]);
        if(diceKey===sig)return;
        diceKey=sig;
        const dice=pool.sides.map((n,i)=>{
            const v=pool.faces[i], spent=v<0;
            const label=!v || mode==='free'?'Убрать куб':spent?'Вернуть куб инициативы':'Зачеркнуть куб инициативы';
            const button=makeDie(n,v?Math.abs(v):'к'+n,v?(spent?'spent':'rolled'):'unrolled',label+' · к'+n,()=>{
                const kind=mode;
                write(kind,current=>{
                    if(!current || JSON.stringify(current.sides)!==JSON.stringify(pool.sides) || current.faces[i]!==v)throw Error('Куб уже изменился.');
                    if(kind==='initiative' && v)current.faces[i]=-v;
                    else{current.sides.splice(i,1);current.faces.splice(i,1);}
                    return current;
                });
            },'enemy-'+i);
            if(mode==='initiative' && v)button.setAttribute('aria-pressed',String(spent));
            return button;
        });
        $('enemy-dice').replaceChildren(...dice);
        $('enemy-dice-hint').textContent=!dice.length?'Добавьте кубы для броска.':mode==='initiative'&&pool.faces.length?'Нажмите на куб, чтобы зачеркнуть или вернуть его.':'Нажмите на куб, чтобы убрать его.';
    }
    function reset(){
        owner=null;roster=[];books={};id=null;mode='free';edits.clear();form.reset();formKey=diceKey=rosterKey='';
        $('enemy-roster').replaceChildren();$('enemy-dice').replaceChildren();$('enemy-message').textContent='';
        $('enemy-count').textContent='0';$('enemy-health').textContent=$('enemy-armor').textContent=$('enemy-dice-hint').textContent='';
        $('enemy-stance').selectedIndex=0;$('enemy-throw').textContent='Бросить';show(false);
    }
    function update(actor,enemies,records,selected){
        if(!actor?.isMaster){if(owner)reset();return;}
        if(owner && owner!==actor)reset();
        owner=actor;roster=enemies;books=records;
        for(const key of edits.keys())if(!roster.some(t=>t.user_id===key))edits.delete(key);
        const next=[selected,id,enemies[0]?.user_id].find(key=>enemies.some(t=>t.user_id===key))||null;
        if(next!==id){id=next;formKey=diceKey='';$('enemy-message').textContent='';}
        $('enemy-count').textContent=enemies.length;
        draw();
    }
    return {show,update,reset,setMode,settled:()=>queue};
}
