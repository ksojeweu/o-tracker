/*
 * Замена Python-сервера из pc_overlap.py: то же самое, но прямо в браузере.
 * Страница по-прежнему зовёт api('/api/...'), а здесь эти «адреса» обрабатываются локально:
 *   - рекорды, список уровней и даты видео берутся из готовых файлов в data/ (их обновляет GitHub Actions);
 *   - ваши мнения лежат в localStorage этого браузера и синхронизируются с ПРИВАТНЫМ репозиторием GitHub по вашему токену;
 *   - токен и настройки синхронизации хранятся только в этом браузере.
 */
(function () {
  'use strict';

  const DATA_BASE = 'data/';
  const GD22 = '2023-12-19';   // день выхода Geometry Dash 2.2

  // ------------------------------------------------------------ хранилище браузера
  const store = {
    get(k, def) { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* приватный режим и т.п. */ } },
  };
  const mem = {};   // если localStorage недоступен, живём в памяти
  const load = (k, def) => { const v = store.get(k, undefined); return v === undefined ? (k in mem ? mem[k] : def) : v; };
  const save = (k, v) => { mem[k] = v; store.set(k, v); };

  // ------------------------------------------------------------ вспомогательное
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const truthy = v => {
    if (v == null || v === false || v === 0 || v === '') return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return true;
  };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  function deepEq(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEq(x, b[i]));
    if (isObj(a) && isObj(b)) {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every(k => k in b && deepEq(a[k], b[k]));
    }
    return false;
  }
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (isObj(v)) { const o = {}; Object.keys(v).sort().forEach(k => { o[k] = sortKeys(v[k]); }); return o; }
    return v;
  }
  const cmpTuple = (a, b) => {   // как сравнение кортежей в Python
    for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; }
    return 0;
  };
  const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const youtubeId = url => {
    const m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/|v\/))([\w-]{11})/.exec(url || '');
    return m ? m[1] : null;
  };
  const toB64 = text => {
    const bytes = new TextEncoder().encode(text); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromB64 = b64 => {
    const bin = atob(b64.replace(/\s/g, '')); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  };

  // ------------------------------------------------------------ данные из data/
  const memo = new Map();
  async function getData(rel, { missingOk = false } = {}) {
    if (memo.has(rel)) return memo.get(rel);
    const p = (async () => {
      let r;
      try { r = await fetch(DATA_BASE + rel, { cache: 'no-cache' }); }
      catch (e) { throw new Error('Не удалось загрузить ' + rel + ' (нет связи?)'); }
      if (r.status === 404) {
        if (missingOk) return null;
        throw new Error('Нет файла data/' + rel + '. Данные ещё не загружены: запустите GitHub Actions → «Update data» (см. README).');
      }
      if (!r.ok) throw new Error('data/' + rel + ': HTTP ' + r.status);
      try { return await r.json(); } catch (e) { throw new Error('data/' + rel + ': файл повреждён'); }
    })();
    memo.set(rel, p);
    try { return await p; } catch (e) { memo.delete(rel); throw e; }
  }
  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const it = items[i++]; await fn(it); }
    }));
  }

  // Pointercrate: позиция -> демон (числовые ключи, как в Python)
  async function pcDemons() {
    const raw = await getData('demons.json');
    const out = new Map();
    Object.keys(raw).forEach(k => out.set(+k, raw[k]));
    return out;
  }
  async function glIndex() {
    const list = await getData('gl_levels.json');
    const byIngame = new Map(), byPlace = new Map();
    list.forEach(l => {
      if (l.level_id != null) byIngame.set(String(l.level_id), l);
      if (l.placement != null) byPlace.set(l.placement, l);
    });
    return { list, byIngame, byPlace };
  }

  // ------------------------------------------------------------ состояние «задачи»
  const STATE = { running: false, progress: '', error: null, data: null, params: null };

  // Рекорды Pointercrate -> {pid: {name, video, progress}}
  function completers(demon, onlyFull, withVerifier, recs) {
    const res = new Map();
    for (const [pid, name, progress, video] of recs) {
      if (onlyFull && progress !== 100) continue;
      const cur = res.get(pid);
      if (cur === undefined || cmpTuple([progress, !!video], [cur.progress, !!cur.video]) > 0) {
        res.set(pid, { name, video, progress });
      }
    }
    if (withVerifier && demon.verifier) {
      const v = demon.verifier;
      res.set(v.id, { name: v.name, video: demon.video, progress: 101 });
    }
    return res;
  }

  async function runJob(p) {
    const { target, with_verifier: withVerifier, glob, pc, pos_src: posSrc, only22 } = p;
    let { top, bottom } = p;
    try {
      STATE.progress = 'Загружаю список демонов...';
      if (!pc && !glob) throw new Error('Включите хотя бы один источник рекордов.');
      if (top > bottom) [top, bottom] = [bottom, top];

      const pcAll = await pcDemons();
      const gl = await glIndex();
      let demons;
      if (posSrc === 'gl') {
        const byLevel = new Map();
        for (const d of pcAll.values()) if (d.level_id) byLevel.set(String(d.level_id), d);
        const need = new Set([target]);
        for (let i = top; i <= bottom; i++) need.add(i);
        demons = new Map();
        const sorted = [...need].sort((a, b) => a - b);
        sorted.forEach((pos, i) => {
          STATE.progress = `Позиции Global: ${i + 1}/${sorted.length}...`;
          const g = gl.byPlace.get(pos);
          if (!g) return;
          const d = byLevel.get(String(g.level_id));
          if (d) demons.set(pos, { ...d, position: pos });
          else demons.set(pos, { id: -Number(g.id), position: pos, name: g.name, video: null, level_id: g.level_id, verifier: null });
        });
      } else {
        demons = pcAll;
      }
      if (!demons.has(target)) {
        throw new Error(`Позиции ${target} нет в листе ${posSrc === 'gl' ? 'Global (в данных первые ' + ((await getData('meta.json')).gl_top) + ' мест)' : 'Pointercrate'}.`);
      }
      const rng = [];
      for (let i = top; i <= bottom; i++) if (demons.has(i) && i !== target) rng.push(i);
      if (!rng.length) throw new Error('В диапазоне нет других демонов.');

      let ext = null;
      if (glob) { STATE.progress = 'Загружаю сопоставление игроков...'; ext = await getData('ext.json'); }
      const merge = new Map();
      if (ext) Object.keys(ext.merge).forEach(a => merge.set(+a, ext.merge[a]));
      const canon = g => { const seen = new Set(); while (merge.has(g) && !seen.has(g)) { seen.add(g); g = merge.get(g); } return g; };

      const persons = new Map();   // ключ человека -> {pc:Set, gl, npc, ngl}
      const glcache = new Map();   // id демона -> уровень Global или null
      const keyPc = pid => (ext && ext.pc2key[String(pid)]) || `pc${pid}`;
      const keyGl = uid => String(canon(Number(uid)));
      const person = (key, src, sid, name) => {
        let p = persons.get(key);
        if (!p) { p = { pc: new Set(), gl: null }; persons.set(key, p); }
        if (src === 'pc') { p.pc.add(sid); if (!('npc' in p)) p.npc = name; }
        else { p.gl = sid; if (!('ngl' in p)) p.ngl = name; }
      };
      const isBad = (key, video) => {
        const vids = ext ? ext.bad[key] : null;
        return !!(video && vids && vids.some(v => video.includes(v)));
      };
      const glFor = d => {
        if (!glob || !d.level_id) return null;
        if (!glcache.has(d.id)) glcache.set(d.id, gl.byIngame.get(String(d.level_id)) || null);
        return glcache.get(d.id);
      };

      // заранее качаем все нужные файлы пачками - так намного быстрее, чем по одному
      const all = [demons.get(target), ...rng.map(r => demons.get(r))];
      const files = [];
      for (const d of all) {
        if (pc && d.id > 0) files.push(`pc/${d.id}.json`);
        const l = glFor(d);
        if (l) files.push(`gl/${l.id}.json`);
      }
      let done = 0;
      await pool(files, 8, async f => {
        await getData(f, { missingOk: true });
        STATE.progress = `Загружаю рекорды: ${++done}/${files.length}`;
      });
      const ytDates = only22 ? ((await getData('yt_dates.json', { missingOk: true })) || {}) : {};

      const oldRuns = new Set(), noDate = new Set();

      async function collect(d, onlyFull) {
        const res = new Map();
        const found = [];   // [key, progress, video, src]
        const add = (key, progress, video, src) => {
          const cur = res.get(key);
          if (cur === undefined || cmpTuple([progress, !!video, src === 'pc'], [cur.progress, !!cur.video, cur.src === 'pc']) > 0) {
            res.set(key, { progress, video, src });
          }
        };
        if (pc && d.id > 0) {
          const recs = (await getData(`pc/${d.id}.json`, { missingOk: true })) || [];
          for (const [pid, info] of completers(d, onlyFull, withVerifier, recs)) {
            const key = keyPc(pid);
            person(key, 'pc', pid, info.name);
            found.push([key, info.progress, info.video, 'pc']);
          }
        }
        const lvl = glFor(d);
        if (lvl) {
          const recs = (await getData(`gl/${lvl.id}.json`, { missingOk: true })) || [];
          for (const [uid, uname, percent, video] of recs) {
            if (onlyFull && percent !== 100) continue;
            const key = keyGl(uid);
            if (isBad(key, video)) continue;
            person(key, 'gl', canon(Number(uid)), uname);
            found.push([key, percent, video, 'gl']);
          }
          const v = lvl.verifier;
          if (withVerifier && v) {
            const key = keyGl(v.id);
            if (!isBad(key, v.video)) {
              person(key, 'gl', canon(Number(v.id)), v.name);
              found.push([key, 101, v.video, 'gl']);
            }
          }
        }
        const old = new Set();
        if (only22) {
          const known = new Set();
          for (const [key, , video] of found) {
            const date = ytDates[youtubeId(video)];
            if (date) { known.add(key); if (date < GD22) old.add(key); }
          }
          old.forEach(key => oldRuns.add(key + '|' + d.id));
          found.forEach(f => { if (!known.has(f[0])) noDate.add(f[0] + '|' + d.id); });
        }
        for (const [key, progress, video, src] of found) if (!old.has(key)) add(key, progress, video, src);
        return res;
      }

      const t = demons.get(target);
      STATE.progress = `Прохождения #${target} ${t.name}...`;
      const mainPlayers = await collect(t, true);

      const hits = new Map(), vids = new Map(), progs = new Map();
      for (let i = 0; i < rng.length; i++) {
        const d = demons.get(rng[i]);
        STATE.progress = `[${i + 1}/${rng.length}] #${rng[i]} ${d.name}`;
        for (const [key, info] of await collect(d, false)) {
          if (!mainPlayers.has(key)) continue;
          if (!hits.has(key)) hits.set(key, []);
          hits.get(key).push(d.id);
          if (!vids.has(key)) vids.set(key, {});
          vids.get(key)[String(d.id)] = info.video;
          if (info.progress < 100) {
            if (!progs.has(key)) progs.set(key, {});
            progs.get(key)[String(d.id)] = info.progress;
          }
        }
      }

      // если рекорды Pointercrate выключены, всё равно находим id игрока там (по links.json)
      if (!pc && ext) {
        for (const pid of Object.keys(ext.pc2key)) {
          const p = persons.get(ext.pc2key[pid]);
          if (p) p.pc.add(Number(pid));
        }
      }
      const pidOf = key => { const p = persons.get(key); return p.pc.size ? Math.min(...p.pc) : -Number(p.gl); };
      const nameOf = key => {
        const p = persons.get(key);
        return (ext && ext.names[key]) || p.npc || p.ngl || key;
      };
      const players = [...hits].map(([k, lv]) => ({
        id: pidOf(k),
        name: nameOf(k),
        levels: lv,
        video: mainPlayers.get(k).video,
        videos: vids.get(k) || {},
        progs: progs.get(k) || {},
        pc: [...persons.get(k).pc].sort((a, b) => a - b),
        gl: persons.get(k).gl,
      }));
      players.sort((a, b) => cmpStr(a.name.toLowerCase(), b.name.toLowerCase()));

      const foundGl = [...glcache.values()].filter(Boolean).length;
      const levels = {};
      rng.forEach(pos => { const d = demons.get(pos); levels[String(d.id)] = { id: d.id, pos, name: d.name }; });
      STATE.data = {
        target: { id: t.id, pos: t.position, name: t.name },
        levels,
        players,
        withoutCount: mainPlayers.size - hits.size,
        totalCompleters: mainPlayers.size,
        range: [top, bottom],
        glob: { on: !!glob, found: foundGl, of: glcache.size },
        src: { pos: posSrc, pc: !!pc, gl: !!glob },
        only22: { on: !!only22, old: oldRuns.size, nodate: noDate.size },
      };
      save('pcLast', STATE.params);
      let meta = null;
      try { meta = await getData('meta.json', { missingOk: true }); } catch (e) { /* не страшно */ }
      STATE.progress = 'Готово' + (glob ? ` · на Global найдено уровней: ${foundGl} из ${glcache.size}` : '') +
        (meta && meta.generated ? ` · данные от ${meta.generated.slice(0, 16).replace('T', ' ')} UTC` : '');
    } catch (e) {
      STATE.error = e.message || String(e);
    } finally {
      STATE.running = false;
    }
  }

  function startJob(params) {
    if (STATE.running) return false;
    STATE.running = true; STATE.error = null; STATE.params = params; STATE.progress = 'Загружаю список демонов...';
    if (params.refresh) memo.clear();   // «обновить»: перечитать файлы с сайта
    runJob({
      target: params.target, top: params.top, bottom: params.bottom, with_verifier: params.verifier,
      glob: params.glob, pc: params.pc, pos_src: params.pos_src, only22: params.only22,
    });
    return true;
  }

  // ------------------------------------------------------------ мнения и синхронизация с GitHub
  function mergeOps(a, b) {
    a = isObj(a) ? a : {}; b = isObj(b) ? b : {};
    const out = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (key === 'players' || key === 'players_t') continue;
      const ma = isObj(a[key]) ? a[key] : {}, mb = isObj(b[key]) ? b[key] : {};
      const merged = {};
      for (const pid of new Set([...Object.keys(ma), ...Object.keys(mb)])) {
        const x = ma[pid], y = mb[pid];
        if (!isObj(x)) merged[pid] = y;
        else if (!isObj(y)) merged[pid] = x;
        else merged[pid] = (x._t || 0) >= (y._t || 0) ? x : y;
      }
      out[key] = merged;
    }
    const pa = a.players || {}, pb = b.players || {}, ta = a.players_t || {}, tb = b.players_t || {};
    const notes = {}, times = {};
    for (const pid of new Set([...Object.keys(pa), ...Object.keys(pb), ...Object.keys(ta), ...Object.keys(tb)])) {
      const t1 = ta[pid] || 0, t2 = tb[pid] || 0;
      let src, t;
      if (t1 > t2) { src = pa; t = t1; }
      else if (t2 > t1) { src = pb; t = t2; }
      else { src = pid in pa ? pa : pb; t = t1; }
      if (pid in src) notes[pid] = src[pid];
      if (t) times[pid] = t;
    }
    out.players = notes; out.players_t = times;
    return out;
  }

  const SYNC = { who: '', whoTok: '', cfg: null, busy: false, error: null, last: null, version: 0 };
  function syncCfg() {
    if (!SYNC.cfg) {
      const c = load('pcSync', {});
      SYNC.cfg = isObj(c) ? c : {};
      if (!SYNC.cfg.path) SYNC.cfg.path = 'pc_opinions.json';
      if (SYNC.cfg.auto === undefined) SYNC.cfg.auto = true;
    }
    return SYNC.cfg;
  }
  const syncReady = () => { const c = syncCfg(); return !!(c.repo && c.token); };
  // Подпись для коммитов: сначала ищем хеш токена в файле pc_tokens.json ({"sha256(токен)": "Имя"}),
  // иначе берём логин владельца токена с GitHub. Вручную имя не вводится.
  const sha256hex = async s => {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
  };
  async function whoAmI() {
    const cfg = syncCfg();
    if (SYNC.who && SYNC.whoTok === cfg.token) return SYNC.who;
    let who = '';
    try {
      const hash = await sha256hex(cfg.token);
      const q = cfg.branch ? { ref: cfg.branch } : null;
      const r = await gh('GET', `/repos/${cfg.repo}/contents/pc_tokens.json`, q);
      if (r.status === 200) {
        const j = await r.json();
        const map = JSON.parse(fromB64(j.content) || '{}');
        if (isObj(map) && typeof map[hash] === 'string') who = map[hash].trim();
      }
    } catch (e) { /* файла нет или нет crypto - не страшно */ }
    if (!who) {
      try {
        const r = await gh('GET', '/user');
        if (r.status === 200) who = String((await r.json()).login || '').trim();
      } catch (e) { /* ignore */ }
    }
    if (who) { SYNC.who = who; SYNC.whoTok = cfg.token; }
    return who;
  }
  const syncPublic = () => {
    const c = syncCfg();
    return {
      configured: syncReady(), repo: c.repo || '', branch: c.branch || '', path: c.path || 'pc_opinions.json',
      user: SYNC.who || '', auto: true, tokenSet: !!c.token,
      busy: SYNC.busy, error: SYNC.error, last: SYNC.last, version: SYNC.version,
    };
  };
  const localOps = () => load('pcOpinions', {});

  async function gh(method, url, params, json) {
    const q = params ? '?' + new URLSearchParams(params) : '';
    const init = {
      method,
      headers: {
        Authorization: 'Bearer ' + syncCfg().token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    };
    if (json) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
    try { return await fetch('https://api.github.com' + url + q, init); }
    catch (e) { throw new Error('нет связи с GitHub: ' + (e.message || e)); }
  }
  async function ghError(r, what) {
    let msg = '';
    try { msg = (await r.json()).message || ''; } catch (e) { /* не JSON */ }
    const hints = {
      401: 'токен неверный или истёк.',
      403: 'нет прав (нужно Contents: Read and write) или исчерпан лимит запросов.',
      404: 'репозиторий или ветка не найдены, либо у токена нет к ним доступа.',
    };
    return `GitHub, ${what}: HTTP ${r.status} ${msg}. ${hints[r.status] || ''}`.trim();
  }

  async function doSync() {
    const cfg = syncCfg();
    const repo = cfg.repo, path = cfg.path || 'pc_opinions.json', branch = cfg.branch || '';
    const url = `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
    for (let attempt = 0; attempt < 4; attempt++) {
      let r = await gh('GET', url, branch ? { ref: branch } : null);
      let sha = null, remote = {};
      if (r.status === 200) {
        const j = await r.json();
        if (Array.isArray(j) || !('content' in j)) throw new Error('GitHub: по этому пути лежит не файл');
        if (!j.content && j.size) throw new Error('GitHub: файл слишком большой для API (больше 1 МБ)');
        sha = j.sha;
        try { remote = JSON.parse(fromB64(j.content) || '{}'); }
        catch (e) { throw new Error('GitHub: файл в репозитории - не корректный JSON'); }
        if (!isObj(remote)) throw new Error('GitHub: файл в репозитории имеет неожиданный формат');
      } else if (r.status === 404) {
        const rr = await gh('GET', `/repos/${repo}`);
        if (rr.status !== 200) throw new Error(await ghError(rr, 'репозиторий'));
        if (branch) {
          const rb = await gh('GET', `/repos/${repo}/branches/${encodeURIComponent(branch)}`);
          if (rb.status !== 200) throw new Error(await ghError(rb, 'ветка ' + branch));
        }
        // иначе файла в репозитории просто ещё нет - создадим
      } else {
        throw new Error(await ghError(r, 'чтение файла'));
      }

      const who = await whoAmI();
      const remoteN = mergeOps(remote, {});
      const local = mergeOps(localOps(), {});
      const merged = mergeOps(local, remoteN);
      if (!deepEq(merged, local)) { save('pcOpinions', merged); SYNC.version++; }
      if (deepEq(merged, remoteN) || !Object.keys(merged).some(k => truthy(merged[k]))) return;
      const body = {
        message: 'opinions: ' + (who || 'pc-overlap-site'),
        content: toB64(JSON.stringify(sortKeys(merged), null, 1)),
      };
      if (sha) body.sha = sha;
      if (branch) body.branch = branch;
      r = await gh('PUT', url, null, body);
      if (r.status === 200 || r.status === 201) return;
      if (r.status === 409 || r.status === 422) { await sleep(1000); continue; }   // кто-то успел раньше - читаем заново
      throw new Error(await ghError(r, 'запись файла'));
    }
    throw new Error('GitHub: не удалось записать - файл всё время менялся, попробуйте ещё раз');
  }

  let syncChain = Promise.resolve();
  function runSync() {
    if (!syncReady()) return Promise.resolve('GitHub не настроен');
    const job = syncChain.then(async () => {
      SYNC.busy = true;
      try { await doSync(); SYNC.error = null; SYNC.last = Math.floor(Date.now() / 1000); }
      catch (e) { SYNC.error = e.message || String(e); }
      finally { SYNC.busy = false; }
      return SYNC.error;
    });
    syncChain = job.catch(() => {});
    return job;
  }
  let pushTimer = null;
  function schedulePush() {
    if (!(syncReady() && syncCfg().auto !== false)) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(runSync, 8000);
  }
  setTimeout(function loop() {
    if (syncReady() && syncCfg().auto !== false) runSync();
    setTimeout(loop, 60000);
  }, 1000);

  // ------------------------------------------------------------ «адреса» для страницы
  async function api(path, body) {
    const [route, query] = path.split('?');
    const q = new URLSearchParams(query || '');
    if (!body) {
      switch (route) {
        case '/api/state': return JSON.parse(JSON.stringify({ ...STATE, last: load('pcLast', null) }));
        case '/api/levels':
          try {
            if (q.get('src') === 'gl') {
              const { list } = await glIndex();
              return { levels: list.filter(l => l.placement).map(l => ({ pos: l.placement, name: l.name || '?' })).sort((a, b) => a.pos - b.pos) };
            }
            const d = await pcDemons();
            return { levels: [...d.keys()].sort((a, b) => a - b).map(p => ({ pos: p, name: d.get(p).name })) };
          } catch (e) { return { error: e.message }; }
        case '/api/opinions': return localOps();
        case '/api/yt': return { set: true };   // даты видео уже посчитаны в data/, ключ в браузере не нужен
        case '/api/sync': return syncPublic();
      }
      return { error: 'not found' };
    }
    switch (route) {
      case '/api/load': {
        const n = x => Number(x);
        if (![body.target, body.top, body.bottom].every(x => Number.isInteger(n(x)))) return { error: 'bad params' };
        const params = {
          target: n(body.target), top: n(body.top), bottom: n(body.bottom),
          verifier: body.verifier !== false, refresh: !!body.refresh, glob: body.glob !== false, pc: body.pc !== false,
          only22: body.only22 !== false, pos_src: body.pos_src === 'gl' ? 'gl' : 'pc',
        };
        return { started: startJob(params) };
      }
      case '/api/opinions': {
        const key = String(body.key);
        const incoming = key === 'players'
          ? { players: body.opinions || {}, players_t: body.times || {} }
          : { [key]: body.opinions };
        save('pcOpinions', mergeOps(incoming, localOps()));   // сливаем по игрокам, чужие правки не затираем
        schedulePush();
        return { ok: true };
      }
      case '/api/yt': return { set: true };
      case '/api/sync/config': {
        const cfg = syncCfg();
        if ('repo' in body) cfg.repo = String(body.repo).trim();
        let repo = cfg.repo || '';
        for (const pre of ['https://github.com/', 'http://github.com/', 'github.com/']) if (repo.startsWith(pre)) repo = repo.slice(pre.length);
        repo = repo.replace(/^\/+|\/+$/g, '');
        if (repo.endsWith('.git')) repo = repo.slice(0, -4);
        cfg.repo = repo;
        cfg.path = 'pc_opinions.json'; cfg.branch = ''; cfg.auto = true;
        if (String(body.token || '').trim()) { cfg.token = String(body.token).trim(); SYNC.who = ''; }
        save('pcSync', cfg);
        return syncPublic();
      }
      case '/api/sync/run': {
        const err = await runSync();
        return { ...syncPublic(), ok: err === null };
      }
    }
    return { error: 'not found' };
  }

  window.api = api;
  window.__pc = { mergeOps, STATE, api };   // для проверки в тестах
})();
