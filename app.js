'use strict';
/* ===== 定数・設定 ===== */
const NOTES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const QUAL = {
  maj:[0,4,7], min:[0,3,7], maj7:[0,4,7,11], min7:[0,3,7,10], dom7:[0,4,7,10],
  sus2:[0,2,7], sus4:[0,5,7], add9:[0,4,7,14], maj9:[0,4,7,11,14], min9:[0,3,7,10,14],
  six:[0,4,7,9], dim:[0,3,6], aug:[0,4,8]
};
const QLABEL = {maj:'',min:'m',maj7:'maj7',min7:'m7',dom7:'7',sus2:'sus2',sus4:'sus4',add9:'add9',maj9:'maj9',min9:'m9',six:'6',dim:'dim',aug:'aug'};
const PALETTE = ['#5b7cff','#b05cff','#ff5c93','#ffa45c','#3fd6c4','#7be35b','#ffd84d','#5ad7ff'];
const DEFAULT_ZONES = [
  {root:0,q:'maj9',inv:0,oct:0,bass:true,color:PALETTE[0]},
  {root:9,q:'min9',inv:0,oct:0,bass:true,color:PALETTE[1]},
  {root:5,q:'maj7',inv:1,oct:0,bass:true,color:PALETTE[2]},
  {root:7,q:'add9',inv:1,oct:0,bass:true,color:PALETTE[3]},
  {root:4,q:'min7',inv:0,oct:0,bass:true,color:PALETTE[4]},
];
const DEF = {count:5,range:40,hyst:4,dwell:70,thr:5,sens:1,release:3.2,reverb:.45,zero:0,invert:false,zones:DEFAULT_ZONES};
const KEY = 'tiltpad.v1';
const MAXMAG = 24;            // ビジュアライザーの満点加速度 (m/s²)

let cfg = load();
function load(){
  try{ const s = JSON.parse(localStorage.getItem(KEY)); if(s && s.zones) return Object.assign({}, DEF, s); }catch(e){}
  return JSON.parse(JSON.stringify(DEF));
}
function save(){ try{ localStorage.setItem(KEY, JSON.stringify(cfg)); }catch(e){} }
function ensureZones(){
  while(cfg.zones.length < cfg.count){
    const i = cfg.zones.length;
    cfg.zones.push({root:[0,9,5,7,4,2,11,6][i%8],q:'maj7',inv:0,oct:0,bass:true,color:PALETTE[i%PALETTE.length]});
  }
}
ensureZones();

/* ===== 和音 ===== */
function voicing(z){
  let iv = QUAL[z.q].slice();
  for(let i=0;i<z.inv && i<iv.length-1;i++){ iv.push(iv.shift()+12); }
  const base = 48 + z.root + z.oct*12;      // C3 基準
  const notes = iv.map(n => base + n);
  if(z.bass) notes.unshift(base - 12);
  return notes.slice(0,7);
}
const mtof = m => 440*Math.pow(2,(m-69)/12);
const noteName = m => NOTES[((m%12)+12)%12] + (Math.floor(m/12)-1);
const chordLabel = z => NOTES[z.root] + QLABEL[z.q] + (z.inv ? ' /'+NOTES[(voicing({...z,bass:false})[0])%12] : '');

/* ===== オーディオ ===== */
let ctx, voices=[], env, lp, comp, wet, delayFb;
function initAudio(){
  if(ctx) return;
  ctx = new (window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive'});
  const bus = ctx.createGain();
  lp = ctx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=500; lp.Q.value=.6;
  env = ctx.createGain(); env.gain.value = 0.0001;
  comp = ctx.createDynamicsCompressor();
  comp.threshold.value=-14; comp.knee.value=6; comp.ratio.value=14; comp.attack.value=.004; comp.release.value=.2;
  const master = ctx.createGain(); master.gain.value = .85;
  bus.connect(lp); lp.connect(env);
  // 揺れ（ゆっくりしたフィルターLFO）
  const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value=.18; lg.gain.value=160;
  lfo.connect(lg); lg.connect(lp.detune); lfo.start();
  // dry
  env.connect(comp);
  // reverb
  const conv = ctx.createConvolver(); conv.buffer = makeIR(3.8, 2.6);
  wet = ctx.createGain(); wet.gain.value = cfg.reverb;
  env.connect(conv); conv.connect(wet); wet.connect(comp);
  // ping-pong 風ディレイ
  const dl = ctx.createDelay(1), dr = ctx.createDelay(1), mer = ctx.createChannelMerger(2);
  dl.delayTime.value=.37; dr.delayTime.value=.53;
  delayFb = ctx.createGain(); delayFb.gain.value=.38;
  const dlp = ctx.createBiquadFilter(); dlp.type='lowpass'; dlp.frequency.value=2400;
  const dsend = ctx.createGain(); dsend.gain.value=.28;
  env.connect(dsend); dsend.connect(dl); dl.connect(dlp); dlp.connect(dr); dr.connect(delayFb); delayFb.connect(dl);
  dl.connect(mer,0,0); dr.connect(mer,0,1); mer.connect(comp);
  comp.connect(master); master.connect(ctx.destination);
  // 7ボイス × 3オシレーター
  for(let i=0;i<7;i++){
    const g = ctx.createGain(); g.gain.value = 0; g.connect(bus);
    const o = [['sawtooth',-9],['sawtooth',9],['triangle',0]].map(([t,d],k)=>{
      const x = ctx.createOscillator(); x.type=t; x.detune.value=d; x.frequency.value=220;
      const og = ctx.createGain(); og.gain.value = k===2 ? .9 : .5;
      x.connect(og); og.connect(g); x.start(); return x;
    });
    voices.push({g,o});
  }
  setChord(currentZone);
}
function makeIR(sec, decay){
  const r = ctx.sampleRate, n = r*sec|0, b = ctx.createBuffer(2,n,r);
  for(let c=0;c<2;c++){ const d=b.getChannelData(c); for(let i=0;i<n;i++) d[i]=(Math.random()*2-1)*Math.pow(1-i/n,decay); }
  return b;
}
function setChord(zi){
  if(!ctx) return;
  const notes = voicing(cfg.zones[zi]), t = ctx.currentTime, lvl = .30/Math.sqrt(notes.length);
  voices.forEach((v,i)=>{
    if(i<notes.length){
      const f = mtof(notes[i]);
      v.o.forEach(o=>o.frequency.setTargetAtTime(f,t,.045));
      v.g.gain.setTargetAtTime(lvl,t,.05);
    } else v.g.gain.setTargetAtTime(0,t,.05);
  });
}
function strike(v){                       // v: 0..1
  if(!ctx) return;
  const t = ctx.currentTime, peak = .06 + .94*v, rel = cfg.release;
  env.gain.cancelScheduledValues(t);
  env.gain.setTargetAtTime(peak, t, .025);
  env.gain.setTargetAtTime(.0001, t+.3, rel/3.2);
  lp.frequency.cancelScheduledValues(t);
  lp.frequency.setTargetAtTime(700 + v*4200, t, .03);
  lp.frequency.setTargetAtTime(420, t+.3, rel/3);
}

/* ===== センサー ===== */
let rollRaw = 0, rollSm = 0, gotOrient = false, gotMotion = false;
let mag = 0, lvl = 0, hp = {x:0,y:0,z:0,gx:0,gy:0,gz:0};
const orientAngle = () => (screen.orientation && typeof screen.orientation.angle==='number') ? screen.orientation.angle : (window.orientation||0);

function onOrient(e){
  if(e.gamma==null && e.beta==null) return;
  gotOrient = true;
  const a = orientAngle(), g = e.gamma||0, b = e.beta||0;
  let r = a===0 ? g : a===180 ? -g : a===90 ? -b : b;
  rollRaw = cfg.invert ? -r : r;
}
let armed=false, peak=0, t0=0, lastFire=0, locked=false;
function onMotion(e){
  const now = performance.now();
  let m = null;
  const a = e.acceleration;
  if(a && a.x!=null){ m = Math.hypot(a.x||0,a.y||0,a.z||0); }
  else if(e.accelerationIncludingGravity){          // 重力を高域通過で除去
    const g = e.accelerationIncludingGravity, k=.9;
    hp.gx = k*hp.gx + (1-k)*(g.x||0); hp.gy = k*hp.gy + (1-k)*(g.y||0); hp.gz = k*hp.gz + (1-k)*(g.z||0);
    m = Math.hypot((g.x||0)-hp.gx,(g.y||0)-hp.gy,(g.z||0)-hp.gz);
  }
  if(m==null) return;
  gotMotion = true;
  mag = m;
  const thr = cfg.thr;
  if(!armed && !locked && m > thr && now-lastFire > 140){ armed=true; peak=m; t0=now; }
  else if(armed){
    peak = Math.max(peak,m);
    if(now-t0 > 45){                    // 45ms の立ち上がりピークを採用
      armed=false; locked=true; lastFire=now;
      const n = Math.min(1, Math.max(0,(peak-thr)/(MAXMAG*0.8-thr)) * cfg.sens);
      fire(Math.pow(Math.min(1,n),.7));
    }
  }
  if(locked && m < thr*.6) locked=false;
}
function fire(v){
  strike(v);
  ripples.push({t:performance.now(), v, c:cfg.zones[currentZone].color});
  if(navigator.vibrate) { /* 触覚は演奏に干渉するため無効 */ }
}

/* ===== ゾーン判定（ヒステリシス＋滞留確定） ===== */
let currentZone = 0, pendingZone = -1, pendT = 0;
function relAngle(){ return rollSm - cfg.zero; }
function zoneWidth(){ return 2*cfg.range/cfg.count; }
function rawZone(rel){ return Math.max(0,Math.min(cfg.count-1, Math.floor((rel+cfg.range)/zoneWidth()))); }
function updateZone(now){
  rollSm += (rollRaw - rollSm)*.22;
  const rel = relAngle(), w = zoneWidth();
  const lo = currentZone===0 ? -1e9 : -cfg.range + currentZone*w;
  const hi = currentZone===cfg.count-1 ? 1e9 : lo + w;
  let cand = (rel >= lo - cfg.hyst && rel <= hi + cfg.hyst) ? currentZone : rawZone(rel);
  if(cand === currentZone){ pendingZone = -1; return; }
  if(cand !== pendingZone){ pendingZone = cand; pendT = now; }
  else if(now - pendT >= cfg.dwell){ currentZone = cand; pendingZone=-1; onZoneChange(); }
}
function onZoneChange(){
  setChord(currentZone); refreshReadout();
  if(document.body.classList.contains('edit')) markCurrent();
}

/* ===== 描画 ===== */
const cv = document.getElementById('stage'), g2 = cv.getContext('2d');
let W=0,H=0,DPR=1, ripples=[], colRGB=[138,124,255];
function resize(){
  DPR = Math.min(window.devicePixelRatio||1, 2.5);
  W = innerWidth; H = innerHeight; cv.width=W*DPR; cv.height=H*DPR; g2.setTransform(DPR,0,0,DPR,0,0);
}
addEventListener('resize', resize); resize();
const hex2rgb = h => [1,3,5].map(i=>parseInt(h.substr(i,2),16));
const rgba = (c,a) => `rgba(${c[0]|0},${c[1]|0},${c[2]|0},${a})`;

function draw(now){
  const zc = hex2rgb(cfg.zones[currentZone].color);
  for(let i=0;i<3;i++) colRGB[i] += (zc[i]-colRGB[i])*.08;
  document.documentElement.style.setProperty('--zone', rgba(colRGB,1));
  lvl = Math.max(Math.min(1,mag/MAXMAG), lvl*.9);
  const land = W>H, cx = land ? W*.42 : W/2, cy = land ? H*.52 : H*.46;
  const R = Math.min(land ? H*.34 : W*.36, land ? W*.3 : H*.3);

  // 背景
  const bg = g2.createLinearGradient(0,0,0,H);
  bg.addColorStop(0, rgba(colRGB.map(v=>v*.16+6),1)); bg.addColorStop(.55,'#0a0d1d'); bg.addColorStop(1,'#070913');
  g2.fillStyle = bg; g2.fillRect(0,0,W,H);

  // ゾーンアーク（上側）
  const N = cfg.count, a0 = Math.PI*1.12, a1 = Math.PI*1.88, gap=.025, seg = (a1-a0)/N, AR = R*1.16;
  g2.lineCap='round'; g2.lineWidth = 7;
  for(let i=0;i<N;i++){
    const c = hex2rgb(cfg.zones[i].color), on = i===currentZone, pend = i===pendingZone;
    g2.strokeStyle = rgba(c, on?1:pend?.55:.22);
    if(on){ g2.shadowColor = rgba(c,.9); g2.shadowBlur = 16; }
    g2.beginPath(); g2.arc(cx,cy,AR,a0+i*seg+gap,a0+(i+1)*seg-gap); g2.stroke();
    g2.shadowBlur = 0;
  }
  // 傾きパック（中心に吸い付く表示）
  const rel = Math.max(-cfg.range,Math.min(cfg.range,relAngle()));
  const zc0 = -cfg.range + (currentZone+.5)*zoneWidth();
  const shown = zc0 + (rel-zc0)*.35;
  const ang = a0 + ((shown+cfg.range)/(2*cfg.range))*(a1-a0);
  g2.fillStyle='#fff'; g2.shadowColor=rgba(colRGB,1); g2.shadowBlur=14;
  g2.beginPath(); g2.arc(cx+Math.cos(ang)*AR, cy+Math.sin(ang)*AR, 6.5,0,7); g2.fill(); g2.shadowBlur=0;

  // オーブ
  g2.save(); g2.beginPath(); g2.arc(cx,cy,R,0,7); g2.clip();
  g2.fillStyle='#0b0e1f'; g2.fillRect(cx-R,cy-R,R*2,R*2);
  g2.globalCompositeOperation='lighter';
  const t = now/1000, hueShift = [[0,0,0],[40,-30,60],[-50,30,40],[30,60,-40],[60,0,-60]];
  for(let i=0;i<5;i++){
    const ph = t*(.18+i*.07)+i*1.9, bx = cx+Math.cos(ph)*R*.5, by = cy+Math.sin(ph*1.3)*R*.5;
    const rr = R*(.7+.18*Math.sin(ph*2)+lvl*.5);
    const c = colRGB.map((v,k)=>Math.max(0,Math.min(255,v+hueShift[i][k])));
    const gr = g2.createRadialGradient(bx,by,0,bx,by,rr);
    gr.addColorStop(0,rgba(c,.5+lvl*.35)); gr.addColorStop(1,rgba(c,0));
    g2.fillStyle=gr; g2.fillRect(cx-R,cy-R,R*2,R*2);
  }
  g2.globalCompositeOperation='source-over';
  g2.fillStyle='rgba(7,9,22,.46)'; g2.fillRect(cx-R,cy-R,R*2,R*2);   // 暗部を落として締める
  // 同心リング
  g2.lineWidth=1; g2.strokeStyle='rgba(255,255,255,.10)';
  for(let i=1;i<=5;i++){ g2.beginPath(); g2.arc(cx,cy,R*i/5.5,0,7); g2.stroke(); }
  // 波紋
  ripples = ripples.filter(r=>now-r.t<1800);
  for(const r of ripples){
    const k=(now-r.t)/1800, c=hex2rgb(r.c);
    g2.strokeStyle=rgba(c,(1-k)*.9); g2.lineWidth=2+r.v*5*(1-k);
    g2.beginPath(); g2.arc(cx,cy,R*(.12+k*1.0),0,7); g2.stroke();
  }
  // 振動レベル
  const lr = R*(.12+.82*lvl), tr = R*(.12+.82*Math.min(1,cfg.thr/MAXMAG)), over = mag>cfg.thr;
  g2.lineWidth = over?5:3; g2.strokeStyle = over ? '#fff' : rgba(colRGB,.9);
  g2.shadowColor = rgba(colRGB,1); g2.shadowBlur = over?22:8;
  g2.beginPath(); g2.arc(cx,cy,Math.max(3,lr),0,7); g2.stroke(); g2.shadowBlur=0;
  g2.restore();
  // しきい値リング（破線）
  g2.save(); g2.beginPath(); g2.arc(cx,cy,R,0,7); g2.clip();
  g2.setLineDash([3,6]); g2.lineWidth=1.5; g2.strokeStyle='rgba(255,255,255,.55)';
  g2.beginPath(); g2.arc(cx,cy,tr,0,7); g2.stroke(); g2.restore();
  // 外周と中心
  g2.lineWidth=1.5; g2.strokeStyle='rgba(255,255,255,.18)'; g2.beginPath(); g2.arc(cx,cy,R+1,0,7); g2.stroke();
  g2.lineWidth=2; g2.strokeStyle='#fff'; g2.fillStyle='rgba(7,9,22,.8)';
  g2.beginPath(); g2.arc(cx,cy,9,0,7); g2.fill(); g2.stroke();

  if(document.body.classList.contains('edit')){
    const l = document.getElementById('liveVal');
    if(l) l.textContent = `角度 ${relAngle().toFixed(1)}°  振動 ${mag.toFixed(1)} m/s²`;
  }
}
function loop(now){ updateZone(now); draw(now); requestAnimationFrame(loop); }

/* ===== UI ===== */
const $ = id => document.getElementById(id);
function refreshReadout(){
  const z = cfg.zones[currentZone];
  $('chordName').textContent = chordLabel(z);
  $('chordNotes').textContent = voicing(z).map(noteName).join('  ');
}
$('startBtn').addEventListener('click', async ()=>{
  const msg = $('startMsg'); msg.textContent='';
  // iOS: requestPermission はタップ直後（awaitより前）に同期的に呼ぶ必要がある
  const reqs = [];
  try{
    if(typeof DeviceMotionEvent!=='undefined' && typeof DeviceMotionEvent.requestPermission==='function') reqs.push(DeviceMotionEvent.requestPermission());
    if(typeof DeviceOrientationEvent!=='undefined' && typeof DeviceOrientationEvent.requestPermission==='function') reqs.push(DeviceOrientationEvent.requestPermission());
  }catch(e){ msg.textContent='許可の要求に失敗: '+e.message; return; }
  try{ initAudio(); ctx.resume(); }catch(e){}
  try{
    const res = await Promise.all(reqs);
    if(res.some(r=>r!=='granted')){ msg.textContent='センサーが拒否されています。iPhoneは Safariを完全に終了して開き直すか、設定 > Safari > 詳細 > Webサイトデータ からこのサイトを削除して、もう一度お試しください。ホーム画面アプリなら一度削除して追加し直してください。'; return; }
  }catch(e){ msg.textContent='許可を要求できませんでした（'+(e&&e.name||'error')+'）。ページを再読み込みして、もう一度ボタンをタップしてください。'; return; }
  addEventListener('deviceorientation', onOrient, true);
  addEventListener('devicemotion', onMotion, true);
  $('start').classList.add('hide');
  try{ if(navigator.wakeLock) navigator.wakeLock.request('screen'); }catch(e){}
  setTimeout(()=>{
    if(!gotOrient && !gotMotion){ enableSim(); }
  },1500);
});
document.addEventListener('visibilitychange', ()=>{
  if(!document.hidden){ try{ ctx&&ctx.resume(); if(navigator.wakeLock) navigator.wakeLock.request('screen'); }catch(e){} }
});

// センサーが無い環境（PC）向け：ドラッグで傾き、クリックで振動
function enableSim(){
  $('status').textContent = 'センサー未検出：ドラッグで傾き・クリックで振動（テスト）';
  cv.addEventListener('pointermove', e=>{ if(e.buttons) rollRaw = ((e.clientX/W)-.5)*2*cfg.range*1.2; });
  cv.addEventListener('pointerdown', e=>{ rollRaw = ((e.clientX/W)-.5)*2*cfg.range*1.2; mag = cfg.thr+8; setTimeout(()=>mag=0,80); fire(.7); });
}

// 長押しで編集モード（誤タップ防止）
const mb = $('modeBtn'); let holdT=0, holdRAF=0;
function setMode(edit){
  document.body.classList.toggle('edit',edit); document.body.classList.toggle('play',!edit);
  $('editor').setAttribute('aria-hidden', String(!edit));
  $('modeLabel').textContent = edit ? '編集中' : '長押しで編集';
  if(edit){ buildEditor(); } 
}
mb.addEventListener('pointerdown', e=>{
  if(document.body.classList.contains('edit')) return;
  holdT = performance.now();
  const step=()=>{ const p=Math.min(1,(performance.now()-holdT)/700); mb.querySelector('.ring').style.setProperty('--p',p*100+'%');
    if(p>=1){ holdT=0; mb.querySelector('.ring').style.setProperty('--p','0%'); setMode(true); return; }
    holdRAF=requestAnimationFrame(step); }; step();
});
['pointerup','pointercancel','pointerleave'].forEach(ev=>mb.addEventListener(ev,()=>{ cancelAnimationFrame(holdRAF); holdT=0; mb.querySelector('.ring').style.setProperty('--p','0%'); }));
$('doneBtn').addEventListener('click', ()=>{ save(); setMode(false); });

/* ===== 編集UI ===== */
function slider(label,key,min,max,step,fmt,onch){
  const r=document.createElement('div'); r.className='row';
  r.innerHTML=`<label>${label}</label><input type="range" min="${min}" max="${max}" step="${step}" value="${cfg[key]}"><output></output>`;
  const i=r.querySelector('input'), o=r.querySelector('output');
  const upd=()=>{ o.textContent=fmt(cfg[key]); };
  i.addEventListener('input',()=>{ cfg[key]=+i.value; upd(); if(onch) onch(); save(); }); upd(); return r;
}
function opts(arr,sel){ return arr.map(([v,l])=>`<option value="${v}"${v==sel?' selected':''}>${l}</option>`).join(''); }
function buildEditor(){
  const b=$('editBody'); b.innerHTML='';
  const h=(t)=>{ const d=document.createElement('div'); d.className='grp'; d.textContent=t; b.appendChild(d); };
  const live=document.createElement('div'); live.className='live'; live.id='liveVal'; b.appendChild(live);

  h('傾き');
  b.appendChild(slider('分割数','count',2,8,1,v=>v+'分割',()=>{ ensureZones(); if(currentZone>=cfg.count) currentZone=cfg.count-1; setChord(currentZone); refreshReadout(); buildEditor(); }));
  b.appendChild(slider('角度レンジ','range',15,70,1,v=>'±'+v+'°'));
  b.appendChild(slider('境界のヒステリシス','hyst',0,12,.5,v=>v+'°'));
  b.appendChild(slider('確定までの時間','dwell',0,300,10,v=>v+'ms'));
  const cal=document.createElement('div'); cal.className='row';
  cal.innerHTML=`<button class="btn" id="calBtn">今の角度をゼロ点にする</button><button class="btn" id="calReset">リセット</button><button class="btn" id="invBtn">${cfg.invert?'左右反転: ON':'左右反転: OFF'}</button>`;
  b.appendChild(cal);
  cal.querySelector('#calBtn').onclick=()=>{ cfg.zero=rollSm; save(); };
  cal.querySelector('#calReset').onclick=()=>{ cfg.zero=0; save(); };
  cal.querySelector('#invBtn').onclick=e=>{ cfg.invert=!cfg.invert; e.target.textContent=cfg.invert?'左右反転: ON':'左右反転: OFF'; save(); };
  cal.style.flexWrap='wrap';

  h('振動と音');
  b.appendChild(slider('しきい値','thr',1,18,.5,v=>v+' m/s²'));
  b.appendChild(slider('感度','sens',.4,2.5,.1,v=>'×'+v.toFixed(1)));
  b.appendChild(slider('余韻の長さ','release',.8,8,.1,v=>v.toFixed(1)+'s'));
  b.appendChild(slider('リバーブ','reverb',0,1,.05,v=>Math.round(v*100)+'%',()=>{ if(wet) wet.gain.value=cfg.reverb; }));

  h('ゾーンごとのコード・色（左から右）');
  for(let i=0;i<cfg.count;i++) b.appendChild(zoneCard(i));
  const rs=document.createElement('div'); rs.className='row';
  rs.innerHTML='<button class="btn" id="resetAll">すべて初期設定に戻す</button>'; b.appendChild(rs);
  rs.querySelector('button').onclick=()=>{ if(confirm('設定を初期化しますか？')){ cfg=JSON.parse(JSON.stringify(DEF)); save(); currentZone=0; setChord(0); refreshReadout(); buildEditor(); } };
  markCurrent();
}
function zoneCard(i){
  const z=cfg.zones[i], d=document.createElement('div'); d.className='zone'; d.dataset.i=i; d.style.setProperty('--zc',z.color);
  d.innerHTML=`<div class="zt"><b>${i+1}: ${chordLabel(z)}</b><button class="btn" data-a="aud">試聴</button><input type="color" value="${z.color}"></div>
  <div class="zg">
   <label>ルート<select data-k="root">${opts(NOTES.map((n,k)=>[k,n]),z.root)}</select></label>
   <label>コード種類<select data-k="q">${opts(Object.keys(QUAL).map(k=>[k,(NOTES[0]+QLABEL[k])||'maj']),z.q)}</select></label>
   <label>転回形<select data-k="inv">${opts([[0,'基本形'],[1,'第1転回'],[2,'第2転回'],[3,'第3転回']],z.inv)}</select></label>
   <label>オクターブ<select data-k="oct">${opts([[-1,'−1'],[0,'0'],[1,'+1']],z.oct)}</select></label>
   <label class="chk"><input type="checkbox" data-k="bass" ${z.bass?'checked':''}>ルート低音を追加</label>
  </div>`;
  d.querySelectorAll('select').forEach(s=>s.onchange=()=>{ z[s.dataset.k]=+s.value||s.value; if(s.dataset.k==='q') z.q=s.value; else z[s.dataset.k]=+s.value; changed(i,d); });
  d.querySelector('[data-k=bass]').onchange=e=>{ z.bass=e.target.checked; changed(i,d); };
  d.querySelector('input[type=color]').oninput=e=>{ z.color=e.target.value; d.style.setProperty('--zc',z.color); save(); };
  d.querySelector('[data-a=aud]').onclick=()=>{ const prev=currentZone; currentZone=i; setChord(i); refreshReadout(); fire(.7); markCurrent(); };
  return d;
}
function changed(i,d){
  const z=cfg.zones[i]; d.querySelector('b').textContent=`${i+1}: ${chordLabel(z)}`;
  save(); if(i===currentZone){ setChord(i); refreshReadout(); }
}
function markCurrent(){
  document.querySelectorAll('.zone').forEach(el=>el.classList.toggle('cur',+el.dataset.i===currentZone));
}

/* ===== 起動 ===== */
refreshReadout();
requestAnimationFrame(loop);
if('serviceWorker' in navigator) addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));
