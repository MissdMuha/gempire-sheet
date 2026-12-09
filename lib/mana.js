export function nextMana(values, action, index, level = 0) {
    const dice=[...values];
    if(action==='init' && !dice.length && Number.isInteger(level) && level>=0 && level<=27) return Array(3+level).fill(6);
    if(action==='grow' && dice.length && dice.length<30) return [...dice,6];
    const value=dice[index];
    if(action==='spend' && value>1) dice[index]--;
    else if(action==='sacrifice' && value===1) dice[index]=0;
    else if(action==='recover' && value>0 && value<6) dice[index]++;
    else if(action==='heal' && value===0) dice[index]=6;
    else throw Error('Этот куб уже изменился.');
    return dice;
}
export function manaWidget(root, commit, isMaster=false) {
    root.classList.add('mana-widget');
    root.innerHTML='<summary>Кубы маны <span class="mana-total"></span></summary><div class="mana-inner"><div class="mana-pool"></div><div class="mana-actions"></div><small class="mana-info"></small></div>';
    const pool=root.querySelector('.mana-pool'),bar=root.querySelector('.mana-actions'),info=root.querySelector('small');
    let dice=[], selected=0, locked=false, identity, signature;
    function button(parent,text,click,disabled=false) {
        const b=document.createElement('button');b.type='button';b.textContent=text;b.disabled=disabled;b.onclick=click;parent.append(b);return b;
    }
    async function change(action,level) {
        if(locked)return;
        const who=identity, expected=[...dice], i=selected;
        locked=true;paint();
        try { await commit(who,action,i,level,expected); }
        catch(error){info.textContent=error.message;}
        finally{locked=false;paint(false);}
    }
    function paint(updateInfo=true) {
        root.querySelector('.mana-total').textContent=dice.length?dice.reduce((a,b)=>a+b,0)+' / '+dice.filter(v=>v>0).length*6:'';
        pool.replaceChildren();bar.replaceChildren();
        dice.forEach((v,i)=>{
            const b=button(pool,v||'×',()=>{selected=i;paint();},locked);
            b.className='mana-die'+(!v?' lost':'');b.setAttribute('aria-pressed',String(i===selected));
            b.setAttribute('aria-label','Куб '+(i+1)+' · '+(v || 'пожертвован'));
        });
        if(!dice.length) {
            const label=document.createElement('label');label.textContent='Уровень особых магических навыков ';
            const n=document.createElement('input');n.type='number';n.min=0;n.max=27;n.value=0;label.append(n);bar.append(label);
            button(bar,'Выставить кубы',()=>change('init',n.valueAsNumber),locked);
        } else {
            const v=dice[selected];
            button(bar,v===1?'Пожертвовать':'Потратить 1',()=>change(v===1?'sacrifice':'spend'),locked||!v);
            button(bar,'Восстановить 1',()=>change('recover'),locked||!v||v===6);
            if(isMaster && !v) button(bar,'Вернуть после лечения',()=>change('heal'),locked);
            if(isMaster) button(bar,'＋ Куб за навык',()=>change('grow'),locked||dice.length>=30);
        }
        if(updateInfo) info.textContent=dice.length?'В идеальных условиях восстанавливается 1 единица в час. Пожертвованный куб возвращает мастер после специального лечения и длительного покоя.':'Начальный запас — 3 куба плюс уровень навыка, каждый шестёркой вверх.';
    }
    return (id,values)=>{
        const key=JSON.stringify([id,values]);if(signature===key)return;signature=key;
        if(identity!==id)selected=0;
        identity=id;dice=values||[];selected=Math.min(selected,Math.max(0,dice.length-1));paint();
    };
}
export function sheetMana(root,db,id,master) {
    let update;
    update=manaWidget(root,async (_,action,index,level,expected)=>{
        const {data,error}=await db.rpc('table_mana',{p_sheet:String(id),p_action:action,p_index:index,p_level:level??0,p_expected:expected});
        if(error)throw Error('Запас изменился или недоступен. Обновите лист.');
        update(id,data);
    },master);
    return values=>update(id,values);
}
