// Actions are assigned by the GM after players distribute successes between actions and defence.
export function initiativeTracker({makeDie,mark,setActions,rollEnemy,editEnemy,focusToken}){
    const $=id=>document.getElementById(id);
    let order='actions', actors=[], signature='';
    function element(tag,cls,text){
        const node=document.createElement(tag);
        if(cls)node.className=cls;
        if(text!=null)node.textContent=text;
        return node;
    }
    function button(cls,text,onclick){
        const b=element('button',cls,text);b.type='button';b.onclick=onclick;return b;
    }
    function waitingRow(actor){
        const row=element('div','init-wait-row'), name=element('span','',actor.name);
        name.append(element('small','',[actor.stance,actor.sides.length?'В наборе '+actor.sides.length:'Без броска'].filter(Boolean).join(' · ')));
        row.append(name);
        if(actor.npc){
            const b=button('init-action',actor.sides.length?'Бросить':'Собрать пул',()=>actor.sides.length?rollEnemy(actor):editEnemy(actor.id));
            b.dataset.key='prepare-'+actor.id;b.setAttribute('aria-label',b.textContent+' · '+actor.name);row.append(b);
        }
        return row;
    }
    const total=a=>a.faces.reduce((n,f)=>n+Math.abs(f),0);
    function card(actor,hideSpent){
        const row=element('article','init-person '+actor.role);row.dataset.actor=actor.id;
        const header=element('div','init-person-head');
        const name=actor.placed?button('init-locate',actor.name,()=>focusToken(actor.id)):element('strong','',actor.name);
        if(actor.placed){name.title='Выбрать фишку · '+actor.name;name.dataset.key='token-'+actor.id;}
        const title=element('div','init-title');
        title.append(name,element('small','init-role',{enemy:'Противник',ally:'Союзник',player:'Игрок'}[actor.role]));
        header.append(title,element('span','init-stance',actor.stance));
        const dice=element('div','init-chips');
        actor.faces.forEach((face,index)=>{
            if(!face || (hideSpent && face<0))return;
            const sides=actor.sides[index], label=[actor.name,actor.stance,'к'+sides,Math.abs(face),face<0?'вернуть':'зачеркнуть'].join(' · ');
            const b=makeDie(sides,Math.abs(face),face<0?'spent':'rolled',label,()=>mark(actor,index),JSON.stringify([actor.id,actor.rollId,index]));
            b.setAttribute('aria-pressed',String(face<0));dice.append(b);
        });
        const footer=element('div','init-footer'), label=element('label','','Действия ');
        const input=element('select');input.add(new Option('—',''));
        for(let n=0;n<=30;n++)input.add(new Option(String(n),String(n)));
        input.value=actor.actions??'';input.dataset.key='actions-'+actor.id;
        input.setAttribute('aria-label','Количество действий · '+actor.name);
        input.onchange=()=>setActions(actor,input.value===''?null:Number(input.value));
        label.append(input);footer.append(label,element('small','init-sum','Сумма '+total(actor)));
        row.append(header,dice,footer);return row;
    }
    function draw(){
        const ready=actors.filter(a=>a.faces.length && !a.waiting), pending=actors.filter(a=>!a.faces.length || a.waiting);
        ready.sort((a,b)=>(order==='actions'?((b.actions??-1)-(a.actions??-1)):0) || total(b)-total(a) || a.name.localeCompare(b.name,'ru'));
        const previous=document.activeElement?.dataset.key;
        $('initiative-count').textContent='Бросили '+ready.length+' из '+actors.length;
        $('initiative-pending').replaceChildren(...pending.map(waitingRow));
        $('initiative-waiting').hidden=!pending.length;
        $('initiative-wait-count').textContent='Ожидание · '+pending.length;
        const cards=ready.map(a=>card(a,$('initiative-unspent').checked));
        $('initiative-list').replaceChildren(...(cards.length?cards:[element('p','init-empty','Пока нет результатов инициативы.')]));
        if(previous){
            const next=Array.from($('initiative-tracker').querySelectorAll('[data-key]')).find(n=>n.dataset.key===previous);
            next?.focus({preventScroll:true});
        }
    }
    function update(people,round){
        $('initiative-round').textContent='Раунд '+round;
        const key=JSON.stringify(people);if(key===signature)return;
        signature=key;actors=people;draw();
    }
    for(const b of document.querySelectorAll('[data-init-order]'))b.onclick=()=>{
        order=b.dataset.initOrder;
        for(const tab of document.querySelectorAll('[data-init-order]'))tab.setAttribute('aria-pressed',String(tab===b));
        draw();
    };
    $('initiative-unspent').onchange=draw;
    function clear(){
        actors=[];signature='';$('initiative-round').textContent='Раунд 1';$('initiative-list').replaceChildren();$('initiative-pending').replaceChildren();
        $('initiative-waiting').hidden=true;$('initiative-count').textContent=$('initiative-wait-count').textContent=$('initiative-message').textContent='';
    }
    return {update,clear};
}
