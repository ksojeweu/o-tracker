/* level.js - страница «Уровень»: лестница уровней, таблица («Итоги»), редактор игрока */
/* ---------- левая колонка вкладки «Уровень»: лестница уровней (только ориентир, на таблицу не влияет) ---------- */
const ytThumb=u=>{const m=/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/|v\/))([\w-]{11})/.exec(u||'');return m?`https://i.ytimg.com/vi/${m[1]}/mqdefault.jpg`:null;};
let MIDU=null, MIDD=null, MIDT=null;   // id выбранных средних уровней (null - по умолчанию: на одну позицию от целевого)
let LAD=null, LADSRC=null;            // все уровни выбранного листа для лестницы: [{pos,name,id,video,verifier}]
const CHEV={up:'<svg viewBox="0 0 10 10"><path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
            down:'<svg viewBox="0 0 10 10"><path d="M2 3.5 5 6.5l3-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'};
async function ensureLad(){
  const src=POS_SRC; if(LAD&&LADSRC===src) return;
  const r=await api('/api/levels?src='+src);
  if(r.error) throw new Error(r.error);
  LAD=r.levels; LADSRC=src;
}
// стрелки и выбор из списка применяются сами, с небольшой паузой на повторные нажатия
let loadTimer=null;
function scheduleLoad(){
  clearTimeout(loadTimer);
  loadTimer=setTimeout(()=>{ if($('#btn-load').disabled) scheduleLoad(); else $('#btn-load').click(); },600);
}
const F={t:'#f-target',u:'#f-top',d:'#f-bottom'};
// позиция в отсортированном списке: сам уровень или ближайший следующий
const ladIdx=pos=>{const i=LAD.findIndex(l=>l.pos>=pos);return i<0?LAD.length-1:i;};
async function renderLadder(){
  const box=$('#lstack');
  try{await ensureLad();}catch(e){box.innerHTML=`<p class="hint">${esc(e.message)}</p>`;return;}
  const n=LAD.length, at=k=>{const v=+$(F[k]).value;return v&&n?ladIdx(v):-1;};
  const it=at('t'), iu=at('u'), ib=at('d');
  const chev=(attr,i,lo,hi)=>`<span class="arr"><button type="button" ${attr} data-d="-1" ${i<=lo?'disabled':''} title="вверх по листу">${CHEV.up}</button><button type="button" ${attr} data-d="1" ${i>=hi?'disabled':''} title="вниз по листу">${CHEV.down}</button></span>`;
  const thumb=l=>{const th=ytThumb(l.video);return th?`<a href="${esc(l.video)}" target="_blank" rel="noopener noreferrer" title="видео" style="display:contents"><img class="th" src="${esc(th)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"></a>`:'';};
  const ln=l=>`<span class="ln" title="#${l.pos} ${esc(l.name)}">${esc(l.name)}</span>`;
  const num=(k,l,label)=>`<button type="button" class="lp" data-pick="${k}" title="${label}: выбрать из списка">#${l.pos}</button>`;
  const empty=(k,cls,label)=>`<div class="lc ${cls}"><button type="button" data-pick="${k}">выбрать: ${label}</button></div>`;
  // крайние: маленькие, без превью
  const edge=(k,i,cls,label,lo,hi)=>i<0?empty(k,'sm '+cls,label):`<div class="lc sm ${cls}" title="${label}">${num(k,LAD[i],label)}${ln(LAD[i])}${chev(`data-sel="${k}"`,i,lo,hi)}</div>`;
  const card=(l,cls,arrows,head)=>`<div class="lc ${cls}">${thumb(l)}<div class="inf"><div class="hd">${head}${ln(l)}</div>${l.verifier?`<div class="vf" title="верифер">верифер: ${esc(l.verifier)}</div>`:''}</div>${arrows}</div>`;
  const has=it>=0&&iu>=0&&ib>=0;
  // средние: верхний - только между верхней границей и целевым, нижний - между целевым и нижней
  let u=-1,d=-1,lo=0,hi=0;
  if(has){
    if(MIDT!==LAD[it].id){MIDT=LAD[it].id;MIDU=MIDD=null;}
    lo=Math.min(iu,it); hi=Math.max(ib,it);
    const find=id=>LAD.findIndex(l=>l.id===id);
    u=MIDU==null?-1:find(MIDU); d=MIDD==null?-1:find(MIDD);
    u=Math.max(lo,Math.min(u<0?it-1:u,it)); d=Math.min(hi,Math.max(d<0?it+1:d,it));
  }
  const mid=(i,k,cls,a,b)=>i<0?'':card(LAD[i],'md '+cls,chev(`data-mid="${k}"`,i,a,b),`<span class="lp">#${LAD[i].pos}</span>`);
  const old=n&&LAD[0].id===undefined?'<p class="hint old">На сайте старый backend.js, поэтому нет превью. Загрузите новый и обновите страницу (Ctrl+F5).</p>':'';
  box.innerHTML=old+edge('u',iu,'up','верхняя граница',0,it<0?n-1:it)
    +mid(u,'u','up',lo,it)
    +(it<0?empty('t','big','целевой уровень'):card(LAD[it],'big',chev('data-sel="t"',it,0,n-1),num('t',LAD[it],'целевой уровень')))
    +mid(d,'d','down',it,hi)
    +edge('d',ib,'down','нижняя граница',it<0?0:it,n-1);
  box.onclick=e=>{
    const pick=e.target.closest('button[data-pick]');
    if(pick) return openPick($(F[pick.dataset.pick]),pick);
    const b=e.target.closest('button[data-d]'); if(!b||b.disabled) return;
    const step=+b.dataset.d, k=b.dataset.sel;
    if(k){   // целевой и границы: меняют расчёт
      const i={t:it,u:iu,d:ib}[k]+step, pos=LAD[Math.max(0,Math.min(n-1,i))].pos;
      $(F[k]).value=pos;
      if(k==='t'){   // целевой вышел за границу - граница едет вместе с ним
        if(+$(F.u).value>pos) $(F.u).value=pos;
        if(+$(F.d).value&&+$(F.d).value<pos) $(F.d).value=pos;
      }
      scheduleLoad();
    }else{   // средние - только ориентир; без зацикливания
      const m=b.dataset.mid;
      if(m==='u') MIDU=LAD[Math.max(lo,Math.min(u+step,it))].id; else MIDD=LAD[Math.min(hi,Math.max(d+step,it))].id;
    }
    renderLadder();
  };
}
// перетаскиваемый разделитель между лестницей и правой панелью
let LADW=(()=>{try{return +localStorage.getItem('pcLadW')||440;}catch(e){return 440;}})();
(function(){
  const dv=$('#lvdiv'), ld=$('#ladder');
  const set=w=>{const mx=Math.max(200,$('main').clientWidth-340); LADW=Math.max(200,Math.min(w,mx)); ld.style.width=LADW+'px';};
  const save=()=>{try{localStorage.setItem('pcLadW',LADW);}catch(e){}};
  set(LADW);
  dv.onpointerdown=e=>{
    dv.setPointerCapture(e.pointerId); dv.classList.add('drag');
    const x0=e.clientX, w0=ld.offsetWidth;
    dv.onpointermove=ev=>set(w0+ev.clientX-x0);
    dv.onpointerup=dv.onpointercancel=()=>{dv.onpointermove=dv.onpointerup=dv.onpointercancel=null; dv.classList.remove('drag'); save();};
  };
  dv.ondblclick=()=>{set(440);save();};
  window.addEventListener('resize',()=>{if(!ld.classList.contains('hidden')) set(LADW);});
})();
// «просмотр»: у каждой страницы свой режим; здесь - для вкладки «Уровень» (на «Игроках» всегда все мнения)
function paintPv(){$('#btn-pv').classList.toggle('on',PV);}
$('#btn-pv').onclick=()=>{PV=!PV; try{localStorage.setItem('pcView',PV?'1':'0');}catch(e){} paintPv(); renderSummary(); renderOpinions();};
paintPv();

/* ---------- вкладка «Итоги» ---------- */
let LAST_ROWS=[];
function renderSummary(){
  const box=$('#tab-sum');
  if(!DATA){box.innerHTML='<p class="hint">Выберите целевой уровень и границы слева.</p>';return;}
  const rows=Object.values(DATA.levels).map(l=>{
    const ps=DATA.players.filter(p=>!isEx(p)&&p.levels.includes(l.id)&&!isRm(p,l.id));
    const g={up:[],down:[],eq:[],unk:[]}, off={up:[],down:[],eq:[],unk:[]};   // off - не подтверждённые; eq (равны) в подсчётах не участвует
    for(const p of ps){const r=rel(p,l.id);(isConf(p,l.id)||r==='unk'?g:off)[r].push({id:p.id,name:p.name,url:vurl(p,l.id),prog:progOf(p,l.id),cmt:getCmt(p,l.id),note:getNote(p)});}
    return {l,total:g.up.length+g.down.length+g.unk.length,all:ps.length,g,off};
  }).filter(r=>r.all>0);
  // «перевес»: доля мнений «уровень выше целевого» среди тех, у кого мнение есть (неизвестные не считаются)
  rows.forEach(r=>{r.dec=r.g.up.length+r.g.down.length;r.share=r.dec?r.g.up.length/r.dec:null;});
  rows.sort((a,b)=>{
    if((a.share==null)!==(b.share==null)) return a.share==null?1:-1;   // без единого мнения - в самый низ
    if(SORT==='pos') return (b.share??0)-(a.share??0)||a.l.pos-b.l.pos;   // равный процент - по позиции в листе
    return (b.share??0)-(a.share??0)||b.dec-a.dec||b.total-a.total||a.l.pos-b.l.pos;
  });
  LAST_ROWS=rows;
  const S={up:0,down:0,unk:0};
  rows.forEach(r=>{S.up+=r.g.up.length;S.down+=r.g.down.length;S.unk+=r.g.unk.length;});
  const T=DATA.target, exN=DATA.players.filter(isEx).length;
  const chips=(r)=>[r.g,r.off].flatMap(g=>['up','down','eq','unk'].flatMap(k=>g[k].sort((a,b)=>a.name.toLowerCase()<b.name.toLowerCase()?-1:1)
      .map(x=>{
        const sym={up:'↑',down:'↓',eq:'=',unk:'?'}[k];
        const body=`${sym} ${esc(x.name)}${pgs(x.prog)}${x.url?` <a class="vp" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer" title="видео">▶</a>`:''}${x.cmt?' 💬':''}${x.note?' 📝':''}`;
        const attr=`class="chip ${k} rec${g===r.off?' off':''}" data-p="${x.id}" data-l="${r.l.id}"`;
        return `<span ${attr}>${body}</span>`;
      }))).join('');
  // подсветка: уровни с ровно 50%; если таких нет - самый нижний из тех, где больше 50%, и самый верхний из тех, где меньше
  const mid=new Map(), eq=rows.filter(r=>r.share===0.5);
  if(eq.length) eq.forEach(r=>mid.set(r,'ровно 50%'));
  else{
    const hi=rows.filter(r=>r.share!=null&&r.share>0.5), lo=rows.filter(r=>r.share!=null&&r.share<0.5);
    if(hi.length) mid.set(hi[hi.length-1],'ближайший к 50% сверху (больше 50%)');
    if(lo.length) mid.set(lo[0],'ближайший к 50% снизу (меньше 50%)');
  }
  const notes=r=>{
    const c=[r.g,r.off].flatMap(g=>['up','down','eq','unk'].flatMap(k=>g[k])).filter(x=>x.cmt);
    return c.length?` <small title="${esc(c.map(x=>x.name+': '+x.cmt).join('\n'))}">💬${c.length}</small>`:'';
  };
  box.innerHTML=`
   <p class="hint">Лист: ${DATA.src.pos==='gl'?'Global':'Pointercrate'} · рекорды: ${[DATA.src.pc&&'Pointercrate',DATA.src.gl&&'Global'].filter(Boolean).join(' + ')} · диапазон #${DATA.range[0]}–#${DATA.range[1]}
     ${DATA.only22.on?` · 2.2+: отсеяно ${DATA.only22.old}, без даты оставлено ${DATA.only22.nodate}`:''}<br>
     Прошли целевой: ${DATA.totalCompleters}; с рекордами в диапазоне: ${DATA.players.length}, без: ${DATA.withoutCount}${exN?`; вычеркнуто: ${exN}`:''}</p>
   <div class="cards">
     <div class="card up"><b>${S.up}</b><span>считают уровень выше целевого</span></div>
     <div class="card down"><b>${S.down}</b><span>считают уровень ниже целевого</span></div>
     <div class="card unk"><b>${S.unk}</b><span>неизвестно</span></div>
     <div class="card"><b>${S.up+S.down+S.unk}</b><span>всего сравнений (игрок × уровень)</span></div>
   </div>
   <div class="toolbar">
     <div class="dd-wrap">Уровни с равным процентом:
      <span class="dd" id="sort-dd"><button type="button" class="dd-btn">${SORT==='pos'?'по позиции':'по числу мнений'}<svg viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div class="dd-list hidden"><div class="dd-opt ${SORT==='cnt'?'on':''}" data-v="cnt">по числу мнений</div><div class="dd-opt ${SORT==='pos'?'on':''}" data-v="pos">по позиции</div></div></span></div></div>
   <table><thead><tr><th>Уровень</th><th class="n">Игроков</th><th class="n">↑ выше</th><th class="n">↓ ниже</th><th class="n">? неизв.</th><th class="n" title="доля мнений «уровень выше целевого» среди ↑ и ↓; сверху те, что чаще «побеждают» целевой. Подсвечен уровень с ровно 50% (или ближайшие к 50%)">Перевес</th><th>Игроки</th></tr></thead><tbody>
   ${rows.map(r=>`<tr${mid.has(r)?` class="mid" title="${mid.get(r)}"`:''}><td>#${r.l.pos} ${esc(r.l.name)}${notes(r)}</td><td class="n">${r.total}</td>
      <td class="n">${r.g.up.length}</td><td class="n">${r.g.down.length}</td><td class="n">${r.g.unk.length}</td>
      <td class="n">${r.dec?`<b>${Math.round(r.share*100)}%</b> <small>(${r.g.up.length}:${r.g.down.length})</small>`:'—'}</td>
      <td>${chips(r)}</td></tr>`).join('')}
   </tbody></table>`;
    const dd=$('#sort-dd'), ddList=dd.querySelector('.dd-list');
  dd.querySelector('.dd-btn').onclick=()=>{const hid=ddList.classList.toggle('hidden');dd.classList.toggle('open',!hid);};
  ddList.onclick=e=>{const o=e.target.closest('.dd-opt');if(!o)return;SORT=o.dataset.v;try{localStorage.setItem('pcSort',SORT);}catch(err){}renderSummary();};
}
/* ---------- окошко при наведении на рекорд ---------- */
function showPop(chip){
  clearTimeout(popTimer);
  const p=DATA.players.find(x=>x.id===+chip.dataset.p), l=+chip.dataset.l, pop=$('#pop');
  const cmt=getCmt(p,l), note=getNote(p);
  pop.innerHTML=`<div><b class="hl">${esc(p.name)}</b> · <span class="hl">${esc(lname(l))}${pgs(progOf(p,l))}</span></div>
    ${cmt?`<div class="txt">${esc(cmt)}</div>`:''}
    ${note?`<div class="txt note">${esc(note)}</div>`:''}`;
  pop.onclick=()=>goRecord(p,l);
  pop.classList.remove('hidden');
  // центр окошка под центром плашки, но не выходя за края экрана
  const r=chip.getBoundingClientRect(), w=pop.offsetWidth, h=pop.offsetHeight;
  pop.style.left=Math.max(8,Math.min(r.left+r.width/2-w/2,document.documentElement.clientWidth-w-8))+'px';
  pop.style.top=(r.bottom+h+6<window.innerHeight?r.bottom+4:Math.max(8,r.top-h-4))+'px';
}
function hidePop(){clearTimeout(popTimer);$('#pop').classList.add('hidden');}
// прячем с задержкой, чтобы мышь успела дойти от плашки до окошка
function hideLater(){clearTimeout(popTimer);popTimer=setTimeout(hidePop,250);}
$('#tab-sum').onmouseover=e=>{const c=e.target.closest('.rec');if(c)showPop(c);};
$('#tab-sum').onmouseout=e=>{const c=e.target.closest('.rec');if(c&&!c.contains(e.relatedTarget))hideLater();};
$('#tab-sum').onclick=e=>{   // клик по нику - редактор игрока; ▶ открывает видео как обычная ссылка
  const c=e.target.closest('.rec'); if(!c||e.target.closest('a')) return;
  const p=DATA.players.find(x=>x.id===+c.dataset.p); if(p) goRecord(p,+c.dataset.l);
};
$('#pop').onmouseenter=()=>clearTimeout(popTimer);
$('#pop').onmouseleave=hideLater;
['#tab-sum','#tab-op'].forEach(s=>$(s).addEventListener('scroll',hidePop));
document.addEventListener('keydown',e=>{if(e.key==='Escape')hidePop();});

function goRecord(p,l){
  hidePop();
  go(()=>{
    SEL=p.id; OPEN=getCmt(p,l)?{id:l,panel:'cmt'}:null;
    tab('op');          // сначала показываем вкладку, иначе прокручивать нечего
    renderOpinions();
    const row=$(`#rows .row[data-id="${l}"]`);
    if(row){row.scrollIntoView({block:'center'});row.classList.add('flash');}
  });
}


/* ---------- вкладка «Мнения»: часть мнений игрока, которая влияет на сравнение с целью ---------- */
let OPEN=null;   // раскрытая панель у уровня: {id, panel: 'pair'|'cmt', pre}
function renderOpinions(){
  const box=$('#tab-op');
  if(!DATA){box.innerHTML='<p class="hint">Сначала нажмите «Обновить».</p>';return;}
  if(!DATA.players.length){box.innerHTML='<p class="hint">Нет игроков с рекордами в диапазоне.</p>';return;}
  if(SEL==null||!DATA.players.some(p=>p.id===SEL)) SEL=DATA.players[0].id;
  const pageScroll=$('#tab-op').scrollTop;
  box.innerHTML='<div id="editor"></div>';
  renderEditor(DATA.players.find(x=>x.id===SEL));
  renderPbar();
  $('#tab-op').scrollTop=pageScroll;
}
/* ---------- полоса над таблицей и редактором: поиск игрока, назад, ‹ ›, комментарий ---------- */
const SCROLL={sum:0,op:0};   // где была прокрутка в таблице и в редакторе
const curIndex=()=>DATA?DATA.players.findIndex(p=>p.id===SEL):-1;
function renderPbar(){
  const ed=TAB==='op'&&!!DATA, i=curIndex();
  for(const id of ['#p-back','#p-prev','#p-next','#btn-note']) $(id).classList.toggle('hidden',!ed);
  if(!ed) return;
  $('#p-prev').disabled=i<=0; $('#p-next').disabled=i<0||i>=DATA.players.length-1;
  $('#btn-note').classList.toggle('on',i>=0&&!!getNote(DATA.players[i]));
}
const found=()=>{const q=$('#psearch').value.trim().toLowerCase();return DATA?DATA.players.filter(p=>p.name.toLowerCase().includes(q)):[];};
function paintDrop(){
  $('#pdrop').innerHTML=found().map(p=>{const bd=badges(p);
    return `<div class="pi ${p.id===SEL?'sel':''} ${isEx(p)?'ex':''}" data-p="${p.id}"><span>${esc(p.name)}</span><small>${getNote(p)?'📝':''}${bd.man?' ✎'+bd.man:''}${bd.conf?' ✓'+bd.conf:''}${bd.warn?' ⚠'+bd.warn:''}${bd.rm?` −${bd.rm}`:''}</small></div>`;}).join('')
    ||`<p class="hint" style="padding:8px;margin:0">${DATA?'никого не найдено':'сначала нажмите «Обновить»'}</p>`;
  $('#pdrop').classList.remove('hidden');
}
const closeDrop=()=>{$('#pdrop').classList.add('hidden');};
function openPlayer(id){   // открыть редактор игрока
  closeDrop(); $('#psearch').value=''; $('#psearch').blur();
  go(()=>{SEL=id;OPEN=null;tab('op');renderOpinions();$('#tab-op').scrollTop=0;});
}

$('#psearch').onfocus=paintDrop;
$('#psearch').oninput=paintDrop;
$('#psearch').onkeydown=e=>{
  if(e.key==='Escape'){closeDrop();e.target.blur();}
  if(e.key==='Enter'&&found()[0]) openPlayer(found()[0].id);
};
$('#pdrop').onclick=e=>{const el=e.target.closest('.pi');if(el)openPlayer(+el.dataset.p);};
document.addEventListener('click',e=>{if(!e.target.closest('.pfind'))closeDrop();});
$('#p-back').onclick=()=>go(()=>{tab('sum');renderSummary();$('#tab-sum').scrollTop=SCROLL.sum;});
const step=d=>{const p=DATA&&DATA.players[curIndex()+d]; if(p) go(()=>{SEL=p.id;OPEN=null;renderOpinions();});};
$('#p-prev').onclick=()=>step(-1);
$('#p-next').onclick=()=>step(1);
$('#btn-note').onclick=()=>{NOTE=NOTE===SEL?null:SEL;renderOpinions();$('#note')?.focus();};

function renderEditor(p){
  const T=tid(), m=model(p.id);
  const others=p.levels.filter(l=>l!==T).sort((a,b)=>pos(a)-pos(b));
  const vis=others.filter(l=>!m.rm.has(l)), gone=others.filter(l=>m.rm.has(l));
  const tv=vurl(p,T);
  let h=`<div class="row tgt"><span class="nm">★ ${esc(lname(T))}</span><span class="dztag"></span><small>целевой${tv?` · <a href="${esc(tv)}" target="_blank" rel="noopener noreferrer">видео ▶</a>`:''}</small></div>`;
  const rowOf=id=>{
    let h='';
    const r=confRel(p,id), ra=relAll(p,id), conf=isConf(p,id,true), g=m.pairs.get(pkey(T,id)), e=g&&g.eff;   // r - что действует сейчас (зависит от «просмотра»), ra - по всем мнениям
    const vu=vurl(p,id), ttl=esc(lname(id))+esc(pgs(progOf(p,id)));
    const nmHtml=vu?`<a class="nm vl" href="${esc(vu)}" target="_blank" rel="noopener noreferrer" title="открыть видео прохождения">${ttl} ▶</a>`:`<span class="nm" title="видео нет">${ttl}</span>`;
    const info=e?`${srcT(e)} · ${esc(fmtD(e.d))}`:ra?'по цепочке':'';
    const act=(rl,txt,tip)=>`<button data-act="set" data-id="${id}" data-rel="${rl}" class="${OPEN&&OPEN.id===id&&OPEN.panel==='pair'&&OPEN.pre===({up:'ab',down:'ba',eq:'eq'})[rl]?'act':''}" title="${tip}">${txt}</button>`;
    h+=`<div class="row" data-id="${id}" draggable="true" title="перетащите выше целевого, на него или ниже — откроется окно с датой и источником">${nmHtml}
      <span class="chip ${r||'unk'}">${r==='up'?'↑ выше целевого':r==='down'?'↓ ниже целевого':r==='eq'?'= равен целевому':ra?`? не подтверждено (${({up:'↑ выше',down:'↓ ниже',eq:'= равен'})[ra]})`:'? неизвестно'}</span>
      <small class="mut">${info}</small>${g&&(g.bad||g.changed)?` <span class="warn" title="${g.bad?'цикл':'конфликт: про эту пару говорили разное'}">⚠</span>`:''}${g&&g.newer?' <span class="warn" title="есть новое мнение, не принятое">●</span>':''}
      ${act('up','↑','этот уровень сложнее целевого (новое ручное мнение)')}${act('down','↓','этот уровень легче целевого')}${act('eq','=','этот уровень равен целевому')}
      <input type="checkbox" class="ok" data-id="${id}" ${(e?e.ok:conf)?'checked':''} ${e?'':'disabled'} title="${e?'подтвердить мнение вручную: без галочки оно не считается в итогах':'прямого мнения нет — подтверждать нечего'}">
      <button data-act="hist" data-id="${id}" class="${OPEN&&OPEN.id===id&&OPEN.panel==='pair'&&OPEN.pre==null?'act':''}" title="история мнений об этой паре">🕘</button>
      <button data-act="cmt" data-id="${id}" class="${(m.cmt.has(id)||(e&&e.c))?'act':''}" title="комментарий к уровню">💬</button>
      <button data-act="rmlvl" data-id="${id}" title="вычеркнуть этот уровень у игрока (рекорд не засчитывается)">✕</button></div>`;
    if(OPEN&&OPEN.id===id){
      if(OPEN.panel==='cmt') h+=`<textarea class="cm" data-id="${id}" aria-label="комментарий">${esc(m.cmt.get(id)||'')}</textarea>`;
      else h+=pairPanel(p.id,id,T,lname,OPEN.pre);
    }
    return h;
  };
  const grp={up:[],down:[],eq:[],unk:[]};
  vis.forEach(id=>grp[confRel(p,id)||'unk'].push(id));   // vis уже по позициям
  // пустые группы не рисуем: куда перетаскивать, определяется по положению относительно целевого (см. ниже)
  const zone=(z,lab)=>grp[z].length?`<div class="zlab">${lab} (${grp[z].length})</div><div class="zone" data-zone="${z}">${grp[z].map(rowOf).join('')}</div>`:'';
  h=zone('up','↑ Сложнее целевого')+h+zone('eq','= Равны целевому')+zone('down','↓ Легче целевого')+zone('unk','? Неизвестно');
  $('#editor').innerHTML=`
    <div class="toolbar"><button id="ed-nick" class="nick" title="открыть на вкладке «Игроки»">${esc(p.name)}</button> ${profileLink(p,'профиль ↗')}
      <button id="btn-ex">${isEx(p)?'↩ Вернуть игрока':'✕ Вычеркнуть игрока'}</button>
      ${isEx(p)?'<span class="chip unk">вычеркнут — в итогах не учитывается</span>':''}</div>
    ${NOTE===p.id?`<textarea id="note" class="cm" aria-label="комментарий об игроке">${esc(getNote(p))}</textarea>`:''}
    <div id="ytblock"></div>
    <div id="nlblock"></div>
    <div id="rows" class="${isEx(p)?'exd':''}">${h}</div>
    ${gone.length?`<div class="note">Вычеркнутые уровни (у этого игрока не учитываются в итогах):<br>${gone.map(id=>
      `<span>${esc(lname(id))}<button data-act="rest" data-id="${id}" title="вернуть">↩</button></span>`).join('')}</div>`:''}`;
  $('#btn-ex').onclick=()=>setEx(p.id,T,!isEx(p));
  $('#ed-nick').onclick=()=>goPlayer(p.id);
  if($('#note')) $('#note').oninput=e=>{setNote(p,e.target.value);$('#btn-note').classList.toggle('on',!!e.target.value.trim());};
  const rows=$('#rows');
  rows.onclick=e=>{
    if(ppClick(e,()=>{OPEN=null;})) return;
    const b=e.target.closest('button'); if(!b) return;
    const act=b.dataset.act, id=+b.dataset.id;
    if(act==='set'){const pre=({up:'ab',down:'ba',eq:'eq'})[b.dataset.rel];OPEN=OPEN&&OPEN.id===id&&OPEN.panel==='pair'&&OPEN.pre===pre?null:{id,panel:'pair',pre};renderOpinions();}
    else if(act==='hist'){OPEN=OPEN&&OPEN.id===id&&OPEN.panel==='pair'&&OPEN.pre==null?null:{id,panel:'pair',pre:null};renderOpinions();}
    else if(act==='cmt'){OPEN=OPEN&&OPEN.id===id&&OPEN.panel==='cmt'?null:{id,panel:'cmt'};renderOpinions();$('#rows .cm')?.focus();}
    else if(act==='rmlvl') removeRecord(p,id);
  };
  let drag=null;   // перетаскивание: новое мнение только относительно целевого, без галочки
  rows.ondragstart=e=>{const r=e.target.closest&&e.target.closest('.row[data-id]'); if(!r) return; drag=+r.dataset.id; e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('text/plain',String(drag)); r.classList.add('dragging');};
  // Куда упал уровень, решает положение мышки относительно целевого: выше его (и выше группы «равны») - «сложнее»,
  // на нём или на группе «равны» - «равен», ниже - «легче». Поэтому пустые группы рисовать не нужно.
  const tgtRow=()=>rows.querySelector('.row.tgt');
  const regionAt=y=>{
    const t=tgtRow(); if(!t) return 'eq';
    const tr=t.getBoundingClientRect(), ez=rows.querySelector('.zone[data-zone=eq]');
    return y<tr.top?'up':y>(ez?ez.getBoundingClientRect().bottom:tr.bottom)?'down':'eq';
  };
  const TXT={up:'↑ сложнее целевого',eq:'= равен целевому',down:'↓ легче целевого'};
  const mark=z=>{
    const t=tgtRow(); rows.querySelectorAll('.zone.over').forEach(x=>x.classList.remove('over'));
    if(!t) return;
    if(!z){delete t.dataset.dz; return;}
    t.dataset.dz=z; t.querySelector('.dztag').textContent=TXT[z];
    if(z==='eq') rows.querySelector('.zone[data-zone=eq]')?.classList.add('over');
  };
  rows.ondragend=()=>{drag=null; mark(null); rows.querySelectorAll('.dragging').forEach(x=>x.classList.remove('dragging'));};
  const box=$('#tab-op');   // ловим перетаскивание на всей правой панели, чтобы можно было бросить выше и ниже списка
  box.ondragover=e=>{if(drag==null) return; e.preventDefault(); e.dataTransfer.dropEffect='move'; mark(regionAt(e.clientY));};
  box.ondragleave=e=>{if(!box.contains(e.relatedTarget)) mark(null);};
  box.ondrop=e=>{
    if(drag==null) return; e.preventDefault();
    const id=drag, to=regionAt(e.clientY); drag=null; mark(null);
    if((confRel(p,id)||'unk')===to) return renderOpinions();
    const [a,b]=to==='down'?[T,id]:[id,T];
    askOpinion(to==='eq'?`${lname(a)} равен ${lname(b)}`:`${lname(a)} сложнее ${lname(b)}`,o=>addStmt(p.id,{...o,kind:to==='eq'?'eq':'gt',a,b}),renderOpinions);
  };
  rows.onchange=e=>{   // поставили или сняли галочку
    const t=e.target.closest('.ok'); if(!t) return;
    setOk(p.id,T,+t.dataset.id,t.checked);
  };
  rows.oninput=e=>{   // комментарий к уровню: срабатывает на каждую набранную букву
    const t=e.target.closest('textarea.cm'); if(!t) return;
    const id=+t.dataset.id;
    setCm(p.id,id,t.value);
    $(`#rows button[data-act=cmt][data-id="${id}"]`).classList.toggle('act',!!t.value.trim());
  };
  $('#editor').onclick=e=>{
    const b=e.target.closest('button[data-act=rest]'); if(b) setRm(p.id,+b.dataset.id,false);
  };
  fillYt(p);
}
// во вкладке «Мнения»: что игрок сам написал в описаниях видео про сравнение этих уровней с целью (подробности - в истории пары)
async function fillYt(p){
  const box=$('#ytblock'); if(!box) return;
  try{await ensureYt();}catch(e){return;}
  const nl=$('#nlblock'); if(nl){nl.innerHTML=listBlock(p.id); bindListBlock(nl);}   // после загрузки YouTube
  const T=tid(), m=model(p.id), n=[...m.pairs.values()].filter(g=>(g.a===T||g.b===T)&&g.all.some(e=>e.virtual||e.s==='y')&&p.levels.includes(g.a===T?g.b:g.a)).length;
  const el=$('#ytblock'); if(!el||!n) return;
  el.innerHTML=`<div class="ytb">Из описаний YouTube найдены мнения о ${n} парах «уровень — цель». Откройте 🕘 у уровня: там даты, цитаты и ссылки на видео; подтвердите ✓ то, что принимаете.</div>`;
}


/* ---------- «назад» и «вперёд» в браузере (страница «Уровень») ---------- */
history.scrollRestoration='manual';
const scr=()=>$('#tab-'+TAB);   // что сейчас прокручивается
const here=()=>({tab:TAB,sel:SEL,y:scr().scrollTop});
const place=s=>JSON.stringify([s.tab,s.sel]);
const keepLevel=()=>{try{sessionStorage.setItem('pcLevelView',JSON.stringify({tab:TAB,sel:SEL}));}catch(e){}};
function go(change){
  const old=here();
  history.replaceState(old,'');
  change();
  if(place(here())!==place(old)) history.pushState(here(),'');
  keepLevel();
}
window.addEventListener('popstate',e=>{
  if($('#ask')){history.pushState(here(),''); $('#ask').cancel(); return;}
  const s=e.state; if(!s||!s.tab) return;
  closePops();
  SEL=s.sel; OPEN=null; filterQ='';
  tab(s.tab); if(DATA){renderOpinions(); renderSummary();}
  scr().scrollTop=s.y; keepLevel();
});
let LVL='sum';   // что открыто внутри «Уровня»: таблица (sum) или редактор игрока (op)
function tab(name){
  hidePop(); closeDrop();
  if(name!==TAB) SCROLL[TAB]=scr().scrollTop;
  TAB=name; LVL=name;
  $('#tab-sum').classList.toggle('hidden',name!=='sum');
  $('#tab-op').classList.toggle('hidden',name!=='op');
  $('#v-sum').classList.toggle('on',name==='sum');
  $('#v-op').classList.toggle('on',name==='op');
  renderPbar();
}
$('#t-pl').onclick=()=>{location.href='players.html';};
$('#v-sum').onclick=()=>{ if(TAB!=='sum') go(()=>{tab('sum');renderSummary();$('#tab-sum').scrollTop=SCROLL.sum;}); };
$('#v-op').onclick=()=>{ if(TAB!=='op') go(()=>{tab('op');renderOpinions();$('#tab-op').scrollTop=SCROLL.op;}); };

// на «Игроки»: ник в редакторе, «к списку» в истории мнения
function goPlayer(id){location.href='players.html#p='+encodeURIComponent(id);}
function openInPlayers(pid,opt){location.href='players.html#p='+encodeURIComponent(pid)+(opt&&opt.list?'&list='+encodeURIComponent(opt.list):'');}

/* ---------- то, что в общем коде зависит от лестницы ---------- */
$('#f-ver').onchange=()=>scheduleLoad();
document.querySelectorAll('[data-pos]').forEach(b=>b.onclick=()=>{POS_SRC=b.dataset.pos;paintSrc();renderLadder();
  // лист меняет номера уровней везде, поэтому применяем сразу (если уже не идёт загрузка)
  $('#btn-load').disabled?askReload():$('#btn-load').click();});

/* ---------- запуск ---------- */
syncPoll();
(async()=>{
  const s=await api('/api/state');
  fillForm(s.params||s.last);
  renderLadder();
  if(s.running) poll();
  else if(s.data) await setData(s.data);
  else if($('#f-target').value&&$('#f-top').value&&$('#f-bottom').value) $('#btn-load').click();   // обновляем сами при открытии
  // вернулись на страницу: открываем то, что было открыто (из истории браузера или из этой вкладки)
  let v=history.state&&history.state.tab?history.state:null;
  if(!v){try{v=JSON.parse(sessionStorage.getItem('pcLevelView')||'null');}catch(e){}}
  if(v&&v.tab==='op'&&v.sel!=null&&DATA){SEL=v.sel;tab('op');renderOpinions();}
})();
