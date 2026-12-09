// Local fixtures for the five-seat preview. The public build omits this module.
export const preparedScene = null;
export const name = 'У перевала';
export const seats = [
    { id: 'iva', name: 'Ива', color: '#9b573e', mark: 'И', stance: 'Метод', x: 2, y: 3,
        pool: [4, 6, 8, 20], free: [3, 5, 7, 16], initiative: [3, -5, 6, 4] },
    { id: 'run', name: 'Рун', color: '#456a80', mark: 'Р', stance: 'Плоть', x: 3, y: 4,
        pool: [6, 6, 12], free: [6, 2, 12], initiative: [4, 5, 6] },
    { id: 'lada', name: 'Лада', color: '#777044', mark: 'Л', stance: 'Воля', x: 5, y: 3,
        pool: [4, 8, 12], free: [4, 7, 10], initiative: [3, -2, 5] },
    { id: 'sever', name: 'Север', color: '#7a5979', mark: 'С', stance: 'Метод', x: 4, y: 5,
        pool: [8, 20], free: [6, 20], initiative: [6, 4] },
    { id: 'gm', name: 'Мастер', color: '#3f6657', mark: 'М', stance: 'Воля', x: 7, y: 2,
        pool: [6, 12, 20], free: [5, 9, 16], initiative: [3, 4, 6], isMaster: true }
];

export function initialState() {
    const rolls = [];
    const tokens = [];
    for (const seat of seats) {
        for (const mode of ['free', 'initiative']) {
            rolls.push({ id: seat.id + '-' + mode, user_id: seat.id, actor: seat.name,
                mode, sides: mode==='initiative'?seat.initiative.map(()=>6):seat.pool, faces: seat[mode], stance: mode === 'initiative' ? seat.stance : null });
        }
        if(!seat.isMaster)tokens.push({ user_id: seat.id, actor: seat.name, x: seat.x, y: seat.y });
    }
    // A 40 × 25 m clearing. The shallow crossing leaves room for a whole party.
    const cells = {};
    const bed = [9,9,10,10,9,9,8,8,7,7];
    bed.forEach((x,y) => {
        for (const col of [x,x+1]) cells[y*16+col] = {t:'water',h:y===4 ? 0 : -1};
    });
    const patches = [
        ['forest',0,[0,3,17,20,48,130,145]], ['conifer',0,[5,33,94,128,149]],
        ['wetwood',0,[69,102]], ['swamp',0,[43,107,137]],
        ['plains',0,[23,66,111,155]],
        ['hills',1,[12,28,44,45,46,61,62,63]], ['plateau',2,[13,14,15,30,31]],
        ['mountains',1,[29,47,54,118,135]]
    ];
    for (const [t,h,indices] of patches) {
        for (const index of indices) if (!cells[index]) cells[index] = {t,h};
    }
    cells[54].size=1.25;
    cells[118].size=5;
    cells[3].size=5;
    cells[33].size=2.5;
    const first = seats[0];
    return { rolls, tokens, board:{name:'У перевала',layers:{cells,marks:[]}}, drafts: [{ mode: 'free', user_id: first.id, actor: first.name, sides: [...first.pool] }] };
}
