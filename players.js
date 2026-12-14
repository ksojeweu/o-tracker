/* players.js - страница «Игроки»: карта уровней игрока, мнения и линии, расстановка, противоречия, машина времени */
/* ---------- вкладка «Игроки»: основа всех мнений. Карта уровней игрока (сверху самый сложный) ---------- */
let PLINFO={}, plRun=0, plTimer=null;
const PLV={}, PLVD={}, MAPV={}, MAPST={};   // PLV - уровни игрока, MAPV - положение карты (сдвиг и масштаб), MAPST - раскладка карты
const MW=250, MH=36, ROWH=104, GAPX=16;
const catName=id=>{const c=CAT&&CAT[id];return c?`${c[1]!=null?'#'+c[1]+' ':''}${c[0]}`:'уровень '+id;};
const trunc=(s,n)=>s.length>n?s.slice(0,n-1)+'…':s;

// уровни, на которых у игрока есть рекорд
function mapNodes(pid){
  const m=model(pid), seen=new Map();
  // только уровни с рекордом из листов (любой процент); мнения сами по себе уровень на карту не добавляют
  for(const [l,pc,v] of (PLV[pid]||[])) seen.set(l,{id:l,pct:pc,video:v,own:true});
  return [...seen.values()].map(n=>{const c=CAT&&CAT[n.id];return {...n,name:c?c[0]:'уровень '+n.id,pos:c&&c[1]!=null?c[1]:1e9};});
}
// Куски равных уровней (двигаются вместе, стоят рядом) и порядок «кто сложнее», по которому их нельзя менять местами.
// Возвращает куски сверху вниз: {ids, pos, preds: кто обязан быть выше, succs: кто ниже}
// Противоречивые мнения уже отсеяны при разборе (solve), поэтому кругов здесь нет.
function mapUnits(pid,nodes,m=model(pid)){
  const ids=new Set(nodes.map(n=>n.id)), rep=new Map(), grp=new Map();
  for(const n of nodes){   // куски равных (равенство может идти и через уровень, которого нет на карте)
    if(rep.has(n.id)) continue;
    const st=[n.id], seen=new Set(st), G={key:n.id,ids:[],pos:Infinity};
    while(st.length){const x=st.pop(); for(const {to,e} of m.all.adj.get(x)||[]) if(e.k==='eq'&&!seen.has(to)){seen.add(to);st.push(to);}}
    for(const x of nodes) if(seen.has(x.id)){rep.set(x.id,n.id);G.ids.push(x);G.pos=Math.min(G.pos,x.pos);}
    grp.set(n.id,G);
  }
  const out=new Map(), indeg=new Map();
  for(const [k,G] of grp){out.set(k,new Set());indeg.set(k,0);G.preds=[];G.succs=[];G.ids.sort((x,y)=>x.pos-y.pos||x.id-y.id);G.ids=G.ids.map(n=>n.id);}
  for(const G of grp.values()){   // идём вниз по мнениям до ближайших уровней, которые есть на карте
    const st=G.ids.map(id=>[id,false]), seen=new Set(G.ids);
    while(st.length){
      const [x,hard]=st.pop();
      for(const {to,e} of m.all.adj.get(x)||[]){
        const h=hard||e.k==='gt', k=rep.get(to);
        if(h&&ids.has(to)&&k!==G.key){
          if(!out.get(G.key).has(k)){out.get(G.key).add(k);indeg.set(k,indeg.get(k)+1);G.succs.push(grp.get(k));grp.get(k).preds.push(G);}
          continue;
        }
        if(!seen.has(to)){seen.add(to);st.push([to,h]);}
      }
    }
  }
  const left=new Set(grp.keys()), list=[];
  while(left.size){
    let best=null;
    for(const k of left) if(indeg.get(k)<=0&&(best===null||grp.get(k).pos<grp.get(best).pos)) best=k;
    if(best===null) break;
    left.delete(best); list.push(grp.get(best));
    for(const t of out.get(best)) indeg.set(t,indeg.get(t)-1);
  }
  return list;
}

/* ---------- расстановка ---------- */
const STEP=66, MINDY=58, SNAP=14, PAD=12, GAP=16;   // шаг по высоте, минимум «выше», примагничивание, поля рамки, зазор
const GL=6, PX=MW+2*PAD+GL, LAYV=`10:${MW}x${MH}:${PAD}`;   // GL - щель между рамками, PX - ширина одной колонки сетки (рамка занимает целое число колонок), LAYV - версия раскладки
let MAPMODE='block', MAPFIND='', FINDOPEN=false;
let MSEL={pid:0,ids:new Set()};   // уровни, выделенные рамкой внутри одного блока (их можно двигать вместе)
// высота между этажами в сложных блоках (в башнях «один под другим» всегда STEP)
const LEVH=99;

function loadPos(pid){
  if(!MAPPOS[pid]){try{MAPPOS[pid]=JSON.parse(localStorage.getItem('pcMap:'+pid));}catch(e){} if(!MAPPOS[pid]||MAPPOS[pid].v!==LAYV) MAPPOS[pid]={n:{},k:{}};}   // старая раскладка (другая версия) не подходит - кладём заново
  return MAPPOS[pid];
}
function savePos(pid){
  const st=MAPST[pid], S={n:{},k:{},v:LAYV};
  for(const c of st.comps) for(const id of c.ids){const q=st.P.get(id);S.n[id]=[q.x,q.y,q.l,q.r].map(Math.round);S.k[id]=c.sig;}
  MAPPOS[pid]=S; try{localStorage.setItem('pcMap:'+pid,JSON.stringify(S));}catch(e){}
}
function boxOf(ids,P){   // рамка вокруг уровней
  let x0=1e9,x1=-1e9,y0=1e9,y1=-1e9;
  for(const id of ids){const q=P.get(id);x0=Math.min(x0,q.x-MW/2,q.l!=null?q.l+PAD:q.x);x1=Math.max(x1,q.x+MW/2,q.r!=null?q.r-PAD:q.x);y0=Math.min(y0,q.y-MH/2);y1=Math.max(y1,q.y+MH/2);}
  x0-=PAD;x1+=PAD;y0-=PAD;y1+=PAD;
  // рамка всегда занимает целые клетки сетки, поэтому при любой высоте этажей блоки складываются без щелей
  const W=Math.ceil((x1-x0+GL-1)/PX)*PX-GL, H=Math.ceil((y1-y0+GL-1)/STEP)*STEP-GL, ex=(W-(x1-x0))/2;
  return {x0:x0-ex,x1:x1+ex,y0,y1:y0+H};
}
// Сетка: рамка по ширине всегда занимает целое число колонок (PX), поэтому блоки стоят ровными рядами без щелей.
// Занятость хранится по колонкам: списком отрезков по высоте. Из свободных мест берём самое близкое к «верху по центру»:
// оценка = высота + TILT * отступ от середины. Чем меньше TILT, тем шире расползаются блоки, чем больше - тем уже и выше.
const TILT=.8;
function packSpot(occ,x0g,NC,wc,h){
  let best=null;
  for(let c0=0;c0<=NC-wc;c0++){
    const ys=new Set([0]);
    for(let c=c0;c<c0+wc;c++) for(const [,z] of occ.get(c)||[]) ys.add(z+GL);
    const x=x0g+c0*PX, cx=x+wc*PX/2;
    for(const y of [...ys].sort((p,q)=>p-q)){
      let ok=true;
      for(let c=c0;c<c0+wc&&ok;c++) for(const [p,z] of occ.get(c)||[]) if(p<y+h+GL-1&&z>y-GL+1){ok=false;break;}
      if(!ok) continue;
      const sc=y+TILT*Math.abs(cx);
      if(!best||sc<best.sc) best={x,y,sc};
      break;   // это самое высокое свободное в этих колонках
    }
  }
  return best;
}
// После перетаскивания: все блоки «всплывают» вверх, пустые колонки схлопываются.
// first - уровень из блока, который тянули: он имеет преимущество на место, куда его бросили.
function compact(pid,first){
  // Ручная расстановка: блок остаётся там, куда его бросили (по сетке, край к краю). Вверх ничего не «всплывает» -
  // это делает только первая авторасстановка. Если бросили на чужой блок, чужой сдвигается вниз.
  // Сквозных дырок не оставляем: пустые целиком колонки и пустые целиком ряды схлопываются.
  const st=MAPST[pid];
  const L=st.comps.map(c=>{const b=boxOf(c.ids,st.P);return {c,b,w:Math.max(1,Math.round((b.x1-b.x0+GL)/PX)),h:Math.max(1,Math.round((b.y1-b.y0+GL)/STEP)),hot:c.ids.includes(first)};});
  const rest=L.filter(o=>!o.hot), base=rest.length?rest:L;
  const x0g=Math.min(...base.map(o=>o.b.x0)), y0g=Math.min(...base.map(o=>o.b.y0));
  for(const o of L){o.col=Math.round((o.b.x0-x0g)/PX); o.row=Math.round((o.b.y0-y0g)/STEP);}
  const taken=new Set(), key=(c,r)=>c+','+r;
  const free=o=>{for(let i=0;i<o.w;i++) for(let j=0;j<o.h;j++) if(taken.has(key(o.col+i,o.row+j))) return false; return true;};
  for(const o of [...L.filter(o=>o.hot),...L.filter(o=>!o.hot).sort((a,b)=>a.row-b.row||a.col-b.col)]){
    while(!free(o)) o.row++;
    for(let i=0;i<o.w;i++) for(let j=0;j<o.h;j++) taken.add(key(o.col+i,o.row+j));
  }
  const cu=new Set(), ru=new Set();
  for(const o of L){for(let i=0;i<o.w;i++) cu.add(o.col+i); for(let j=0;j<o.h;j++) ru.add(o.row+j);}
  const cs=[...cu].sort((a,b)=>a-b), rs=[...ru].sort((a,b)=>a-b);
  for(const o of L){
    const dx=x0g+cs.indexOf(o.col)*PX-o.b.x0, dy=y0g+rs.indexOf(o.row)*STEP-o.b.y0;
    for(const id of o.c.ids){const q=st.P.get(id); st.P.set(id,{x:q.x+dx,y:q.y+dy,row:q.y+dy,l:q.l+dx,r:q.r+dx});}
  }
}
// раскладка одного связного куска: этажи по цепочке мнений, середина в x=0.
// Уровень, над которым никого нет в цепочке, стоит не на самом верху, а на 1 этаж выше своего ближайшего нижнего.
// Ширина рамки подгоняется под целое число колонок сетки, чтобы блоки стыковались край в край.
function layBlock(units){
  const depth=new Map(), rows=[], L=new Map();
  const dep=u=>{if(!depth.has(u)) depth.set(u,Math.max(0,...u.preds.map(v=>dep(v)+1))); return depth.get(u);};
  units.forEach(dep);
  for(const u of [...units].sort((a,b)=>depth.get(b)-depth.get(a))) if(u.succs.length) depth.set(u,Math.min(...u.succs.map(v=>depth.get(v)))-1);
  for(const u of units) (rows[depth.get(u)]??=[]).push(u);
  const cnt=r=>(r||[]).reduce((s,u)=>s+u.ids.length,0), cmax=Math.max(1,...rows.map(cnt));
  const wc=Math.max(1,Math.ceil((cmax*(MW+GAPX)-GAPX+2*PAD+GL)/PX)), sx=cmax>1?(wc*PX-GL-2*PAD-MW)/(cmax-1):0;
  const step=cmax>1?LEVH:STEP;   // где в этаже больше одного уровня, связи путаются - этажи разносим шире
  for(let d=0;d<rows.length;d++){
    const row=rows[d]; if(!row) continue;
    const under=u=>u.preds.length?u.preds.reduce((s,v)=>s+L.get(v.ids[0]).x,0)/u.preds.length:0;   // ближе к «родителям»
    row.sort((a,b)=>under(a)-under(b)||a.pos-b.pos);
    const ids=row.flatMap(u=>u.ids);
    ids.forEach((id,j)=>L.set(id,{x:Math.round((j-(ids.length-1)/2)*sx),y:d*step}));
  }
  return L;
}
// позиции всех уровней игрока: сохранённые, а для новых и объединившихся блоков - заново
function mapLayout(pid,nodes,pairs,past){   // past - модель на момент в прошлом: раскладываем с нуля, без сохранённых мест
  const units=mapUnits(pid,nodes,past), of=new Map(units.flatMap(u=>u.ids.map(id=>[id,u])));
  const up=new Map(units.map(u=>[u,u])), root=u=>{while(up.get(u)!==u){up.set(u,up.get(up.get(u)));u=up.get(u);}return u;};
  for(const u of units) for(const v of u.succs) up.set(root(v),root(u));
  for(const g of pairs) up.set(root(of.get(g.eff.b)),root(of.get(g.eff.a)));   // любая линия объединяет блоки
  const by=new Map();
  for(const u of units){const r=root(u);if(!by.has(r))by.set(r,{units:[],ids:[],pos:Infinity});const c=by.get(r);c.units.push(u);c.ids.push(...u.ids);c.pos=Math.min(c.pos,u.pos);}
  const comps=[...by.values()].sort((a,b)=>a.pos-b.pos), S=past?{n:{},k:{}}:loadPos(pid), P=new Map(), boxes=[], fresh=[];
  const put=(id,x,y)=>P.set(id,{x,y,row:y});
  for(const c of comps) c.sig=Math.min(...c.ids)+'.'+c.ids.length+([...layBlock(c.units).values()].some(q=>q.x)?':'+LEVH:'');
  {   // блоки соединились, разошлись или уровень пропал: старая расстановка уже не подходит, раскладываем всё заново (как «Разложить заново»)
    const have=new Set(units.flatMap(u=>u.ids));
    if(comps.some(c=>c.ids.some(id=>S.n[id]&&S.k[id]!==c.sig))||Object.keys(S.n).some(id=>!have.has(+id))){S.n={};S.k={};}
  }
  let repack=false;
  for(const c of comps){
    if(!c.ids.every(id=>S.n[id])||new Set(c.ids.map(id=>S.k[id])).size>1){repack=true;break;}
    let moved=false;
    for(const u of c.units){   // сверху вниз: если мнения изменились, опускаем нарушителей
      const old=u.ids.map(id=>S.n[id]);
      const y=Math.max(...old.map(q=>q[1]),...u.preds.map(v=>P.get(v.ids[0]).y+MINDY));
      const cx=old.reduce((s,q)=>s+q[0],0)/old.length;
      u.ids.forEach((id,j)=>{const x=cx+(j-(u.ids.length-1)/2)*(MW+GAPX);put(id,x,y);if(Math.abs(x-S.n[id][0])>1||Math.abs(y-S.n[id][1])>1)moved=true;});
    }
    if(moved&&c.ids.some((a,i)=>c.ids.slice(i+1).some(b=>Math.abs(P.get(a).x-P.get(b).x)<MW&&Math.abs(P.get(a).y-P.get(b).y)<MH))){repack=true;break;}
  }
  // ширина блока (l - левый край, r - правый) закрепляется: внутри неё уровни двигаются, но шире блок не станет
  const lockWidth=()=>{for(const c of comps){const b=boxOf(c.ids,P); for(const id of c.ids) Object.assign(P.get(id),{l:b.x0,r:b.x1});}};
  if(!repack){
    for(const [id,q] of P) if(S.n[id][2]!=null) Object.assign(q,{l:S.n[id][2],r:S.n[id][3]});
    lockWidth(); return {units,comps,P};
  }
  // Раскладываем всё заново. Блоки идут от сложных к простым (comps уже так отсортированы):
  // самый сложный встаёт сверху по центру, следующие - вокруг него и ниже
  P.clear();
  const lay=comps.map(c=>{const L=layBlock(c.units),b=boxOf(c.ids,L);return {c,L,b,w:b.x1-b.x0,h:b.y1-b.y0};});
  const area=lay.reduce((s,o)=>s+(o.w+GL)*(o.h+GL),0);
  const size=o=>({cols:Math.round((o.w+GL)/PX),rows:Math.round((o.h+GL)/STEP)});
  // ширина поля: примерно как у экрана (1.65:1), но если есть очень высокий блок, поле уже, чтобы остальное встало рядом и под ним
  const Ht=Math.max(...lay.map(o=>o.h+GL),Math.sqrt(area/1.65));
  let NC=Math.max(1,...lay.map(o=>size(o).cols),Math.ceil(1.1*area/Ht/PX));
  if(lay.length&&(NC-size(lay[0]).cols)%2) NC++;   // чтобы самый сложный блок встал ровно по центру
  const x0g=-NC*PX/2;
  const occ=new Map(), occAdd=r=>{for(let c=Math.floor((r.x0-x0g+1)/PX);c<=Math.floor((r.x1-1-x0g)/PX);c++) {if(!occ.has(c)) occ.set(c,[]); occ.get(c).push([r.y0,r.y1]);}};
  const set=(o,x,y)=>{for(const [id,q] of o.L) put(id,q.x+x-o.b.x0,q.y+y-o.b.y0); occAdd(boxOf(o.c.ids,P));};
  for(const o of lay){const at=packSpot(occ,x0g,NC,size(o).cols,o.h); set(o,at.x,at.y);}
  lockWidth();
  return {units,comps,P};
}
// Линия сверху вниз не должна идти сквозь чужой уровень. Если прямая кривая кого-то задевает, ведём её по дорожкам:
// в щели между уровнями две дорожки (на 1/3 ширины от каждого края), в промежутке между этажами так же по высоте.
// lanes помнит занятые участки, чтобы две линии не слились в одну. null - обходить нечего.
const LANE=10;   // треть щели в 30 пикселей
function detour(a,b,x1,y1,x2,y2,P,lanes){
  const near=[...P].filter(([id,n])=>id!==a&&id!==b&&n.y+MH/2>y1+1&&n.y-MH/2<y2-1).map(([,n])=>n);
  if(!near.length) return null;
  const mid=(y1+y2)/2;
  const bez=(t,p0,p1,p2,p3)=>(1-t)**3*p0+3*(1-t)**2*t*p1+3*(1-t)*t*t*p2+t**3*p3;   // точка на кривой Безье
  let hit=false;
  for(let i=1;i<60&&!hit;i++){
    const x=bez(i/60,x1,x1,x2,x2), y=bez(i/60,y1,mid,mid,y2);
    hit=near.some(n=>Math.abs(x-n.x)<MW/2+2&&Math.abs(y-n.y)<MH/2-1);
  }
  if(!hit) return null;
  // занятые уровнями отрезки по горизонтали; всё между ними - свободные щели
  const busy=[];
  for(const [l,r] of near.map(n=>[n.x-MW/2,n.x+MW/2]).sort((p,q)=>p[0]-q[0])){
    const last=busy[busy.length-1];
    if(last&&l-last[1]<16) last[1]=Math.max(last[1],r); else busy.push([l,r]);
  }
  const cand=[];
  for(let k=1;k<=8;k++) cand.push(busy[0][0]-k*LANE,busy[busy.length-1][1]+k*LANE);   // снаружи слева и справа
  for(let i=1;i<busy.length;i++){
    const L=busy[i-1][1], R=busy[i][0], o=Math.min(LANE,(R-L)/3);
    cand.push(L+o,R-o);
  }
  const taken=c=>lanes.v.filter(q=>Math.abs(q.x-c)<7&&q.y0<y2&&q.y1>y1).length;
  const cost=c=>taken(c)*1e6+Math.abs(c-x1)+Math.abs(c-x2);   // сначала свободные дорожки, из них ближайшая
  const cx=cand.reduce((best,c)=>cost(c)<cost(best)?c:best);
  lanes.v.push({x:cx,y0:y1,y1:y2});
  // высота горизонтального участка: y - край уровня, dir - в какую сторону от него (1 вниз, -1 вверх)
  const level=(y,dir,node,xa,xb)=>{
    const x0=Math.min(xa,xb), x3=Math.max(xa,xb);
    const free=h=>!lanes.h.some(q=>q.node!==node&&Math.abs(q.y-h)<4&&q.x0<x3&&q.x1>x0);
    const h=[1,2,1.5,.5,2.5].map(k=>y+dir*k*LANE).find(free)??y+dir*LANE;
    lanes.h.push({node,y:h,x0,x1:x3});
    return h;
  };
  const ya=level(y1,1,'out'+a,x1,cx), yb=level(y2,-1,'in'+b,cx,x2);
  const s1=Math.sign(cx-x1), s2=Math.sign(x2-cx), r=Math.min(5,Math.abs(cx-x1)/2,Math.abs(x2-cx)/2);   // r - скругление углов
  return {d:`M${x1} ${y1} L${x1} ${ya-r} Q${x1} ${ya} ${x1+s1*r} ${ya} L${cx-s1*r} ${ya} Q${cx} ${ya} ${cx} ${ya+r} L${cx} ${yb-r} Q${cx} ${yb} ${cx+s2*r} ${yb} L${x2-s2*r} ${yb} Q${x2} ${yb} ${x2} ${yb+r} L${x2} ${y2}`,mx:cx,my:mid};
}
function edgeSvg(e,g,P,lanes={v:[],h:[]}){
  const A=P.get(e.a), B=P.get(e.b), cls=['me',e.k,e.ok?'ok':(e.s==='y'?'yt':'un'),e.s==='y'?'auto':'hand'];   // цвет - подтверждено или нет, вид линии - источник: сплошная ручное, пунктир авто
  if(g.bad) cls.push('bad');
  else if(g.changed&&!e.ok) cls.push('mix');
  if(CYCK.has(pkey(e.a,e.b))) cls.push('cyc');   // звено цепочки, с которой спорит выбранная оранжевая линия   // конфликт: про пару говорили разное, галочки ещё нет
  if(MAPSEL&&MAPSEL.kind==='edge'&&pkey(MAPSEL.a,MAPSEL.b)===pkey(e.a,e.b)) cls.push('sel');
  let d, mx, my;
  if(e.k==='gt'){   // a сложнее b: от нижнего края a к верхнему краю b
    if(B.y>A.y){const y1=A.y+MH/2,y2=B.y-MH/2,dy=(y2-y1)/2,xa=A.x,xb=B.x;d=`M${xa} ${y1} C${xa} ${y1+dy} ${xb} ${y2-dy} ${xb} ${y2}`;mx=(xa+xb)/2;my=(y1+y2)/2;
      const w=detour(e.a,e.b,xa,y1,xb,y2,P,lanes); if(w) ({d,mx,my}=w);}
    else if(B.y===A.y){const y=A.y-MH/2;d=`M${A.x} ${y} C${A.x} ${y-42} ${B.x} ${y-42} ${B.x} ${y}`;mx=(A.x+B.x)/2;my=y-32;}
    else{cls.push('bad');const x1=A.x+MW/2,x2=B.x+MW/2;d=`M${x1} ${A.y} C${x1+90} ${A.y} ${x2+90} ${B.y} ${x2} ${B.y}`;mx=Math.max(x1,x2)+60;my=(A.y+B.y)/2;}
  }else{
    if(A.y===B.y){const l=A.x<B.x?A:B,r=A.x<B.x?B:A,y=A.y;d=`M${l.x+MW/2} ${y} L${r.x-MW/2} ${y}`;mx=(l.x+r.x)/2;my=y-6;}
    else{const U=A.y<B.y?A:B,D=A.y<B.y?B:A,y1=U.y+MH/2,y2=D.y-MH/2,dy=(y2-y1)/2,xu=U.x,xd=D.x;d=`M${xu} ${y1} C${xu} ${y1+dy} ${xd} ${y2-dy} ${xd} ${y2}`;mx=(xu+xd)/2;my=(y1+y2)/2;}
  }
  const lab=[e.c?'💬':'',e.ok?'✓':''].join('');
  return `<g class="${cls.join(' ')}" data-a="${e.a}" data-b="${e.b}"><path class="hit" d="${d}"/><path class="ln" d="${d}"${e.k==='gt'?` marker-end="url(#ar-${cls.includes('bad')?'bad':cls.includes('cyc')?'cyc':cls.includes('mix')?'mix':e.ok?'ok':e.s==='y'?'yt':'un'})"`:''}/>${lab?`<text class="el" x="${mx+9}" y="${my+4}">${lab}</text>`:''}</g>`;
}
// Проигравшие мнения пары: по одной бледной дуге на каждый другой вариант (> < =), взятый из самого сильного мнения.
// Дуги расходятся в разные стороны от действующей линии. Отозванные не показываем.
function ghostSvg(g,P){
  const seen=new Set([verdictOf(g.eff)]), lose=[];
  for(const e of g.all.filter(e=>!e.off).sort(cmpEv)) if(!seen.has(verdictOf(e))){seen.add(verdictOf(e)); lose.push(e);}
  return lose.map((e,i)=>{
    const A=P.get(e.a), B=P.get(e.b), side=i?-1:1;
    let x1,y1,x2,y2,cx,cy;
    if(Math.abs(A.y-B.y)>MH){   // уровни на разной высоте: дуга сбоку
      const down=B.y>A.y?1:-1;
      x1=A.x+side*MW*.3; y1=A.y+down*MH/2; x2=B.x+side*MW*.3; y2=B.y-down*MH/2;
      cx=(x1+x2)/2+side*70; cy=(y1+y2)/2;
    }else{   // на одной высоте: дуга сверху или снизу
      x1=A.x; y1=A.y-side*MH/2; x2=B.x; y2=B.y-side*MH/2;
      cx=(x1+x2)/2; cy=(y1+y2)/2-side*55;
    }
    const d=`M${x1} ${y1} Q${cx} ${cy} ${x2} ${y2}`;
    return `<g class="me ghost ${e.k} ${e.s==='y'?'auto':'hand'}" data-a="${e.a}" data-b="${e.b}"><title>${esc(relLabel(e,catName))}</title><path class="hit" d="${d}"/><path class="ln" d="${d}"${e.k==='gt'?` marker-end="url(#ar-${e.s==='y'?'yt':'un'})"`:''}/></g>`;
  }).join('');
}
// Лишние стрелки: если есть A→B и B→C, то A→C и так понятна по цепочке. Возвращает список без таких стрелок.
// Оставляем всегда: подтверждённые, с комментарием, «говорили разное», стрелки выбранного уровня/пары и идущие против порядка.
function mapReduce(vis,P){
  const down=g=>g.eff.k==='gt'&&!g.bad&&P.get(g.eff.b).row>P.get(g.eff.a).row;
  const out=new Map(); for(const g of vis) if(down(g)){ if(!out.has(g.eff.a)) out.set(g.eff.a,[]); out.get(g.eff.a).push(g); }
  const reach=new Map(), bit=new Map(), implied=new Set();
  [...P.keys()].forEach((id,i)=>bit.set(id,1n<<BigInt(i)));
  for(const id of [...P.keys()].sort((x,y)=>P.get(y).row-P.get(x).row)){   // снизу вверх
    let r=0n;
    for(const g of (out.get(id)||[]).sort((x,y)=>P.get(x.eff.b).row-P.get(y.eff.b).row)){
      const b=g.eff.b;
      if(r&bit.get(b)) implied.add(g); else r|=bit.get(b)|reach.get(b);
    }
    reach.set(id,r);
  }
  const picked=e=>MAPSEL&&(MAPSEL.kind==='node'?(e.a===MAPSEL.id||e.b===MAPSEL.id):pkey(MAPSEL.a,MAPSEL.b)===pkey(e.a,e.b));
  return vis.filter(g=>!implied.has(g)||g.eff.ok||g.eff.c||g.changed||g.bad||picked(g.eff)||CYCK.has(pkey(g.eff.a,g.eff.b)));
}
function mapSvg(pid){
  const nodes=mapNodes(pid), ids=new Set(nodes.map(n=>n.id)), m=model(pid);
  const pairs=[...m.pairs.values()].filter(g=>g.eff&&ids.has(g.eff.a)&&ids.has(g.eff.b));
  MAPST[pid]={...mapLayout(pid,nodes,pairs),nodes,pairs};
  savePos(pid);
  return `<defs>${['ok','un','yt','mix','bad','cyc'].map(k=>`<marker id="ar-${k}" class="ar ${k}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z"/></marker>`).join('')}</defs><g id="mapg">${mapDraw(pid)}</g>`;
}
// какие уровни сейчас подсвечены: один (открыт уровень) или два (открыто или создаётся мнение)
const selIds=()=>!MAPSEL||MAPSEL.kind==='player'?[]:MAPSEL.kind==='node'?[MAPSEL.id]:[MAPSEL.a,MAPSEL.b];
// Цвет уровня по месту в топе: [место, [красный, зелёный, синий]]. Наверху топа точки стоят часто,
// поэтому там цвет меняется быстро, а внизу - медленно.
const HEAT=[[1,[255,35,35]],[20,[230,45,75]],[50,[185,60,135]],[100,[135,80,195]],[200,[65,110,235]],[500,[35,160,165]],[1200,[40,200,90]]];
function heat(pos){
  let i=1; while(i<HEAT.length-1&&pos>HEAT[i][0]) i++;
  const [p0,c0]=HEAT[i-1], [p1,c1]=HEAT[i];
  const t=Math.max(0,Math.min(1,Math.log(pos/p0)/Math.log(p1/p0)));   // 0 - у первой точки, 1 - у второй
  return `rgb(${c0.map((v,k)=>Math.round(v+(c1[k]-v)*t)).join(',')})`;
}
/* ---------- машина времени ---------- */
// Раскладка карты считается по итоговому состоянию (она не прыгает), а на момент T показывается только то, что уже было:
// уровни, пройденные к T, и мнения с датой не позже T. Всё, что нужно для этого, зависит только от того, сколько событий
// (прохождений и мнений) уже наступило, поэтому карту перерисовываем лишь тогда, когда это число меняется.
const TMS={}, TMI=new Map(), TMC=new Map();
let TMOPEN=false, TMRAF=0, TMN=Date.now();   // TMN - «сейчас» для ползунка
const TMBASE=40000, TMSPEED=[.5,1,2,4,8];    // вся история игрока проигрывается за TMBASE мс при скорости ×1
const I_PAUSE='M5.5 3v10M10.5 3v10', I_PREV='M4 3v10M12.5 3L6.5 8l6 5z', I_NEXT='M12 3v10M3.5 3l6 5-6 5z';
const tmOf=pid=>TMS[pid]||(TMS[pid]={t:null,speed:1,play:false,keys:null,fresh:null,uiIdx:-2});
const tmActive=pid=>TMOPEN&&!!TMS[pid]&&TMS[pid].t!=null;
const tmFmt=t=>{const d=new Date(t);return String(d.getDate()).padStart(2,'0')+'.'+String(d.getMonth()+1).padStart(2,'0')+'.'+d.getFullYear();};
const srcColor=e=>(FROM[e.s==='y'?'ytd':e.from]||[0,'#9a9aa3'])[1];
// число событий со временем не больше T
function tmCount(evs,T){let lo=0,hi=evs.length;while(lo<hi){const mid=(lo+hi)>>1;if(evs[mid].t<=T)lo=mid+1;else hi=mid;}return lo;}
// Когда что появляется. Уровень виден с даты прохождения (своя дата важнее даты видео); нет даты - с первого мнения о нём,
// но не раньше, чем пройден второй уровень этого мнения; нет ни даты, ни мнений - в прошлом не показывается.
function tmInfo(pid){
  const m=model(pid), c=TMI.get(pid); if(c&&c.m===m) return c;
  const nodes=mapNodes(pid), ids=new Set(nodes.map(n=>n.id)), pass=new Map(), first=new Map(), ops=[];
  for(const n of nodes){const t=Date.parse(m.dt.get(n.id)||(PLVD[pid]||{})[n.id]||''); if(t) pass.set(n.id,t);}
  for(const g of m.pairs.values()){
    if(!ids.has(g.a)||!ids.has(g.b)) continue;
    for(const e of g.all){
      if(e.off) continue;
      const t=Date.parse(e.d); if(!t) continue;
      ops.push({t,e,g});
      for(const [x,y] of [[g.a,g.b],[g.b,g.a]]) if(!pass.has(x)){const v=Math.max(t,pass.get(y)||0); if(!(first.get(x)<=v)) first.set(x,v);}
    }
  }
  const vf=new Map();   // уровень -> с какого момента виден
  for(const n of nodes){const t=pass.has(n.id)?pass.get(n.id):first.get(n.id); if(t!=null) vf.set(n.id,t);}
  const byPair=new Map();
  for(const o of ops){const k=pkey(o.g.a,o.g.b); if(!byPair.has(k)) byPair.set(k,[]); byPair.get(k).push(o);}
  for(const l of byPair.values()){l.sort((x,y)=>x.t-y.t||(x.e.t||0)-(y.e.t||0)); l.forEach((o,i)=>{o.mind=i>0&&verdictOf(l[i-1].e)!==verdictOf(o.e);});}   // передумал: сказал не то, что в прошлый раз
  const evs=[];
  for(const [id,t] of pass) evs.push({t,at:t,k:'pass',id});
  for(const o of ops) evs.push({t:Math.max(o.t,vf.get(o.g.a),vf.get(o.g.b)),at:o.t,k:'op',e:o.e,mind:o.mind});
  evs.sort((x,y)=>x.t-y.t||(x.k==='pass'?0:1)-(y.k==='pass'?0:1));
  const r={m,vf,evs,t0:evs.length?evs[0].t:null}; TMI.set(pid,r); return r;
}
// своя блочная расстановка для момента в прошлом: только из того, что тогда уже было
function tmLay(pid,tv){
  if(!tv.lay){
    const nodes=mapNodes(pid).filter(n=>tv.vis.has(n.id));
    const pairs=[...tv.m.pairs.values()].filter(g=>g.eff&&tv.vis.has(g.eff.a)&&tv.vis.has(g.eff.b));
    tv.lay={...mapLayout(pid,nodes,pairs,tv.m),nodes,pairs};
    tmPlace(pid,tv.lay);
  }
  return tv.lay;
}
// Блоки в прошлом стоят там же, где стоят на настоящей карте (MAPST), поэтому конец таймлайна совпадает с «сейчас».
function tmPlace(pid,lay){
  const now=MAPST[pid];
  // набор связей между этими уровнями: если совпал с нынешним, блок уже в окончательном виде
  const links=(pairs,ids)=>pairs.filter(g=>ids.includes(g.eff.a)&&ids.includes(g.eff.b)).map(g=>verdictOf(g.eff)).sort().join();
  const parts=new Map();   // нынешний блок -> его куски в прошлом
  for(const c of lay.comps){
    const f=now.comps.find(f=>f.ids.includes(c.ids[0]));
    if(!parts.has(f)) parts.set(f,[]);
    parts.get(f).push(c);
  }
  const placed=[];
  const put=(c,x,y)=>{   // левый верхний угол куска; если там занято - опускаем ниже
    const b=boxOf(c.ids,lay.P), w=b.x1-b.x0, h=b.y1-b.y0;
    for(let o;(o=placed.find(o=>x<o.x1&&x+w>o.x0&&y<o.y1+GL-1&&y+h+GL-1>o.y0));) y=o.y1+GL;
    for(const id of c.ids){const q=lay.P.get(id), dx=x-b.x0, dy=y-b.y0; lay.P.set(id,{x:q.x+dx,y:q.y+dy,row:q.y+dy,l:q.l+dx,r:q.r+dx});}
    placed.push(boxOf(c.ids,lay.P));
  };
  // сначала готовые блоки (копия настоящих координат), потом неполные, сверху вниз
  const rest=[];
  for(const [f,list] of parts){
    const c=list[0];
    if(list.length===1&&c.ids.length===f.ids.length&&links(lay.pairs,c.ids)===links(now.pairs,f.ids)){
      for(const id of c.ids) lay.P.set(id,{...now.P.get(id)});
      placed.push(boxOf(c.ids,lay.P));
    }else rest.push({list,F:boxOf(f.ids,now.P)});
  }
  for(const {list,F} of rest.sort((a,b)=>a.F.y0-b.F.y0||a.F.x0-b.F.x0)){
    // куски укладываем внутри рамки будущего блока: в ряд, а что не влезло - ниже
    const size=c=>{const b=boxOf(c.ids,lay.P);return {w:b.x1-b.x0,h:b.y1-b.y0,cols:Math.round((b.x1-b.x0+GL)/PX)};};
    const NC=Math.max(Math.round((F.x1-F.x0+GL)/PX),...list.map(c=>size(c).cols)), mid=(F.x0+F.x1)/2, occ=new Map();
    for(const c of list){
      const z=size(c);
      if(list.length===1){put(c,mid-z.w/2,F.y0); continue;}
      const at=packSpot(occ,-NC*PX/2,NC,z.cols,z.h), c0=Math.round((at.x+NC*PX/2)/PX);
      for(let i=c0;i<c0+z.cols;i++){if(!occ.has(i)) occ.set(i,[]); occ.get(i).push([at.y,at.y+z.h]);}
      put(c,mid+at.x,F.y0+at.y);
    }
  }
}
// плавный переезд уровней со старых мест на новые; рамки и линии проявляются
function tmAnimate(g,old){
  const css=t=>t.replace(/translate\(([-\d.]+) ([-\d.]+)\)/,'translate($1px, $2px)');
  for(const el of g.querySelectorAll('.mn')){
    const a=old.get(el.dataset.id), b=el.getAttribute('transform');
    if(!a) el.animate([{opacity:0,offset:0}],350);
    else if(a!==b) el.animate([{transform:css(a)},{transform:css(b)}],{duration:350,easing:'ease-in-out'});
  }
  for(const el of g.querySelectorAll('.frame,.me,.sk')) el.animate([{opacity:0,offset:0}],450);
}
// что видно на выбранный момент (или null, если машина времени выключена или стоит на «сейчас»)
function tmView(pid){
  if(!tmActive(pid)) return null;
  const info=tmInfo(pid), S=tmOf(pid), idx=tmCount(info.evs,S.t);
  const c=TMC.get(pid); if(c&&c.info===info&&c.idx===idx) return c;
  const Te=idx?info.evs[idx-1].t:-8e15, m=buildModel(pid,Te), vis=new Set(), mind=new Set();
  for(const [id,t] of info.vf) if(t<=Te) vis.add(id);
  for(const [k,g] of m.pairs){const l=g.all.filter(e=>!e.off); if(l.length>1&&verdictOf(l[0])!==verdictOf(l[1])) mind.add(k);}
  const v={info,idx,Te,m,vis,mind}; TMC.set(pid,v); return v;
}
const tmKeys=tv=>({n:new Set(tv.vis),e:new Set([...tv.m.pairs].filter(([k,g])=>g.eff&&tv.vis.has(g.eff.a)&&tv.vis.has(g.eff.b)).map(([k,g])=>k+'|'+verdictOf(g.eff)))});
function tmRender(pid){
  const svg=$('#mapsvg'); if(!svg) return;
  const S=tmOf(pid), tv=tmView(pid);
  S.fresh=null;
  if(tv){   // что появилось с прошлого раза - мигает (если сразу много, не мигаем)
    const k=tmKeys(tv);
    if(S.keys){const fn=[...k.n].filter(x=>!S.keys.n.has(x)), fe=[...k.e].filter(x=>!S.keys.e.has(x)); if(fn.length+fe.length<=12) S.fresh={n:new Set(fn),e:new Set(fe)};}
    S.keys=k;
  }else S.keys=null;
  svg.classList.toggle('tm',!!tv);
  const g=$('#mapg'), old=new Map([...g.querySelectorAll('.mn')].map(el=>[el.dataset.id,el.getAttribute('transform')]));
  g.innerHTML=mapDraw(pid);
  tmAnimate(g,old);
  tmUi(pid);
}
function tmSet(pid,t){
  const S=tmOf(pid), info=tmInfo(pid), cnt=x=>x==null?-1:tmCount(info.evs,x), before=cnt(S.t);
  S.t=t!=null&&t<TMN?t:null;
  if(S.t!=null&&MAPSEL){MAPSEL=null; const side=$('#mapside'); if(side) side.innerHTML=''; $('#pl-cfg')?.classList.remove('act');}   // в прошлом ничего не правим
  if(cnt(S.t)!==before) tmRender(pid); else tmUi(pid);
}
function tmBtn(pid){
  const S=tmOf(pid), p=$('#tm-play'); if(!p) return;
  p.innerHTML=ic(S.play?I_PAUSE:I_PLAY,14); p.classList.toggle('on',S.play);
  p.title=S.play?'пауза (пробел)':'играть (пробел)'; $('#tm-speed').textContent='×'+S.speed;
}
function tmUi(pid){
  const S=tmOf(pid), info=tmInfo(pid), N=info.evs.length, dt=$('#tm-date'); if(!dt) return;
  dt.textContent=S.t==null?'сейчас':tmFmt(S.t);
  const R=$('#tm-range'); if(R) R.value=S.t==null?TMN:S.t;
  const idx=S.t==null?N:tmCount(info.evs,S.t);
  if(S.uiIdx===idx) return;
  S.uiIdx=idx;
  $('#tm-cnt').textContent=idx+' / '+N;
  const feed=$('#tm-feed'); [...feed.children].forEach((el,i)=>{el.classList.toggle('done',i<idx);el.classList.toggle('cur',S.t!=null&&i===idx-1);});
  const cur=S.t!=null&&feed.children[idx-1];
  if(cur) feed.scrollTop=cur.offsetTop-feed.clientHeight/2+cur.offsetHeight/2;
}
function tmStop(pid){const S=tmOf(pid); S.play=false; cancelAnimationFrame(TMRAF); tmBtn(pid);}
function tmPlay(pid,on){
  const S=tmOf(pid), info=tmInfo(pid); cancelAnimationFrame(TMRAF);
  S.play=on&&info.evs.length>0; tmBtn(pid);
  if(!S.play) return;
  const t0=info.t0-864e5, span=TMN-t0;
  if(S.t==null) tmSet(pid,t0);   // с «сейчас» играем сначала
  let last=performance.now();
  const step=now=>{
    if(!S.play||!$('#tm-range')) return;   // вкладку перерисовали: bindTm запустит заново
    const dt=Math.min(100,now-last); last=now;
    const nt=(S.t==null?t0:S.t)+span*dt/TMBASE*S.speed;
    if(nt>=TMN){S.play=false; tmSet(pid,null); tmBtn(pid); return;}
    tmSet(pid,nt); TMRAF=requestAnimationFrame(step);
  };
  TMRAF=requestAnimationFrame(step);
}
// шаг на одно событие: dir>0 вперёд (после последнего - «сейчас»), dir<0 назад
function tmStep(pid,dir){
  const S=tmOf(pid), info=tmInfo(pid), evs=info.evs, N=evs.length; if(!N) return;
  tmStop(pid);
  const idx=S.t==null?N:tmCount(evs,S.t), Te=idx?evs[idx-1].t:-Infinity;
  if(dir>0){ if(S.t==null) return; const nx=evs.find(e=>e.t>Te); tmSet(pid,nx?nx.t:null); }
  else if(S.t==null) tmSet(pid,evs[N-1].t);
  else if(idx){let prev=null; for(const e of evs) if(e.t<Te) prev=e; tmSet(pid,prev?prev.t:info.t0-864e5);}
}
const I_CLOCK='M8 2a6 6 0 100 12A6 6 0 008 2zM8 4.8V8l2.4 1.6';
function tmDock(pid){
  if(!TMOPEN) return '';
  TMN=Date.now();
  const info=tmInfo(pid), S=tmOf(pid), evs=info.evs;
  const close=`<button type="button" class="ibtn" id="tm-close" title="закрыть машину времени" aria-label="закрыть">${ic(I_X,14)}</button>`;
  if(!evs.length) return `<div class="ovl tmdock" id="tm-dock"><div class="tmtop"><b>Машина времени</b><span class="mut">у этого игрока нет ни дат прохождения, ни мнений с датами</span><span class="sp"></span>${close}</div></div>`;
  const t0=info.t0-864e5, span=TMN-t0, X=t=>((t-t0)/span*1000).toFixed(1);
  let marks='', years='';
  for(let y=new Date(info.t0).getFullYear()+1,ye=new Date(TMN).getFullYear();y<=ye;y++){
    const t=new Date(y,0,1).getTime(); if(t<=t0||t>=TMN) continue;
    marks+=`<line class="yr" x1="${X(t)}" x2="${X(t)}" y1="0" y2="28"/>`; years+=`<span class="tmyr" style="left:${(X(t)/10).toFixed(2)}%">${y}</span>`;
  }
  for(const ev of evs) marks+=ev.k==='pass'?`<line class="pm" x1="${X(ev.t)}" x2="${X(ev.t)}" y1="15" y2="28"/>`
    :`<line${ev.mind?' class="md"':''} stroke="${srcColor(ev.e)}" x1="${X(ev.t)}" x2="${X(ev.t)}" y1="0" y2="${ev.mind?16:13}"/>`;
  const feed=evs.map(ev=>{
    const txt=esc(ev.k==='pass'?'прошёл '+catName(ev.id):relLabel(ev.e,catName));
    return `<div class="tmev${ev.k==='pass'?' ps':''}" data-t="${ev.t}"><i style="background:${ev.k==='pass'?'var(--fg)':srcColor(ev.e)}"></i><time>${tmFmt(ev.at)}</time><span title="${txt}">${txt}</span>${ev.mind?'<b>передумал</b>':''}</div>`;}).join('');
  const bt=(id,t,svg)=>`<button type="button" id="${id}" title="${t}">${svg}</button>`;
  return `<div class="ovl tmdock" id="tm-dock"><div class="tmtop">${bt('tm-prev','событие назад (←)',ic(I_PREV,14))}${bt('tm-play','играть (пробел)','')}${bt('tm-next','событие вперёд (→)',ic(I_NEXT,14))}
      <button type="button" id="tm-speed" title="скорость"></button><span class="tmdate" id="tm-date"></span><span class="mut" id="tm-cnt"></span>
      <span class="sp"></span><button type="button" id="tm-now" title="вернуться в сегодняшний день">сейчас</button>${close}</div>
    <div class="tmtrack" title="сверху мнения (цвет — источник), снизу прохождения уровней; толстая отметка — человек передумал"><svg viewBox="0 0 1000 28" preserveAspectRatio="none">${marks}</svg>${years}<input type="range" id="tm-range" min="${t0}" max="${TMN}" step="3600000" value="${S.t==null?TMN:S.t}" aria-label="момент времени"></div>
    <div id="tm-feed">${feed}</div></div>`;
}
function bindTm(pid){
  cancelAnimationFrame(TMRAF);
  const dock=$('#tm-dock'); if(!dock) return;
  const S=tmOf(pid), close=()=>{TMOPEN=false; S.play=false; S.t=null; S.keys=null; S.fresh=null; renderPlayers();};
  $('#tm-close').onclick=close;
  if(!$('#tm-range')) return;   // событий нет, только пустая панель
  const stopAnd=f=>(...a)=>{tmStop(pid); f(...a);};
  $('#tm-range').oninput=stopAnd(e=>tmSet(pid,+e.target.value));
  $('#tm-now').onclick=stopAnd(()=>tmSet(pid,null));
  $('#tm-play').onclick=()=>tmPlay(pid,!S.play);
  $('#tm-prev').onclick=()=>tmStep(pid,-1);
  $('#tm-next').onclick=()=>tmStep(pid,1);
  $('#tm-speed').onclick=()=>{S.speed=TMSPEED[(TMSPEED.indexOf(S.speed)+1)%TMSPEED.length]; tmBtn(pid);};
  $('#tm-feed').onclick=stopAnd(e=>{const el=e.target.closest('.tmev'); if(el) tmSet(pid,+el.dataset.t);});
  S.uiIdx=-2; tmUi(pid); tmBtn(pid);
  if(S.play) tmPlay(pid,true);
}
// пробел - играть/пауза, стрелки - шаг по событиям (пока не печатаете в поле)
document.addEventListener('keydown',e=>{
  if(!TMOPEN||TAB!=='pl'||PLSEL==null||e.ctrlKey||e.metaKey||e.altKey||!$('#tm-range')||$('#ask')) return;
  const t=e.target, tag=t&&t.tagName;
  if(tag==='TEXTAREA'||tag==='SELECT'||tag==='BUTTON'||(tag==='INPUT'&&t.type!=='range')) return;
  const pid=Number(PLSEL);
  if(e.key===' '){e.preventDefault(); tmPlay(pid,!tmOf(pid).play);}
  else if((e.key==='ArrowLeft'||e.key==='ArrowRight')&&tag!=='INPUT'){e.preventDefault(); tmStep(pid,e.key==='ArrowRight'?1:-1);}
});

function mapDraw(pid){
  // машина времени: у каждого момента своя расстановка (tmLay), в настоящем - обычная (MAPST)
  const tv=tmView(pid), vset=tv?tv.vis:null, fr=tv?tmOf(pid).fresh:null;
  const {P,comps,units,nodes,pairs}=tv?tmLay(pid,tv):MAPST[pid], byId=new Map(nodes.map(n=>[n.id,n])), m=model(pid);
  let ed='', nd='';
  const hl=selIds();
  const cyc=MAPSEL&&MAPSEL.kind==='edge'?cycleOf(pid,MAPSEL.a,MAPSEL.b):null;
  CYCK=new Set(cyc?cyc.path.map(x=>pkey(x.a,x.b)).filter(k=>k!==pkey(MAPSEL.a,MAPSEL.b)):[]);
  if(MAPMODE==='block') comps.forEach((c,i)=>{const cids=vset?c.ids.filter(id=>vset.has(id)):c.ids; if(!cids.length) return; const b=boxOf(cids,P);ed+=`<rect class="frame${hl.length>1&&c.ids.some(id=>hl.includes(id))?' sel':''}" data-c="${i}" x="${b.x0}" y="${b.y0}" width="${b.x1-b.x0}" height="${b.y1-b.y0}" rx="4"/>`;});
  for(const u of units){const ui=vset?u.ids.filter(id=>vset.has(id)):u.ids; if(ui.length<2) continue; const a=P.get(ui[0]),z=P.get(ui[ui.length-1]);ed+=`<line class="sk" x1="${a.x}" x2="${z.x}" y1="${a.y}" y2="${a.y}"/>`;}
  const vis=mapReduce(pairs,P), lanes={v:[],h:[]};
  const len=g=>Math.abs(P.get(g.eff.a).y-P.get(g.eff.b).y);   // короткие линии выбирают дорожки первыми
  for(const g of [...vis].sort((x,y)=>len(x)-len(y))){
    let es=edgeSvg(g.eff,g,P,lanes);
    if(tv){const k=pkey(g.eff.a,g.eff.b); es=es.replace('class="me ','class="me'+(tv.mind.has(k)?' mind':'')+(fr&&fr.e.has(k+'|'+verdictOf(g.eff))?' tmnew':'')+' ');}   // передумал / появилась только что
    ed+=es;
  }
  // выбран уровень: рядом с действующими бледно показываем проигравшие мнения о его парах
  if(MAPSEL&&MAPSEL.kind==='node') for(const g of pairs) if(g.a===MAPSEL.id||g.b===MAPSEL.id) ed+=ghostSvg(g,P);
  // мнение ещё не сохранено: рисуем его будущую линию
  if(MAPSEL&&MAPSEL.kind==='draft'&&!vis.some(g=>pkey(g.a,g.b)===pkey(MAPSEL.a,MAPSEL.b)))
    ed+=edgeSvg({a:MAPSEL.a,b:MAPSEL.b,k:MAPSEL.eq?'eq':'gt'},{},P).replace('class="me ','class="me sel ');
  for(const [id,pt] of P){
    if(vset&&!vset.has(id)) continue;   // этот уровень к выбранному моменту ещё не пройден
    const n=byId.get(id), sel=hl.includes(id);
    const label=(n.pos<1e9?'#'+n.pos+' ':'')+n.name;
    nd+=`<g class="mn${n.own?'':' ext'}${m.rm.has(id)?' rmv':''}${sel?' sel':''}${fr&&fr.n.has(id)?' tmnew':''}${MSEL.pid===pid&&MSEL.ids.has(id)?' msel':''}" data-id="${id}"${n.pos<1e9?` style="--c:${heat(n.pos)}"`:''} transform="translate(${pt.x-MW/2} ${pt.y-MH/2})"><title>${esc(label)}</title><rect width="${MW}" height="${MH}" rx="9"/><text x="10" y="22">${esc(trunc(label,n.pct!=null&&n.pct<100||n.pct===101?23:31))}</text>${n.pct!=null&&n.pct<100?`<text class="pc" x="${MW-8}" y="21" text-anchor="end">${n.pct}%</text>`:''}${n.pct===101?`<text class="pc" x="${MW-8}" y="21" text-anchor="end">верифер</text>`:''}${Object.entries(PORTS).map(([k,[dx,dy]])=>`<circle class="port" data-side="${k}" cx="${MW/2+dx}" cy="${MH/2+dy}" r="5"/>`).join('')}</g>`;
  }
  return ed+nd+(MAPSEL&&MAPSEL.kind==='node'?litStyle(pid,MAPSEL.id,P,pairs):cyc?cycStyle(cyc):'');
}
// Цикл: выбрана оранжевая линия (мнение отвергнуто, потому что ему противоречит цепочка более сильных мнений).
// Возвращает {e: спорное мнение, path: звенья цепочки} или null.
let CYCK=new Set();   // пары, лежащие в цепочке выбранного цикла (заполняется в mapDraw)
function cycleOf(pid,a,b){
  const m=model(pid), g=m.pairs.get(pkey(a,b));
  if(!g||!g.bad||!g.eff) return null;
  const e=g.eff, G=m.all;
  let path=e.k==='gt'?findPath(G,e.b,e.a,false):(findPath(G,e.a,e.b,true)||findPath(G,e.b,e.a,true));
  if(!path||!path.length)   // две противоположные галочки на одной паре: спорит само встречное мнение
    path=g.all.filter(x=>!x.off&&x.ok&&verdictOf(x)!==verdictOf(e));
  return path.length?{e,path}:null;
}
// всё, кроме цикла, гаснет: остаются спорная линия, звенья цепочки и их уровни
function cycStyle(c){
  const ids=new Set([c.e.a,c.e.b]); for(const x of c.path){ids.add(x.a);ids.add(x.b);}
  let css='.map .mn{opacity:.18}.map .me:not(.ghost){opacity:.1}';
  for(const id of ids) css+=`.map .mn[data-id="${id}"]{opacity:1}`;
  for(const x of [c.e,...c.path]) css+=`.map .me:not(.ghost)[data-a="${x.a}"][data-b="${x.b}"]{opacity:1}`;
  return `<style>${css}</style>`;
}
function cycBox(pid){
  if(!MAPSEL||MAPSEL.kind!=='edge') return '';
  const c=cycleOf(pid,MAPSEL.a,MAPSEL.b); if(!c) return '';
  const li=e=>`<a href="#" data-nd="edge" data-a="${e.a}" data-b="${e.b}">${esc(relLabel(e,catName))}</a>${e.ok?' ✓':''}`;
  return `<div class="cycbox"><b>Цикл</b><p>Это мнение не действует: ему противоречит цепочка.</p><ol>${c.path.map(e=>`<li>${li(e)}</li>`).join('')}<li class="bad">${esc(relLabel(c.e,catName))} — спорное мнение</li></ol></div>`;
}
// выбран уровень: горят все, кто по цепочке сложнее или легче него, чем дальше тем бледнее; остальное гаснет.
// Прямые соседи (в том числе по циклу) горят всегда. Стиль рисуется вместе с картой, поэтому переживает перерисовки.
function litStyle(pid,id,P,pairs){
  const down=chainDist(model(pid).all,id,false), up=chainDist(model(pid).all,id,true), lit=new Map();
  for(const m of [up,down]) for(const [x,n] of m) if(P.has(x)) lit.set(x,Math.min(n,lit.get(x)??n));
  const near=pairs.filter(g=>g.a===id||g.b===id);
  for(const g of near) lit.set(g.a===id?g.b:g.a,1);
  lit.set(id,0);
  if(lit.size<2) return '';   // связей нет - ничего не гасим
  const fade=n=>n<=1?1:Math.max(.4,1-(n-1)*.2);
  let css='.map .mn{opacity:.18}.map .me:not(.ghost){opacity:.12}';
  for(const [x,n] of lit) css+=`.map .mn[data-id="${x}"]{opacity:${fade(n)}}`;
  for(const g of pairs){
    const {a,b}=g.eff, direct=a===id||b===id;
    if(direct||!g.bad&&[down,up].some(m=>m.has(a)&&m.has(b)))
      css+=`.map .me:not(.ghost)[data-a="${a}"][data-b="${b}"]{opacity:${direct?1:fade(Math.max(lit.get(a)??9,lit.get(b)??9))}}`;
  }
  return `<style>${css}</style>`;
}
// точки для связей: смещение от середины блока. Верх с низом - «сложнее», левая с правой - «равны»
const PORTS={t:[0,-MH/2],b:[0,MH/2],l:[-MW/2,0],r:[MW/2,0]}, OPP={t:'b',b:'t',l:'r',r:'l'};
function mapBounds(pid){   // границы содержимого карты
  const tv=tmView(pid), st=tv?tmLay(pid,tv):MAPST[pid]; return st&&st.P.size?boxOf([...st.P.keys()],st.P):null;
}
function fitView(pid,w,h){
  const st=MAPST[pid]; if(!st||!st.P.size) return {tx:w/2,ty:20,k:1};
  const {x0,x1,y0,y1}=mapBounds(pid);
  const k=Math.max(.2,Math.min(1,(w-40)/(x1-x0),(h-75)/(y1-y0))*1.0);
  return {k,tx:w/2-((x0+x1)/2)*k,ty:20-y0*k};
}
// начальный вид: большую карту не ужимаем до нечитаемой, а показываем её верх
function startView(pid,w,h){
  const v=fitView(pid,w,h), B=mapBounds(pid);
  if(!B||v.k>=.6) return v;
  return {k:.6,tx:w/2-(B.x0+B.x1)/2*.6,ty:20-B.y0*.6};
}
function opRow(g){
  const e=g.eff;
  return `<div class="oprow">
      <button class="ib tick" data-nd="ok" data-a="${g.a}" data-b="${g.b}" aria-pressed="${!!e.ok}" title="${e.ok?'снять галочку':'поставить галочку'}">${ICO.ok}</button>
      <div><a href="#" data-nd="edge" data-a="${g.a}" data-b="${g.b}">${esc(relLabel(e,catName))}</a><br>${srcDate(e,fmtD(e.d))}</div></div>`;
}
const profiles=info=>{
  const link=(url,label,title)=>`<a class="plink" href="${url}" target="_blank" rel="noopener noreferrer" title="${title}">${label}</a>`;
  const pcs=info.pc||[];
  return (info.gl!=null?link('https://demonlist.org/profile/'+encodeURIComponent(info.gl),'GL','профиль на Global Demonlist'):'')
    +pcs.map((id,i)=>link('https://pointercrate.com/demonlist/statsviewer?player='+encodeURIComponent(id),pcs.length>1?'PC '+(i+1):'PC','профиль на Pointercrate')).join('');
};
// «настройки» игрока: ссылки на листы, комментарий, количество уровней, списки из YouTube и все его мнения
function playerPanel(pid){
  const info=PLINFO[pid]||{}, links=profiles(info), L=ytLists(pid), M=manLists(pid);
  const ops=[...model(pid).pairs.values()].filter(g=>g.eff).sort((x,y)=>String(y.eff.d||'').localeCompare(String(x.eff.d||'')));
  const sec=(key,title,count,body,extra='')=>`<div class="sblock${FOLD[key]?' folded':''}"><div class="shead">
      <button type="button" class="fold" data-fold="${key}" aria-expanded="${!FOLD[key]}" title="скрыть или показать">${key==='new'?NEWICO:ic('M4 6l4 4 4-4',12)}<span>${title}</span>${count!=null?`<em>${count}</em>`:''}</button>${extra}</div>
      <div class="sbody">${body}</div></div>`;
  return `<div class="pp-player">
    <div class="phead"><b>${esc(info.name||'игрок '+pid)}</b>${links}<button type="button" class="ibtn end" data-nd="close" title="закрыть (Esc)">${ic(I_X)}</button></div>
    <div class="stat"><span>Уровней на карте</span><b>${mapNodes(pid).length}</b></div>
    <textarea class="cm" data-nd="note" rows="1" wrap="off" aria-label="комментарий об игроке" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">${esc(getNote({id:pid}))}</textarea>
    ${sec('new','Добавить',null,newTabs(pid))}
    ${sec('lists','Списки',L.n+M.n,M.html+L.html||'<div class="empty">нет</div>',L.allBtn)}
    ${sec('ops','Мнения',ops.length,ops.map(opRow).join('')||'<div class="empty">пока нет</div>')}</div>`;
}
// какие разделы панели скрыты (запоминается в браузере)

function toggleFold(b){
  const k=b.dataset.fold; FOLD[k]=b.closest('.sblock').classList.toggle('folded'); b.setAttribute('aria-expanded',!FOLD[k]);
  try{localStorage.setItem('pcFold',JSON.stringify(FOLD));}catch(e){}
}
// Вкладка «Список»: уровни без знаков, всегда от самого сложного к самому лёгкому; сохраняется цепочкой пар «сложнее» с общей меткой ls
const lvOpts=pid=>mapNodes(pid).sort((a,b)=>a.pos-b.pos).map(n=>`<option value="${n.id}">${esc(catName(n.id))}</option>`).join('');
const lsRow=(pid,i)=>`<div class="lrow"><span class="lsn">${i}</span><select class="lv" aria-label="уровень ${i}"><option value=""></option>${lvOpts(pid)}</select>
  <button type="button" class="ibtn" data-ls="del" title="убрать из списка">${ic(I_X,12)}</button></div>`;
let NEWTAB='op';
function newListForm(pid){
  return `<div class="pp newls" data-p="${pid}">
    <p class="hint">Сверху самый сложный, ниже — всё легче. Следующая строка появится сама.</p>
    <div class="lsl">${[1,2].map(i=>lsRow(pid,i)).join('')}</div>
    ${opFields()}
    <button type="button" data-pp="save" disabled>Сохранить список</button></div>`;
}
// «Добавить»: две вкладки - одно мнение о паре или целый список
const newTabs=pid=>`<div class="ntabs" role="tablist"><button type="button" role="tab" data-nt="op" class="${NEWTAB==='op'?'on':''}">Мнение</button><button type="button" role="tab" data-nt="ls" class="${NEWTAB==='ls'?'on':''}">Список</button></div>
  <div data-npane="op"${NEWTAB==='op'?'':' hidden'}>${newOpForm(pid)}</div><div data-npane="ls"${NEWTAB==='ls'?'':' hidden'}>${newListForm(pid)}</div>`;
document.addEventListener('click',e=>{
  const t=e.target.closest&&e.target.closest('button[data-nt]');
  if(t){
    NEWTAB=t.dataset.nt; const w=t.closest('.sbody');
    w.querySelectorAll('[data-nt]').forEach(x=>x.classList.toggle('on',x===t));
    w.querySelectorAll('[data-npane]').forEach(x=>x.hidden=x.dataset.npane!==NEWTAB);
    closePops(); return;
  }
  const b=e.target.closest&&e.target.closest('button[data-ls]'); if(!b) return;
  const root=b.closest('.pp'), box=root.querySelector('.lsl');
  if(box.children.length>2) b.closest('.lrow').remove();   // меньше двух строк не остаётся
  fixRows(root); checkForm(root);
});
// последняя строка заполнена - сразу под ней появляется следующая; лишние пустые в конце убираются
function fixRows(root){
  const box=root.querySelector('.lsl'), pid=+root.dataset.p, v=()=>[...box.querySelectorAll('.lv')];
  while(box.children.length>2&&!v()[box.children.length-1].value&&!v()[box.children.length-2].value) box.lastElementChild.remove();
  if(v()[box.children.length-1].value) box.insertAdjacentHTML('beforeend',lsRow(pid,box.children.length+1));
  box.querySelectorAll('.lsn').forEach((n,i)=>n.textContent=i+1);
}
document.addEventListener('change',e=>{
  if(!e.target.classList||!e.target.classList.contains('lv')) return;
  const root=e.target.closest('.pp'); fixRows(root); checkForm(root);
});
// списки, созданные вручную (для раздела «Списки»)
function manLists(pid){
  const by=new Map();
  for(const e of Object.values(EVS)) if(e.p===pid&&e.ls&&!e.del&&isRel(e)){if(!by.has(e.ls)) by.set(e.ls,[]); by.get(e.ls).push(e);}
  const html=[...by].sort((a,b)=>String(b[1][0].d).localeCompare(String(a[1][0].d))).map(([ls,evs])=>{
    const off=evs.every(e=>e.off);
    return `<section class="yl open${off?' off':''}"><header><time>${esc(fmtD(evs[0].d))}</time>
      <button type="button" class="ibtn end" data-ml="${esc(ls)}" title="${off?'вернуть список':'отозвать список'}">${ic(off?I_UNDO:I_X,12)}</button></header>
      <ol>${listOrder(evs).map((x,i)=>`<li><i>${x.eq?'=':i+1}</i><span>${esc(dname(x.id))}</span></li>`).join('')}</ol></section>`;}).join('');
  return {n:by.size,html};
}
function toggleManList(pid,ls){
  const evs=Object.values(EVS).filter(e=>e.p===pid&&e.ls===ls&&!e.del), off=!evs.every(e=>e.off);
  putEvs(evs.map(e=>({...e,off})));
}
// новое мнение прямо из панели игрока. Начатое не теряется при перерисовке: тот же элемент возвращается на место

function newOpForm(pid){
  const opts=mapNodes(pid).sort((a,b)=>a.pos-b.pos).map(n=>`<option value="${n.id}">${esc(catName(n.id))}</option>`).join('');
  const level=(cls,label)=>`<select class="${cls}" aria-label="${label}"><option value=""></option>${opts}</select>`;
  return `<div class="pp newop" data-p="${pid}">
    <div class="vs">${level('na','первый уровень')}
      <div class="fld"><button type="button" class="vs-sign" data-x="open" title="выбрать > = <">${esc(SIGN.ab)}</button>
        <div class="xpop menu" hidden>${Object.keys(SIGN).map(k=>`<button type="button" data-x="rel" data-v="${k}"><b>${esc(SIGN[k])}</b>${WORD[k]}</button>`).join('')}</div></div>
      <input type="hidden" class="prel" value="ab">${level('nb','второй уровень')}</div>
    ${opFields()}
    <button type="button" data-pp="save" disabled>Сохранить мнение</button></div>`;
}
function mountNew(pid){
  const fresh=$('#mapside .newop'), list=$('#mapside .newls');
  if(fresh){ if(NEWOP&&+NEWOP.dataset.p===pid) fresh.replaceWith(NEWOP); else NEWOP=fresh; checkForm(NEWOP); }
  if(list){ if(NEWLS&&+NEWLS.dataset.p===pid) list.replaceWith(NEWLS); else NEWLS=list; checkForm(NEWLS); }
}
// пустые поля подсвечиваем только после того, как форму начали заполнять
['pointerdown','input'].forEach(ev=>document.addEventListener(ev,e=>e.target.closest&&e.target.closest('.newop,.newls')?.classList.add('touched')));
function nodePanel(pid,id){
  const m=model(pid), n=mapNodes(pid).find(x=>x.id===id); if(!n) return '';
  const vu=safeUrl(n.video), rel=[...m.pairs.values()].filter(g=>g.eff&&(g.a===id||g.b===id));
  const own=m.dt.get(id), auto=String((PLVD[pid]||{})[id]||'').slice(0,10);
  const gone=m.rm.has(id), rmTitle=gone?'Вернуть рекорд':'Убрать рекорд (не засчитывать)';
  const title=esc(catName(id))+(n.pct!=null&&n.pct<100?` (${n.pct}%)`:'');
  const date=own||auto, shown=date?date.split('-').reverse().join('.'):'';
  return `<div class="pcard"><h4>${vu?`<a class="lvl" href="${esc(vu)}" target="_blank" rel="noopener noreferrer" title="открыть видео">${title}</a>`:`<span class="lvl">${title}</span>`}
      <input type="text" inputmode="numeric" data-nd="date" value="${esc(shown)}" placeholder="дд.мм.гггг" maxlength="10" aria-label="дата прохождения" title="дата прохождения: ${own?'вручную':auto?'из видео':'неизвестна'}">${own?`<button type="button" class="ib" data-nd="nodate" title="убрать ручную дату">${ICO.back}</button>`:''}<button type="button" class="ibtn rmrec" data-nd="rm" title="${rmTitle}" aria-label="${rmTitle}">${ic(gone?I_UNDO:I_X,16)}</button></h4>
    <textarea class="cm" data-nd="cmt" aria-label="комментарий">${esc(m.cmt.get(id)||'')}</textarea>
    <div class="sub">Мнения об этом уровне (${rel.length})</div>${rel.map(opRow).join('')||'<div class="mut">пока нет</div>'}</div>`;
}
const MAPHELP='Выше — сложнее, равные стоят рядом; высота без линий ничего не значит. Потяните за уровень, чтобы передвинуть (выше более сложного не поднять), за рамку двигается весь блок. За точку на уровне — новое мнение: верх и низ «сложнее», бока «равны». Клик — панель. Ctrl+Z — отменить, Esc — закрыть. Колесо — прокрутка (Shift — вбок), Ctrl+колесо или +/− — масштаб, фон — сдвиг.';
let HELPOPEN=false;
function mapSide(pid){
  if(!MAPSEL||MAPSEL.kind==='draft') return '';
  const x=`<button type="button" class="ibtn big end" data-nd="close" title="закрыть (Esc)">${ic(I_X,16)}</button>`;
  if(MAPSEL.kind==='player') return playerPanel(pid);
  const top=`<div class="sidetop"><button type="button" class="ibtn big" data-nd="back" title="перейти на игрока" aria-label="перейти на игрока">${ic('M13 8H3M7 4L3 8l4 4',16)}</button>${x}</div>`;
  if(MAPSEL.kind==='node') return top+nodePanel(pid,MAPSEL.id);
  return top+cycBox(pid)+pairPanel(pid,MAPSEL.a,MAPSEL.b,catName,MAPSEL.pre);
}
// выбрали уровень или линию: меняем только боковую панель и подсветку, вкладку целиком не перерисовываем
function showSel(pid){
  const side=$('#mapside'), svg=$('#mapsvg'); if(!side||!svg) return renderPlayers();
  side.innerHTML=mapSide(pid); side.scrollTop=0;
  $('#pl-cfg')?.classList.toggle('act',MAPSEL?.kind==='player');
  mountNew(pid); showList(pid);
  const found=svg.querySelector('.mn.found')?.dataset.id;
  $('#mapg').innerHTML=mapDraw(pid);   // перерисовываем: так появятся и скрытые стрелки выбранной пары
  if(found) svg.querySelector(`.mn[data-id="${found}"]`)?.classList.add('found');
  svg.settle?.();
}
// открыть или закрыть боковую панель так, чтобы «назад» в браузере это помнил
function mapGo(pid,sel){go(()=>{MAPSEL=sel;showSel(pid);});}
function nodeClick(pid,id){mapGo(pid,{kind:'node',id});}
// потянули из точки side блока from и отпустили над блоком to
function linkDrop(pid,from,side,to){
  const eq=side==='l'||side==='r', [a,b]=side==='t'?[to,from]:[from,to];
  MAPSEL={kind:'draft',a,b,eq};
  askOpinion(`${catName(a)} ${eq?'равен':'сложнее'} ${catName(b)}`,
    o=>{MAPSEL={kind:'edge',a,b};addStmt(pid,{...o,kind:eq?'eq':'gt',a,b});},
    ()=>{MAPSEL=null;renderPlayers();});
  $('#ask').classList.add('onmap');   // окно сбоку, чтобы было видно оба уровня
  showSel(pid);
}
let MAPRO=null;   // наблюдатель за размерами: всегда только один
function bindMap(pid,player){
  const svg=$('#mapsvg'); if(!svg) return;
  const g=$('#mapg'), st=MAPST[pid], V=MAPV[pid]??=startView(pid,svg.clientWidth||900,svg.clientHeight||560);
  // края карты: нельзя уехать от содержимого и бесконечно менять масштаб
  const limitK=k=>{const fk=fitView(pid,svg.clientWidth||900,svg.clientHeight||560).k; return Math.max(fk*.6,Math.min(Math.max(2.5,fk),k));};
  const apply=()=>{
    const W=svg.clientWidth||900, H=svg.clientHeight||560, B=mapBounds(pid), pad=40;
    if(B){
      V.k=limitK(V.k);
      const m=Math.min(W,H)*.3;   // эта часть окна всегда занята картой: двигать можно в любую сторону, но улететь далеко нельзя
      V.tx=Math.max(m-B.x1*V.k,Math.min(W-m-B.x0*V.k,V.tx));
      V.ty=Math.max(m-B.y1*V.k,Math.min(H-m-B.y0*V.k,V.ty));
    }
    g.setAttribute('transform',`translate(${V.tx} ${V.ty}) scale(${V.k})`);
  };
  apply();
  // правая панель лежит поверх карты: видимая часть - без неё. Когда размер видимой части меняется (панель открыли, потянули
  // границу, поменяли ширину списка игроков), держим в центре то же место карты
  const sideW=()=>{const m=$('#mapside');return m&&m.offsetWidth?m.offsetWidth:0;};
  const visW=()=>Math.max(100,(svg.clientWidth||900)-sideW());
  let lastVis=visW(), timer=null;
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  // ставим карту аккуратно: без пустоты по бокам, выбранные уровни - на виду
  const frame=()=>{
    const full=visW();
    V.tx+=(full-lastVis)/2; lastVis=full;
    const ask=$('#ask.onmap .box');
    const W=Math.max(200,full-(ask?ask.offsetWidth+24:0)), H=svg.clientHeight||560, B=mapBounds(pid), ids=selIds(), pad=20;
    if(!B) return;
    const sel=ids.length&&ids.every(id=>st.P.has(id))?boxOf(ids,st.P):null;
    if(sel) V.k=Math.min(V.k,(W-2*pad)/(sel.x1-sel.x0),(H-100)/(sel.y1-sel.y0));   // пара не влезает - отдаляем
    const k=V.k;
    if((B.x1-B.x0)*k<=W-2*pad) V.tx=W/2-(B.x0+B.x1)/2*k;   // карта помещается - ставим по центру
    else V.tx=clamp(V.tx,W-pad-B.x1*k,pad-B.x0*k);   // не помещается - прижимаем, чтобы не было пустоты
    if(sel){
      V.tx=clamp(V.tx,pad-sel.x0*k,W-pad-sel.x1*k);
      V.ty=clamp(V.ty,pad-sel.y0*k,H-60-sel.y1*k);
    }
    apply();
  };
  // при клике по уровню ждём, не второе ли это нажатие (перетаскивание блока)
  const settle=()=>{clearTimeout(timer); timer=setTimeout(()=>{if(svg.isConnected) frame();},0);};
  svg.settle=settle;
  svg.addEventListener('pointerdown',()=>clearTimeout(timer));
  MAPRO?.disconnect();   // старый наблюдатель от прошлой карты сдвигал новую влево
  if(window.ResizeObserver){
    MAPRO=new ResizeObserver(()=>{if(svg.isConnected&&Math.abs(visW()-lastVis)>=1) settle();});
    MAPRO.observe(svg); const m=$('#mapside'); if(m) MAPRO.observe(m);
  }
  if(MAPSEL) settle();
  const zoom=(f,px,py)=>{const k2=limitK(V.k*f);V.tx=px-(px-V.tx)*(k2/V.k);V.ty=py-(py-V.ty)*(k2/V.k);V.k=k2;apply();};
  svg.addEventListener('wheel',e=>{
    e.preventDefault();
    const u=e.deltaMode===1?33:e.deltaMode===2?400:1, dy=(e.deltaY||e.deltaX)*u;
    if(e.shiftKey){V.tx-=dy;apply();return;}   // Shift+колесо - вбок
    const r=svg.getBoundingClientRect();
    zoom(Math.exp(-dy*(e.ctrlKey||e.metaKey?0.003:0.0015)),e.clientX-r.left,e.clientY-r.top);   // колесо и щипок на тачпаде - масштаб вокруг курсора
  },{passive:false});
  let d=null, lastPress={key:'',t:0};
  const toMap=e=>{const r=svg.getBoundingClientRect();return {x:(e.clientX-r.left-V.tx)/V.k,y:(e.clientY-r.top-V.ty)/V.k};};
  const nodeAt=(p,skip)=>{for(const [id,n] of st.P) if(id!==skip&&Math.abs(p.x-n.x)<=MW/2+12&&Math.abs(p.y-n.y)<=MH/2+12) return id; return null;};
  const endLink=()=>{svg.classList.remove('linking');g.querySelector('#draft')?.remove();g.querySelector('.port.hot')?.classList.remove('hot');};
  const NS='http://www.w3.org/2000/svg', noSel=()=>{MSEL={pid:0,ids:new Set()}; g.querySelectorAll('.mn.msel').forEach(x=>x.classList.remove('msel'));};
  svg.addEventListener('mousedown',e=>{if(e.button===1) e.preventDefault();});   // браузер не должен включать свою автопрокрутку
  svg.addEventListener('auxclick',e=>{if(e.button===1) e.preventDefault();});
  svg.addEventListener('pointerdown',e=>{
    if(e.button===1){   // зажатое колесо - двигаем всю карту
      e.preventDefault();
      d={t:'pan',mid:true,sx:e.clientX,sy:e.clientY,tx:V.tx,ty:V.ty,moved:false}; svg.classList.add('panning');
      try{svg.setPointerCapture(e.pointerId);}catch(_){}
      return;
    }
    if(e.button) return;
    if(tmActive(pid)){d={t:'pan',sx:e.clientX,sy:e.clientY,tx:V.tx,ty:V.ty,moved:false}; try{svg.setPointerCapture(e.pointerId);}catch(_){} return;}
    const port=e.target.closest('.port'), n=e.target.closest('.mn'), ed=e.target.closest('.me'), fr=e.target.closest('.frame');
    if(port){d={t:'link',id:+n.dataset.id,side:port.dataset.side,to:null};svg.classList.add('linking');}
    else if(n){   // зажали уровень: тянем его (или всё выделенное, если он выделен)
      const id=+n.dataset.id, u=st.units.find(u=>u.ids.includes(id));
      let us=[u];
      if(MSEL.pid===pid&&MSEL.ids.has(id)) us=st.units.filter(v=>v.ids.some(i=>MSEL.ids.has(i))); else noSel();
      const ids=us.flatMap(v=>v.ids);
      d={t:'move',node:id,u:us.length===1?us[0]:null,us,ids,sx:e.clientX,sy:e.clientY,moved:false,from:new Map(ids.map(i=>[i,{...st.P.get(i)}]))};
      svg.classList.add('moving');
    }else{   // зажали пустое место: рамка выделения (только внутри одного блока)
      const now=performance.now(), key=fr?'f'+fr.dataset.c:'', dbl=!!fr&&lastPress.key===key&&now-lastPress.t<400;
      lastPress=dbl?{key:'',t:0}:{key,t:now};
      if(dbl){MSEL={pid,ids:new Set(st.comps[+fr.dataset.c].ids)}; g.innerHTML=mapDraw(pid); d=null; return;}   // двойной клик по блоку - выделить весь блок
      d={t:'marq',ed,c:fr?+fr.dataset.c:null,p0:toMap(e),p1:null,sx:e.clientX,sy:e.clientY,moved:false};
    }
    try{svg.setPointerCapture(e.pointerId);}catch(_){}
  });
  svg.addEventListener('pointermove',e=>{
    if(!d) return;
    if(d.t==='pan'){
      const dx=e.clientX-d.sx, dy=e.clientY-d.sy;
      if(!d.moved&&Math.hypot(dx,dy)<5) return;
      d.moved=true;V.tx=d.tx+dx;V.ty=d.ty+dy;apply();return;
    }
    if(d.t==='move'){moveTo(e);return;}
    if(d.t==='marq'){
      if(!d.moved&&Math.hypot(e.clientX-d.sx,e.clientY-d.sy)<5) return;
      d.moved=true; const p=d.p1=toMap(e);
      let r=g.querySelector('#marq'); if(!r){r=document.createElementNS(NS,'rect');r.id='marq';r.setAttribute('class','marq');g.appendChild(r);}
      r.setAttribute('x',Math.min(d.p0.x,p.x)); r.setAttribute('y',Math.min(d.p0.y,p.y)); r.setAttribute('width',Math.abs(p.x-d.p0.x)); r.setAttribute('height',Math.abs(p.y-d.p0.y));
      return;
    }
    const p=toMap(e), A=st.P.get(d.id), [ax,ay]=PORTS[d.side];
    d.to=nodeAt(p,d.id);
    g.querySelector('.port.hot')?.classList.remove('hot');
    let end=p;
    if(d.to!=null){   // над целью показываем только подходящую точку и примагничиваемся к ней
      const B=st.P.get(d.to), [bx,by]=PORTS[OPP[d.side]]; end={x:B.x+bx,y:B.y+by};
      g.querySelector(`.mn[data-id="${d.to}"] .port[data-side="${OPP[d.side]}"]`)?.classList.add('hot');
    }
    let line=g.querySelector('#draft');
    if(!line){line=document.createElementNS('http://www.w3.org/2000/svg','line');line.id='draft';g.appendChild(line);}
    Object.entries({x1:A.x+ax,y1:A.y+ay,x2:end.x,y2:end.y}).forEach(([k,v])=>line.setAttribute(k,v));
  });
  // Всё двигается по невидимой сетке. Внутри блока шаг - полколонки по ширине и пол-этажа по высоте, весь блок - целыми клетками.
  const GX=PX/2, GY=STEP/2;
  const moveTo=e=>{
    const rx=(e.clientX-d.sx)/V.k, ry=(e.clientY-d.sy)/V.k;   // насколько сдвинули мышку (в координатах карты)
    if(!d.moved&&Math.hypot(e.clientX-d.sx,e.clientY-d.sy)<5) return;
    d.moved=true; LASTEDIT=Date.now();
    const comp=st.comps.find(c=>c.ids.includes(d.ids[0]));
    let dx=0, dy=0;
    if(d.ids.length===comp.ids.length){   // тянут весь блок
      dx=Math.round(rx/PX)*PX; dy=Math.round(ry/STEP)*STEP;
    }else{
      d.frame??=boxOf(comp.ids,st.P);   // рамка в начале перетаскивания: за неё по бокам выйти нельзя
      const F=d.frame, from=[...d.from.values()], first=from[0];
      const xs=from.map(q=>q.x), xlo=F.x0+PAD+MW/2-Math.min(...xs), xhi=F.x1-PAD-MW/2-Math.max(...xs);
      // порядок «сложнее» с теми, кто остаётся на месте, не нарушаем
      const us=d.u?[d.u]:d.us, sel=new Set(us); let ylo=-1e9, yhi=1e9;
      for(const u of us){
        const y0=d.from.get(u.ids[0]).y;
        for(const v of u.preds) if(!sel.has(v)) ylo=Math.max(ylo,st.P.get(v.ids[0]).y+MINDY-y0);
        for(const v of u.succs) if(!sel.has(v)) yhi=Math.min(yhi,st.P.get(v.ids[0]).y-MINDY-y0);
      }
      // узлы сетки, считая от левого верхнего места в рамке
      const gx0=F.x0+PAD+MW/2-first.x, gy0=F.y0+PAD+MH/2-first.y;
      const cy=Math.max(ylo,Math.min(yhi,ry)), ky=Math.round((cy-gy0)/GY);
      const mates=comp.ids.filter(i=>!d.from.has(i)).map(i=>st.P.get(i));
      let best=null;
      // перебираем ближайшие к мышке свободные клетки и берём самую близкую
      for(let i=Math.ceil((xlo-gx0-1)/GX);gx0+i*GX<=xhi+1;i++) for(let j=ky-4;j<=ky+4;j++){
        const x=gx0+i*GX, y=gy0+j*GY;
        if(y<ylo-1||y>yhi+1) continue;
        if(from.some(q=>mates.some(m=>Math.abs(q.x+x-m.x)<MW+10&&Math.abs(q.y+y-m.y)<MH+10))) continue;   // занято
        const dist=(x-rx)**2+(y-ry)**2;
        if(!best||dist<best.dist) best={x,y,dist};
      }
      if(best) d.last=[best.x,best.y];
      [dx,dy]=d.last||[0,0];
    }
    for(const [id,q] of d.from){
      const whole=d.ids.length===comp.ids.length;
      st.P.set(id,{x:q.x+dx,y:q.y+dy,row:q.y+dy,l:q.l+(whole?dx:0),r:q.r+(whole?dx:0)});
    }
    g.innerHTML=mapDraw(pid);
  };
  const revert=q=>{for(const [id,o] of q.from) st.P.set(id,o);g.innerHTML=mapDraw(pid);};
  svg.addEventListener('pointerup',()=>{
    if(!d) return; const q=d; d=null; endLink(); svg.classList.remove('moving','panning');
    if(q.t==='link'){if(q.to!=null) linkDrop(pid,q.id,q.side,q.to);}
    else if(q.t==='move'&&q.moved){
      UNDO.push({pid,pos:JSON.parse(JSON.stringify(loadPos(pid)))});
      compact(pid,q.ids[0]); savePos(pid); g.innerHTML=mapDraw(pid); apply();
    }
    else if(q.t==='marq'&&q.moved){   // рамка отпущена: выделяем уровни только того блока, где её начали
      g.querySelector('#marq')?.remove();
      const x0=Math.min(q.p0.x,q.p1.x), x1=Math.max(q.p0.x,q.p1.x), y0=Math.min(q.p0.y,q.p1.y), y1=Math.max(q.p0.y,q.p1.y);
      const hit=[...st.P].filter(([,n])=>n.x+MW/2>=x0&&n.x-MW/2<=x1&&n.y+MH/2>=y0&&n.y-MH/2<=y1).map(([id])=>id);
      let ci=q.c;
      if(ci==null&&hit.length){let best=Infinity; for(const id of hit){const n=st.P.get(id), dd=Math.hypot(n.x-q.p0.x,n.y-q.p0.y); if(dd<best){best=dd;ci=st.comps.findIndex(c=>c.ids.includes(id));}}}
      const comp=ci!=null?st.comps[ci]:null, ids=comp?hit.filter(id=>comp.ids.includes(id)):[];
      const us=st.units.filter(v=>v.ids.some(i=>ids.includes(i)));   // равные уровни выделяются вместе
      MSEL={pid:us.length?pid:0,ids:new Set(us.flatMap(v=>v.ids))}; g.innerHTML=mapDraw(pid);
    }
    else if(!q.moved&&!q.mid){
      if(q.node!=null) nodeClick(pid,q.node);
      else if(q.ed) mapGo(pid,{kind:'edge',a:+q.ed.dataset.a,b:+q.ed.dataset.b});
      else{
        if(MSEL.ids.size){MSEL={pid:0,ids:new Set()}; g.innerHTML=mapDraw(pid);}
        if(MAPSEL) mapGo(pid,null);
      }
    }
  });
  const stop=()=>{svg.classList.remove('moving','panning'); if(!d||d.t==='pan'||d.t==='marq'){g.querySelector('#marq')?.remove();d=null;return false;} const q=d; d=null; if(q.t==='move') revert(q); else endLink(); return true;};
  svg.addEventListener('pointercancel',stop);
  svg.cancelLink=stop;   // Esc во время протягивания или перемещения
  svg.goTo=q=>{V.k=Math.max(V.k,.9);V.tx=visW()/2-q.x*V.k;V.ty=(svg.clientHeight||560)/2-q.y*V.k;apply();};
  const cx=()=>[visW()/2,(svg.clientHeight||560)/2];
  $('#mz-in').onclick=()=>zoom(1.25,...cx()); $('#mz-out').onclick=()=>zoom(0.8,...cx());
  $('#mz-fit').onclick=()=>{Object.assign(V,fitView(pid,visW(),svg.clientHeight||560));apply();};
}
// ширины на «Игроках»: список игроков и панель справа; запоминаются в браузере
const SPLIT={list:{css:'--plw',key:'pcPlW',min:180},side:{css:'--psw',key:'pcSideW',min:280}};
for(const c of Object.values(SPLIT)){try{const w=+localStorage.getItem(c.key); if(w) document.documentElement.style.setProperty(c.css,w+'px');}catch(e){}}
$('#tab-pl').addEventListener('pointerdown',e=>{
  const h=e.target.closest('[data-split]'); if(!h) return;
  e.preventDefault();
  const side=h.dataset.split==='side', c=SPLIT[h.dataset.split], r=h.parentElement.getBoundingClientRect();
  h.setPointerCapture(e.pointerId); h.classList.add('drag');
  let w=0;
  h.onpointermove=ev=>{
    const max=side?r.width-60:Math.min(600,r.width-400);
    w=Math.round(Math.max(c.min,Math.min(side?r.right-ev.clientX:ev.clientX-r.left,max)));
    document.documentElement.style.setProperty(c.css,w+'px');
  };
  h.onpointerup=h.onpointercancel=()=>{h.onpointermove=h.onpointerup=h.onpointercancel=null; h.classList.remove('drag'); if(w) try{localStorage.setItem(c.key,w);}catch(err){}};
});
$('#tab-pl').addEventListener('dblclick',e=>{
  const h=e.target.closest('[data-split]'); if(!h) return;
  const c=SPLIT[h.dataset.split]; document.documentElement.style.removeProperty(c.css);
  try{localStorage.removeItem(c.key);}catch(err){}
});
const mi=d=>`<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
async function renderPlayers(){
  const box=$('#tab-pl'), run=++plRun;
  try{
    if(OPSV===null) await fetchOps();
    await ensureCat();
    const yt=await ensureYt();
    // кто есть в списке: у кого есть мнения (свои или из YouTube) или заметка
    const all=new Map(), add=pid=>{if(!all.has(pid))all.set(pid,{pid,man:0,yt:0,note:false});return all.get(pid);};
    for(const e of Object.values(EVS)) if(!e.off&&e.k!=='q'&&e.k!=='nl'&&e.k!=='dp'&&!(e.s==='y'&&!e.ok)) add(String(e.p)).man++;
    for(const [pid,rows] of yt.by) add(pid).yt=rows.length;
    for(const [pid,t] of Object.entries(OPS.players||{})) if(t) add(pid).note=true;
    const fromApi=r=>Object.entries(r.players||{}).forEach(([id,v])=>{PLINFO[id]={...v,full:true};});
    if(PLSEL!=null&&!all.has(PLSEL)) all.set(PLSEL,{pid:PLSEL,man:0,yt:0,note:false});
    const need=[...all.keys()].filter(id=>!(id in PLINFO)), noYt=[];
    for(const id of need){const rows=yt.by.get(id);if(rows&&rows.length)PLINFO[id]={name:rows[0].player,pc:[],gl:null,full:false};else noYt.push(id);}
    if(noYt.length) fromApi(await api('/api/players?ids='+noYt.join(',')));
    for(const id of noYt) if(!(id in PLINFO)) PLINFO[id]={name:'игрок '+id,pc:[],gl:null,full:true};
    for(const s of PLSEARCH){const id=String(s.id);if(!(id in PLINFO))PLINFO[id]={name:s.name,pc:[],gl:null,full:false};if(!all.has(id))all.set(id,{pid:id,man:0,yt:0,note:false});}
    const q=plQ.trim().toLowerCase();
    let items=[...all.values()];
    if(q){const ids=new Set(PLSEARCH.map(s=>String(s.id)));items=items.filter(e=>ids.has(e.pid)||PLINFO[e.pid].name.toLowerCase().includes(q));}
    else items=items.filter(e=>e.man||e.yt||e.note||e.pid===PLSEL);
    items.sort((a,b)=>PLINFO[a.pid].name.toLowerCase().localeCompare(PLINFO[b.pid].name.toLowerCase()));
    if(PLSEL==null&&items.length) PLSEL=items[0].pid;
    if(PLSEL!=null&&!(PLSEL in PLINFO)){const r=await api('/api/players?ids='+PLSEL);fromApi(r);if(!(PLSEL in PLINFO))PLINFO[PLSEL]={name:'игрок '+PLSEL,pc:[],gl:null,full:true};}
    if(PLSEL!=null&&!PLINFO[PLSEL].full) fromApi(await api('/api/players?ids='+PLSEL));   // для ссылок на профили
    const pid=PLSEL!=null?Number(PLSEL):null;
    if(pid!=null&&!(pid in PLV)){const r=await api('/api/player?id='+pid);PLV[pid]=r.levels||[];PLVD[pid]=r.dates||{};MODEL.clear();}
    if(run!==plRun) return;   // пока ждали, вкладку перерисовали ещё раз
    const list=items.map(e=>`<div class="pi plg ${e.pid===PLSEL?'on':''}" data-p="${e.pid}"><span>${esc(PLINFO[e.pid].name)}</span><small title="${e.note?'есть комментарий':''}">${e.note?'•':''}</small><small>${e.man||''}</small><small>${e.yt||''}</small></div>`).join('');
    let detail='<p class="hint" style="padding:12px">Найдите игрока по нику слева.</p>';
    if(pid!=null){
      const info=PLINFO[PLSEL], nm=OPS.players&&OPS.players[pid]||'';
      detail=`<div class="plrow"><h3><button type="button" id="pl-nick" class="nick pnick" title="скопировать ник">${esc(info.name)}</button></h3><span class="notewrap${nm?'':' hidden'}"><textarea id="plnote" class="cm" rows="1" aria-label="комментарий об игроке">${esc(nm)}</textarea></span><button type="button" id="pl-cfg" class="${MAPSEL?.kind==='player'?'act':''}" title="настройки игрока" aria-label="настройки игрока">${ic(I_GEAR,16)}</button></div>
        <div class="mapwrap${TMOPEN?' tmopen':''}"><svg id="mapsvg" class="map${tmActive(pid)?' tm':''}">${mapSvg(pid)}</svg>
          <div class="ovl zoom"><button id="mz-findbtn" title="найти уровень">${mi('M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.5 10.5L14 14')}</button><button id="mz-redo" title="разложить заново (забыть свою расстановку)">${mi('M13.5 8a5.5 5.5 0 1 1-1.7-4M13.5 1.5v3h-3')}</button><input type="search" id="mz-find" class="${FINDOPEN?'':'hidden'}" placeholder="найти уровень (Enter — следующий)" value="${esc(MAPFIND)}">
            <button id="mz-time" class="${TMOPEN?'on':''}" title="машина времени: как менялись мнения и порядок прохождения">${mi(I_CLOCK)}</button><button id="mz-in" title="крупнее">+</button><button id="mz-out" title="мельче">−</button><button id="mz-fit" title="вписать всю карту"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 5V1h4M9 1h4v4M13 9v4H9M5 13H1V9"/></svg></button></div>
          <div class="ovl legend"><span><i class="ok"></i>подтверждено</span><span><i></i>ручное</span><span><i class="yt"></i>авто</span><span><i class="mix"></i>конфликт</span><span><i class="bad"></i>цикл</span></div>
          ${tmDock(pid)}<div id="mapside">${mapSide(pid)}</div><div class="vdiv side" data-split="side" title="потяните, чтобы изменить ширину; двойной клик — вернуть"></div></div>`;
    }
    const sb=$('#plsearch'), keep=sb&&document.activeElement===sb, sp=sb?sb.selectionStart:0, listScroll=$('#pllist')?$('#pllist').scrollTop:0, sideY=$('#mapside')?$('#mapside').scrollTop:0;
    const ytHint=yt.note?`<p class="hint">Мнения из YouTube недоступны: ${esc(yt.note)} <button id="ytretry">Повторить</button></p>`:'';
    box.innerHTML=`<div class="cols"><div class="plcol">${ytHint}<input type="search" id="plsearch" placeholder="поиск игрока" value="${esc(plQ)}"><div class="plg plhead"><span>игрок</span><small></small><small title="ваши мнения">мои</small><small title="автоматические мнения (из YouTube)">авто</small></div><div id="pllist">${list||'<p class="hint" style="padding:8px">нет игроков</p>'}</div></div><div class="vdiv" data-split="list" title="потяните, чтобы изменить ширину; двойной клик — вернуть"></div><div class="plmain">${detail}</div></div>`;
    $('#pllist').scrollTop=listScroll;
    if(pid!=null) mountNew(pid);
    if($('#mapside')) $('#mapside').scrollTop=sideY;
    if(pid!=null) showList(pid);
    if(PLJUMP){PLJUMP=false;$('#pllist .on')?.scrollIntoView({block:'nearest'});}
    $('#plsearch').oninput=e=>{plQ=e.target.value;clearTimeout(plTimer);plTimer=setTimeout(async()=>{if(plQ.trim()){const r=await api('/api/playersearch?q='+encodeURIComponent(plQ.trim()));PLSEARCH=r.players||[];}else PLSEARCH=[];renderPlayers();},250);};
    if(keep){const s=$('#plsearch');s.focus();s.setSelectionRange(sp,sp);}
    $('#pllist').onclick=e=>{const el=e.target.closest('.pi');if(el) go(()=>{PLSEL=el.dataset.p;MAPSEL=null;renderPlayers();});};
    if($('#ytretry')) $('#ytretry').onclick=async()=>{YT=null;await ensureYt(true);renderPlayers();};
    if(pid!=null){
      // комментарий в шапке и в панели - один и тот же; пустой в шапке не показываем (пока в нём не печатают)
      $('#plnote').oninput=e=>{setNote({id:pid},e.target.value); const t=$('#mapside textarea[data-nd=note]'); if(t) t.value=e.target.value;};
      $('#plnote').onblur=e=>e.target.parentElement.classList.toggle('hidden',!e.target.value.trim());
      $('#pl-nick').onclick=async e=>{
        const b=e.currentTarget, name=PLINFO[pid].name;
        try{await navigator.clipboard.writeText(name);}
        catch(_){const t=document.createElement('textarea');t.value=name;document.body.appendChild(t);t.select();document.execCommand('copy');t.remove();}
        b.classList.add('done'); setTimeout(()=>b.classList.remove('done'),1200);
      };
      $('#pl-cfg').onclick=()=>mapGo(pid,MAPSEL?.kind==='player'?null:{kind:'player'});
      bindMap(pid);
      $('#mz-time').onclick=()=>{
        TMOPEN=!TMOPEN;
        if(!TMOPEN){const S=tmOf(pid); S.play=false; S.t=null; S.keys=null; S.fresh=null;}
        renderPlayers();
      };
      bindTm(pid);
      $('#mz-redo').onclick=()=>{
        UNDO.push({pid,pos:loadPos(pid)}); MAPPOS[pid]={n:{},k:{}}; try{localStorage.removeItem('pcMap:'+pid);}catch(e){}
        delete MAPV[pid]; renderPlayers();
      };
      let hitN=0;
      const find=step=>{
        const q=MAPFIND.trim().toLowerCase(), svg=$('#mapsvg'), st=MAPST[pid];
        svg.querySelectorAll('.found').forEach(x=>x.classList.remove('found'));
        const hits=q?st.nodes.filter(n=>`#${n.pos} ${n.name}`.toLowerCase().includes(q)).sort((a,b)=>a.pos-b.pos):[];
        if(!hits.length) return;
        hitN=(hitN+step)%hits.length;
        const id=hits[hitN].id; const el=svg.querySelector(`.mn[data-id="${id}"]`); if(!el) return;   // тогда этого уровня ещё не было
        el.classList.add('found');
        const tv=tmView(pid); svg.goTo((tv?tmLay(pid,tv):st).P.get(id));
      };
      const showPops=()=>$('#mz-find').classList.toggle('hidden',!FINDOPEN);
      $('#mz-findbtn').onclick=()=>{FINDOPEN=!FINDOPEN;showPops();if(FINDOPEN){$('#mz-find').focus();find(0);}};
      $('#mz-find').oninput=e=>{MAPFIND=e.target.value;hitN=0;find(0);};
      $('#mz-find').onkeydown=e=>{if(e.key==='Enter') find(1); else if(e.key==='Escape'){e.preventDefault();FINDOPEN=false;showPops();}};
      $('#mapside').onclick=e=>{
        if(ppClick(e)) return;
        const fold=e.target.closest('button[data-fold]'); if(fold){toggleFold(fold);return;}
        const more=e.target.closest('button[data-more]'); if(more){toggleList(more);return;}
        const ml=e.target.closest('button[data-ml]'); if(ml){toggleManList(pid,ml.dataset.ml);return;}
        const nl=e.target.closest('button[data-nl]');
        if(nl){setListOff(pid,nl.dataset.nl,!listOff(pid,nl.dataset.nl));return;}
        const b=e.target.closest('[data-nd]'); if(!b||b.tagName==='TEXTAREA') return;
        e.preventDefault(); const act=b.dataset.nd;
        if(act==='close') mapGo(pid,null);
        else if(act==='nodate') setDt(pid,MAPSEL.id,'');
        else if(act==='ok'){const g=model(pid).pairs.get(pkey(+b.dataset.a,+b.dataset.b));setOk(pid,g.a,g.b,!g.eff.ok);}
        else if(act==='rm') setRm(pid,MAPSEL.id,!model(pid).rm.has(MAPSEL.id));
        else if(act==='edge') mapGo(pid,{kind:'edge',a:+b.dataset.a,b:+b.dataset.b});
        else if(act==='back') mapGo(pid,{kind:'player'});
      };
      $('#mapside').onchange=e=>{const t=e.target.closest('input[data-nd=date]');
        if(!t||!MAPSEL||MAPSEL.kind!=='node') return;
        const iso=parseDmy(t.value);
        if(iso===null) t.value=t.defaultValue; else setDt(pid,MAPSEL.id,iso);};
      $('#mapside').oninput=e=>{
        if(e.target.matches('textarea[data-nd=note]')){
          const v=e.target.value, h=$('#plnote'); setNote({id:pid},v); h.value=v; h.parentElement.classList.toggle('hidden',!v.trim()); return;}const t=e.target.closest('textarea[data-nd=cmt]');if(t&&MAPSEL&&MAPSEL.kind==='node') setCm(pid,MAPSEL.id,t.value);};
    }
  }catch(err){box.innerHTML=`<p class="hint">${esc(err.message||err)}</p>`;}
}
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||e.defaultPrevented||TAB!=='pl') return;
  if($('#mapsvg')?.cancelLink?.()) return;
  if(MAPSEL&&PLSEL!=null) mapGo(Number(PLSEL),null);
});
// клик мимо панели закрывает её (клики по карте разбирает сама карта)
document.addEventListener('pointerdown',e=>{
  if(TAB==='pl'&&MAPSEL&&PLSEL!=null&&!e.target.closest('#mapside,.mapwrap,.plrow,.plcol,header,.modal,.xpop'))
    mapGo(Number(PLSEL),null);
});

let plResize=null;
window.addEventListener('resize',()=>{clearTimeout(plResize);plResize=setTimeout(()=>{if(TAB==='pl'&&userIdle())renderPlayers();},200);});


/* ---------- «назад» и «вперёд» в браузере (страница «Игроки») ---------- */
history.scrollRestoration='manual';
TAB='pl';
const scr=()=>$('#tab-pl');
const here=()=>({tab:'pl',sel:SEL,pl:PLSEL,map:MAPSEL&&MAPSEL.kind!=='draft'?MAPSEL:null,y:scr().scrollTop});
const place=s=>JSON.stringify([s.tab,s.sel,s.pl,s.map]);
const keepPl=()=>{try{sessionStorage.setItem('pcPlSel',PLSEL==null?'':String(PLSEL));}catch(e){}};
function go(change){
  const old=here();
  history.replaceState(old,'');
  change();
  if(place(here())!==place(old)) history.pushState(here(),'');
  keepPl();
}
window.addEventListener('popstate',e=>{
  if($('#ask')){history.pushState(here(),''); $('#ask').cancel(); return;}
  const s=e.state; if(!s||s.tab!=='pl') return;
  closePops();
  const samePl=s.pl===PLSEL&&s.sel===SEL;   // меняется только боковая панель
  SEL=s.sel; PLSEL=s.pl; MAPSEL=s.map; filterQ='';
  keepPl();
  if(samePl&&PLSEL!=null){showSel(Number(PLSEL)); return;}
  renderPlayers();
  scr().scrollTop=s.y;
});
$('#t-level').onclick=()=>{location.href='index.html';};
function tab(){}   // на этой странице одна вкладка; функция осталась для общего кода

// на «Игроках»: «к списку» в истории мнения - показать этот список в панели игрока
function openInPlayers(pid,opt){
  if(+PLSEL===pid&&$('#mapside')) mapGo(pid,{kind:'player'});
  else go(()=>{PLSEL=String(pid);MAPSEL={kind:'player'};plQ='';PLSEARCH=[];PLJUMP=true;renderPlayers();});
}

/* ---------- запуск ---------- */
function readHash(){   // players.html#p=ID&list=ВИДЕО
  const h=new URLSearchParams(location.hash.replace(/^#/,''));
  return {p:h.get('p'),list:h.get('list')};
}
syncPoll();
(async()=>{
  const s=await api('/api/state');
  fillForm(s.params||s.last);
  const hh=readHash();
  if(hh.p){   // пришли с «Уровня»: открыть этого игрока
    PLSEL=String(hh.p); MAPSEL=hh.list?{kind:'player'}:null; PLJUMP=true;
    if(hh.list){FOLD.lists=false; NLX.add(hh.p+':'+hh.list); JUMPLIST={pid:+hh.p,v:hh.list};}
    try{history.replaceState(here(),'',location.pathname);}catch(e){}   // адрес без #..., чтобы обновление страницы не открывало заново
  }else{
    const hs=history.state&&history.state.tab==='pl'?history.state:null;
    if(hs){PLSEL=hs.pl;MAPSEL=hs.map;SEL=hs.sel;}
    else{try{const v=sessionStorage.getItem('pcPlSel'); if(v) PLSEL=v;}catch(e){}}
  }
  if(s.running) poll();
  else if(s.data) await setData(s.data);
  else if($('#f-target').value&&$('#f-top').value&&$('#f-bottom').value) $('#btn-load').click();
})();
