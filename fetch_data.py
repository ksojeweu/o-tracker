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

Что получается:
    data/meta.json        время обновления и счётчики
    data/demons.json      лист Pointercrate: позиция -> демон
    data/gl_levels.json   уровни Global (первые GL_TOP мест + все, что есть на Pointercrate)
    data/pc/<id>.json     рекорды демона Pointercrate  [[id игрока, ник, процент, видео], ...]
    data/gl/<id>.json     рекорды уровня Global        [[id игрока, ник, процент, видео], ...]
    data/yt_dates.json    id видео YouTube -> дата публикации (ГГГГ-ММ-ДД, "" если не удалось узнать)
    data/ext.json         сопоставление игроков (links.json + fix.json из gd-rating)

Разбор ответов сайтов - те же функции, что в pc_overlap.py, поэтому результат у них один и тот же.
"""
import json
import os
import re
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
    bad = {}
    for r in fix.get("removals") or []:
        if r.get("user") is None or not r.get("videos"):
            continue
        bad.setdefault(str(canon(int(r["user"]))), []).extend(r["videos"])
    return {"pc2key": pc2key, "names": names, "merge": {str(a): b for a, b in merge.items()}, "bad": bad}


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

    write_json("demons.json", {str(p): d for p, d in demons.items()})
    write_json("gl_levels.json", sorted(gl_levels.values(), key=lambda l: (l["placement"] is None, l["placement"] or 0, l["id"])))
    write_json("ext.json", ext)

    videos = set()
    for d in demons.values():
        videos.add(youtube_id(d.get("video")))
    for lv in gl_levels.values():
        videos.add(youtube_id((lv.get("verifier") or {}).get("video")))

    log("Рекорды Pointercrate...")
    keep_pc = set()
    dl = sorted(demons.values(), key=lambda x: x["position"])
    for d, recs in zip(dl, pmap(lambda d: pc_records(d["id"]), dl, "Pointercrate")):
        rel = f"pc/{d['id']}.json"
        keep_pc.add(rel)
        if isinstance(recs, RuntimeError):
            log(f"  не получилось: #{d['position']} {d['name']}: {recs}")
            failed.append(f"Pointercrate: {d['name']}")
            recs = read_json(os.path.join(DATA, rel), [])
        else:
            write_json(rel, recs)
        videos.update(youtube_id(r[3]) for r in recs)

    log("Рекорды Global...")
    keep_gl = set()
    ll = sorted(gl_levels.values(), key=lambda l: l["placement"] or 10 ** 9)
    for lv, recs in zip(ll, pmap(lambda l: gl_records(l["id"]), ll, "Global")):
        rel = f"gl/{lv['id']}.json"
        keep_gl.add(rel)
        if isinstance(recs, RuntimeError):
            log(f"  не получилось: {lv['name']}: {recs}")
            failed.append(f"Global: {lv['name']}")
            recs = read_json(os.path.join(DATA, rel), [])
        else:
            write_json(rel, recs)
        videos.update(youtube_id(r[3]) for r in recs)

    # лишние файлы (уровни, которые ушли из листа)
    for sub, keep in (("pc", keep_pc), ("gl", keep_gl)):
        folder = os.path.join(DATA, sub)
        if os.path.isdir(folder):
            for name in os.listdir(folder):
                if f"{sub}/{name}" not in keep:
                    os.remove(os.path.join(folder, name))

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
        "gl_top": gl_top, "demons": len(demons), "gl_levels": len(gl_levels),
        "videos": len(videos), "videos_dated": sum(1 for v in videos if cache.get(v)),
        "failed": failed,
    })
    log("Готово." + (f" Не удалось: {len(failed)} (подробности выше)." if failed else ""))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        sys.exit(f"Остановлено: {e}")
