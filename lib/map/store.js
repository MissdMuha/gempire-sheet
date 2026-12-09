// Хранилище карт: Supabase (общая база, как у листов персонажей) или локальный демо-режим
// (?demo в адресе — всё хранится в этом браузере, вкладки видят друг друга).
import { API, supabase } from '../backend.js';

export { API };

const POLL_MS = 5000;          // опрос, когда мгновенной связи нет

export function uid(prefix = '') {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// Таблиц ещё нет — значит, SQL из supabase/map-setup.sql не выполнен
export function isMissingTable(error) {
    if (!error) return false;
    return error.code === '42P01' || error.code === 'PGRST205' || error.code === 'PGRST204' ||
        /does not exist|schema cache|Could not find the table/i.test(error.message || '');
}

// Картинка → уменьшенная копия (длинная сторона не больше maxSide), чтобы не грузить огромные файлы
export async function shrinkImage(file, maxSide = 4096, quality = 0.88) {
    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = () => reject(new Error('Не удалось прочитать картинку'));
            im.src = url;
        });
        const w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, maxSide / Math.max(w, h));
        if (k === 1 && file.size < 3e6) return { blob: file, w, h, type: file.type || 'image/png' };
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const type = file.type === 'image/png' && file.size < 8e6 ? 'image/png' : 'image/jpeg';
        const blob = await new Promise(res => canvas.toBlob(res, type, quality));
        return { blob, w: canvas.width, h: canvas.height, type };
    } finally {
        URL.revokeObjectURL(url);
    }
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
    });
}

const MAP_COLS_LIST = 'id,name,is_current,updated_at,created_at';
const MAP_COLS_GM = 'id,name,is_current,updated_at,created_at,data,gm_data';

// ---------------- Supabase ----------------
class SupabaseStore {
    constructor(campaignId) {
        this.kind = 'supabase';
        this.sb = supabase;
        this.campaignId = campaignId;
        this.imageUrls = new Map();
    }

    // Только список (без содержимого карт): его можно часто перезапрашивать
    async listMaps({ gm = false } = {}) {
        const { data, error } = gm
            ? await this.sb.from('maps').select(MAP_COLS_LIST).eq('campaign_id', this.campaignId).order('created_at')
            : await this.sb.rpc('campaign_player_map', { p_campaign: this.campaignId });
        return { data: data || [], error };
    }

    async getMap(id, { gm = false } = {}) {
        const { data, error } = gm
            ? await this.sb.from('maps').select(MAP_COLS_GM).eq('campaign_id', this.campaignId).eq('id', id).limit(1)
            : await this.sb.rpc('campaign_player_map', { p_campaign: this.campaignId }).eq('id', id);
        return { data: data && data[0] || null, error };
    }

    async saveMap(row) {
        const { data, error } = await this.sb.from('maps').upsert({ ...row, campaign_id: this.campaignId, updated_at: new Date().toISOString() }).select('updated_at');
        return { error, updated_at: data && data[0] ? data[0].updated_at : null };
    }

    async setCurrent(id) {
        const { error } = await this.sb.rpc('campaign_set_current', { p_campaign: this.campaignId, p_map: id });
        return { error };
    }

    async deleteMap(id) {
        const { error } = await this.sb.from('maps').delete().eq('campaign_id', this.campaignId).eq('id', id);
        return { error };
    }

    async listMarks(mapId, { gm = false } = {}) {
        let q = this.sb.from('map_marks').select('*').eq('map_id', mapId).eq('deleted', false);
        if (!gm) q = q.eq('hidden', false);
        const { data, error } = await q.order('created_at', { ascending: true });
        return { data: data || [], error };
    }

    // Новая пометка — целиком; дальше меняем только изменившиеся поля,
    // чтобы правка заметки игроком не перетёрла, например, «скрыто», выставленное мастером
    async saveMark(row) {
        const { error } = await this.sb.from('map_marks').upsert({ ...row, updated_at: new Date().toISOString() });
        return { error };
    }

    async updateMark(id, patch) {
        const { data, error } = await this.sb.from('map_marks')
            .update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select('id').maybeSingle();
        return { error: error || (!data ? { code: '42501', message: 'Пометка недоступна для изменения' } : null) };
    }

    async getMarks(ids, { gm = false } = {}) {
        let q = this.sb.from('map_marks').select('*').in('id', ids);
        if (!gm) q = q.eq('hidden', false);
        const { data, error } = await q;
        return { data: data || [], error };
    }

    // Справка мастера и всё, что под ключом доступа: функции в базе (supabase/map-setup.sql, раздел 6)
    async rpc(fn, args) {
        const { data, error } = await this.sb.rpc(fn, args);
        return { data, error };
    }

    async charName(id) {
        const { data } = await this.sb.from('characters').select('char_name').eq('campaign_id', this.campaignId).eq('id', id).limit(1);
        return data && data[0] ? data[0].char_name : null;
    }

    async uploadImage(file) {
        const { blob, w, h, type } = await shrinkImage(file);
        const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
        const path = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const { error } = await this.sb.storage.from('maps').upload(path, blob, { contentType: type, upsert: false });
        if (error) return { error };
        return { url: 'storage:maps/' + path, w, h };
    }

    async imageUrl(url) {
        const prefix = 'storage:maps/';
        const legacy = API.url + '/storage/v1/object/public/maps/';
        const base = url.startsWith(prefix) ? prefix : url.startsWith(legacy) ? legacy : null;
        if (!base) return url;
        const path = url.slice(base.length);
        const cached = this.imageUrls.get(path);
        if (cached) return cached;
        const { data } = await this.sb.storage.from('maps').download(path);
        if (!data) return null;
        const blobUrl = URL.createObjectURL(data);
        this.imageUrls.set(path, blobUrl);
        return blobUrl;
    }

    // Recheck authorization and fetch only the current projection on every poll.
    subscribe({ onStatus, onPoll, pingMap, onBroadcast, onPingError }) {
        const client = crypto.randomUUID();
        const scope = mapId => ({ p_campaign: this.campaignId, p_map: mapId, p_client: client });
        let seen = new Set(), reading = false, closed = false, failures = 0;
        const readPings = async () => {
            const mapId = pingMap();
            if (closed || reading || document.hidden || !mapId) return;
            reading = true;
            try {
                const { data, error } = await this.sb.rpc('map_recent_pings', scope(mapId))
                    .abortSignal(AbortSignal.timeout(6000));
                if (closed || document.hidden || mapId !== pingMap()) return;
                if (error) throw error;
                failures = 0;
                for (const ping of data) {
                    if (!seen.has(ping.id)) onBroadcast({ ...ping, type: 'ping', mapId,
                        color: ping.gm ? '#A8432A' : '#3D5A73' });
                }
                seen = new Set(data.map(ping => ping.id));
            } catch {
                if (!closed && ++failures === 2) onPingError();
            } finally {
                reading = false;
            }
        };
        const timer = setInterval(onPoll, POLL_MS);
        const pingTimer = setInterval(readPings, 1200);
        document.addEventListener('visibilitychange', readPings);
        readPings();
        onStatus({ realtime: false, polling: true });
        return {
            send: async payload => {
                if (payload.type !== 'ping') return;
                return this.sb.rpc('map_send_ping', { ...scope(payload.mapId),
                    p_x: payload.x, p_y: payload.y, p_name: payload.who }).abortSignal(AbortSignal.timeout(6000));
            },
            track() {},
            close() {
                closed = true;
                clearInterval(timer);
                clearInterval(pingTimer);
                document.removeEventListener('visibilitychange', readPings);
            },
            live: false
        };
    }
}

// ---------------- Демо: всё в этом браузере ----------------
class LocalStore {
    constructor() {
        this.kind = 'local';
        this.bc = 'BroadcastChannel' in window ? new BroadcastChannel('gempire-map-demo') : null;
    }
    read(key) { try { return JSON.parse(localStorage.getItem('gempire-map-demo.' + key) || '[]'); } catch { return []; } }
    write(key, rows) {
        try { localStorage.setItem('gempire-map-demo.' + key, JSON.stringify(rows)); return null; }
        catch (e) { return { message: 'Не хватает места в браузере: ' + e.message }; }
    }
    emit(table, eventType, row) { this.bc && this.bc.postMessage({ table, payload: { eventType, new: row, old: row } }); }

    async listMaps({ gm = false } = {}) {
        let rows = this.read('maps');
        if (!gm) rows = rows.filter(m => m.is_current);
        return { data: rows.map(({ id, name, is_current, updated_at, created_at }) => ({ id, name, is_current, updated_at, created_at })), error: null };
    }
    async getMap(id, { gm = false } = {}) {
        const m = this.read('maps').find(x => x.id === id) || null;
        if (m && !gm) { const { gm_data, ...rest } = m; return { data: rest, error: null }; }
        return { data: m, error: null };
    }
    async saveMap(row) {
        const rows = this.read('maps'), now = new Date().toISOString();
        const i = rows.findIndex(m => m.id === row.id);
        const full = i >= 0 ? { ...rows[i], ...row, updated_at: now } : { is_current: false, created_at: now, ...row, updated_at: now };
        if (i >= 0) rows[i] = full; else rows.push(full);
        const error = this.write('maps', rows);
        if (!error) this.emit('maps', i >= 0 ? 'UPDATE' : 'INSERT', full);
        return { error, updated_at: now };
    }
    async setCurrent(id) {
        const rows = this.read('maps').map(m => ({ ...m, is_current: m.id === id }));
        const error = this.write('maps', rows);
        if (!error) rows.forEach(m => this.emit('maps', 'UPDATE', m));
        return { error };
    }
    async deleteMap(id) {
        const rows = this.read('maps'), old = rows.find(m => m.id === id);
        const error = this.write('maps', rows.filter(m => m.id !== id));
        this.write('marks', this.read('marks').filter(m => m.map_id !== id));
        if (!error && old) this.emit('maps', 'DELETE', old);
        return { error };
    }
    async listMarks(mapId, { gm = false } = {}) {
        return { data: this.read('marks').filter(m => m.map_id === mapId && !m.deleted && (gm || !m.hidden)), error: null };
    }
    async saveMark(row) {
        const rows = this.read('marks'), now = new Date().toISOString();
        const i = rows.findIndex(m => m.id === row.id);
        const full = i >= 0 ? { ...rows[i], ...row, updated_at: now } : { created_at: now, hidden: false, deleted: false, ...row, updated_at: now };
        if (i >= 0) rows[i] = full; else rows.push(full);
        const error = this.write('marks', rows);
        if (!error) this.emit('map_marks', i >= 0 ? 'UPDATE' : 'INSERT', full);
        return { error };
    }
    async updateMark(id, patch) {
        const rows = this.read('marks'), i = rows.findIndex(m => m.id === id);
        if (i < 0) return { error: null };
        rows[i] = { ...rows[i], ...patch, updated_at: new Date().toISOString() };
        const error = this.write('marks', rows);
        if (!error) this.emit('map_marks', 'UPDATE', rows[i]);
        return { error };
    }
    async getMarks(ids, { gm = false } = {}) {
        const set = new Set(ids);
        return { data: this.read('marks').filter(m => set.has(m.id) && (gm || !m.hidden)), error: null };
    }
    async charName() { return null; }
    async uploadImage(file) {
        const { blob, w, h } = await shrinkImage(file, 2048, 0.82);
        return { url: await blobToDataUrl(blob), w, h };
    }
    subscribe({ gm = false, onMaps, onMarks, onBroadcast, onStatus, onPresence, me }) {
        const myKey = uid('u'), peers = new Map();
        let meta = me || {};
        const report = () => {
            const now = Date.now();
            for (const [k, p] of peers) if (now - p.at > 12000) peers.delete(k);
            onPresence && onPresence([meta, ...[...peers.values()].map(p => p.meta)]);
        };
        const beat = () => { this.bc && this.bc.postMessage({ table: 'presence', key: myKey, meta }); report(); };
        const handler = (e) => {
            const m = e.data;
            // Как и в базе: строки целиком получает только мастер
            if (m.table === 'maps') gm && onMaps && onMaps(m.payload);
            else if (m.table === 'map_marks') gm && onMarks && onMarks(m.payload);
            else if (m.table === 'broadcast') onBroadcast && onBroadcast(m.payload);
            else if (m.table === 'presence') { const known = peers.has(m.key); peers.set(m.key, { meta: m.meta, at: Date.now() }); if (!known) beat(); else report(); }
        };
        this.bc && this.bc.addEventListener('message', handler);
        const timer = setInterval(beat, 5000);
        setTimeout(() => { onStatus && onStatus({ realtime: true, polling: false, local: true }); beat(); }, 0);
        return {
            send: (payload) => this.bc && this.bc.postMessage({ table: 'broadcast', payload }),
            track: (m) => { meta = m; beat(); },
            close: () => { clearInterval(timer); this.bc && this.bc.removeEventListener('message', handler); },
            live: true
        };
    }
}

// Демо: те же функции под ключом, что и в базе (map-setup.sql, раздел 6), — в этом браузере.
// Ключ мастера в демо — DEMO_GM_KEY, страница мастера подставляет его сама
export const DEMO_GM_KEY = 'demo-master-key-0000';
const demoKey = () => 'demo-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
LocalStore.prototype.rpc = async function (fn, a) {
    const keys = this.read('keys');
    if (!keys.length) { keys.push({ name: 'мастер', key: DEMO_GM_KEY }, { name: 'claude', key: demoKey() }); this.write('keys', keys); }
    const fail = (code, message) => ({ data: null, error: { code, message } });
    const who = (keys.find(k => k.key === a.p_key && String(a.p_key).length >= 16) || {}).name;
    if (!who) return fail('28000', 'ключ доступа не подходит');
    const refs = this.read('refs'), maps = this.read('maps');
    const ref = id => refs.find(r => r.map_id === id);
    const save = () => this.write('refs', refs);
    const count = src => Object.keys(src || {}).length;
    switch (fn) {
        case 'map_whoami': return { data: who, error: null };
        case 'map_list': return { data: maps.map(m => ({ id: m.id, name: m.name, is_current: m.is_current, updated_at: m.updated_at, ref_entries: count((ref(m.id) || {}).src) })), error: null };
        case 'map_ref_get': { const r = ref(a.p_map); return { data: r ? { src: r.src, file: r.file, updated_at: r.updated_at, updated_by: r.updated_by } : null, error: null }; }
        case 'map_ref_put': case 'map_ref_patch': {
            if (!maps.some(m => m.id === a.p_map)) return fail('P0002', 'нет такой карты');
            let r = ref(a.p_map);
            if (fn === 'map_ref_put' && a.p_src == null) { if (r) refs.splice(refs.indexOf(r), 1); save(); return { data: null, error: null }; }
            if (!r) { r = { map_id: a.p_map, src: {} }; refs.push(r); }
            if (fn === 'map_ref_put') { r.src = a.p_src; r.file = a.p_file || null; }
            else { (a.p_remove || []).forEach(k => delete r.src[k]); Object.assign(r.src, a.p_set || {}); }
            r.updated_at = new Date().toISOString(); r.updated_by = who;
            const error = save();
            return error ? { data: null, error } : { data: { updated_at: r.updated_at, updated_by: who, count: count(r.src) }, error: null };
        }
        case 'map_key_claude': {
            if (who !== 'мастер') return fail('42501', 'только для ключа мастера');
            const k = keys.find(x => x.name === 'claude');
            if (a.p_rotate) { k.key = demoKey(); this.write('keys', keys); }
            return { data: k.key, error: null };
        }
        default: return fail('PGRST202', 'нет такой функции: ' + fn);
    }
};

export function createStore({ demo = false, campaignId } = {}) {
    return demo ? new LocalStore() : new SupabaseStore(campaignId);
}
