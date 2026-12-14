/* core.js - общий код обеих страниц (Уровень и Игроки): состояние, модель мнений, граф выводов,
   события и отмена, панель пары, формы, источники/данные, синхронизация с GitHub.
   Подключается первым; страницы свои функции (renderLadder, renderPlayers ...) определяют сами. */
let DATA=null, OPS={}, SEL=null, saveTimer=null, dragId=null, filterQ='', PAIRSRC=null, TAB='sum';
let SORT=(()=>{try{return localStorage.getItem('pcSort')==='pos'?'pos':'cnt';}catch(e){return 'cnt';}})();   // как упорядочивать уровни с равным процентом: cnt - по числу мнений, pos - по позиции
let LASTEDIT=0, OPSV=null;   // LASTEDIT - время последней правки, OPSV - версия мнений с GitHub, которую мы показываем
let CMT=null, NOTE=null, popTimer=null, noteTimer=null;   // NOTE - игрок с открытым комментарием   // CMT - уровень, у которого открыто поле комментария
const $=s=>document.querySelector(s);
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

// профили игрока: Global Demonlist и/или Pointercrate (если есть оба - при клике предлагаем выбрать)
const profileLinks=p=>{
  const out=[];
  if(p.gl!=null) out.push({label:'Global Demonlist',url:`https://demonlist.org/profile/${encodeURIComponent(p.gl)}`});
  const pcs=p.pc||[];
  pcs.forEach(id=>out.push({label:pcs.length>1?`Pointercrate #${id}`:'Pointercrate',url:`https://pointercrate.com/demonlist/statsviewer?player=${encodeURIComponent(id)}`}));
  return out;
};
const profileLink=(p,text)=>{
  const ls=profileLinks(p); if(!ls.length) return esc(text);
  return `<a class="pf" data-pf="${p.id}" href="${esc(ls[0].url)}" target="_blank" rel="noopener noreferrer" title="${ls.length>1?'профиль: выберите Global или Pointercrate':'профиль на '+ls[0].label}">${esc(text)}</a>`;
};
function hidePf(){const m=$('#pfmenu');if(m)m.classList.add('hidden');}
// capture: срабатываем до перерисовки, пока ссылка ещё на месте
document.addEventListener('click',e=>{
  const a=e.target.closest&&e.target.closest('a.pf[data-pf]');
  if(a&&DATA){
    const p=DATA.players.find(x=>String(x.id)===a.dataset.pf), ls=p?profileLinks(p):[];
    if(ls.length>1){
      e.preventDefault();
      const m=$('#pfmenu'), r=a.getBoundingClientRect();
      m.innerHTML=ls.map(l=>`<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join('');
      m.style.left=Math.min(r.left,window.innerWidth-190)+'px'; m.style.top=(r.bottom+4)+'px';
      m.classList.remove('hidden'); return;
    }
  }
  if(!e.target.closest('#pfmenu')||e.target.closest('#pfmenu a')) hidePf();
},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape')hidePf();});

// закрываем выпадающий список по клику мимо и по Esc
function closeDd(){const d=$('#sort-dd');if(d){d.classList.remove('open');d.querySelector('.dd-list').classList.add('hidden');}}
document.addEventListener('click',e=>{const d=$('#sort-dd');if(d&&!d.contains(e.target))closeDd();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDd();});
/* ---------- выбор уровня из списка ---------- */
let PICK=null, LEVELS=[];   // PICK - поле, для которого открыт список
function closePick(){PICK=null;$('#lvlpick').classList.add('hidden');}
function paintLevels(){
  const q=$('#lvlq').value.trim().toLowerCase();
  const found=LEVELS.filter(l=>l.name.toLowerCase().includes(q)||String(l.pos).startsWith(q));
  $('#lvllist').innerHTML=found.map(l=>`<div class="dd-opt ${String(l.pos)===PICK?.value?'on':''}" data-v="${l.pos}">#${l.pos} ${esc(l.name)}</div>`).join('')
    ||'<p class="hint">ничего не найдено</p>';
}
async function openPick(inp,anchor){
  PICK=inp; LEVELS=[];
  const box=$('#lvlpick'), r=anchor.getBoundingClientRect(), src=POS_SRC;
  box.style.left=Math.max(8,Math.min(r.left,window.innerWidth-310))+'px'; box.style.top=(r.bottom+6)+'px';
  box.classList.remove('hidden');
  $('#lvlq').value=''; $('#lvllist').innerHTML='<p class="hint">загружаю...</p>';
  $('#lvlhint').textContent=src==='gl'?'Первая загрузка списка GL занимает некоторое время.':'';
  const res=await api('/api/levels?src='+src);      // список берём из data/
  if(PICK!==inp||POS_SRC!==src) return;             // пока ждали, список закрыли или переключили
  if(res.error){$('#lvllist').innerHTML=`<p class="hint">${esc(res.error)}</p>`;return;}
  $('#lvlhint').textContent=''; LEVELS=res.levels; paintLevels();
  $('#lvllist .on')?.scrollIntoView({block:'nearest'});
}
$('#lvlq').oninput=paintLevels;
$('#lvllist').onclick=e=>{const o=e.target.closest('.dd-opt');if(!o||!PICK)return;PICK.value=o.dataset.v;closePick();renderLadder();scheduleLoad();};
document.addEventListener('click',e=>{if(PICK&&!e.target.closest('#lvlpick,[data-pick]'))closePick();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closePick();});

/* ---------- модель ---------- */
// Все мнения - события (см. backend.js): EVS = {id: событие}. Событие: {id, p: игрок, k: gt|eq|cm|rm|ex, a, b, c: комментарий,
// d: дата и время мнения, from: источник (см. FROM), fromText: пояснение к «другое», s: m (вручную) | y (из YouTube), v: ссылка, x: цитата, ok: подтверждено, off: отозвано, t: создано, _t: изменено}.
// gt - «a сложнее b», eq - «a и b равны», cm - комментарий к уровню a, rm - рекорд на уровне a убран, ex - игрок вычеркнут из цели a.
// События не удаляются: отозванное помечается off, поэтому история видна целиком. Мнения из описаний YouTube подмешиваются как «виртуальные».
let EVS={}, EVV=0, CAT=null, CATSRC=null, YT=null;
let PV=(()=>{try{return localStorage.getItem('pcView')==='1';}catch(e){return false;}})();   // просмотр (вкладка «Уровень»): вкл - действуют все мнения по приоритету, выкл - только с галочкой. Ничего не сохраняется в мнениях
const MODEL=new Map();          // кеш: id игрока -> разобранные мнения (сбрасывается при любой правке)
const tid=()=>DATA.target.id;
const lvl=id=>id===tid()?DATA.target:DATA.levels[id];
const pos=id=>lvl(id).pos;
const lname=id=>`#${pos(id)} ${lvl(id).name}`;
const pkey=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`;
const today=()=>new Date().toISOString().slice(0,10);
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const getNote=p=>(OPS.players||{})[p.id]||'';   // комментарий об игроке, общий для всех целей
const safeUrl=u=>/^https?:\/\/[^\s]+$/i.test(u||'')?u:null;
const vurl=(p,id)=>safeUrl(id===tid()?p.video:(p.videos||{})[id]);
const progOf=(p,id)=>{const v=(p.progs||{})[id];return v!=null&&v<100?v:null;};   // прогресс, если не 100%
const pgs=v=>v!=null?` (${v}%)`:'';
// позиция уровня для «как в листе»: из данных загрузки или из каталога всех уровней
const dpos=id=>{const l=DATA&&(id===DATA.target.id?DATA.target:DATA.levels[id]);if(l)return l.pos;const c=CAT&&CAT[id];return c&&c[1]!=null?c[1]:1e9;};
const dname=id=>{const l=DATA&&(id===DATA.target.id?DATA.target:DATA.levels[id]);if(l)return `#${l.pos} ${l.name}`;const c=CAT&&CAT[id];return c?`${c[1]!=null?'#'+c[1]+' ':''}${c[0]}`:'уровень '+id;};

// Два уровня с одним названием (например два Deimos): если у игрока пройдены оба, берём ближайший по месту к тому,
// с чем сравнивают. Если у второго уровня нет места в топе - ближайший к остальным уровням из того же видео.
// Ошиблось - выбор меняется в подробностях мнения (событие k:'dp': «в этом видео под этим названием вот этот уровень»).
let NAMEIDX=null, NAMEIDXSRC=null;
function sameName(id){
  if(!CAT) return [id];
  if(NAMEIDXSRC!==CAT){NAMEIDX=new Map();for(const [i,c] of Object.entries(CAT)){const k=String(c[0]).trim().toLowerCase();if(!NAMEIDX.has(k))NAMEIDX.set(k,[]);NAMEIDX.get(k).push(+i);}NAMEIDXSRC=CAT;}
  const c=CAT[id]; return c?NAMEIDX.get(String(c[0]).trim().toLowerCase())||[id]:[id];
}
function ownLevels(pid){
  const s=new Set(((typeof PLV!=='undefined'&&PLV[+pid])||[]).map(x=>x[0]));
  const p=DATA&&(DATA.players||[]).find(p=>String(p.id)===String(pid)); if(p) for(const l of p.levels||[]) s.add(l);
  return s;
}
const posOf=id=>{const c=CAT&&CAT[id];return c&&c[1]!=null?c[1]:null;};
const nameKey=id=>String((CAT&&CAT[id]||[''])[0]).trim().toLowerCase();
// все пройденные игроком уровни с таким же названием (если он один - выбирать не из чего)
const twins=(pid,id,own=ownLevels(pid))=>{const c=sameName(id).filter(x=>own.has(x));return c.length>1?c:[id];};
const dpId=(pid,v,id)=>`dp:${pid}:${v}:${nameKey(id)}`;
// уровень, выбранный вручную для этого видео (или тот же id, если не выбирали)
function chosen(pid,v,id){const e=EVS[dpId(pid,v,id)];return e&&!e.off&&sameName(id).includes(e.a)?e.a:id;}
function fixDup(pid,a,b,k,own,ref){
  const ca=twins(pid,a,own), cb=twins(pid,b,own);
  if(ca.length<2&&cb.length<2) return [a,b];
  const same=nameKey(a)===nameKey(b);
  let best=null;
  for(const x of ca) for(const y of cb){
    if(x===y) continue;
    const px=posOf(x), py=posOf(y);
    if(same&&k==='gt'&&(px??1e9)>=(py??1e9)) continue;   // «Deimos сложнее Deimos»: сложный тот, что выше
    // расстояние по топу; если у одного места нет, меряем от второго до «соседей по видео»
    const sc=px!=null&&py!=null?Math.abs(px-py):ref!=null?Math.abs((px??py??1e9)-ref):(px??py??1e9);
    if(!best||sc<best.sc) best={x,y,sc};
  }
  return best?[best.x,best.y]:[a,b];
}
function ytEvs(pid){   // мнения из описаний видео -> виртуальные события
  const rows=(YT&&YT.by.get(String(pid)))||[], own=ownLevels(pid), near=new Map();
  for(const r of rows){   // места «однозначных» уровней каждого видео
    let l=near.get(r.video); if(!l) near.set(r.video,l=[]);
    for(const id of [r.level_id,r.other_id,r.video_level]) if(id!=null&&posOf(id)!=null&&twins(pid,id,own).length<2) l.push(posOf(id));
  }
  for(const l of near.values()) l.sort((x,y)=>x-y);
  const mid=v=>{const l=near.get(v);return l&&l.length?l[l.length>>1]:null;};   // медиана - «середина» списка
  return rows.filter(r=>r.verdict==='harder'||r.verdict==='equal').map(r=>{const k=r.verdict==='equal'?'eq':'gt';
    const v=String(r.video||'').slice(-11);
    let [la,lb]=fixDup(pid,r.level_id,r.other_id,k,own,mid(r.video));
    const ha=chosen(pid,v,la), hb=chosen(pid,v,lb); if(ha!==hb){la=ha;lb=hb;}
    return {id:`y:${pid}:${v}:${la}:${lb}:${k}`,
      p:pid,k,a:la,b:lb,d:r.date,s:'y',v:/^[\w-]{11}$/.test(r.video||'')?'https://youtu.be/'+r.video:r.video,vl:r.video_level,x:r.text,src:r.source,virtual:true,t:0,_t:0};});
}
/* ---------- отключение списков из YouTube ---------- */
// Настройка - это тоже событие (k:'nl'), поэтому сохраняется и синхронизируется вместе с мнениями.
// v - id видео или '*' (все списки игрока). Мнения с ✓ остаются: вы подтвердили их сами.
const vidOf=e=>String(e.v||'').slice(-11);
const nlId=(pid,v)=>`nl:${pid}:${v}`;
const listOff=(pid,v)=>{const e=EVS[nlId(pid,v)];return !!e&&!e.off;};
const setListOff=(pid,v,on)=>putEv({id:nlId(pid,v),p:pid,k:'nl',a:0,c:v,d:today(),s:'m',off:!on});
const bannedList=(pid,e)=>e.src==='список'&&(listOff(pid,'*')||listOff(pid,vidOf(e)));
let NLOPEN=false;   // раскрыт ли блок «Списки из YouTube»
const ic=(d,w=14)=>`<svg width="${w}" height="${w}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const I_X='M4 4l8 8M12 4l-8 8', I_UNDO='M6 3L3 6l3 3M3 6h6.5a3.5 3.5 0 010 7H7', I_PLAY='M5 3.5v9l7-4.5z', I_PRI='M3 13V9.5M8 13V5.5M13 13V2',
  I_GEAR='M6.8 1.5h2.4l.4 1.9 1.3.7 1.8-.6 1.2 2.1-1.4 1.3v1.5l1.4 1.3-1.2 2.1-1.8-.6-1.3.7-.4 1.9H6.8l-.4-1.9-1.3-.7-1.8.6-1.2-2.1 1.4-1.3V6.900L2.1 5.600l1.2-2.1 1.8.6 1.3-.7zM8 5.900a2.1 2.1 0 100 4.2 2.1 2.1 0 000-4.2z';
// уровни одного списка от сложного к лёгкому: порядок восстанавливается из пар «сложнее» и «равны»
function listOrder(evs){
  const par=new Map(), find=x=>{if(!par.has(x))par.set(x,x); while(par.get(x)!==x)x=par.get(x); return x;};
  for(const e of evs){const a=find(e.a), b=find(e.b); if(e.k==='eq'&&a!==b) par.set(b,a);}
  const G=new Map();   // группа равных -> {ids, out, deg}
  for(const id of [...par.keys()]){const r=find(id); if(!G.has(r))G.set(r,{ids:[],out:new Set(),deg:0}); G.get(r).ids.push(id);}
  for(const e of evs) if(e.k==='gt'){const a=find(e.a), b=find(e.b); if(a!==b&&!G.get(a).out.has(b)){G.get(a).out.add(b);G.get(b).deg++;}}
  const top=g=>Math.min(...g.ids.map(dpos)), res=[], left=new Set(G.values());
  while(left.size){   // если пары противоречат друг другу (круг), берём верхний по листу
    const free=[...left].filter(g=>!g.deg), g=(free.length?free:[...left]).sort((x,y)=>top(x)-top(y))[0];
    left.delete(g); for(const k of g.out) G.get(k).deg--;
    g.ids.sort((x,y)=>dpos(x)-dpos(y)).forEach((id,i)=>res.push({id,eq:i>0}));
  }
  return res;
}
const NLX=new Set();   // развёрнутые списки: «игрок:видео»
function ytLists(pid){
  const by=new Map();
  for(const e of ytEvs(pid)) if(e.src==='список'){const v=vidOf(e); if(!by.has(v)) by.set(v,{e,evs:[]}); by.get(v).evs.push(e);}
  const all=listOff(pid,'*');
  const html=[...by].sort((a,b)=>String(b[1].e.d).localeCompare(String(a[1].e.d))).map(([v,{e,evs}])=>{
    const lv=listOrder(evs), n=lv.length, off=all||listOff(pid,v), open=NLX.has(pid+':'+v);
    const li=(x,i)=>`<li class="${i&&i<n-1?'mid':''}${x.id===e.vl?' own':''}"><i>${x.eq?'=':i+1}</i><span>${esc(dname(x.id))}</span></li>`;
    const more=n>2?`<li class="more"><button type="button" data-more="${esc(pid+':'+v)}" title="показать или скрыть весь список (уровней: ${n})">⋯</button></li>`:'';
    return `<section class="yl${off?' off':''}${open?' open':''}" data-v="${esc(v)}"><header><time>${esc(fmtD(e.d))}</time>
      ${safeUrl(e.v)?`<a class="ibtn" href="${esc(e.v)}" target="_blank" rel="noopener noreferrer" title="открыть видео${e.vl!=null?': '+esc(dname(e.vl)):''}">${ic(I_PLAY,12)}</a>`:''}
      <button type="button" class="ibtn end" data-nl="${esc(v)}" ${all?'disabled':''} title="${off?'включить этот список':'отключить этот список'}">${ic(off?I_UNDO:I_X,12)}</button></header>
      <ol>${lv.map((x,i)=>li(x,i)+(i===0?more:'')).join('')}</ol></section>`;}).join('');
  const allBtn=by.size?`<button type="button" class="ibtn big" data-nl="*" title="${all?'включить все списки игрока':'отключить все списки игрока'}">${ic(all?I_UNDO:I_X,16)}</button>`:'';
  return {n:by.size,all,allBtn,html};
}
function toggleList(b){   // «⋯»: развернуть или свернуть список
  const k=b.dataset.more, open=b.closest('.yl').classList.toggle('open'); open?NLX.add(k):NLX.delete(k);
}
function listBlock(pid){
  const L=ytLists(pid); if(!L.n) return '';
  return `<details class="nlbox" data-p="${pid}" ${NLOPEN?'open':''}><summary>Списки из YouTube: ${L.n}${L.all?' (все отключены)':''}</summary>
    <div class="nlpop"><div class="shead"><span>Списки</span>${L.allBtn}</div>${L.html}</div></details>`;
}
function bindListBlock(root){
  const box=root.querySelector('.nlbox'); if(!box) return;
  const pid=+box.dataset.p;
  box.ontoggle=()=>{NLOPEN=box.open;};
  box.onclick=e=>{const m=e.target.closest('button[data-more]'); if(m) return toggleList(m);
    const b=e.target.closest('button[data-nl]'); if(!b) return; NLOPEN=true; setListOff(pid,b.dataset.nl,!listOff(pid,b.dataset.nl));};
}
const isRel=e=>e.k==='gt'||e.k==='eq';   // мнение о паре уровней (старые «?» сюда не попадают)
const verdictOf=e=>e.k==='eq'?`${Math.min(e.a,e.b)}=${Math.max(e.a,e.b)}`:`${e.a}>${e.b}`;

/* ---------- ПРИОРИТЕТЫ: все числа только здесь ---------- */
const PRI={ok:100, manual:90, ytOld:40, ytNew:60};
// Выведенное по цепочке:
//   только «сложнее» - сила самого слабого звена;
//   с равенством: всё ручное - 70, есть хоть одно мнение из YouTube - 30.
// Из этого следует: прямое мнение уступает цепочке «сложнее» и ручной цепочке, но сильнее цепочки «равенство + YouTube».
const isHand=e=>e.s==='m'||!!e.ok;   // ручное или лично подтверждённое галочкой
function priOf(e,range){
  if(e.pr!=null) return e.pr;   // приоритет, вписанный вручную
  if(e.ok) return PRI.ok;
  if(e.s==='m') return PRI.manual;
  const t=Date.parse(e.d)||range.min;
  return range.max>range.min?PRI.ytOld+(PRI.ytNew-PRI.ytOld)*(t-range.min)/(range.max-range.min):PRI.ytNew;
}
// какое из двух мнений сильнее: приоритет, затем дата и время, затем когда записано
const cmpEv=(x,y)=>y.pri-x.pri||String(y.d||'').localeCompare(String(x.d||''))||(y.t||0)-(x.t||0)||String(x.id).localeCompare(String(y.id));

/* ---------- граф выводов ---------- */
// По дуге «a -> b» идём от более сложного (или равного) к более простому (или равному).
function addArc(G,from,to,e){let l=G.adj.get(from);if(!l)G.adj.set(from,l=[]);l.push({to,e});}
function addLink(G,e){addArc(G,e.a,e.b,e); if(e.k==='eq') addArc(G,e.b,e.a,e);}
function dropLink(G,e){for(const k of [e.a,e.b]){const l=G.adj.get(k); if(l) G.adj.set(k,l.filter(x=>x.e!==e));}}
// цепочка от from до to (список мнений) или null. strict: в цепочке есть хотя бы одно «сложнее»; ok(e): какие мнения можно брать
function findPath(G,from,to,strict,ok){
  const start={n:from,gt:false,prev:null,e:null}, seen=new Set([from+':0']), q=[start];
  for(let i=0;i<q.length;i++){
    const c=q[i];
    if(c.n===to&&(!strict||c.gt)&&c.prev){const path=[];for(let x=c;x.prev;x=x.prev)path.push(x.e);return path;}
    for(const {to:n,e} of G.adj.get(c.n)||[]){
      if(ok&&!ok(e)) continue;
      const gt=c.gt||e.k==='gt', key=n+':'+(gt?1:0);
      if(!seen.has(key)){seen.add(key);q.push({n,gt,prev:c,e});}
    }
  }
  return null;
}
// на сколько шагов «сложнее» уровни отстоят от from (up - вверх, к более сложным); равные шагом не считаются
function chainDist(G,from,up){
  let adj=G.adj;
  if(up){adj=new Map(); for(const [n,l] of G.adj) for(const {to,e} of l){if(!adj.has(to)) adj.set(to,[]); adj.get(to).push({to:n,e});}}
  const dist=new Map([[from,0]]), q=[from];
  while(q.length){
    const n=q.shift();
    for(const {to,e} of adj.get(n)||[]){
      const w=e.k==='eq'?0:1, v=dist.get(n)+w;
      if(!dist.has(to)||v<dist.get(to)){dist.set(to,v); w?q.push(to):q.unshift(to);}
    }
  }
  return dist;
}
// берём мнения от сильных к слабым; противоречащее уже принятым не участвует в выводах (попадает в rejected)
function solve(list){
  const G={adj:new Map(),rejected:new Set()};
  for(const e of list){
    const against=ok=>e.k==='gt'?findPath(G,e.b,e.a,false,ok):findPath(G,e.a,e.b,true,ok)||findPath(G,e.b,e.a,true,ok);
    if(against(x=>x.k==='gt')||against(isHand)){G.rejected.add(e.id);continue;}
    for(let p;(p=against());){   // остались только цепочки «равенство + YouTube»: прямое мнение сильнее, рвём слабое звено
      const weak=p.reduce((a,b)=>cmpEv(a,b)>0?a:b);
      dropLink(G,weak); G.rejected.add(weak.id);
    }
    addLink(G,e);
  }
  return G;
}

function model(pid){
  let m=MODEL.get(pid); if(m) return m;
  m=buildModel(pid,null); MODEL.set(pid,m); return m;
}
// T - момент времени (мс) для «машины времени»: мнения позже T и мнения об ещё не пройденных к T уровнях не учитываются
// (свежесть мнений из YouTube и приоритеты тоже считаются только по тому, что было к T). null - сейчас.
function buildModel(pid,T){
  const evs=[], have=new Set();
  const yt=ytEvs(pid), banned=new Set(yt.filter(e=>bannedList(pid,e)).map(e=>e.id));
  const sameOp=e=>`${vidOf(e)}|${nameKey(e.a)}|${nameKey(e.b)}|${e.k}`;   // одна и та же фраза из одного видео
  for(let e of Object.values(EVS)) if(!e.del&&e.p===pid&&(e.ok||!banned.has(e.id))){
    have.add(e.id);
    if(e.s==='y'&&e.v&&(e.k==='gt'||e.k==='eq')){
      const a=chosen(pid,vidOf(e),e.a), b=chosen(pid,vidOf(e),e.b); if(a!==b) e={...e,a,b};
      if(CAT) have.add(sameOp(e));
    }
    evs.push(e);
  }
  for(const e of yt) if(!have.has(e.id)&&!(CAT&&have.has(sameOp(e)))&&!banned.has(e.id)) evs.push(e);   // принятое (подтверждённое/отозванное) мнение заменяет виртуальное
  if(T!=null){   // машина времени: оставляем только мнения, которые уже были и об уже пройденных уровнях
    const vf=tmInfo(pid).vf;
    for(let i=evs.length;i--;){const e=evs[i]; if(!isRel(e)) continue; const t=Date.parse(e.d); if(!(t<=T&&vf.get(e.a)<=T&&vf.get(e.b)<=T)) evs.splice(i,1);}
  }
  const range={min:Infinity,max:-Infinity};   // самое старое и самое новое мнение игрока из YouTube
  for(const e of evs) if(e.s==='y'&&isRel(e)){const t=Date.parse(e.d); if(t){range.min=Math.min(range.min,t);range.max=Math.max(range.max,t);}}
  const pairs=new Map(), latest=(cur,e)=>!cur||(e._t||0)>(cur._t||0)?e:cur, cmE=new Map(), rmE=new Map(), exE=new Map(), dtE=new Map();
  for(const e of evs){
    if(isRel(e)){const k=pkey(e.a,e.b);let g=pairs.get(k);if(!g)pairs.set(k,g={a:Math.min(e.a,e.b),b:Math.max(e.a,e.b),all:[]});g.all.push({...e,pri:priOf(e,range)});}
    else if(e.k==='cm') cmE.set(e.a,latest(cmE.get(e.a),e));
    else if(e.k==='rm') rmE.set(e.a,latest(rmE.get(e.a),e));
    else if(e.k==='ex') exE.set(e.a,latest(exE.get(e.a),e));
    else if(e.k==='dt') dtE.set(e.a,latest(dtE.get(e.a),e));
  }
  const rm=new Set(), ex=new Set(), cmt=new Map();
  for(const [l,e] of rmE) if(!e.off) rm.add(l);
  for(const [l,e] of exE) if(!e.off) ex.add(l);
  for(const [l,e] of cmE) if(!e.off&&String(e.c||'').trim()) cmt.set(l,e.c);
  const eff=[];
  for(const g of pairs.values()){
    g.all.sort((x,y)=>String(y.d||'').localeCompare(String(x.d||''))||(y.t||0)-(x.t||0));   // от новых к старым
    const live=g.all.filter(e=>!e.off).sort(cmpEv);
    g.eff=live[0]||null;
    g.changed=new Set(live.map(verdictOf)).size>1;   // про пару говорили разное: передумал или врёт
    g.twoOk=new Set(live.filter(e=>e.ok).map(verdictOf)).size>1;   // две противоположные галочки
    const e=g.eff;
    g.newer=!!(e&&e.ok&&live.some(x=>!x.ok&&verdictOf(x)!==verdictOf(e)&&String(x.d||'')>String(e.d||'')));   // есть новое, не принятое
    if(e) eff.push(e);
  }
  eff.sort(cmpEv);
  const all=solve(eff), ok=solve(eff.filter(e=>e.ok));
  for(const g of pairs.values()) g.bad=!!g.eff&&(g.twoOk||all.rejected.has(g.eff.id));
  const dt=new Map(); for(const [l,e] of dtE) if(!e.off) dt.set(l,e.d);
  return {pairs,cmt,rm,ex,dt,all,ok};
}
// отношение уровня L к уровню T по графу: 'up' - L сложнее, 'down' - легче, 'eq' - равны, null - неизвестно
function relCore(G,T,L){
  if(findPath(G,L,T,true)) return 'up';
  if(findPath(G,T,L,true)) return 'down';
  return findPath(G,L,T,false)?'eq':null;
}
// Итоги: считаются только подтверждённые мнения (✓), остальные показываются зачёркнутыми. Порядок листа не подставляется
const confRel=(p,l,real)=>relCore(model(p.id)[PV&&!real?'all':'ok'],tid(),l);   // real: только настоящие галочки, без режима «просмотр»
function rel(p,l){
  if(model(p.id).rm.has(l)) return 'x';
  return confRel(p,l)||relAll(p,l)||'unk';
}
// отношение по всем мнениям (с галочкой и без)
const relAll=(p,l)=>relCore(model(p.id).all,tid(),l);
const isConf=(p,l,real)=>confRel(p,l,real)!==null;
const isRm=(p,l)=>model(p.id).rm.has(l);
const isEx=p=>model(p.id).ex.has(tid());
function getCmt(p,l){
  const m=model(p.id), g=m.pairs.get(pkey(tid(),l)), a=g&&g.eff&&g.eff.c?g.eff.c:'', b=m.cmt.get(l)||'';
  return [a,b].filter(Boolean).join('\n');
}
// пометки у игрока в списке «Мнения»
function badges(p){
  const m=model(p.id), T=tid(); let man=0, conf=0, warn=0;
  for(const l of p.levels){
    const g=m.pairs.get(pkey(T,l)); if(!g||!g.eff) continue;
    if(g.eff.s==='m') man++; if(g.eff.ok) conf++; if(g.changed||g.bad) warn++;
  }
  return {man,conf,warn,rm:[...m.rm].filter(l=>p.levels.includes(l)).length};
}

// --- правки: каждая - новое событие, старые остаются в истории
const dbCopy=e=>{const {virtual,src,pri,...r}=e;return r;};
let evTimer=null, evPending={};
function flushEvs(){
  const out=evPending; evPending={}; clearTimeout(evTimer); evTimer=null;
  if(!Object.keys(out).length) return Promise.resolve();
  return api('/api/events',{events:out}).then(()=>{$('#status').textContent='мнения сохранены';$('#status').className='';});
}
function putEvs(list,quiet){   // quiet: перерисовать только «Итоги» (чтобы не терять курсор в поле комментария)
  const now=Date.now();
  remember(list,quiet);
  list.forEach((ev,i)=>{
    const e={...ev,_t:now+i}; if(!e.id) e.id=uid(); if(!e.t) e.t=now;
    EVS[e.id]=e; evPending[e.id]=e;
  });
  EVV++; MODEL.clear(); LASTEDIT=now;
  $('#status').textContent='сохраняю...'; $('#status').className='';
  clearTimeout(evTimer); evTimer=setTimeout(flushEvs,quiet?400:50);
  if(quiet) renderSummary(); else renderAll();
}
const putEv=(ev,quiet)=>putEvs([ev],quiet);
// отмена: перед каждой правкой запоминаем, как событие выглядело раньше (null - его ещё не было)
const UNDO=[]; let undoing=false;
function remember(list,quiet){
  if(undoing) return;
  const step=list.map(e=>({id:e.id,prev:e.id&&EVS[e.id]?{...EVS[e.id]}:null,ev:e}));
  const last=UNDO[UNDO.length-1];
  // комментарий сохраняется на каждую букву: весь набор - один шаг отмены
  if(quiet&&last&&last.length===1&&step.length===1&&last[0].id===step[0].id) return;
  for(const x of step) if(!x.id) x.id=x.ev.id=uid();
  UNDO.push(step); if(UNDO.length>100) UNDO.shift();
}
function undo(){
  const step=UNDO.pop(), st=$('#status');
  if(!step){st.textContent='отменять нечего';return;}
  if(step.pos){   // отменяем перемещение на карте
    MAPPOS[step.pid]=step.pos; try{localStorage.setItem('pcMap:'+step.pid,JSON.stringify(step.pos));}catch(e){}
    if(TAB==='pl') renderPlayers();
    st.textContent='отменено'; return;
  }
  undoing=true;
  // нового события раньше не было: помечаем удалённым, чтобы удаление дошло и до GitHub
  putEvs(step.map(x=>x.prev?{...x.prev}:{...EVS[x.id],off:true,del:true}));
  undoing=false;
  st.textContent='отменено';
}
window.addEventListener('keydown',e=>{
  if(!(e.ctrlKey||e.metaKey)||e.shiftKey||e.altKey||e.code!=='KeyZ') return;
  const t=e.target;
  if($('#ask')||t.tagName==='TEXTAREA'||(t.tagName==='INPUT'&&!['checkbox','radio','button','date'].includes(t.type))) return;   // в поле ввода работает обычная отмена текста
  e.preventDefault(); undo();
});
function addStmt(pid,{kind,a,b,date,from,fromText,c,v,ok}){   // новое ручное мнение о паре
  putEv(newStmt(pid,kind,a,b,{date,from,fromText,c,v,ok}));
}
const newStmt=(pid,kind,a,b,{date,from,fromText,c,v,ok})=>({p:pid,k:kind,a,b,d:date,from,...(from==='other'?{fromText:fromText.trim()}:{}),s:'m',
  ...(c&&c.trim()?{c:c.trim()}:{}),...(safeUrl((v||'').trim())?{v:v.trim()}:{}),ok:!!ok});
function setOk(pid,a,b,on){   // галочка: подтвердить существующее мнение о паре (или снять подтверждение)
  const g=model(pid).pairs.get(pkey(a,b)), e=g&&g.eff;
  if(e) putEv({...dbCopy(e),ok:on});
}
const setOff=(e,on)=>putEv({...dbCopy(e),off:on});   // отозвать мнение (или вернуть)
function setCm(pid,l,text){putEv({id:`cm:${pid}:${l}`,p:pid,k:'cm',a:l,c:text,d:today(),s:'m',off:!text.trim()},true);}
const setRm=(pid,l,on)=>putEv({id:`rm:${pid}:${l}`,p:pid,k:'rm',a:l,d:today(),s:'m',off:!on});
const setEx=(pid,T,on)=>putEv({id:`ex:${pid}:${T}`,p:pid,k:'ex',a:T,d:today(),s:'m',off:!on});
const setDt=(pid,l,d)=>putEv({id:`dt:${pid}:${l}`,p:pid,k:'dt',a:l,d:d||today(),s:'m',off:!d});   // ручная дата прохождения
const removeRecord=(p,l)=>{hidePop();setRm(p.id,l,true);};
function setNote(p,text){
  OPS.players??={}; OPS.players_t??={}; LASTEDIT=Date.now();
  OPS.players_t[p.id]=Date.now();
  if(text.trim()) OPS.players[p.id]=text; else delete OPS.players[p.id];
  clearTimeout(noteTimer);
  noteTimer=setTimeout(async()=>{
    await api('/api/opinions',{key:'players',opinions:OPS.players,times:OPS.players_t});
    $('#status').textContent='комментарий сохранён';
  },300);
  renderSummary();
}
// мнения из описаний YouTube (файл yt_opinions.json из приватного репозитория): игрок -> список мнений
async function ensureYt(force){
  if(YT&&!force) return YT;
  const r=await api('/api/ytops'+(force?'?force=1':'')), by=new Map();
  for(const row of r.rows||[]) if(row.player_id!=null&&row.verdict!=='?'){const k=String(row.player_id); if(!by.has(k)) by.set(k,[]); by.get(k).push(row);}
  const res={by,note:r.error||r.note||'',n:(r.rows||[]).length};   // n - сколько строк в файле, вместе с неясными
  if(res.n){YT=res;MODEL.clear();}   // пустой результат не запоминаем: при следующем открытии попробуем снова
  return res;
}
async function ensureCat(){
  if(CAT&&CATSRC===POS_SRC) return;
  const r=await api('/api/catalog?src='+POS_SRC);
  if(r.error) throw new Error(r.error);
  CAT=r.levels; CATSRC=POS_SRC;
}




/* ---------- состояние, которое читает общий код, а живёт оно на странице «Игроки» ---------- */
let PLSEL=null, plQ='', PLSEARCH=[], MAPSEL=null, PLJUMP=false;
const MAPPOS={};
const FOLD=(()=>{try{return JSON.parse(localStorage.getItem('pcFold'))||{};}catch(e){return {};}})();
let NEWLS=null, NEWOP=null;

/* ---------- заглушки: настоящие версии определяет страница (если они ей нужны) ---------- */
function renderLadder(){}
function renderSummary(){}
function renderOpinions(){}
function renderPbar(){}
function renderPlayers(){}
function hidePop(){}
function openInPlayers(pid,opt){}
function renderAll(){renderLadder();renderSummary();renderOpinions();renderPlayers();}

/* ---------- панель одной пары уровней (общая для вкладок «Мнения» и «Игроки») ---------- */
const relLabel=(e,nm)=>e.k==='eq'?`${nm(e.a)} равен ${nm(e.b)}`:`${nm(e.a)} сложнее ${nm(e.b)}`;
const findEv=(pid,id)=>{for(const g of model(pid).pairs.values()) for(const e of g.all) if(e.id===id) return e;return null;};
// источники ручного мнения и их цвета
const FROM={ytd:['описание ютуба','#e5484d'],ds:['лс в дискорде','#5865d8'],tg:['лс в тг','#54b8f0'],pl:['плейлист в ютубе','#f2c31b'],pros:['взято из DL Pros','#ffffff'],other:['другое','#30a46c']};
const sdot=k=>`<i class="sdot" style="background:${FROM[k][1]}"></i>`;
// «29.11.2024» или «29112024» -> «2024-11-29»; пусто -> ''; ошибка -> null
const parseDmy=v=>{
  if(!v.trim()) return '';
  const m=v.trim().match(/^(\d{1,2})[.\/ -](\d{1,2})[.\/ -](\d{4})$/)||v.trim().match(/^(\d\d)(\d\d)(\d{4})$/);
  if(!m) return null;
  const iso=`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`, d=new Date(iso);
  return m[3]>='2013'&&!isNaN(d)&&d.toISOString().startsWith(iso)?iso:null;
};
const fmtD=d=>d?String(d).replace('T',' '):'без даты';
const srcT=e=>{
  if(e.s==='y') return `${sdot('ytd')} YouTube${e.src?' ('+esc(e.src)+')':''}${e.ok?'':', не принято'}`;
  return FROM[e.from]?`${sdot(e.from)} ${esc(e.from==='other'?'другое: '+(e.fromText||''):FROM[e.from][0])}`:'вручную';
};
const nowLocal=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
const srcName=e=>e.s==='y'?'YouTube':FROM[e.from]?(e.from==='other'?'другое: '+(e.fromText||''):FROM[e.from][0]):'вручную';
const srcDate=(e,text)=>{const k=e.s==='y'?'ytd':e.from;return `<time class="sd"${FROM[k]?` style="color:${FROM[k][1]}"`:''} title="${esc(srcName(e)+' · '+fmtD(e.d))}">${esc(text)}</time>`;};
// значки одного линейного стиля
const ico=d=>`<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
const ICO={ok:ico('M3 8.5l3.5 3.5L13 4.5'),x:ico('M4 4l8 8M12 4l-8 8'),back:ico('M6 3L3 6l3 3M3 6h6.5a3.5 3.5 0 010 7H7'),
  down:ico('M4 6l4 4 4-4'),cal:ico('M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3')};
const SIGN={ab:'>',eq:'=',ba:'<'}, WORD={ab:'сложнее',eq:'равен',ba:'легче'};
const MONTHS=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const two=n=>String(n).padStart(2,'0');
// поля нового мнения. names: [первый уровень, второй] (пусто - что сравниваем, уже решено); sel: 'ab' | 'eq' | 'ba'
function opFields(names,sel,extra=''){
  const rel=sel||'eq';
  const cmp=names?`<div class="vs">
      <span class="vs-a">${esc(names[0])}</span>
      <div class="fld"><button type="button" class="vs-sign" data-x="open" title="выбрать > = <">${esc(SIGN[rel])}</button>
        <div class="xpop menu" hidden>${Object.keys(SIGN).map(k=>`<button type="button" data-x="rel" data-v="${k}"><b>${esc(SIGN[k])}</b>${WORD[k]}</button>`).join('')}</div></div>
      <span class="vs-b">${esc(names[1])}</span>
      <input type="hidden" class="prel" value="${rel}">
    </div>`:'';
  return `${cmp}${extra}
    <div class="fline"><span>Дата</span><div class="fld date">
      <button type="button" class="sel datebtn" data-x="cal"><span class="val empty">дд.мм.гггг, чч:мм</span>${ICO.cal}</button>
      <div class="xpop cal" hidden></div><input type="hidden" class="pd"></div></div>
    <div class="fline"><span>Источник</span><div class="fld">
      <button type="button" class="sel srcs" data-x="open"><span class="val empty">не выбран</span>${ICO.down}</button>
      <div class="xpop menu" hidden>${Object.keys(FROM).map(k=>`<button type="button" data-x="from" data-v="${k}">${sdot(k)}${esc(FROM[k][0])}</button>`).join('')}</div>
      <input type="hidden" class="pf-from"></div></div>
    <input type="text" class="po pc hidden" placeholder="что за источник (обязательно)">
    <input type="text" class="pc pv" placeholder="ссылка (необязательно)">
    <input type="text" class="pc pcm" aria-label="комментарий">
    <button type="button" class="ib tick" data-x="ok" aria-pressed="false" title="галочка: учитывать в итогах">${ICO.ok}</button>
    <input type="checkbox" class="pok hidden">`;
}

// --- выпадающие списки и календарь
const closePops=()=>document.querySelectorAll('.xpop').forEach(p=>p.hidden=true);
function placePop(btn,pop){   // под кнопкой, а если снизу не влезает - над ней
  pop.hidden=false;
  const r=btn.getBoundingClientRect(), w=pop.offsetWidth, h=pop.offsetHeight;
  pop.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px';
  pop.style.top=(r.bottom+h+6<=innerHeight?r.bottom+4:Math.max(8,r.top-h-4))+'px';
}
// выбранные день и время лежат в data-day и data-time поля даты; ym - какой месяц открыт
function drawCal(f){
  const [y,m]=f.dataset.ym.split('-').map(Number);
  const skip=(new Date(y,m-1,1).getDay()+6)%7, count=new Date(y,m,0).getDate(), today=nowLocal().slice(0,10);
  let days='<i></i>'.repeat(skip);
  for(let d=1;d<=count;d++){
    const v=`${y}-${two(m)}-${two(d)}`;
    days+=`<button type="button" data-x="day" data-v="${v}" class="${v===f.dataset.day?'on':''}${v===today?' today':''}">${d}</button>`;
  }
  f.querySelector('.cal').innerHTML=`<div class="cal-head">
      <button type="button" data-x="month" data-v="-12" title="год назад">«</button><button type="button" data-x="month" data-v="-1" title="месяц назад">‹</button>
      <b>${MONTHS[m-1]} ${y}</b>
      <button type="button" data-x="month" data-v="1" title="месяц вперёд">›</button><button type="button" data-x="month" data-v="12" title="год вперёд">»</button></div>
    <div class="cal-grid">${['пн','вт','ср','чт','пт','сб','вс'].map(n=>`<small>${n}</small>`).join('')}${days}</div>
    <div class="cal-foot"><input type="time" class="cal-t" value="${f.dataset.time||''}" title="время"><button type="button" data-pp="now">сейчас</button></div>`;
}
function syncDate(f){   // дата считается заполненной, только когда есть и день, и время
  const {day,time}=f.dataset, val=f.querySelector('.val');
  f.querySelector('.pd').value=day&&time?`${day}T${time}`:'';
  const dm=day?day.split('-').reverse().join('.'):'';
  val.textContent=day&&time?`${dm}, ${time}`:day?`${dm}, укажите время`:time?`выберите день, ${time}`:'дд.мм.гггг, чч:мм';
  val.classList.toggle('empty',!(day||time));
  checkForm(f.closest('.pp'));
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button[data-x]'); if(!b) return;
  const root=b.closest('.pp'), f=b.closest('.fld'), act=b.dataset.x, v=b.dataset.v;
  if(act==='open'||act==='cal'){
    const pop=f.querySelector('.xpop'), was=!pop.hidden;
    closePops(); if(was) return;
    if(act==='cal'){f.dataset.ym=(f.dataset.day||nowLocal()).slice(0,7); drawCal(f);}
    placePop(b,pop);
  }else if(act==='rel'){
    f.closest('.vs').querySelector('.prel').value=v;
    f.querySelector('.vs-sign').textContent=SIGN[v];
    const say=root.querySelector('.vs-say b'); if(say) say.textContent=WORD[v];
    closePops(); checkForm(root);
  }else if(act==='from'){
    f.querySelector('.pf-from').value=v;
    const val=f.querySelector('.val'); val.innerHTML=sdot(v)+esc(FROM[v][0]); val.classList.remove('empty');
    closePops(); checkForm(root);
  }else if(act==='ok'){
    const c=root.querySelector('.pok'); c.checked=!c.checked; b.setAttribute('aria-pressed',c.checked);
  }else if(act==='month'){
    const [y,m]=f.dataset.ym.split('-').map(Number), d=new Date(y,m-1+Number(v),1);
    f.dataset.ym=`${d.getFullYear()}-${two(d.getMonth()+1)}`; drawCal(f);
  }else if(act==='day'){
    f.dataset.day=v; drawCal(f); syncDate(f);
  }
});
document.addEventListener('input',e=>{
  if(!e.target.classList.contains('cal-t')) return;
  const f=e.target.closest('.fld'); f.dataset.time=e.target.value; syncDate(f);
});
// клик мимо, прокрутка панели и Esc закрывают только выпадающий список, а не всё окно
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.fld')) closePops();},true);
document.addEventListener('scroll',e=>{if(!(e.target.closest&&e.target.closest('.xpop'))) closePops();},true);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.querySelector('.xpop:not([hidden])')){e.stopPropagation();closePops();}},true);
const readForm=root=>({rel:(root.querySelector('.prel')||{}).value,date:root.querySelector('.pd').value,
  from:root.querySelector('.pf-from').value,fromText:root.querySelector('.po').value,
  v:root.querySelector('.pv').value,c:root.querySelector('.pcm').value,ok:root.querySelector('.pok').checked});
// пока не заполнены дата, источник (и пояснение для «другое») - сохранить нельзя, пустое подсвечено
function checkForm(root){
  const o=readForm(root), needRel=!!root.querySelector('.prel')&&!o.rel, needText=o.from==='other'&&!o.fromText.trim();
  root.querySelector('.po').classList.toggle('hidden',o.from!=='other');
  root.querySelector('.po').classList.toggle('need',needText);
  root.querySelector('.datebtn').classList.toggle('need',!o.date);
  root.querySelector('.srcs').classList.toggle('need',!o.from);
  const na=root.querySelector('.na'), nb=root.querySelector('.nb'), needA=!!na&&!na.value, needB=!!nb&&(!nb.value||nb.value===na.value);
  if(na){na.classList.toggle('need',needA); nb.classList.toggle('need',needB);}
  const bad=needRel||needA||needB||!o.date||!o.from||needText;
  let badRow=false;   // список: каждый уровень выбран и не повторяется
  const lv=[...root.querySelectorAll('.lsl .lv')], vals=lv.map(x=>x.value);
  let used=vals.length; while(used>0&&!vals[used-1]) used--;   // пустой хвост не считается
  lv.forEach((x,i)=>{const wrong=i<Math.max(used,2)&&(!x.value||vals.indexOf(x.value)!==i); x.classList.toggle('need',wrong); badRow||=wrong;});
  root.querySelector('[data-pp=save]').disabled=bad||badRow;
  return !(bad||badRow);
}
['input','change'].forEach(ev=>document.addEventListener(ev,e=>{const r=e.target.closest&&e.target.closest('.pp'); if(r&&r.querySelector('.pd')) checkForm(r);}));
function formNow(b){
  const f=b.closest('.pp').querySelector('.fld.date');
  [f.dataset.day,f.dataset.time]=nowLocal().split('T');
  syncDate(f); closePops();
}
// окно с той же формой (после перетаскивания); Esc, «Отмена» или клик мимо - ничего не записывается
function closeAsk(){const m=$('#ask'); if(m){m.remove(); return true;} return false;}
function askOpinion(title,onSave,onCancel){
  closeAsk();
  const m=document.createElement('div'); m.id='ask'; m.className='modal';
  m.innerHTML=`<div class="box"><div class="pp"><h3>${esc(title)}</h3><div class="cmp">${opFields()}</div>
    <div class="toolbar"><button class="pri" data-pp="save" disabled>Сохранить мнение</button><button data-pp="cancel">Отмена</button></div></div></div>`;
  document.body.appendChild(m); checkForm(m.querySelector('.pp'));
  const cancel=()=>{closeAsk(); onCancel&&onCancel();};
  m.cancel=cancel;
  m.onclick=e=>{
    if(e.target===m) return cancel();
    const b=e.target.closest('button[data-pp]'); if(!b) return;
    if(b.dataset.pp==='now') formNow(b);
    else if(b.dataset.pp==='cancel') cancel();
    else if(checkForm(m.querySelector('.pp'))){const o=readForm(m); closeAsk(); onSave(o);}
  };
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#ask')){e.preventDefault();$('#ask').cancel();}});
// история мнений о паре a-b (с датами и источниками) и форма нового ручного мнения; pre: 'ab' (a сложнее b), 'ba', 'eq'
function pairPanel(pid,a,b,nm,pre){
  const m=model(pid), g=m.pairs.get(pkey(a,b)), all=g?g.all:[];
  const ytList=new Set(ytEvs(pid).filter(e=>e.src==='список').map(e=>e.id));
  const G=(TAB==='pl'||PV)?m.all:m.ok;   // какие мнения действуют; нужно уже в истории ниже
  const sign=e=>e.k==='eq'?'=':e.a===a?'>':'<';
  const hist=all.map(e=>{
    const cur=g.eff&&g.eff.id===e.id&&!e.off, rejected=cur&&m.all.rejected.has(e.id), idle=cur&&G!==m.all&&!e.ok;
    const state=!cur?'':idle?'не принято: нет галочки':rejected?'не действует: противоречит цепочке':'действует сейчас';
    const list=e.s==='y'&&ytList.has(e.id), off=list&&listOff(pid,vidOf(e)), id=esc(e.id);
    const meta=[list?`<button type="button" class="tl" data-pp="golist" data-id="${id}" title="перейти в список">список</button>`:e.s==='y'&&e.src?esc(e.src):'',
      state].filter(Boolean).join(' · ');
    const lines=[e.c?esc(e.c):'', e.x?`«${esc(e.x)}»`:'', e.s==='y'&&e.vl!=null?'<b class="vline">видео: '+esc(dname(e.vl))+'</b>':'', meta].filter(Boolean);
    const which=['a','b'].map(side=>{
      const id2=e[side], c=twins(pid,id2).filter(x=>x!==e[side==='a'?'b':'a']); if(c.length<2) return '';
      return `<div class="which"><span>${esc((CAT[id2]||[''])[0])}:</span>${c.sort((x,y)=>(posOf(x)??1e9)-(posOf(y)??1e9)).map(x=>`<button type="button" data-pp="which" data-id="${id}" data-side="${side}" data-v="${x}" aria-pressed="${x===id2}" title="это мнение про этот уровень">${posOf(x)!=null?'#'+posOf(x):'без места'}</button>`).join('')}</div>`;
    }).join('');
    return `<div class="hrow${cur&&!rejected&&!idle?' cur':''}${e.off?' off':''}${(HOPEN.get(e.id)??(cur&&!rejected&&!idle))?' open':''}" data-h="${id}">
      <div class="hmain">${srcDate(e,e.d?String(e.d).slice(0,10):'без даты')}
        <b title="${esc(relLabel(e,nm))}">${sign(e)}</b>
        <span class="acts"><button type="button" class="tl pr" data-pp="pri" data-id="${id}" data-v="${Math.round(e.pri)}" title="приоритет ${Math.round(e.pri)}: нажмите, чтобы изменить; пустое поле вернёт автоматический">${ic(I_PRI,12)}${Math.round(e.pri)}</button>${safeUrl(e.v)?`<a class="ibtn" href="${esc(e.v)}" target="_blank" rel="noopener noreferrer" title="открыть источник">${ic(I_PLAY,12)}</a>`:''}
        <button type="button" class="ib tick" data-pp="ok" data-id="${id}" aria-pressed="${!!e.ok}" title="${e.ok?'снять галочку':'поставить галочку'}">${ICO.ok}</button>
        <span class="xwrap"><button type="button" class="ibtn" data-pp="off" data-id="${id}" aria-label="${e.off?'вернуть мнение':'отозвать мнение'}"${list?'':` title="${e.off?'вернуть мнение':'отозвать мнение'}"`}>${ic(e.off?I_UNDO:I_X,12)}</button>${list?`<span class="xmenu">
          <button type="button" data-pp="off" data-id="${id}">${e.off?'вернуть мнение':'отозвать мнение'}</button>
          <button type="button" data-pp="nolist" data-id="${id}">${off?'включить список':'отключить список'}</button></span>`:''}</span>
        <button type="button" class="ibtn" data-pp="more" data-id="${id}" title="подробности">⋯</button></span></div>
      <div class="hmore">${lines.map(t=>`<div>${t}</div>`).join('')}${which}</div></div>`;}).join('')
    ||'<div class="empty">прямых мнений нет</div>';
  const r=relCore(G,b,a), now=r==='eq'?'=':r==='up'?'>':r==='down'?'<':'?';
  const warn=g&&g.bad?'цикл: противоречит другим мнениям':g&&g.newer?'есть новое мнение без галочки':g&&g.changed?'конфликт: мнения расходятся':'';
  return `<div class="pp pair" data-p="${pid}" data-a="${a}" data-b="${b}">
    <div class="vsnow"><span>${esc(nm(a))}</span><b title="по мнениям сейчас">${now}</b><span>${esc(nm(b))}</span></div>
    ${warn?`<div class="pwarn${g.bad?' bad':!g.newer?' mix':''}">${warn}</div>`:''}
    <div class="shead"><span>История</span><em>${all.length}</em></div>${hist}
    <details class="pnew"${pre?' open':''}><summary class="shead">${NEWICO}<span>Новое мнение</span></summary>
      <div class="cmp">${opFields([nm(a),nm(b)],pre)}
        <button type="button" data-pp="save" disabled>Сохранить мнение</button></div></details></div>`;
}
const NEWICO=`<span class="newico">${ic('M8 3v10M3 8h10',12)}${ic('M4 6l4 4 4-4',12)}</span>`;
const HOPEN=new Map();   // что вы сами открыли (true) или закрыли (false); остальное: раскрыто только действующее мнение
// цифра приоритета превращается в поле ввода прямо в строке
function editPri(pid,b){
  const id=b.dataset.id, inp=document.createElement('input');
  inp.type='text'; inp.inputMode='numeric'; inp.maxLength=3; inp.className='tl'; inp.value=b.dataset.v; inp.setAttribute('aria-label','приоритет');
  b.replaceWith(inp); inp.focus(); inp.select();
  let done=false;
  const finish=save=>{
    if(done) return; done=true;
    const t=inp.value.trim(), n=Math.max(0,Math.min(100,Math.round(Number(t)))), ev=findEv(pid,id);
    inp.replaceWith(b);
    if(!save||!ev||t===b.dataset.v||(t&&!Number.isFinite(n))) return;
    const e=dbCopy(ev); if(t) e.pr=n; else delete e.pr;
    putEv(e);
  };
  inp.onblur=()=>finish(true);
  inp.onkeydown=e=>{if(e.key==='Enter') finish(true); else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(false);}};
}
// из истории мнения - к его списку в настройках игрока
let JUMPLIST=null;
function goList(pid,v){
  FOLD.lists=false; NLX.add(pid+':'+v); JUMPLIST={pid,v};
  openInPlayers(pid,{list:v});   // на «Игроках» - прокрутить к списку, на «Уровне» - перейти на страницу «Игроки»
}
function showList(pid){
  if(!JUMPLIST||JUMPLIST.pid!==pid) return;
  const el=$(`#mapside .yl[data-v="${CSS.escape(JUMPLIST.v)}"]`); if(!el) return;
  JUMPLIST=null; el.scrollIntoView({block:'center'}); el.classList.add('flash');
}
// клик внутри панели пары; done() - что сделать со своим состоянием до перерисовки. true - клик обработан
function toggleHist(row){HOPEN.set(row.dataset.h,row.classList.toggle('open'));}
// клик по строке мнения (не по кнопке, ссылке и не при выделении текста) раскрывает или сворачивает его - в любой панели, где есть история
document.addEventListener('click',e=>{
  const r=e.target.closest&&e.target.closest('.hrow'); if(!r||e.target.closest('button,a,input,select,textarea,.xmenu')) return;
  if(e.target.closest('.hmore')&&String(window.getSelection()||'').trim()) return;   // выделяли текст внутри подробностей
  toggleHist(r);
});
function ppClick(e,done){
  const b=e.target.closest('button[data-pp]'), root=b&&b.closest('.pp'); if(!root) return false;
  const own=root.classList.contains('newop'), pid=+root.dataset.p, act=b.dataset.pp;
  const a=+(own?root.querySelector('.na').value:root.dataset.a), c=+(own?root.querySelector('.nb').value:root.dataset.b);
  if(act==='now') formNow(b);
  else if(act==='more') toggleHist(b.closest('.hrow'));
  else if(act==='pri') editPri(pid,b);
  else if(act==='save'){
    if(!checkForm(root)) return true;
    const o=readForm(root);
    done&&done();
    if(root.classList.contains('newls')){   // список: каждый уровень сложнее следующего
      NEWLS=null;
      const ids=[...root.querySelectorAll('.lsl .lv')].filter(x=>x.value).map(x=>+x.value), ls=uid();
      putEvs(ids.slice(1).map((y,i)=>({...newStmt(pid,'gt',ids[i],y,o),ls})));
      return true;
    }
    if(own) NEWOP=null;
    addStmt(pid,{...o,kind:o.rel==='eq'?'eq':'gt',a:o.rel==='ba'?c:a,b:o.rel==='ba'?a:c});
  }else{
    const ev=findEv(pid,b.dataset.id); if(!ev) return true;
    if(act==='which'){
      const side=b.dataset.side, old=ev[side], nu=+b.dataset.v; if(nu===old) return true;
      // мнение переезжает на другую пару уровней - открытая панель переезжает вместе с ним
      if(MAPSEL&&MAPSEL.kind==='edge') MAPSEL={kind:'edge',a:MAPSEL.a===old?nu:MAPSEL.a,b:MAPSEL.b===old?nu:MAPSEL.b};
      if(ev.s==='y'&&ev.v) putEv({id:dpId(pid,vidOf(ev),old),p:pid,k:'dp',a:nu,c:vidOf(ev),d:today(),s:'m',off:false});
      else putEv({...dbCopy(ev),[side]:nu});
    }
    else if(act==='nolist') setListOff(pid,vidOf(ev),!listOff(pid,vidOf(ev)));
    else if(act==='golist') goList(pid,vidOf(ev));
    else if(act==='ok') putEv({...dbCopy(ev),ok:!ev.ok}); else if(act==='off') putEv({...dbCopy(ev),off:!ev.off});
  }
  return true;
}


/* ---------- переключатели источников ---------- */
let POS_SRC='pc';                 // из какого листа берём позиции: 'pc' или 'gl'
const REC={pc:true,gl:true};      // откуда берём рекорды
function paintSrc(){              // подсвечиваем нажатые кнопки
  document.querySelectorAll('[data-pos]').forEach(b=>b.classList.toggle('on',b.dataset.pos===POS_SRC));
  document.querySelectorAll('[data-rec]').forEach(b=>b.classList.toggle('on',REC[b.dataset.rec]));
}
const askReload=()=>{$('#status').textContent='нажмите «Обновить», чтобы применить';$('#status').className='';};
document.querySelectorAll('[data-rec]').forEach(b=>b.onclick=()=>{
  const k=b.dataset.rec, other=k==='pc'?'gl':'pc';
  if(REC[k]&&!REC[other]) return;   // последний источник выключить нельзя
  REC[k]=!REC[k]; paintSrc(); askReload();
});
paintSrc();

/* ---------- фильтр 2.2 и ключ YouTube ---------- */
let ONLY22=true;
const paint22=()=>$('#f-22').classList.toggle('on',ONLY22);
$('#f-22').onclick=()=>{ONLY22=!ONLY22;paint22();askReload();};

function fillForm(p){
  if(!p) return;
  $('#f-target').value=p.target;$('#f-top').value=p.top;$('#f-bottom').value=p.bottom;$('#f-ver').checked=p.verifier;
  POS_SRC=p.pos_src||'pc'; REC.pc=p.pc!==false; REC.gl=p.glob!==false; paintSrc(); ONLY22=p.only22!==false; paint22();
}
async function setData(d){
  DATA=d; await fetchOps(); renderAll(); renderPbar();
  ensureYt().then(()=>{MODEL.clear();renderAll();}).catch(()=>{});   // мнения из YouTube подгружаем в фоне
}
let polling=false;
async function poll(){
  if(polling) return; polling=true;
  const btn=$('#btn-load'); btn.disabled=true;
  while(true){
    const s=await api('/api/state'), st=$('#status');
    if(s.error){st.textContent=s.error;st.className='err';if(!s.running)break;}
    else{st.textContent=s.progress;st.className='';}
    if(!s.running){ if(s.data&&!s.error) await setData(s.data); break; }
    await new Promise(r=>setTimeout(r,600));
  }
  btn.disabled=false; polling=false;
}
$('#btn-load').onclick=async()=>{
  const body={target:+$('#f-target').value,top:+$('#f-top').value,bottom:+$('#f-bottom').value,
    verifier:$('#f-ver').checked,refresh:false,glob:REC.gl,pc:REC.pc,pos_src:POS_SRC,only22:ONLY22};
  if(!body.target||!body.top||!body.bottom){$('#status').textContent='Выберите целевой и границы слева';return;}
  await api('/api/load',body); poll();
};
/* ---------- синхронизация с GitHub ---------- */
const fmtT=t=>t?new Date(t*1000).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'';
function paintSync(st){
  const b=$('#btn-sync'); let cls='', tip='GitHub не настроен — нажмите, чтобы настроить';
  if(st.configured){
    if(st.error){cls='bad';tip='Ошибка: '+st.error;}
    else if(st.busy){cls='busy';tip='синхронизация...';}
    else{cls='ok';tip=st.last?'синхронизировано в '+fmtT(st.last):'настроено, ещё не синхронизировалось';}
  }
  b.className=cls; b.title='GitHub: '+tip;
}
async function fetchOps(){
  const st=await api('/api/sync'); OPSV=st.version;   // версию читаем до файла: так не пропустим правки, пришедшие между запросами
  OPS=await api('/api/opinions');
  EVS=(await api('/api/events')).events||{}; EVV++; MODEL.clear();
}
const userIdle=()=>{const a=document.activeElement;return !$('#ask')&&!$('.xpop:not([hidden])')&&!(a&&a.closest&&a.closest('.pp'))&&dragId==null&&Date.now()-LASTEDIT>3000&&!(a&&(a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&a.type==='text')));};
async function syncPoll(){
  try{
    const st=await api('/api/sync'); paintSync(st);
    if(DATA&&OPSV!==null&&st.version!==OPSV&&userIdle()){
      await fetchOps(); renderAll(); $('#status').textContent='подтянуты правки с GitHub'; $('#status').className='';
    }
  }catch(e){}
}
setInterval(syncPoll,15000);
// поле-пароль живёт в странице только пока открыто окно: иначе Firefox считает остальные поля логином и показывает «Управление паролями»
function tokenInput(){
  let i=$('#s-token');
  if(!i){i=document.createElement('input'); i.id='s-token'; i.type='password'; i.autocomplete='new-password'; $('#s-token-slot').appendChild(i);}
  return i;
}
function closeSync(){$('#sync-modal').classList.add('hidden'); $('#s-token')?.remove();}
function fillSync(st){
  $('#s-repo').value=st.repo; tokenInput().value='';
  $('#s-who').textContent=st.user?'Подпись правок: '+st.user:'';
  $('#s-tokhint').textContent=st.tokenSet?'(сохранён; оставьте пустым, чтобы не менять)':'';
  $('#s-msg').textContent=st.error||''; $('#s-msg').className='hint'+(st.error?' err':'');
}
$('#btn-sync').onclick=async()=>{const st=await api('/api/sync');paintSync(st);fillSync(st);$('#sync-modal').classList.remove('hidden');};
$('#s-close').onclick=closeSync;
$('#sync-modal').onclick=e=>{if(e.target.id==='sync-modal')closeSync();};
$('#s-run').onclick=async()=>{
  const msg=$('#s-msg'), btn=$('#s-run'); btn.disabled=true; msg.className='hint'; msg.textContent='сохраняю настройки и синхронизирую...';
  await api('/api/sync/config',{repo:$('#s-repo').value,token:$('#s-token').value});
  const st=await api('/api/sync/run',{}); paintSync(st);
  if(st.ok){msg.textContent='Готово: данные синхронизированы.'; $('#s-who').textContent=st.user?'Подпись правок: '+st.user:''; if(DATA){await fetchOps();renderAll();} $('#s-token').value='';}
  else{msg.textContent=st.error||'не удалось синхронизировать'; msg.className='hint err';}
  btn.disabled=false;
};
