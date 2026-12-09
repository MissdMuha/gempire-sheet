import {validEnemyBook} from './enemy-desk.js';
import {validLayers} from './tactics.js';
// Scene files contain portable artwork. Shared snapshots only contain image keys.
export const enemyIcons = { beast: ['♞','Зверь'], skull: ['☠','Череп'], flame: ['♨','Пламя'], blade: ['⚔','Клинки'], star: ['✦','Звезда'] };
export function raster(value, limit) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value.length > limit || !/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Некорректное или слишком большое изображение.');
    return value;
}
function shortName(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 64) throw new Error('Укажите название до 64 символов.');
    return value.trim();
}
export function sceneFile(raw) {
    if (!raw || raw.format !== 'gempire-scene' || raw.version !== 1 || !Array.isArray(raw.enemies) || !Array.isArray(raw.players)
        || raw.enemies.length + raw.players.length > 160) throw new Error('Нужен файл сцены Gempire версии 1.');
    const occupied = new Set(), ids = new Set(), npcs=new Set();
    function at(item) {
        const {x,y} = item || {};
        if (!Number.isInteger(x) || x < 0 || x > 15 || !Number.isInteger(y) || y < 0 || y > 9 || occupied.has(x + ',' + y)) throw new Error('Проверьте координаты и совпадающие клетки в сцене.');
        occupied.add(x + ',' + y);
        return {x,y,name:shortName(item.name)};
    }
    const enemies = raw.enemies.map(e => {
        const position = at(e);
        if (!Object.hasOwn(enemyIcons,e.icon)) throw new Error('Неизвестная пиктограмма врага.');
        if(e.side!==undefined && !['enemy','ally'].includes(e.side))throw Error('Неизвестная сторона НПС.');
        if(e.id!==undefined){
            if(typeof e.id!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(e.id) || npcs.has(e.id.toLowerCase()))throw Error('Некорректный идентификатор НПС.');
            npcs.add(e.id.toLowerCase());
        }
        return {...position,...(e.id?{id:e.id.toLowerCase()}:{}),side:e.side||'enemy',icon:e.icon,image:raster(e.image,65536),...(e.book===undefined?{}:{book:validEnemyBook(e.book)})};
    });
    const players = raw.players.map(p => {
        const position = at(p);
        if (typeof p.id !== 'string' || !p.id || p.id.length > 80 || ids.has(p.id)) throw new Error('Некорректный участник сцены.');
        ids.add(p.id);
        return {...position,id:p.id};
    });
    return {format:'gempire-scene', version:1, layers:validLayers(raw.layers), name:shortName(raw.name), background:raster(raw.background,1400000), enemies, players};
}
export async function importBackdrop(value) {
    if (!value) return null;
    // A scene can be larger on disk than the image stored on the shared board.
    const data = raster(value, 12*1024*1024);
    if (data.length <= 1400000) {
        const image = new Image();
        image.src = data;
        await image.decode();
        return data;
    }
    const comma = data.indexOf(',');
    const bytes = Uint8Array.from(atob(data.slice(comma+1)), c => c.charCodeAt(0));
    return readPicture(new Blob([bytes], {type:data.slice(5,data.indexOf(';'))}), true);
}
export async function readPicture(file, backdrop = false) {
    if (!file || !['image/webp','image/jpeg','image/png'].includes(file.type) || file.size > 12*1024*1024) throw new Error('Выберите PNG, JPEG или WebP размером до 12 МБ.');
    const url = URL.createObjectURL(file);
    try {
        const img = new Image(); img.src = url; await img.decode();
        const canvas = document.createElement('canvas');
        const scale = Math.min(1,1024/img.width,1024/img.height);
        canvas.width = backdrop ? Math.max(1,Math.round(img.width*scale)) : 112;
        canvas.height = backdrop ? Math.max(1,Math.round(img.height*scale)) : 112;
        const side = Math.min(img.width,img.height);
        canvas.getContext('2d').drawImage(img, backdrop ? 0 : (img.width-side)/2, backdrop ? 0 : (img.height-side)/2,
            backdrop ? img.width : side, backdrop ? img.height : side, 0,0,canvas.width,canvas.height);
        return raster(canvas.toDataURL('image/webp',.78),backdrop ? 1400000 : 65536);
    } finally { URL.revokeObjectURL(url); }
}
export function matchPlayers(file, tokens, masters=[]) {
    const players = tokens.filter(t => !t.enemy);
    const matched = new Set();
    const placements = file.players.filter(p=>p.id!=='gm' && !masters.includes(p.id)).map(p => {
        let t = players.find(t => t.user_id === p.id);
        if (!t) {
            const names = players.filter(t => t.actor === p.name);
            if (names.length === 1) t = names[0];
        }
        if (!t || matched.has(t.user_id)) throw new Error('Не удалось сопоставить фишку «' + p.name + '» с участником на поле.');
        matched.add(t.user_id);
        return {...p,id:t.user_id};
    });
    for (const t of players.filter(t => !matched.has(t.user_id))) {
        if ([...placements,...file.enemies].some(p => p.x===t.x && p.y===t.y)) throw new Error('Клетка сцены занята фишкой «' + t.actor + '».');
    }
    return placements;
}

// Only this flattened bitmap is sent to players while part of the field is concealed.
export async function maskedBackdrop(source, hidden, cells) {
    if (!source || hidden || !cells.length || cells.length===160) return null;
    const img=new Image();
    img.src=source;
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=1024; canvas.height=640;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    ctx.fillStyle='#363b39';
    for(const i of cells) ctx.fillRect((i%16)*64,Math.floor(i/16)*64,64,64);
    let data=canvas.toDataURL('image/webp',.85);
    if(data.length>1400000) data=canvas.toDataURL('image/jpeg',.78);
    return raster(data,1400000);
}
