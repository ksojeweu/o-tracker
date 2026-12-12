#!/usr/bin/env python3
"""
Скачивает данные для сайта и складывает их в папку data/ (её читает backend.js).
Запускается в GitHub Actions по расписанию (см. .github/workflows/update-data.yml).
Можно запустить и вручную:

    pip install requests
    YT_API_KEY=... python fetch_data.py

Переменные окружения:
    YT_API_KEY  ключ YouTube Data API (для фильтра «прохождения до 2.2»). Без него даты не обновляются.
    GL_TOP      сколько первых мест Global Demonlist брать (по умолчанию 500).
    DATA_DIR    куда писать (по умолчанию ../data рядом со скриптом).

Что получается (уровни - по ВНУТРИИГРОВОМУ ID, игроки - по ключам из links.json):
    data/meta.json          время обновления и счётчики
    data/levels.json        {<id уровня>: {id, name, level_id, pc: {id, position, video, verifier}|null,
                                           gl: {id, placement, verifier}|null}}
                            id уровня = внутриигровой ID. Если его нет (или он повторяется), запасной id:
                            -<id демона Pointercrate> или -(100000000 + <id уровня Global>)
    data/levels/<id>.json   {"pc": [[ключ игрока, процент, видео], ...], "gl": [[ключ игрока, процент, видео], ...]}
    data/players.json       {ключ игрока: [ник, [id аккаунтов Pointercrate]]}
                            ключ - как в links.json: id глобала (цифры) или pc<id>, если аккаунта на глобале нет;
                            слияния аккаунтов из fix.json уже применены
    data/pl/<0..63>.json    {число игрока: [[id уровня, процент, видео], ...]} - все уровни игрока (число = id глобала или -минимальный id на Pointercrate)
    data/yt_dates.json      id видео YouTube -> дата публикации (ГГГГ-ММ-ДД, "" если не удалось узнать)
    data/ext.json           {"bad": {ключ игрока: [видео, которые не засчитывать]}} (fix.json -> removals)

Разбор ответов сайтов - те же функции, что в pc_overlap.py, поэтому результат у них один и тот же.
"""
import json
import os
import re
import shutil
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import requests

BASE = "https://pointercrate.com/api"
V_DEMONS = f"{BASE}/v2/demons/listed/"
V_RECORDS = f"{BASE}/v1/records/"
LIMIT = 100
DELAY = 0.25
WORKERS = int(os.environ.get("WORKERS") or 10)   # сколько запросов одновременно
GL_BASE = "https://api.demonlist.org"
GL_LIMIT = 50
RAW = "https://raw.githubusercontent.com/ksojeweu/gd-rating/refs/heads/main/"
YT_URL = "https://www.googleapis.com/youtube/v3/videos"
GL_FALLBACK = 10 ** 8   # запасной id уровня Global без внутриигрового id: -(GL_FALLBACK + id)

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get("DATA_DIR") or os.path.join(HERE, "data")

session = requests.Session()
session.headers["User-Agent"] = "pc-overlap-site/1.0"


def log(*a):
    print(*a, flush=True)


_plock = threading.Lock()


def pmap(fn, items, label=""):
    """fn над items в WORKERS потоках, результаты в том же порядке. Ошибка запроса возвращается как значение (RuntimeError)."""
    items = list(items)
    done = [0]

    def safe(x):
        try:
            return fn(x)
        except RuntimeError as e:
            return e
        finally:
            with _plock:
                done[0] += 1
                if label and done[0] % 25 == 0:
                    log(f"  {label}: {done[0]}/{len(items)}")

    with ThreadPoolExecutor(WORKERS) as ex:
        return list(ex.map(safe, items))


# ---------------------------------------------------------------- файлы
def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(rel, obj):
    path = os.path.join(DATA, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == text:
                return
    except OSError:
        pass
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


# ---------------------------------------------------------------- сеть
def get(url, params=None, missing_ok=False, timeout=30):
    """GET с повторами при 429/5xx и сетевых ошибках."""
    last_err = None
    for attempt in range(6):
        try:
            r = session.get(url, params=params, timeout=timeout)
        except requests.exceptions.RequestException as e:
            wait = 3 * (attempt + 1)
            last_err = f"{type(e).__name__}: {str(e)[:250]}"
            log(f"сетевая ошибка (попытка {attempt + 1}/6, повтор через {wait} c): {last_err}")
            time.sleep(wait)
            continue
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(float(r.headers.get("Retry-After", 2 * (attempt + 1))))
            continue
        if missing_ok and r.status_code in (400, 404):
            return None
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code} для {r.url}\n{r.text[:300]}")
        time.sleep(DELAY)
        return r.json()
    raise RuntimeError(f"Не удалось получить {url} после повторов. Последняя ошибка: {last_err}")


# ---------------------------------------------------------------- Pointercrate
def listed_demons():
    demons, after = [], 0
    while True:
        page = get(V_DEMONS, {"limit": LIMIT, "after": after})
        if not page:
            break
        demons.extend(page)
        after = max(d["position"] for d in page)
        if len(page) < LIMIT:
            break
    data = {}
    for d in demons:
        v = d.get("verifier")
        data[d["position"]] = {
            "id": d["id"],
            "position": d["position"],
            "name": d["name"],
            "video": d.get("video"),
            "level_id": d.get("level_id"),
            "verifier": {"id": v["id"], "name": v["name"]} if v else None,
        }
    return data


def fetch_records(demon_id):
    out, after = [], 0
    while True:
        page = get(V_RECORDS, {"demon_id": demon_id, "status": "APPROVED", "limit": LIMIT, "after": after})
        if not page:
            break
        out.extend(page)
        new_after = max(r["id"] for r in page)
        if len(page) < LIMIT or new_after <= after:
            break
        after = new_after
    return out


def pc_records(demon_id):
    return [
        [r["player"]["id"], r["player"]["name"], r["progress"], r.get("video")]
        for r in fetch_records(demon_id)
        if not r["player"].get("banned")
    ]


# ---------------------------------------------------------------- Global Demonlist
def gl_get(params):
    d = get(f"{GL_BASE}/level/classic/get", params, missing_ok=True)
    lv = d.get("data") if isinstance(d, dict) else None
    if not isinstance(lv, dict) or lv.get("id") is None:
        return None
    ver = lv.get("verification") or {}
    return {
        "id": lv["id"], "name": lv.get("name"), "placement": lv.get("placement"), "level_id": lv.get("ingame_id"),
        "verifier": {"id": ver["user_id"], "name": ver.get("username") or "", "video": ver.get("video_url")}
        if ver.get("user_id") is not None else None,
    }


def gl_records(level_id):
    recs, offset = [], 0
    while True:
        d = get(f"{GL_BASE}/level/classic/record/list",
                {"level_id": level_id, "limit": GL_LIMIT, "offset": offset}, missing_ok=True)
        data = (d.get("data") if isinstance(d, dict) else None) or {}
        page = data.get("records") or []
        for r in page:
            u = r.get("user") or {}
            if u.get("id") is not None:
                recs.append([u["id"], u.get("username") or "", r.get("percent") or 0, r.get("video_url")])
        offset += len(page)
        total = data.get("total_count")
        if not page or len(page) < GL_LIMIT or (total is not None and offset >= total):
            break
    return recs


# ---------------------------------------------------------------- сопоставление игроков (links.json, fix.json)
def load_ext():
    fix = get(RAW + "fix.json", timeout=120)
    links = get(RAW + "links.json", timeout=180)
    if not isinstance(fix, dict) or not isinstance(links, dict):
        raise RuntimeError("links.json / fix.json имеют неожиданный формат")
    merge = {}
    for m in fix.get("merges") or []:
        for a in m.get("absorb") or []:
            merge[int(a["id"])] = int(m["keep"])

    def canon(g):
        seen = set()
        while g in merge and g not in seen:
            seen.add(g)
            g = merge[g]
        return g

    pc2key, names = {}, {}
    for k, v in links.items():
        ck = str(canon(int(k))) if k.isdigit() else k
        for pid in ((v.get("other_lists") or {}).get("pointercrate") or []):
            pc2key[str(pid)] = ck
        if ck == k or ck not in names:
            names[ck] = v.get("_name") or names.get(ck, "")
    key2pc = {}
    for pid, key in pc2key.items():
        if pid.isdigit():
            key2pc.setdefault(key, set()).add(int(pid))
    bad = {}
    for r in fix.get("removals") or []:
        if r.get("user") is None or not r.get("videos"):
            continue
        bad.setdefault(str(canon(int(r["user"]))), []).extend(r["videos"])
    return {"canon": canon, "pc2key": pc2key, "names": names, "key2pc": key2pc, "bad": bad}


# ---------------------------------------------------------------- YouTube
def youtube_id(url):
    m = re.search(r"(?:youtu\.be/|youtube\.com/(?:watch\?(?:[^#\s]*&)?v=|shorts/|live/|embed/|v/))([\w-]{11})", url or "")
    return m.group(1) if m else None


def yt_dates(ids, key, cache):
    """Дополняет cache (id -> ГГГГ-ММ-ДД). Видео, которых нет в cache или у которых дата пустая, спрашиваем заново."""
    todo = sorted({i for i in ids if i and not cache.get(i)})
    for start in range(0, len(todo), 50):
        part = todo[start:start + 50]
        r = session.get(YT_URL, params={"part": "snippet", "id": ",".join(part)},
                        headers={"X-goog-api-key": key}, timeout=30)
        try:
            body = r.json()
        except ValueError:
            body = {}
        if r.status_code != 200:
            msg = (body.get("error") or {}).get("message", "")
            raise RuntimeError(f"YouTube API отказал (HTTP {r.status_code}): {msg}")
        found = {v["id"]: v["snippet"]["publishedAt"][:10] for v in body.get("items", [])}
        for i in part:
            cache[i] = found.get(i, "")
    return len(todo)


def ingame_id(x):
    """Внутриигровой id как положительное число или None."""
    try:
        n = int(x)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


# ---------------------------------------------------------------- основной проход
def main():
    gl_top = int(os.environ.get("GL_TOP") or 500)
    yt_key = os.environ.get("YT_API_KEY", "").strip()
    failed = []

    log("Лист Pointercrate...")
    demons = listed_demons()
    log(f"  демонов: {len(demons)}")

    log("links.json и fix.json...")
    ext = load_ext()
    canon, pc2key = ext["canon"], ext["pc2key"]

    def key_pc(pid):    # ключ игрока по аккаунту Pointercrate
        return pc2key.get(str(pid)) or f"pc{pid}"

    def key_gl(uid):    # ключ игрока по аккаунту Global (с учётом слияний из fix.json)
        return str(canon(int(uid)))

    players = {}   # ключ -> {"name": ник с сайта, "pc": {id аккаунтов Pointercrate}}

    def reg(key, name, pc_id=None):
        p = players.setdefault(key, {"name": "", "pc": set()})
        if name and not p["name"]:
            p["name"] = name
        if pc_id is not None:
            p["pc"].add(int(pc_id))
        return key

    # уровни Global: первые gl_top мест + копии демонов Pointercrate (по внутриигровому id)
    log(f"Уровни Global (первые {gl_top} мест), потоков: {WORKERS}...")
    gl_levels = {}
    for pos, lv in zip(range(1, gl_top + 1), pmap(lambda p: gl_get({"placement": p}), range(1, gl_top + 1), "места")):
        if isinstance(lv, RuntimeError):
            log(f"  не получилось: место {pos}: {lv}")
            failed.append(f"Global: место {pos}")
        elif lv:
            gl_levels[lv["id"]] = lv
    have = {str(l["level_id"]) for l in gl_levels.values() if l["level_id"]}
    todo = [d for d in sorted(demons.values(), key=lambda x: x["position"])
            if d.get("level_id") and str(d["level_id"]) not in have]
    for d, lv in zip(todo, pmap(lambda d: gl_get({"ingame_id": d["level_id"]}), todo, "поиск копий")):
        if isinstance(lv, RuntimeError):
            log(f"  не получилось: {d['name']}: {lv}")
            failed.append(f"Global: {d['name']}")
        elif lv:
            gl_levels[lv["id"]] = lv
    log(f"  уровней Global: {len(gl_levels)}")

    # единый список уровней: ключ - внутриигровой id
    levels, by_ingame = {}, {}
    for d in sorted(demons.values(), key=lambda x: x["position"]):
        n = ingame_id(d.get("level_id"))
        lid = n if n is not None and n not in levels else -d["id"]
        v = d.get("verifier")
        levels[lid] = {
            "id": lid, "name": d["name"], "level_id": n,
            "pc": {"id": d["id"], "position": d["position"], "video": d.get("video"),
                   "verifier": {"key": reg(key_pc(v["id"]), v["name"], v["id"]), "name": v["name"]} if v else None},
            "gl": None,
        }
        if n is not None and lid == n:
            by_ingame[n] = lid
    for g in sorted(gl_levels.values(), key=lambda l: (l["placement"] is None, l["placement"] or 0, l["id"])):
        n = ingame_id(g.get("level_id"))
        lid = by_ingame.get(n) if n is not None else None
        if lid is not None and levels[lid]["gl"] is not None:
            lid = None   # у двух уровней Global один внутриигровой id - вторая копия получает запасной id
        if lid is None:
            lid = n if n is not None and n not in levels else -(GL_FALLBACK + g["id"])
            levels[lid] = {"id": lid, "name": g["name"], "level_id": n, "pc": None, "gl": None}
        v = g.get("verifier")
        levels[lid]["gl"] = {
            "id": g["id"], "placement": g["placement"],
            "verifier": {"key": reg(key_gl(v["id"]), v["name"]), "name": v["name"], "video": v.get("video")} if v else None,
        }
    n_both = sum(1 for l in levels.values() if l["pc"] and l["gl"])
    log(f"  уровней всего: {len(levels)} (на обоих листах: {n_both})")

    write_json("ext.json", {"bad": ext["bad"]})

    videos = set()
    for l in levels.values():
        if l["pc"]:
            videos.add(youtube_id(l["pc"]["video"]))
        if l["gl"] and l["gl"]["verifier"]:
            videos.add(youtube_id(l["gl"]["verifier"]["video"]))

    def old_part(lid, part):
        """Если запрос не удался - берём прошлую версию из файла."""
        recs = (read_json(os.path.join(DATA, f"levels/{lid}.json"), {}) or {}).get(part, [])
        for r in recs:   # игроки из старых рекордов в этом запуске не регистрировались - вернём их в список
            key = str(r[0])
            pc_id = int(key[2:]) if key.startswith("pc") and key[2:].isdigit() else None
            reg(key, (old_players.get(key) or [None])[0], pc_id)
        return recs

    old_players = read_json(os.path.join(DATA, "players.json"), {}) or {}

    rec_pc, rec_gl = {}, {}
    log("Рекорды Pointercrate...")
    pcl = sorted((l for l in levels.values() if l["pc"]), key=lambda l: l["pc"]["position"])
    for l, recs in zip(pcl, pmap(lambda l: pc_records(l["pc"]["id"]), pcl, "Pointercrate")):
        if isinstance(recs, RuntimeError):
            log(f"  не получилось: #{l['pc']['position']} {l['name']}: {recs}")
            failed.append(f"Pointercrate: {l['name']}")
            rec_pc[l["id"]] = old_part(l["id"], "pc")
        else:
            rec_pc[l["id"]] = [[reg(key_pc(pid), name, pid), progress, video] for pid, name, progress, video in recs]
        videos.update(youtube_id(r[2]) for r in rec_pc[l["id"]])

    log("Рекорды Global...")
    gll = sorted((l for l in levels.values() if l["gl"]), key=lambda l: l["gl"]["placement"] or 10 ** 9)
    for l, recs in zip(gll, pmap(lambda l: gl_records(l["gl"]["id"]), gll, "Global")):
        if isinstance(recs, RuntimeError):
            log(f"  не получилось: {l['name']}: {recs}")
            failed.append(f"Global: {l['name']}")
            rec_gl[l["id"]] = old_part(l["id"], "gl")
        else:
            rec_gl[l["id"]] = [[reg(key_gl(uid), name), percent, video] for uid, name, percent, video in recs]
        videos.update(youtube_id(r[2]) for r in rec_gl[l["id"]])

    # файлы уровней
    keep = set()
    for lid in levels:
        pc_r, gl_r = rec_pc.get(lid, []), rec_gl.get(lid, [])
        if pc_r or gl_r:
            rel = f"levels/{lid}.json"
            keep.add(rel)
            write_json(rel, {"pc": pc_r, "gl": gl_r})
    folder = os.path.join(DATA, "levels")
    if os.path.isdir(folder):
        for name in os.listdir(folder):      # лишние файлы (уровни, которые ушли из листа)
            if f"levels/{name}" not in keep:
                os.remove(os.path.join(folder, name))
    write_json("levels.json", {str(lid): levels[lid] for lid in sorted(levels)})

    # игроки: ник из links.json (если есть), иначе с сайта; аккаунты Pointercrate - из links.json + увиденные в рекордах
    out_players = {}
    for key, p in players.items():
        pcs = sorted(p["pc"] | ext["key2pc"].get(key, set()))
        out_players[key] = [ext["names"].get(key) or p["name"] or key, pcs]
    write_json("players.json", out_players)
    log(f"  игроков: {len(out_players)}")

    # файлы игроков (для вкладки «Игроки»): все уровни, на которых у игрока есть рекорд. Число игрока - как в backend.js (playerNum)
    def player_num(key):
        if key.isdigit():
            return int(key)
        if key not in out_players:   # неизвестный ключ - пропускаем, а не падаем
            return None
        pcs = out_players[key][1]
        return -min(pcs) if pcs else None

    best = {}   # число игрока -> {id уровня: [процент, видео]}

    def put_level(key, lid, percent, video):
        pid = player_num(key)
        if pid is None:
            return
        cur = best.setdefault(pid, {}).get(lid)
        if cur is None or (percent, bool(video)) > (cur[0], bool(cur[1])):
            best[pid][lid] = [percent, video]

    for lid, lv in levels.items():
        for key, percent, video in rec_pc.get(lid, []) + rec_gl.get(lid, []):
            put_level(key, lid, percent, video)
        if lv["pc"] and lv["pc"]["verifier"]:
            put_level(lv["pc"]["verifier"]["key"], lid, 101, lv["pc"]["video"])
        if lv["gl"] and lv["gl"]["verifier"]:
            put_level(lv["gl"]["verifier"]["key"], lid, 101, lv["gl"]["verifier"].get("video"))
    buckets = {}
    for pid, lvs in best.items():
        buckets.setdefault(abs(pid) % 64, {})[str(pid)] = sorted([lid, v[0], v[1]] for lid, v in lvs.items())
    for n, content in buckets.items():
        write_json(f"pl/{n}.json", content)
    pl_dir = os.path.join(DATA, "pl")
    if os.path.isdir(pl_dir):
        for name in os.listdir(pl_dir):
            if not name.endswith(".json") or int(name[:-5]) not in buckets:
                os.remove(os.path.join(pl_dir, name))

    # прошлый формат (папки pc/, gl/ и два файла со списками уровней) больше не нужен
    for old in ("pc", "gl"):
        shutil.rmtree(os.path.join(DATA, old), ignore_errors=True)
    for old in ("demons.json", "gl_levels.json"):
        try:
            os.remove(os.path.join(DATA, old))
        except OSError:
            pass

    videos.discard(None)
    dates_path = os.path.join(DATA, "yt_dates.json")
    cache = read_json(dates_path, {})
    if not isinstance(cache, dict):
        cache = {}
    if yt_key:
        log(f"Даты видео: {len(videos)} видео...")
        try:
            asked = yt_dates(videos, yt_key, cache)
            log(f"  запрошено новых: {asked}")
        except RuntimeError as e:
            log(f"  {e}")
            failed.append("YouTube")
    else:
        log("YT_API_KEY не задан: даты видео не обновляются.")
    write_json("yt_dates.json", {v: cache.get(v, "") for v in sorted(videos) if v in cache})

    write_json("meta.json", {
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "gl_top": gl_top, "demons": len(demons), "gl_levels": len(gl_levels), "levels": len(levels),
        "players": len(out_players),
        "videos": len(videos), "videos_dated": sum(1 for v in videos if cache.get(v)),
        "failed": failed,
    })
    log("Готово." + (f" Не удалось: {len(failed)} (подробности выше)." if failed else ""))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        sys.exit(f"Остановлено: {e}")
