// The stored codes are shared with older scenes. The labels describe encounter-scale terrain.
export const terrainNames = {
    plains:'Низкая поросль', forest:'Деревья и пни', conifer:'Хвойное дерево',
    mountains:'Валуны', hills:'Пологий склон', plateau:'Скальный уступ',
    water:'Вода', swamp:'Камыши', wetwood:'Валежник на сырой земле'
};
export const objectSizes = [.5,1.25,2.5,3.75,5,7.5,10];
export const canSize = type => ['forest','conifer','mountains','plateau','wetwood','swamp','plains'].includes(type);
export const effects = {
    plain:{name:'Цвет', color:'#95492f'},
    fire:{name:'Огонь', color:'#c74420'},
    frost:{name:'Лёд', color:'#357b9a'},
    poison:{name:'Яд', color:'#537b31'},
    smoke:{name:'Дым', color:'#625979'},
    lightning:{name:'Молния', color:'#9a6819'}
};
export function effectPatterns() {
    const ids = ['fire','frost','poison','smoke','lightning'];
    const patterns = ids.map((key, i) =>
        `<pattern id="zone-${key}" width="1" height="1" viewBox="${i} 0 1 1" preserveAspectRatio="xMidYMid slice"><use href="#effect-art"/></pattern>`
    );
    return patterns.join('');
}
const validColor = color => typeof color==='string' && /^#[0-9a-f]{6}$/i.test(color);
const safeText = value => String(value).replace(/[&<>]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
export function markName(mark) {
    return [mark.effect && mark.effect!=='plain' ? effects[mark.effect]?.name : '', mark.label].filter(Boolean).join(' · ');
}
// Seed by map position so repainting one cell never rearranges objects elsewhere.
export function randomAt(index, layer) {
    let seed = Math.imul(index + 71, 0x9e3779b1) ^ Math.imul(layer + 11, 0x85ebca6b);
    seed = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad);
    return ((seed ^ (seed >>> 15)) >>> 0) / 4294967296;
}

export function isShallowWater(cells, i) {
    const cell = cells[i], x = i % 16;
    if (cell?.t !== 'water') return false;
    // A raised bed next to deeper water. Flat ponds can sit at any elevation.
    return [i-16,i+16,x>0 ? i-1 : -1,x<15 ? i+1 : -1].some(j =>
        cells[j]?.t === 'water' && cells[j].h < cell.h);
}

export function terrainAt(cells, i, background) {
    const type = cells[i]?.t;
    if (type === 'forest') return randomAt(i,4)<.29 ? 'Пень с корнями' : 'Лиственное дерево';
    if (isShallowWater(cells, i)) return 'Мелководье';
    return terrainNames[type] || (background ? 'По рисунку сцены' : 'Открытый грунт');
}
export const blankLayers = () => ({ cells:{}, marks:[] });
export function validLayers(raw) {
    if (raw === undefined) return blankLayers();
    const {cells,marks}=raw || {};
    if (!cells || typeof cells !== 'object' || Array.isArray(cells) || !Array.isArray(marks) || marks.length>80) throw Error('Некорректные слои сцены.');
    const clean=blankLayers();
    const point=n=>Number.isInteger(n) && n>=0 && n<160;
    for (const [key,cell] of Object.entries(cells)) {
        if (!point(+key) || String(+key)!==key || !cell || !(cell.t==='' || Object.hasOwn(terrainNames,cell.t))
            || !Number.isInteger(cell.h) || Math.abs(cell.h)>100) throw Error('Некорректная местность или высота.');
        clean.cells[key]={t:cell.t,h:cell.h};
        if (cell.size !== undefined) {
            if (!canSize(cell.t) || !objectSizes.includes(cell.size)) throw Error('Некорректный габарит объекта.');
            clean.cells[key].size=cell.size;
        }
    }
    for (const m of marks) {
        if (!m || !['line','circle','cone30','cone','cone90','box'].includes(m.kind) || !point(m.a) || !point(m.b) || (m.a===m.b && m.kind!=='box')) throw Error('Некорректная разметка.');
        const mark={kind:m.kind,a:m.a,b:m.b};
        if (m.effect!==undefined) {
            if (typeof m.effect!=='string' || !Object.hasOwn(effects,m.effect)) throw Error('Неизвестный эффект области.');
            mark.effect=m.effect;
        }
        if (m.color!==undefined) {
            if (!validColor(m.color)) throw Error('Некорректный цвет разметки.');
            mark.color=m.color;
        }
        if (m.label!==undefined) {
            if (typeof m.label!=='string' || [...m.label].length>48 || /[\u0000-\u001f\u007f]/u.test(m.label)) throw Error('Некорректная подпись разметки.');
            mark.label=m.label;
        }
        clean.marks.push(mark);
    }
    return clean;
}
export const coneDegrees={cone30:30,cone:60,cone90:90};
const center=i=>[i%16+.5,Math.floor(i/16)+.5];
export function covers(mark,i) {
    const [x,y]=center(mark.a),[u,v]=center(mark.b),[a,b]=center(i);
    const dx=u-x,dy=v-y,px=a-x,py=b-y,r=Math.hypot(dx,dy),d=Math.hypot(px,py);
    if (mark.kind==='circle') return d<=r+.01;
    if (mark.kind==='box') return a>=Math.min(x,u) && a<=Math.max(x,u) && b>=Math.min(y,v) && b<=Math.max(y,v);
    if (coneDegrees[mark.kind]) return d<=r+.01 && px*dx+py*dy>=d*r*Math.cos(coneDegrees[mark.kind]*Math.PI/360)-.001;
    const f=Math.max(0,Math.min(1,(px*dx+py*dy)/(r*r)));
    return Math.hypot(px-f*dx,py-f*dy)<.65;
}
export function shape(m,ghost=false) {
    const [x,y]=center(m.a),[u,v]=center(m.b),dx=u-x,dy=v-y,r=Math.hypot(dx,dy);
    const path=(d)=>'<path d="'+d+'"/>';
    let body;
    if (m.kind==='line') body=path('M'+x+' '+y+'L'+u+' '+v);
    else if (m.kind==='circle') body='<circle cx="'+x+'" cy="'+y+'" r="'+r+'"/>';
    else if (m.kind==='box') body='<rect x="'+(Math.min(x,u)-.5)+'" y="'+(Math.min(y,v)-.5)+'" width="'+(Math.abs(dx)+1)+'" height="'+(Math.abs(dy)+1)+'"/>';
    else {
        const halfAngle=coneDegrees[m.kind]*Math.PI/360, c=Math.cos(halfAngle), s=Math.sin(halfAngle);
        body=path('M'+x+' '+y+'l'+(dx*c+dy*s)+' '+(dy*c-dx*s)+'a'+r+' '+r+' 0 0 1 '+(-2*dy*s)+' '+(2*dx*s)+'Z');
    }
    const effect=Object.hasOwn(effects,m.effect) ? m.effect : 'plain';
    const color=validColor(m.color) ? m.color : effect==='plain' && m.kind==='line' ? '#385874' : effects[effect].color;
    const title=[markName(m),markMeasure(m)].filter(Boolean).join(' · ');
    const texture=effect!=='plain' && m.kind!=='line' && !ghost
        ? `<g fill="url(#zone-${effect})" stroke="none">${body}</g>` : '';
    return `<g class="tac-mark ${m.kind}${ghost?' ghost':''}" style="--zone-color:${color}">
        <title>${safeText(title)}</title><g class="zone-wash">${body}</g>${texture}<g class="zone-outline">${body}</g></g>`;
}
const metres=new Intl.NumberFormat('ru',{maximumFractionDigits:1}).format;
export function markMeasure(m) {
    const [x,y]=center(m.a),[u,v]=center(m.b);
    const d=metres(Math.hypot(u-x,v-y)*2.5)+' м';
    if (m.kind==='box') return metres((Math.abs(u-x)+1)*2.5)+' × '+metres((Math.abs(v-y)+1)*2.5)+' м';
    return m.kind==='circle'?'Радиус '+d:coneDegrees[m.kind]?'Конус '+coneDegrees[m.kind]+'° · '+d:d;
}
export function elevationDrawing(cells) {
    const pieces=[];
    // In play, label each contiguous level once; the height brush exposes every value.
    const seen = new Set(), labels = new Set();
    for(const key of Object.keys(cells)) {
        const start=Number(key), level=cells[key].h;
        if(!level || seen.has(start))continue;
        const group=[start];seen.add(start);
        for(let j=0;j<group.length;j++) {
            const i=group[j], x=i%16;
            for(const next of [i-16,i+16,x>0?i-1:-1,x<15?i+1:-1]){
                if(!seen.has(next) && cells[next]?.h===level){seen.add(next);group.push(next);}
            }
        }
        const cx=group.reduce((n,i)=>n+i%16,0)/group.length;
        const cy=group.reduce((n,i)=>n+Math.floor(i/16),0)/group.length;
        const distance=i=>(i%16-cx)**2+(Math.floor(i/16)-cy)**2;
        labels.add(group.reduce((best,i)=>distance(i)<distance(best)?i:best));
    }
    for(const [key,{h}] of Object.entries(cells)) {
        const i=+key,x=i%16,y=Math.floor(i/16);
        if(h) {
            const above=(xx,yy)=>xx<0||xx>=16||yy<0||yy>=10||h!==(cells[yy*16+xx]?.h || 0);
            const sides=[[x,y-1,'M0 .05H1'],[x+1,y,'M.95 0V1'],[x,y+1,'M0 .95H1'],[x-1,y,'M.05 0V1']];
            pieces.push('<g class="height-band'+(labels.has(i)?' level-label':'')+'" transform="translate('+x+' '+y+')"><rect width="1" height="1" fill="'+(h>0?'#956e45':'#617b87')+'" opacity=".12"/>'+
                sides.filter(([xx,yy])=>above(xx,yy)).map(s=>'<path d="'+s[2]+'"/>').join('')+
                '<text x=".08" y=".24">'+(h>0?'+':'')+h+'</text></g>');
        }
    }
    return pieces.join('');
}
export function drawGhost(a,b,kind,style={}) {
    if (a===null) return '';
    if (b!==null && a!==b) return shape({a,b,kind,...style},true);
    const [x,y]=center(a);return '<circle class="tac-pin" cx="'+x+'" cy="'+y+'" r=".23"/>';
}
