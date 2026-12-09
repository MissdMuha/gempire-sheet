import {randomAt, isShallowWater} from './tactics.js';
import {M, S} from './map/terrain.js';
import {fieldPath, typeField, SUB, TI, contours} from './map/field.js';

const columns = 16;
const rows = 10;
const fixed = value => Number(value.toFixed(3));

function stamp(name, x, y, metres, angle = 0, extra = '') {
    const size = metres / 2.5;
    return `<g transform="translate(${fixed(x)} ${fixed(y)}) rotate(${fixed(angle)})" ${extra}><use href="#land-${name}" x="${fixed(-size / 2)}" y="${fixed(-size / 2)}" width="${fixed(size)}" height="${fixed(size)}"/></g>`;
}

// Sample the actual cell footprint. The padded border lets a bank exit the scene.
function encounterField(cells) {
    const W = (columns + 2) * SUB, H = (rows + 2) * SUB;
    const lab = new Int8Array(W * H);
    for (let y = 0; y < H; y++) {
        const row = Math.min(rows - 1, Math.max(0, Math.floor(y / SUB) - 1));
        for (let x = 0; x < W; x++) {
            const col = Math.min(columns - 1, Math.max(0, Math.floor(x / SUB) - 1));
            lab[y * W + x] = TI[cells[row * columns + col]?.t] ?? -1;
        }
    }
    return {W,H,n:lab.length,lab,x0:M-S,y0:M-S,cache:new Map()};
}

function cliffFace(field, values) {
    const seams = [];
    for (const points of contours(field, values, .48)) {
        for (let j = 1; j < points.length; j += 2) {
            const [x,y] = points[j];
            const [lastX,lastY] = points[j-1];
            if ((x-lastX) - (y-lastY) > 0) continue;
            const depth = 1.5 + randomAt(j, 51) * 2.2;
            seams.push(`M${fixed(x)} ${fixed(y)}l.7 ${fixed(depth)}`);
        }
    }
    return `<path d="${seams.join('')}" fill="none" stroke="#554a3c" stroke-width=".7" opacity=".65"/>`;
}

const cover = {
    hills:['scree', .37], mountains:['scree', .47],
    wetwood:['mud', .4], swamp:['mud', .76]
};

function surface(field, type) {
    const values = typeField(field, type, type==='water' ? 1.52 : 1.13);
    const outline = level => fieldPath(field, values, level, {wob:1.05, minArea:.2});
    const edge = outline(.48);
    if (!edge) return '';
    if (type === 'water') {
        // The narrow sandy lip gives the stream a physical bank, even one cell wide.
        return `<path d="${outline(.35)}" fill="url(#land-scree)" opacity=".75"/>
            <path d="${edge}" fill="url(#land-river)" stroke="#857b59" stroke-width=".6"/>
            <path d="${outline(.82)}" fill="#417a7b" opacity=".15"/>
            <clipPath id="land-water-clip"><path transform="scale(${1 / S}) translate(${-M} ${-M})" d="${edge}"/></clipPath>`;
    }
    if (type === 'plateau') {
        return `<path d="${edge}" transform="translate(.7 2.7)" fill="#726552" stroke="#655b48" stroke-width="1.1"/>
            <path d="${edge}" fill="url(#land-bedrock)" stroke="#c6b79a" stroke-width="1"/>
            ${cliffFace(field, values)}`;
    }
    const [material, opacity] = cover[type];
    // Soften only the edge. The material retains its detail all the way to the margin.
    return `<defs><mask id="land-soft-${type}" maskUnits="userSpaceOnUse" x="${M-S}" y="${M-S}" width="${(columns+2)*S}" height="${(rows+2)*S}">
        <path d="${outline(.36)}" fill="white" filter="url(#land-soft-edge)"/></mask></defs>
        <path d="${outline(.05)}" fill="url(#land-${material})" opacity="${opacity}" mask="url(#land-soft-${type})"/>`;
}

function waterDetail(i, x, y, shallow, cells) {
    // Follow the bed's long axis using neighbouring water cells.
    let xx = 0, yy = 0, xy = 0;
    for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
            const col = i % columns + dx, row = Math.floor(i / columns) + dy;
            if (col < 0 || col >= columns || row < 0 || row >= rows || cells[row * columns + col]?.t !== 'water') continue;
            xx += dx * dx; yy += dy * dy; xy += dx * dy;
        }
    }
    const heading = .5 * Math.atan2(2 * xy, xx - yy) * 180 / Math.PI;
    let gravel = '', glints = '';
    if (shallow) gravel = '<ellipse rx=".67" ry=".6" fill="url(#land-shallow)"/>';
    for (let j = 0; j < 4; j++) {
        const a = fixed((randomAt(i, 12 + j) - .5) * .9);
        const b = fixed((randomAt(i, 24 + j) - .5) * .92);
        if (shallow && j < 3) {
            const radius = fixed(.045 + .073 * randomAt(i, 35 + j));
            gravel += stamp('slab', a, b, .46 + radius * 3.5, randomAt(i, j+8) * 90);
        }
        const length = .05 + randomAt(i, 48 + j) * .16;
        glints += `M${a} ${b}q${fixed(length / 2)} -.034 ${fixed(length)} -.008`;
    }
    return `<g transform="translate(${x} ${y}) rotate(${fixed(heading)})">${gravel}<path d="${glints}" fill="none" stroke="#e3e9d4" stroke-width=".012" opacity=".47"/></g>`;
}

function feature(i, type, cells) {
    const requested = cells[i].size;
    const jitter = requested ? 0 : .22;
    const x = i % columns + .5 + (randomAt(i, 1) - .5) * jitter;
    const y = Math.floor(i / columns) + .5 + (randomAt(i, 2) - .5) * jitter;
    const variation = randomAt(i, 4);
    const angle = (randomAt(i, 5) - .5) * 55;
    // Scale secondary branches, roots and reeds about the same anchor as the main object.
    function piece(name, baseMetres, rotation=angle, extra='', dx=0, dy=0, relative=1) {
        const span = requested || baseMetres;
        const ratio = span / baseMetres;
        return stamp(name,x+dx*ratio,y+dy*ratio,span*relative,rotation,extra);
    }
    switch (type) {
    case 'forest':
        if(variation < .29) return piece('roots',1.85+variation);
        const crown=3.9+variation*.9;
        return piece('roots',crown,angle,'',0,0,2.05/crown) + piece('oak',crown,angle,'class="standing-tree"');
    case 'conifer': return piece('pine',2.85+variation*.75);
    case 'mountains': return piece('boulder',1.65+variation*.75);
    case 'plateau':
        if (!requested && [i-columns,i+columns,i%columns ? i-1 : -1,i%columns===columns-1 ? -1 : i+1].some(n=>cells[n]?.t==='plateau')) return '';
        return piece('slab',2+variation*.53,angle*.46);
    case 'wetwood': {
        const span=3.1+variation*.8;
        return piece('log',span,angle+55*(variation-.45))+piece('reeds',span,angle,'',-.31,.24,.75/span);
    }
    case 'swamp': {
        const span=1.4+variation*.6;
        return piece('reeds',span)+piece('reeds',span,-angle,'',.29,-.28,(.64+variation*.25)/span);
    }
    case 'plains': return stamp('shrub',requested?x:x+.18,requested?y:y-.18,requested || .99+variation*.46,angle);
    default:
        return '';
    }
}

export function terrainDrawing(cells) {
    const present = new Set(Object.values(cells).map(cell => cell.t).filter(Boolean));
    if (!present.size) return '';
    const field = encounterField(cells);
    const surfaces = [];
    for (const type of [...Object.keys(cover), 'plateau', 'water']) {
        if (present.has(type)) surfaces.push(surface(field, type));
    }
    const water = [], objects = [];
    for (let i = 0; i < columns * rows; i++) {
        const cell = cells[i];
        if (!cell?.t) continue;
        if (cell.t === 'water') {
            water.push(waterDetail(i, i % columns + .5, Math.floor(i / columns) + .5, isShallowWater(cells, i), cells));
        } else {
            objects.push(feature(i, cell.t, cells));
        }
    }
    return `<g class="encounter-surfaces" transform="scale(${1 / S}) translate(${-M} ${-M})">${surfaces.join('')}</g>
        <g clip-path="url(#land-water-clip)">${water.join('')}</g><g class="encounter-features">${objects.join('')}</g>`;
}
