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

  // Уровни - по внутриигровому ID (levels.json, levels/<id>.json), игроки - по ключам из links.json (players.json)
  const isKey = k => /^\d+$/.test(k);   // ключ-цифры = id на Global Demonlist, иначе pc<id> (только Pointercrate)
  // число, под которым игрок хранится в мнениях: id глобала, а для игроков только с Pointercrate - минус их id
  const playerNum = (key, pcs) => isKey(key) ? Number(key) : (pcs && pcs.length ? -Math.min(...pcs) : null);

  async function levelsIndex() {
    const raw = await getData('levels.json');
    const list = Object.values(raw);
    const byPc = new Map(), byGl = new Map();
    list.forEach(l => {
      if (l.pc) byPc.set(l.pc.position, l);
      if (l.gl && l.gl.placement != null) byGl.set(l.gl.placement, l);
    });
    return { list, byPc, byGl };
  }
  // уровень -> «демон» с позицией в выбранном листе
  const asDemon = (l, pos) => ({
    id: l.id, position: pos, name: l.name, level_id: l.level_id,
    video: l.pc ? l.pc.video : null,
    pcVerifier: l.pc ? l.pc.verifier : null,
    glVerifier: l.gl ? l.gl.verifier : null,
    hasGl: !!l.gl,
  });

  let playerIdx = null;   // число игрока (как в мнениях) -> {name, pc, gl}
  async function playersById() {
    if (playerIdx) return playerIdx;
    const pl = await getData('players.json'), m = new Map();
    for (const [key, v] of Object.entries(pl)) {
      const id = playerNum(key, v[1]);
      if (id != null) m.set(id, { name: v[0] || key, pc: v[1], gl: isKey(key) ? Number(key) : null });
    }
    return (playerIdx = m);
  }

  // ------------------------------------------------------------ состояние «задачи»
  const STATE = { running: false, progress: '', error: null, data: null, params: null };

  async function runJob(p) {
    const { target, with_verifier: withVerifier, glob, pc, pos_src: posSrc, only22 } = p;
    let { top, bottom } = p;
    try {
      STATE.progress = 'Загружаю список демонов...';
      if (!pc && !glob) throw new Error('Включите хотя бы один источник рекордов.');
      if (top > bottom) [top, bottom] = [bottom, top];

      const lv = await levelsIndex();
      const src = posSrc === 'gl' ? lv.byGl : lv.byPc;
      const need = new Set([target]);
      for (let i = top; i <= bottom; i++) need.add(i);
      const demons = new Map();
      for (const pos of need) { const l = src.get(pos); if (l) demons.set(pos, asDemon(l, pos)); }
      if (!demons.has(target)) {
        throw new Error(`Позиции ${target} нет в листе ${posSrc === 'gl' ? 'Global (в данных первые ' + ((await getData('meta.json')).gl_top) + ' мест)' : 'Pointercrate'}.`);
      }
      const rng = [];
      for (let i = top; i <= bottom; i++) if (demons.has(i) && i !== target) rng.push(i);
      if (!rng.length) throw new Error('В диапазоне нет других демонов.');

      STATE.progress = 'Загружаю игроков...';
      const players = await getData('players.json');
      const ext = glob ? await getData('ext.json') : null;
      const isBad = (key, video) => {
        const vids = ext && ext.bad ? ext.bad[key] : null;
        return !!(video && vids && vids.some(v => video.includes(v)));
      };

      // заранее качаем все нужные файлы пачками - так намного быстрее, чем по одному
      const all = [demons.get(target), ...rng.map(r => demons.get(r))];
      let done = 0;
      await pool(all, 8, async d => {
        await getData(`levels/${d.id}.json`, { missingOk: true });
        STATE.progress = `Загружаю рекорды: ${++done}/${all.length}`;
      });
      const ytDates = only22 ? ((await getData('yt_dates.json', { missingOk: true })) || {}) : {};

      const oldRuns = new Set(), noDate = new Set();

      async function collect(d, onlyFull) {
        const res = new Map();
        const found = [];   // [ключ игрока, процент, видео, источник]
        const add = (key, progress, video, src) => {
          const cur = res.get(key);
          if (cur === undefined || cmpTuple([progress, !!video, src === 'pc'], [cur.progress, !!cur.video, cur.src === 'pc']) > 0) {
            res.set(key, { progress, video, src });
          }
        };
        const file = (await getData(`levels/${d.id}.json`, { missingOk: true })) || {};
        if (pc) {
          const best = new Map();
          for (const [key, progress, video] of file.pc || []) {
            if (onlyFull && progress !== 100) continue;
            const cur = best.get(key);
            if (cur === undefined || cmpTuple([progress, !!video], [cur.progress, !!cur.video]) > 0) best.set(key, { progress, video });
          }
          const v = d.pcVerifier;
          if (withVerifier && v) best.set(v.key, { progress: 101, video: d.video });
          for (const [key, info] of best) found.push([key, info.progress, info.video, 'pc']);
        }
        if (glob) {
          for (const [key, percent, video] of file.gl || []) {
            if (onlyFull && percent !== 100) continue;
            if (isBad(key, video)) continue;
            found.push([key, percent, video, 'gl']);
          }
          const v = d.glVerifier;
          if (withVerifier && v && !isBad(v.key, v.video)) found.push([v.key, 101, v.video, 'gl']);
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

      const playersOut = [];
      for (const [k, lvls] of hits) {
        const pl = players[k] || [k, []];
        const id = playerNum(k, pl[1]);
        if (id == null) continue;
        playersOut.push({
          id,
          name: pl[0] || k,
          levels: lvls,
          video: mainPlayers.get(k).video,
          videos: vids.get(k) || {},
          progs: progs.get(k) || {},
          pc: pl[1],
          gl: isKey(k) ? Number(k) : null,
        });
      }
      playersOut.sort((a, b) => cmpStr(a.name.toLowerCase(), b.name.toLowerCase()));

      const withId = all.filter(d => d.level_id != null);
      const foundGl = withId.filter(d => d.hasGl).length;
      const levels = {};
      rng.forEach(pos => { const d = demons.get(pos); levels[String(d.id)] = { id: d.id, pos, name: d.name }; });
      STATE.data = {
        target: { id: t.id, pos: t.position, name: t.name },
        levels,
        players: playersOut,
        withoutCount: mainPlayers.size - hits.size,
        totalCompleters: mainPlayers.size,
        range: [top, bottom],
        glob: { on: !!glob, found: foundGl, of: withId.length },
        src: { pos: posSrc, pc: !!pc, gl: !!glob },
        only22: { on: !!only22, old: oldRuns.size, nodate: noDate.size },
      };
      save('pcLast', STATE.params);
      let meta = null;
      try { meta = await getData('meta.json', { missingOk: true }); } catch (e) { /* не страшно */ }
      STATE.progress = 'Готово' + (glob ? ` · на Global найдено уровней: ${foundGl} из ${withId.length}` : '') +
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
    if (params.refresh) { memo.clear(); playerIdx = null; }   // «обновить»: перечитать файлы с сайта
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

  const OPS_PATH = 'pc_opinions_v2.json', OLD_OPS_PATH = 'pc_opinions.json';
  const SYNC = { who: '', whoTok: '', cfg: null, busy: false, error: null, last: null, version: 0 };
  function syncCfg() {
    if (!SYNC.cfg) {
      const c = load('pcSync', {});
      SYNC.cfg = isObj(c) ? c : {};
      SYNC.cfg.path = OPS_PATH;   // файл мнений нового формата; старый pc_opinions.json читается только при переносе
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
      configured: syncReady(), repo: c.repo || '', branch: c.branch || '', path: c.path || OPS_PATH,
      user: SYNC.who || '', auto: true, tokenSet: !!c.token,
      busy: SYNC.busy, error: SYNC.error, last: SYNC.last, version: SYNC.version,
    };
  };
  const localOps = () => load('pcOpinions2', {});

  async function gh(method, url, params, json, accept) {
    const q = params ? '?' + new URLSearchParams(params) : '';
    const init = {
      method,
      headers: {
        Authorization: 'Bearer ' + syncCfg().token,
        Accept: accept || 'application/vnd.github+json',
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

  // Мнения, найденные скриптом yt_opinions.py в описаниях видео: файл yt_opinions.json лежит в том же приватном репозитории,
  // что и файл мнений, поэтому читаем его тем же токеном (raw - чтобы работал и файл больше 1 МБ)
  let ytMemo = null;
  async function loadYt(force) {
    if (ytMemo && !force) return ytMemo;
    if (!syncReady()) return { rows: [], note: 'Подключите GitHub (кнопка вверху): мнения из YouTube лежат в приватном репозитории.' };
    const cfg = syncCfg();
    const r = await gh('GET', `/repos/${cfg.repo}/contents/yt_opinions.json`, cfg.branch ? { ref: cfg.branch } : null, null, 'application/vnd.github.raw+json');
    if (r.status === 404) return { rows: [], note: 'В репозитории с мнениями нет файла yt_opinions.json. Запустите workflow «YouTube opinions» в репозитории со скриптом.' };
    if (!r.ok) throw new Error(await ghError(r, 'чтение yt_opinions.json'));
    const rows = await r.json();
    return (ytMemo = { rows: Array.isArray(rows) ? rows : [] });
  }

  // Синхронизация одного файла в репозитории: читаем, сливаем с локальным, пишем обратно (если что-то изменилось)
  async function syncFile(spec) {
    const cfg = syncCfg();
    const repo = cfg.repo, path = spec.path, branch = cfg.branch || '';
    const url = `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
    for (let attempt = 0; attempt < 4; attempt++) {
      let r = await gh('GET', url, branch ? { ref: branch } : null);
      let sha = null, remote = {};
      if (r.status === 200) {
        const j = await r.json();
        if (Array.isArray(j) || !('content' in j)) throw new Error('GitHub: по этому пути лежит не файл');
        sha = j.sha;
        let text = '{}';
        if (j.content) text = fromB64(j.content) || '{}';
        else if (j.size) {   // файл больше 1 МБ: API отдаёт его только «сырым»
          const rr = await gh('GET', url, branch ? { ref: branch } : null, null, 'application/vnd.github.raw+json');
          if (!rr.ok) throw new Error(await ghError(rr, 'чтение большого файла'));
          text = await rr.text();
        }
        try { remote = JSON.parse(text); }
        catch (e) { throw new Error('GitHub: файл ' + path + ' - не корректный JSON'); }
        if (!isObj(remote)) throw new Error('GitHub: файл ' + path + ' имеет неожиданный формат');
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
      const remoteN = spec.merge(remote, {});
      const local = spec.merge(spec.get(), {});
      const merged = spec.merge(local, remoteN);
      if (!deepEq(merged, local)) { spec.set(merged); SYNC.version++; }
      if (deepEq(merged, remoteN) || !Object.keys(merged).some(k => truthy(merged[k]))) return;
      const body = {
        message: spec.msg + ': ' + (who || 'pc-overlap-site'),
        content: toB64(JSON.stringify(sortKeys(merged), null, spec.pretty ? 1 : 0)),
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

  // ------------------------------------------------------------ события-мнения (база мнений с датами и историей)
  // Каждое мнение - отдельное событие {id, p: игрок, k: gt|q|cm|rm|ex, a, b, c, d: дата мнения, s: m|y, v, x, ok, off, t, _t}.
  // События не удаляются: «отозванное» помечается off, поэтому видна вся история. Сливаются по id, побеждает больший _t.
  const EV_PATH = 'pc_opinion_log.json';
  const localEvents = () => load('pcEvents', {});
  function mergeEvents(a, b) {
    a = isObj(a) ? a : {}; b = isObj(b) ? b : {};
    const out = { ...a };
    for (const [id, e] of Object.entries(b)) {
      if (!isObj(e)) continue;
      const x = out[id];
      if (!isObj(x) || (e._t || 0) > (x._t || 0)) out[id] = e;
    }
    return out;
  }
  const OPS_SPEC = { path: OPS_PATH, merge: (a, b) => mergeOps(a, b), get: () => localOps(), set: v => save('pcOpinions2', v), msg: 'opinions', pretty: true };
  const EV_SPEC = { path: EV_PATH, merge: (a, b) => mergeEvents(a, b), get: () => localEvents(), set: v => save('pcEvents', v), msg: 'opinion log', pretty: false };
  async function doSync() {
    await syncFile(OPS_SPEC);
    await opsToEvents(true);   // мнения, пришедшие со старым форматом (по целям), переводим в события
    await syncFile(EV_SPEC);
  }

  // ------------------------------------------------------------ перенос мнений со старых ID на новые
  // Раньше уровни хранились под id демона Pointercrate (или -id уровня Global), игроки - под наименьшим id на Pointercrate
  // (или -id на Global). Теперь: уровни - внутриигровой id, игроки - ключ из links.json. Старые мнения (в браузере и в
  // старом файле pc_opinions.json) один раз переводятся и сливаются с новыми.
  async function migMaps() {
    const lv = await getData('levels.json'), pl = await getData('players.json');
    const pcLevel = new Map(), glLevel = new Map(), pcKey = new Map();
    Object.values(lv).forEach(l => { if (l.pc) pcLevel.set(l.pc.id, l.id); if (l.gl) glLevel.set(l.gl.id, l.id); });
    for (const [key, v] of Object.entries(pl)) v[1].forEach(id => pcKey.set(id, key));
    const level = old => { const n = Number(old); if (!Number.isInteger(n)) return null; const r = n > 0 ? pcLevel.get(n) : glLevel.get(-n); return r === undefined ? null : r; };
    const player = old => {
      const n = Number(old); if (!Number.isInteger(n) || n === 0) return null;
      const key = n > 0 ? pcKey.get(n) : String(-n);
      if (key === undefined) return null;
      return playerNum(key, pl[key] ? pl[key][1] : []);
    };
    return { level, player };
  }
  function convertOps(old, M) {
    const out = {};
    if (!isObj(old)) return out;
    const arr = a => (Array.isArray(a) ? a.map(M.level).filter(x => x != null) : a);
    const conv = o => {
      const c = { ...o };
      for (const k of ['order', 'unkLevels', 'removedLevels', 'conf']) if (Array.isArray(o[k])) c[k] = arr(o[k]);
      if (Array.isArray(o.unkPairs)) {
        c.unkPairs = o.unkPairs.map(pr => (Array.isArray(pr) ? pr.map(M.level) : [null])).filter(pr => pr.length === 2 && pr[0] != null && pr[1] != null);
      }
      if (isObj(o.comments)) {
        c.comments = {};
        for (const [lid, text] of Object.entries(o.comments)) { const nl = M.level(lid); if (nl != null) c.comments[nl] = text; }
      }
      return c;
    };
    for (const key of Object.keys(old)) {
      if (key === 'players' || key === 'players_t' || !isObj(old[key])) continue;
      const nk = M.level(key); if (nk == null) continue;
      const tgt = out[nk] || (out[nk] = {});
      for (const [pid, o] of Object.entries(old[key])) {
        const np = M.player(pid); if (np == null || !isObj(o)) continue;
        const c = conv(o);
        if (!isObj(tgt[np]) || (c._t || 0) >= (tgt[np]._t || 0)) tgt[np] = c;   // два старых id одного человека - берём более свежий
      }
    }
    const notes = {}, times = {};
    const pa = isObj(old.players) ? old.players : {}, ta = isObj(old.players_t) ? old.players_t : {};
    for (const pid of new Set([...Object.keys(pa), ...Object.keys(ta)])) {
      const np = M.player(pid); if (np == null) continue;
      const t = ta[pid] || 0;
      if (np in times && times[np] > t) continue;
      if (pid in pa) notes[np] = pa[pid]; else delete notes[np];
      if (t) times[np] = t;
    }
    out.players = notes; out.players_t = times;
    return out;
  }
  let migP = null, migFailAt = 0;
  async function migrate() {
    const needLocal = !load('pcMig2', false);
    const cfg0 = syncCfg();
    const remoteTag = 'pcMig2r:' + (cfg0.repo || '');
    const needRemote = syncReady() && !load(remoteTag, false);
    if (!needLocal && !needRemote) return;
    const M = await migMaps();   // если новых данных ещё нет - позже попробуем снова
    let acc = localOps();
    if (needLocal) {
      const oldLocal = load('pcOpinions', null);
      if (isObj(oldLocal) && Object.keys(oldLocal).length) acc = mergeOps(acc, convertOps(oldLocal, M));
    }
    if (needRemote) {
      const r = await gh('GET', `/repos/${cfg0.repo}/contents/${OLD_OPS_PATH.split('/').map(encodeURIComponent).join('/')}`, cfg0.branch ? { ref: cfg0.branch } : null);
      if (r.status === 200) {
        const j = await r.json();
        let remote = {};
        try { remote = JSON.parse(fromB64(j.content || '') || '{}'); } catch (e) { throw new Error('GitHub: старый файл мнений - не корректный JSON'); }
        acc = mergeOps(acc, convertOps(remote, M));
      } else if (r.status !== 404) {
        throw new Error(await ghError(r, 'чтение старого файла мнений'));
      }
    }
    save('pcOpinions2', acc); SYNC.version++;
    if (needLocal) save('pcMig2', true);
    if (needRemote) save(remoteTag, true);
  }
  function ensureMigrated() {
    if (Date.now() - migFailAt < 30000) return Promise.resolve();
    if (!migP) migP = migrate().catch(e => { migFailAt = Date.now(); SYNC.error = SYNC.error || ('перенос мнений: ' + (e.message || e)); }).finally(() => { migP = null; });
    return migP;
  }


  // ------------------------------------------------------------ перевод мнений «по целям» в события
  // Старая модель: для каждой цели - порядок уровней игрока, «?», галочки, комментарии. Теперь каждое такое мнение - событие.
  // Id событий детерминированные: если несколько человек переводят одни и те же данные, получается одно и то же.
  async function opsToEvents(afterSync) {
    const cfg = syncCfg();
    const flag = afterSync && syncReady() ? 'pcMig3r:' + (cfg.repo || '') : 'pcMig3';
    if (load(flag, false)) return;
    const lv = await getData('levels.json');   // если данных ещё нет - позже попробуем снова
    const posOf = {};
    for (const l of Object.values(lv)) posOf[l.id] = l.pc ? l.pc.position : (l.gl && l.gl.placement != null ? l.gl.placement : 1e9);
    const day = ms => new Date(ms || 0).toISOString().slice(0, 10);
    const evs = {};
    const put = e => { const x = evs[e.id]; if (!x || e._t >= x._t) evs[e.id] = e; };
    const ops = localOps();
    for (const [T, pm] of Object.entries(ops)) {
      if (T === 'players' || T === 'players_t' || !isObj(pm)) continue;
      const t = Number(T), posT = posOf[t] ?? 1e9;
      for (const [pid, o] of Object.entries(pm)) {
        if (!isObj(o)) continue;
        const p = Number(pid), ms = o._t || 0, d = day(ms);
        const mk = (id, k, a, b, extra) => put({ id, p, k, a, ...(b != null ? { b } : {}), d, s: 'm', t: ms, _t: ms, ...extra });
        const conf = new Set(o.conf || []), ord = Array.isArray(o.order) ? o.order : null;
        const unkL = new Set(o.unkLevels || []);
        const pairQ = new Set((o.unkPairs || []).map(([x, y]) => (x < y ? x + ':' + y : y + ':' + x)));
        const iT = ord ? ord.indexOf(t) : -1;
        const cand = new Set([...conf, ...(ord || [])]);
        cand.delete(t);
        for (const l of cand) {
          const k = l < t ? l + ':' + t : t + ':' + l;
          const isQ = unkL.has(l) || unkL.has(t) || pairQ.has(k);
          if (isQ) { mk(`m:${p}:${t}:q:${l}`, 'q', t, l, { ok: conf.has(l) }); continue; }
          const rel = ord && iT >= 0 && ord.indexOf(l) >= 0 ? (ord.indexOf(l) < iT ? 'up' : 'down') : ((posOf[l] ?? 1e9) < posT ? 'up' : 'down');
          const def = (posOf[l] ?? 1e9) < posT ? 'up' : 'down';
          if (!conf.has(l) && rel === def) continue;   // как в листе и не подтверждено - мнением не считаем
          mk(`m:${p}:${t}:gt:${l}`, 'gt', rel === 'up' ? l : t, rel === 'up' ? t : l, { ok: conf.has(l) });
        }
        for (const l of unkL) if (l !== t && !cand.has(l)) mk(`m:${p}:${t}:q:${l}`, 'q', t, l, { ok: false });
        for (const [x, y] of (o.unkPairs || [])) if (x !== t && y !== t) mk(`m:${p}:${t}:q:${x}:${y}`, 'q', x, y, { ok: false });
        for (const l of (o.removedLevels || [])) mk(`rm:${p}:${l}`, 'rm', l, null, {});
        if (o.excluded) mk(`ex:${p}:${t}`, 'ex', t, null, {});
        for (const [l, text] of Object.entries(o.comments || {})) if (String(text).trim()) mk(`cm:${p}:${l}`, 'cm', Number(l), null, { c: String(text) });
      }
    }
    if (Object.keys(evs).length) { save('pcEvents', mergeEvents(localEvents(), evs)); SYNC.version++; }
    save(flag, true);
  }
  let evMigP = null;
  function ensureEvents() {
    if (load('pcMig3', false)) return Promise.resolve();
    if (!evMigP) evMigP = ensureMigrated().then(() => opsToEvents(false)).catch(() => {}).finally(() => { evMigP = null; });
    return evMigP;
  }

  // файлы игроков: data/pl/<id % 64>.json -> {id игрока: [[id уровня, процент, видео], ...]}
  async function playerLevels(id) {
    const bucket = await getData(`pl/${Math.abs(id) % 64}.json`, { missingOk: true });
    return (bucket && bucket[id]) || [];
  }

  let syncChain = Promise.resolve();
  function runSync() {
    if (!syncReady()) return Promise.resolve('GitHub не настроен');
    const job = syncChain.then(async () => {
      SYNC.busy = true;
      try { await ensureMigrated(); await doSync(); SYNC.error = null; SYNC.last = Math.floor(Date.now() / 1000); }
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
            const { byPc, byGl } = await levelsIndex();
            const src = q.get('src') === 'gl' ? byGl : byPc;
            return { levels: [...src.entries()].map(([pos, l]) => ({ pos, name: l.name || '?' })).sort((a, b) => a.pos - b.pos) };
          } catch (e) { return { error: e.message }; }
        case '/api/catalog':   // все уровни: id -> [название, позиция в выбранном листе]
          try {
            const { list } = await levelsIndex();
            const src = q.get('src') === 'gl' ? 'gl' : 'pc';
            const out = {};
            for (const l of list) { const e = l[src]; out[l.id] = [l.name || '?', e ? (src === 'gl' ? e.placement : e.position) : null]; }
            return { levels: out };
          } catch (e) { return { error: e.message }; }
        case '/api/players':   // ?ids=1,2,3 -> {id: {name, pc, gl}}
          try {
            const idx = await playersById();
            const out = {};
            for (const s of (q.get('ids') || '').split(',')) { const id = Number(s); if (s && idx.has(id)) out[id] = idx.get(id); }
            return { players: out };
          } catch (e) { return { error: e.message }; }
        case '/api/ytops':     // мнения из описаний YouTube: {rows, note}
          try { return await loadYt(q.get('force') === '1'); } catch (e) { return { rows: [], error: e.message }; }
        case '/api/events': await ensureEvents(); return { events: localEvents() };
        case '/api/player':   // все уровни игрока: [[id уровня, процент, видео], ...]
          try { return { levels: await playerLevels(Number(q.get('id'))) }; } catch (e) { return { error: e.message }; }
        case '/api/playersearch':   // поиск игрока по нику
          try {
            const idx = await playersById(), s = (q.get('q') || '').trim().toLowerCase(), out = [];
            if (s) for (const [id, v] of idx) { const n = v.name.toLowerCase(); if (n.includes(s)) out.push({ id, name: v.name, st: n.startsWith(s) ? 0 : 1 }); }
            out.sort((x, y) => x.st - y.st || x.name.localeCompare(y.name));
            return { players: out.slice(0, 60).map(({ id, name }) => ({ id, name })) };
          } catch (e) { return { error: e.message, players: [] }; }
        case '/api/opinions': await ensureMigrated(); return localOps();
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
        await ensureMigrated();
        const key = String(body.key);
        const incoming = key === 'players'
          ? { players: body.opinions || {}, players_t: body.times || {} }
          : { [key]: body.opinions };
        save('pcOpinions2', mergeOps(incoming, localOps()));   // сливаем по игрокам, чужие правки не затираем
        schedulePush();
        return { ok: true };
      }
      case '/api/events': {   // body.events: {id: событие}; сливаем по _t, чужие правки не затираем
        await ensureEvents();
        save('pcEvents', mergeEvents(localEvents(), body.events || {}));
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
        cfg.path = OPS_PATH; cfg.branch = ''; cfg.auto = true;
        if (String(body.token || '').trim()) { cfg.token = String(body.token).trim(); SYNC.who = ''; }
        ytMemo = null;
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
  window.__pc = { mergeOps, mergeEvents, STATE, api };   // для проверки в тестах
})();
