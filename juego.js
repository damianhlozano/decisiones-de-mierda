"use strict";
/* =====================================================================
   Lo Peor de Dos — versión sin cuentas.
   Los celus se conectan directo entre sí (WebRTC vía PeerJS).
   El celu que crea la partida es la "mesa": guarda el estado y se lo
   manda a los demás. Los demás solo mandan acciones (votar, apostar…).
   ===================================================================== */

/* ================= helpers ================= */
const $ = s => document.querySelector(s);
function h(tag, props, ...kids){
  const el = document.createElement(tag);
  for (const [k,v] of Object.entries(props||{})){
    if (v==null || v===false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k==="class") el.className = v;
    else if (k==="style") el.style.cssText = v;
    else el.setAttribute(k, v===true ? "" : v);
  }
  for (const c of kids.flat(Infinity)){
    if (c==null || c===false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}
const ls = {
  get(k){ try{ return localStorage.getItem(k); }catch{ return null; } },
  set(k,v){ try{ v==null ? localStorage.removeItem(k) : localStorage.setItem(k,v); }catch{} }
};
let toastTimer;
function toast(msg){ const t=$("#toast"); t.textContent=msg; t.hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.hidden=true, 3500); }
const rnd = a => a[Math.floor(Math.random()*a.length)];
const now = () => Date.now();

/* ================= reglas ================= */
const GUESSES = {
  M1:{label:"Mayoría 1", hint:"más votaron la 1 (o empate)", n:1},
  M2:{label:"Mayoría 2", hint:"más votaron la 2 (o empate)", n:2},
  T1:{label:"Todos 1",   hint:"nadie votó la 2",  n:1},
  T2:{label:"Todos 2",   hint:"nadie votó la 1",  n:2},
};
function outcome(c1, c2){
  const n = c1 + c2;
  if (!n) return null;
  if (c1 === n) return "T1";
  if (c2 === n) return "T2";
  if (c1 > c2) return "M1";
  if (c2 > c1) return "M2";
  return "E";
}
// en empate, cualquier apuesta de "Mayoría" gana
const isCorrect = (out, guess) => out === guess || (out === "E" && (guess === "M1" || guess === "M2"));
const outcomeLabel = o => o==="E" ? "Empate" : (GUESSES[o]?.label || "—");

/* Modos de juego */
const MODES = {
  guess:    {label:"Adivinar",                desc:"Uno por ronda apuesta qué votó el grupo. Si acierta, suma un punto."},
  free:     {label:"Sin puntos",              desc:"Solo votan, ven qué eligió cada uno y discuten. Nadie adivina."},
  oveja:    {label:"Modo oveja",              desc:"Toman los que votaron lo mismo que la mayoría: tantos sorbos como votos juntó la mayoría."},
  distinto: {label:"No te hagas el distinto", desc:"Toman los que votaron lo de la minoría: tantos sorbos como votos juntó la mayoría."},
};
const DRINK_NOTE = "Con o sin alcohol, como quieran. Si empatan, todos toman 2.";
// quién toma y cuánto, según el modo
function drinksFor(mode, picks){
  const d = {};
  if (mode !== "oveja" && mode !== "distinto") return d;
  const ids = Object.keys(picks);
  const c1 = ids.filter(id => picks[id] === 1).length, c2 = ids.length - c1;
  if (!ids.length) return d;
  if (c1 === c2){ ids.forEach(id => d[id] = 2); return d; }
  const maj = c1 > c2 ? 1 : 2, majCount = Math.max(c1, c2);
  const who = mode === "oveja" ? maj : 3 - maj;
  ids.forEach(id => { if (picks[id] === who) d[id] = majCount; });
  return d;
}

/* ================= cartas ================= */
const SAMPLES = [
  {a:"Decir \"te amo\" cada vez que estornudás", b:"Estornudar cada vez que alguien te dice \"te amo\""},
  {a:"Vivir un año con tu suegra en tu casa", b:"Vivir un año vos en la casa de tu suegra"},
  {a:"Solo poder comunicarte con audios de 5 minutos", b:"Recibir solo audios de 5 minutos de todo el mundo"},
  {a:"Comer milanesa todos los días sin guarnición", b:"No volver a comer una milanesa nunca más"},
  {a:"Que tu familia vea tu historial de búsqueda", b:"Que tu laburo vea tu galería de fotos"},
  {a:"Que el mate esté siempre frío", b:"Que la birra esté siempre caliente"},
];
/* "Mis cartas": se guardan solo en este dispositivo */
function myCards(){ try{ const v = JSON.parse(ls.get("dm_mycards") || "[]"); return Array.isArray(v) ? v.filter(c => c && c.a && c.b) : []; }catch{ return []; } }
function saveMyCards(list){ ls.set("dm_mycards", JSON.stringify(list)); }
function deckMode(){ const m = ls.get("dm_deckmode"); return ["mix","mine","base"].includes(m) ? m : "mix"; }
function deck(){
  const base = (Array.isArray(window.CARTAS) ? window.CARTAS.filter(c => c && c.a && c.b) : []).map((c,i) => ({...c, key:"b"+i}));
  const mine = myCards().map((c,i) => ({...c, key:"m"+i}));
  const mode = deckMode();
  let list = mode === "mine" ? mine : mode === "base" ? base : base.concat(mine);
  if (!list.length) list = base.length ? base : SAMPLES.map((c,i) => ({...c, key:"s"+i, sample:true}));
  return list.map(c => ({key:c.key, q:c.q||"", a:c.a, b:c.b, note:c.note||"", sample:!!c.sample}));
}

/* Convierte texto pegado o dictado en cartas.
   Separa cartas por renglón o por la palabra "otra".
   Separa opciones por " / " o, si no hay, por la " o " más cercana al medio. */
function parseCards(text){
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  const clean = s => s.replace(/^[\s¿?¡!.,;:]+|[\s¿?¡!.,;:]+$/g, "");
  const chunks = text.split(/\n+|\botra\b[.,;:]?/i).map(s => s.trim()).filter(Boolean);
  const ok = [], bad = [];
  for (const raw of chunks){
    let t = raw.replace(/\s+/g, " ").trim(), q = "", note = "";
    const noteM = t.match(/\s(?:frase|remate)[:,]?\s(.+)$/i);
    if (noteM){ note = cap(clean(noteM[1])); t = t.slice(0, noteM.index); }
    const qi = t.indexOf("¿");
    if (qi > 0){ q = clean(t.slice(0, qi)); t = t.slice(qi); }
    t = clean(t);
    let a = "", b = "";
    const slash = t.indexOf(" / ");
    if (slash > 0){ a = t.slice(0, slash); b = t.slice(slash + 3); }
    else {
      const idx = []; const re = /\s[oOuU]\s/g; let m;
      while ((m = re.exec(t))) idx.push(m.index);
      if (idx.length){
        const mid = t.length / 2;
        const i = idx.reduce((best, x) => Math.abs(x - mid) < Math.abs(best - mid) ? x : best, idx[0]);
        a = t.slice(0, i); b = t.slice(i + 3);
      }
    }
    a = cap(clean(a)); b = cap(clean(b));
    if (a && b) ok.push({q: q ? cap(q) + (/[.:…]$/.test(q) ? "" : "…") : "", a, b, note});
    else bad.push(raw);
  }
  return {ok, bad};
}
function pickCard(used){
  const all = deck();
  let pool = all.filter(c => !used.includes(c.key));
  let reset = false;
  if (!pool.length){ pool = all; reset = true; }
  const c = rnd(pool);
  return { card:c, used: reset ? [c.key] : used.concat(c.key) };
}

/* ================= estado ================= */
const PREFIX = "lo-peor-de-dos-v1-";
const S = {
  view: "home",          // home | lobby | game | local
  pid: ls.get("dm_pid") || (() => { const p = "p" + Math.random().toString(36).slice(2,10); ls.set("dm_pid", p); return p; })(),
  name: ls.get("dm_name") || "",
  target: 5,
  createOpen: false,
  busy: false,
  connected: false,
  local: null, localNames: null,
  form: {},
};
let G = null; // estado de la partida (lo maneja la mesa)

/* ================= red ================= */
const net = { peer:null, role:null, code:null, conns:new Map(), hostConn:null, retryTimer:null, joinTimer:null };

function peerReady(){
  if (typeof Peer === "undefined"){ toast("No se pudo cargar la conexión. Revisá internet y recargá."); return false; }
  return true;
}
function resetNet(){
  clearTimeout(net.retryTimer); clearTimeout(net.joinTimer);
  try{ net.peer && net.peer.destroy(); }catch{}
  net.peer = null; net.role = null; net.code = null; net.conns = new Map(); net.hostConn = null;
  S.connected = false;
}

/* ---------- mesa (host) ---------- */
function newGame(code){
  return { code, hostId:S.pid, target:S.target, mode:"guess", status:"lobby", round:0, guesserId:null,
           card:null, used:[], guess:null, votes:{}, scores:{}, result:null,
           players:[{id:S.pid, name:S.name, on:true, joinedAt:now()}] };
}
function saveHost(){ if (net.role === "host" && G) ls.set("dm_host", JSON.stringify(G)); }

function createGame(){
  if (S.busy || !saveName() || !peerReady()) return;
  S.busy = true; render();
  startHost(randomCode(), null, 0);
}
function randomCode(){ const L = "ABCDEFGHJKLMNPQRSTUVWXYZ"; return Array.from({length:4}, () => rnd(L)).join(""); }

function startHost(code, restored, attempt){
  resetNet();
  const peer = new Peer(PREFIX + code, {debug:0});
  net.peer = peer;
  peer.on("open", () => {
    net.role = "host"; net.code = code; S.connected = true; S.busy = false;
    G = restored || newGame(code);
    G.players.forEach(p => p.on = p.id === S.pid);
    const me = G.players.find(p => p.id === S.pid);
    if (me) me.name = S.name || me.name;
    ls.set("dm_role", "host"); ls.set("dm_code", code);
    saveHost(); route(); render(); wakeLock();
  });
  peer.on("connection", conn => {
    conn.on("data", msg => onHostMsg(conn, msg));
    conn.on("close", () => {
      const pid = net.conns.get(conn.peer)?.pid;
      net.conns.delete(conn.peer);
      const p = G && G.players.find(x => x.id === pid);
      if (p && ![...net.conns.values()].some(c => c.pid === pid)){ p.on = false; broadcast(); }
    });
  });
  peer.on("disconnected", () => { setTimeout(() => { try{ if (!peer.destroyed) peer.reconnect(); }catch{} }, 1500); });
  peer.on("error", err => {
    if (err.type === "unavailable-id"){
      if (!restored && attempt < 5) return startHost(randomCode(), null, attempt + 1);
      toast(restored ? "Esa partida ya está abierta en otro dispositivo." : "No pude crear la partida.");
      S.busy = false; resetNet(); S.view = "home"; render(); return;
    }
    if (err.type === "peer-unavailable") return; // un jugador se fue
    if (["network","server-error","socket-error","socket-closed"].includes(err.type)){
      toast("Problema de conexión. Reintentando…");
      return;
    }
    toast("Error de conexión (" + err.type + ")");
    S.busy = false; render();
  });
}

function sendTo(conn, msg){ try{ if (conn.open) conn.send(msg); }catch{} }
function broadcast(){
  if (net.role !== "host" || !G) return;
  saveHost();
  for (const {conn} of net.conns.values()) sendTo(conn, {t:"state", g:G});
  route(); render();
}

function onHostMsg(conn, msg){
  if (!msg || typeof msg !== "object" || !G) return;
  if (msg.t === "hello"){
    const pid = String(msg.pid || "").slice(0,20);
    const name = String(msg.name || "").trim().slice(0,20) || "Jugador";
    if (!pid) return;
    net.conns.set(conn.peer, {conn, pid});
    let p = G.players.find(x => x.id === pid);
    if (p){ p.name = name; p.on = true; }
    else {
      if (G.players.length >= 20){ sendTo(conn, {t:"error", msg:"La partida está llena"}); return; }
      G.players.push({id:pid, name, on:true, joinedAt:now()});
      if (G.status !== "lobby" && G.scores[pid] == null) G.scores[pid] = 0;
    }
    broadcast();
    return;
  }
  const entry = net.conns.get(conn.peer);
  if (!entry) return;
  applyAction(entry.pid, msg);
}

/* Todas las acciones pasan por acá (en la mesa) */
function applyAction(pid, a){
  if (!G) return;
  const isHostP = pid === G.hostId;
  const inGame = G.players.some(p => p.id === pid);
  if (!inGame) return;
  switch (a.t){
    case "target":
      if (isHostP && G.status === "lobby") G.target = Math.max(1, Math.min(50, a.n|0));
      break;
    case "mode":
      if (isHostP && G.status === "lobby" && MODES[a.m]) G.mode = a.m;
      break;
    case "start":
      if (isHostP && G.status === "lobby" && G.players.length >= 2) startRound(true);
      break;
    case "vote":
      if (G.status === "playing" && (a.n === 1 || a.n === 2)) G.votes[pid] = a.n;
      break;
    case "guess":
      if (G.status === "playing" && pid === G.guesserId && GUESSES[a.k]) G.guess = a.k;
      break;
    case "reveal": {
      const guessMode = (G.mode || "guess") === "guess";
      if (G.status !== "playing" || (guessMode && !G.guess)) break;
      const present = G.players.map(p => p.id);
      const vs = present.filter(id => G.votes[id]);
      const allIn = present.every(id => G.votes[id]);
      const canReveal = guessMode ? (pid === G.guesserId && allIn) : allIn;
      if (!canReveal && !(isHostP && vs.length)) break;
      doReveal();
      break;
    }
    case "next":
      if (G.status === "reveal" || (G.status === "playing" && isHostP)) startRound(false);
      break;
    case "lobby":
      if (isHostP && (G.status === "over" || (G.mode || "guess") !== "guess")){ G.status = "lobby"; G.round = 0; G.card = null; G.guess = null; G.votes = {}; G.result = null; G.scores = {}; G.guesserId = null; }
      break;
    case "kick":
      if (isHostP && a.id !== G.hostId) removePlayer(a.id, true);
      break;
    case "leave":
      if (!isHostP) removePlayer(pid, false);
      break;
    default: return;
  }
  broadcast();
}

function startRound(first){
  const ids = G.players.map(p => p.id);
  if (first){
    G.scores = {}; ids.forEach(id => G.scores[id] = 0);
    G.guesserId = ids[0]; G.round = 1; G.used = [];
  } else {
    const i = ids.indexOf(G.guesserId);
    G.guesserId = ids[(i + 1) % ids.length];
    G.round++;
  }
  const {card, used} = pickCard(G.used);
  G.card = card; G.used = used;
  G.votes = {}; G.guess = null; G.result = null;
  if ((G.mode || "guess") !== "guess") G.guesserId = null;
  G.status = "playing";
}
function doReveal(){
  const present = G.players.map(p => p.id);
  const picks = {};
  present.forEach(id => { if (G.votes[id]) picks[id] = G.votes[id]; });
  const vals = Object.values(picks);
  const c1 = vals.filter(v => v === 1).length, c2 = vals.filter(v => v === 2).length;
  const out = outcome(c1, c2);
  if ((G.mode || "guess") !== "guess"){
    G.result = {c1, c2, outcome:out, picks, drinks:drinksFor(G.mode, picks)};
    G.status = "reveal";
    return;
  }
  const correct = isCorrect(out, G.guess);
  const g = G.guesserId;
  if (G.scores[g] == null) G.scores[g] = 0;
  if (correct) G.scores[g]++;
  G.result = {c1, c2, outcome:out, correct, picks, guess:G.guess, guesserId:g};
  G.status = (correct && G.scores[g] >= G.target) ? "over" : "reveal";
}
function removePlayer(id, kicked){
  G.players = G.players.filter(p => p.id !== id);
  delete G.votes[id];
  for (const [peerId, e] of net.conns){
    if (e.pid === id){ if (kicked) sendTo(e.conn, {t:"kicked"}); setTimeout(() => { try{ e.conn.close(); }catch{} }, 300); net.conns.delete(peerId); }
  }
  if (G.status === "playing" && G.guesserId === id && G.players.length) {
    // si se fue el que adivinaba, pasa la carta al siguiente
    G.guesserId = G.players[0].id; G.round--; startRound(false);
  }
}

/* ---------- jugador (cliente) ---------- */
function joinGame(code, silent){
  code = (code||"").toUpperCase().replace(/[^A-Z]/g,"").slice(0,4);
  if (code.length !== 4){ toast("El código tiene 4 letras"); return; }
  if (!saveName() || !peerReady()) return;
  resetNet(); G = null;
  S.busy = true; S.view = "lobby"; render();
  net.role = "client"; net.code = code;
  ls.set("dm_role", "client"); ls.set("dm_code", code);
  const peer = new Peer({debug:0});
  net.peer = peer;
  peer.on("open", () => connectToHost());
  peer.on("disconnected", () => { setTimeout(() => { try{ if (!peer.destroyed) peer.reconnect(); }catch{} }, 1500); });
  peer.on("error", err => {
    if (err.type === "peer-unavailable"){
      if (!G){ toast("No encontré la partida " + code + ". ¿Está abierta en el celu de la mesa?"); leaveGame(true); }
      else scheduleRetry();
      return;
    }
    if (["network","server-error","socket-error","socket-closed"].includes(err.type)){ S.connected = false; render(); scheduleRetry(); return; }
    toast("Error de conexión (" + err.type + ")");
  });
  clearTimeout(net.joinTimer);
  net.joinTimer = setTimeout(() => {
    if (!G && net.role === "client"){ toast("No pude conectarme a la partida " + code + "."); leaveGame(true); }
  }, 15000);
}
function connectToHost(){
  if (!net.peer || net.peer.destroyed || net.role !== "client") return;
  const conn = net.peer.connect(PREFIX + net.code, {reliable:true});
  conn.on("open", () => {
    net.hostConn = conn; S.connected = true;
    conn.send({t:"hello", pid:S.pid, name:S.name});
  });
  conn.on("data", msg => {
    if (!msg) return;
    if (msg.t === "state"){ G = msg.g; S.busy = false; clearTimeout(net.joinTimer); route(); render(); }
    else if (msg.t === "kicked"){ toast("Te sacaron de la partida"); leaveGame(true); }
    else if (msg.t === "closed"){ toast("La mesa cerró la partida"); leaveGame(true); }
    else if (msg.t === "error"){ toast(msg.msg || "Error"); leaveGame(true); }
  });
  conn.on("close", () => { if (net.hostConn === conn){ net.hostConn = null; S.connected = false; render(); scheduleRetry(); } });
}
function scheduleRetry(){
  if (net.role !== "client") return;
  clearTimeout(net.retryTimer);
  net.retryTimer = setTimeout(() => {
    if (net.role !== "client" || S.connected) return;
    if (net.peer && net.peer.disconnected && !net.peer.destroyed){ try{ net.peer.reconnect(); }catch{} }
    connectToHost();
    scheduleRetry();
  }, 3000);
}

/* ---------- comunes ---------- */
function act(a){
  if (net.role === "host") applyAction(S.pid, a);
  else if (net.hostConn && net.hostConn.open) net.hostConn.send(a);
  else toast("Sin conexión con la mesa. Reconectando…");
}
function leaveGame(silent){
  if (net.role === "client" && !silent && net.hostConn) { try{ net.hostConn.send({t:"leave"}); }catch{} }
  if (net.role === "host"){
    for (const {conn} of net.conns.values()) sendTo(conn, {t:"closed"});
    ls.set("dm_host", null);
  }
  const p = net.peer;
  setTimeout(() => { try{ p && p.destroy(); }catch{} }, 400);
  net.peer = null; resetNet();
  G = null; S.busy = false;
  ls.set("dm_role", null); ls.set("dm_code", null);
  S.view = "home"; render();
}
function route(){ if (G) S.view = G.status === "lobby" ? "lobby" : "game"; }
function saveName(){
  const v = (S.form["name"] ?? S.name).trim().slice(0,20);
  if (!v){ toast("Poné tu nombre primero"); return false; }
  S.name = v; ls.set("dm_name", v); return true;
}

/* pantalla siempre prendida mientras se juega (si el celu lo permite) */
let wl = null;
async function wakeLock(){ try{ if ("wakeLock" in navigator && !wl) { wl = await navigator.wakeLock.request("screen"); wl.addEventListener("release", () => wl = null); } }catch{} }
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (G) wakeLock();
  if (net.role === "client" && !S.connected) { connectToHost(); }
  if (net.peer && net.peer.disconnected && !net.peer.destroyed){ try{ net.peer.reconnect(); }catch{} }
});

/* ================= modo un solo celu ================= */
function localStart(){
  const names = (S.localNames||[]).map(n => n.trim()).filter(Boolean);
  if (names.length < 2){ toast("Agregá al menos 2 jugadores"); return; }
  S.local = { players: names.map(n => ({name:n, score:0})), target:S.target, mode:S.localMode || "guess", gi:0, used:[], round:0 };
  localNext(true);
}
function localNext(first){
  const L = S.local;
  if (!first) L.gi = (L.gi + 1) % L.players.length;
  const {card, used} = pickCard(L.used);
  L.card = card; L.used = used; L.round++;
  L.votes = {}; L.guess = null;
  L.queue = L.players.map((_,i)=>i).filter(i => L.mode !== "guess" || i !== L.gi);
  L.phase = "card";
  render();
}
function localReveal(){
  const L = S.local;
  const vals = Object.values(L.votes);
  const c1 = vals.filter(v=>v===1).length, c2 = vals.filter(v=>v===2).length;
  const out = outcome(c1,c2);
  if (L.mode !== "guess"){
    L.result = {c1, c2, outcome:out, picks:{...L.votes}, drinks:drinksFor(L.mode, L.votes)};
    L.phase = "reveal"; render(); return;
  }
  const correct = isCorrect(out, L.guess);
  if (correct) L.players[L.gi].score++;
  L.result = {c1,c2,outcome:out,correct};
  L.phase = (correct && L.players[L.gi].score >= L.target) ? "over" : "reveal";
  render();
}

/* ================= render ================= */
function render(){
  const app = $("#app");
  const ae = document.activeElement;
  const active = ae && ae.id;
  let sel = null;
  if (active && ae.selectionStart != null) sel = [ae.selectionStart, ae.selectionEnd];
  app.querySelectorAll("input[type=text][id],textarea[id]").forEach(i => S.form[i.id] = i.value);
  app.replaceChildren(view());
  app.querySelectorAll("input[type=text][id],textarea[id]").forEach(i => { if (S.form[i.id] != null) i.value = S.form[i.id]; });
  if (active){ const el = document.getElementById(active); if (el){ el.focus(); if (sel && el.setSelectionRange) try{ el.setSelectionRange(sel[0], sel[1]); }catch{} } }
}
function view(){
  switch (S.view){
    case "lobby": return vLobby();
    case "game": return vGame();
    case "local": return vLocal();
    case "mycards": return vMyCards();
    default: return vHome();
  }
}
const onInput = id => e => { S.form[id] = e.target.value; };
const isHost = () => !!G && G.hostId === S.pid;
const nameOf = id => (G?.players.find(p => p.id === id)?.name) || "Alguien";

function targetPicker(onPick, current, disabled){
  const opts = [3,5,7,10,15];
  return h("div",{class:"stack"},
    h("span",{class:"label"},"Se juega a"),
    h("div",{class:"chips"},
      opts.map(n => h("button",{class:"chip"+(current===n?" on":""), disabled, onclick:()=>onPick(n), "aria-pressed":String(current===n)}, n)),
      h("button",{class:"chip", disabled, onclick:()=>onPick(Math.max(1,current-1)), "aria-label":"Un punto menos"},"−"),
      opts.includes(current) ? null : h("button",{class:"chip on"}, current),
      h("button",{class:"chip", disabled, onclick:()=>onPick(Math.min(50,current+1)), "aria-label":"Un punto más"},"+")
    ),
    h("span",{class:"small muted"}, current===1 ? "Gana el primero que acierta 1 vez." : `Gana el primero que acierta ${current} veces.`)
  );
}

function modePicker(onPick, current){
  return h("div",{class:"stack"},
    h("span",{class:"label"},"Modo de juego"),
    h("div",{class:"chips"},
      Object.entries(MODES).map(([k,m]) => h("button",{class:"chip"+(current===k?" on":""), onclick:()=>onPick(k), "aria-pressed":String(current===k)}, m.label))),
    h("span",{class:"small muted"}, MODES[current].desc, (current==="oveja"||current==="distinto") ? " " + DRINK_NOTE : "")
  );
}

function logo(){
  return h("div",{class:"logo"},
    h("h1",{class:"a"},"Lo peor"),
    h("h1",{class:"b"},"de dos"),
    h("p",{class:"tag"},"Todos eligen en secreto. Uno adivina qué votó el grupo.")
  );
}

function vHome(){
  const role = ls.get("dm_role"), lastCode = ls.get("dm_code");
  const nCards = deck().filter(c => !c.sample).length;
  return h("div",{class:"stack", style:"gap:18px"},
    logo(),
    h("div",{class:"panel"},
      h("label",{class:"label", for:"name"},"Tu nombre"),
      h("input",{type:"text", id:"name", maxlength:"20", placeholder:"Ej: Damián", value:S.name, autocomplete:"nickname", oninput:onInput("name")}),
    ),
    h("div",{class:"panel"},
      h("h2",null,"Jugar con varios celus"),
      S.createOpen
        ? [ targetPicker(n => { S.target=n; render(); }, S.target),
            h("button",{class:"primary wide", onclick:createGame, disabled:S.busy}, S.busy ? "Creando…" : "Crear partida"),
            h("p",{class:"small muted"},"Tu celu va a ser la mesa: dejalo con la pantalla prendida hasta que terminen.") ]
        : h("button",{class:"primary wide", onclick:()=>{ S.createOpen=true; render(); }},"Crear partida nueva"),
      h("div",{class:"row", style:"flex-wrap:nowrap"},
        h("input",{type:"text", id:"code", class:"code", maxlength:"4", placeholder:"ABCD", autocomplete:"off", "aria-label":"Código de partida", oninput:onInput("code"),
          onkeydown:e=>{ if(e.key==="Enter") joinGame(S.form.code); }}),
        h("button",{class:"ghost", style:"flex:none", onclick:()=>joinGame(S.form.code), disabled:S.busy},"Unirme")
      ),
      lastCode && role === "client" ? h("button",{class:"link", onclick:()=>joinGame(lastCode)}, "Volver a la partida " + lastCode) : null,
      lastCode && role === "host" && ls.get("dm_host") ? h("button",{class:"link", onclick:resumeHost}, "Reabrir mi partida " + lastCode) : null
    ),
    h("div",{class:"row"},
      h("button",{class:"ghost", style:"flex:1", onclick:()=>{ if(!S.localNames) S.localNames = S.name?[S.name,""]:["",""]; S.local=null; S.view="local"; render(); }},"Jugar con un solo celu"),
      h("button",{class:"ghost", style:"flex:1", onclick:()=>{ S.view="mycards"; render(); window.scrollTo(0,0); }}, `Mis cartas (${myCards().length})`)),
    h("details",{class:"panel"},
      h("summary",{style:"cursor:pointer;font-weight:700"},"Cómo se juega"),
      h("ol",{style:"margin:0;padding-left:20px;display:flex;flex-direction:column;gap:6px"},
        h("li",null,"Sale una carta con dos decisiones de mierda: la 1 y la 2."),
        h("li",null,"Todos votan en secreto cuál prefieren, también el que adivina."),
        h("li",null,"El que adivina, sin ver los votos, apuesta: Mayoría 1, Mayoría 2, Todos 1 o Todos 2."),
        h("li",null,"Si acierta, suma un punto. Después adivina el siguiente."),
        h("li",null,"\"Todos\" es solo si fue unánime. Si hay empate, gana cualquier apuesta de \"Mayoría\"."),
      ),
      h("p",{class:"small muted"},"Otros modos: Sin puntos, Modo oveja (toma la mayoría) y No te hagas el distinto (toma la minoría). Se eligen al crear la partida."),
      h("p",{class:"small muted"}, nCards ? `Mazo: ${nCards} cartas.` : "Mazo: cartas de ejemplo (todavía no se cargaron las del juego).")
    )
  );
}
const cardKey = c => [c.q||"", c.a, c.b].join("|").toLowerCase().replace(/\s+/g," ").trim();
async function exportMyCards(){
  const list = myCards();
  if (!list.length) return toast("Todavía no tenés cartas para exportar");
  const name = "mis-cartas-lo-peor-de-dos.json";
  const blob = new Blob([JSON.stringify({app:"lo-peor-de-dos", v:1, cartas:list}, null, 1)], {type:"application/json"});
  try {
    const file = new File([blob], name, {type:"application/json"});
    if (navigator.canShare && navigator.canShare({files:[file]})) { await navigator.share({files:[file], title:"Mis cartas"}); return; }
  } catch(e){ if (e && e.name === "AbortError") return; }
  const url = URL.createObjectURL(blob);
  const a = h("a",{href:url, download:name}); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast("Archivo descargado");
}
function importMyCards(file){
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => {
    const text = String(rd.result || "");
    let incoming = null;
    try {
      const j = JSON.parse(text);
      const arr = Array.isArray(j) ? j : (j && Array.isArray(j.cartas) ? j.cartas : null);
      if (arr) incoming = arr.filter(c => c && typeof c.a === "string" && typeof c.b === "string" && c.a.trim() && c.b.trim())
        .map(c => { const o = {a:c.a.trim(), b:c.b.trim()}; if (typeof c.q === "string" && c.q.trim()) o.q = c.q.trim(); if (typeof c.note === "string" && c.note.trim()) o.note = c.note.trim(); return o; });
    } catch {}
    if (!incoming) {
      // Texto común: se revisa como si lo hubieras pegado
      const r = parseCards(text);
      if (!r.ok.length && !r.bad.length) return toast("No encontré cartas en ese archivo");
      S.parsed = r; render(); toast("Revisá las cartas y tocá Guardar"); return;
    }
    const mine = myCards(); const seen = new Set(mine.map(cardKey));
    const fresh = incoming.filter(c => { const k = cardKey(c); if (seen.has(k)) return false; seen.add(k); return true; });
    saveMyCards(mine.concat(fresh));
    const dup = incoming.length - fresh.length;
    toast(fresh.length ? `${fresh.length} ${fresh.length===1?"carta importada":"cartas importadas"}${dup ? ` (${dup} ya estaban)` : ""}` : "Esas cartas ya estaban todas");
    render();
  };
  rd.onerror = () => toast("No pude leer el archivo");
  rd.readAsText(file);
}

function vMyCards(){
  const mine = myCards();
  const preview = S.parsed;
  const mode = deckMode();
  const baseN = Array.isArray(window.CARTAS) ? window.CARTAS.length : 0;
  const modeChip = (k, label) => h("button",{class:"chip"+(mode===k?" on":""), onclick:()=>{ ls.set("dm_deckmode", k); render(); }, "aria-pressed":String(mode===k)}, label);
  return h("div",{class:"stack", style:"gap:18px"},
    h("div",{class:"top"}, h("button",{class:"link", onclick:()=>{ S.view="home"; S.parsed=null; render(); }},"← Volver"), h("span",{class:"muted"}, mine.length + (mine.length===1?" carta":" cartas"))),
    h("h2",null,"Mis cartas"),
    h("div",{class:"notice"},"Se guardan solo en este dispositivo, no se suben a ningún lado. Se usan cuando este celu es la mesa o en el modo un solo celu."),
    h("div",{class:"panel"},
      h("span",{class:"label"},"Con qué cartas se juega"),
      h("div",{class:"chips"}, modeChip("mix", "Todas"), modeChip("mine", "Solo las mías"), modeChip("base", "Solo las del juego")),
      h("span",{class:"small muted"}, `Del juego: ${baseN}. Tuyas: ${mine.length}.`)
    ),
    h("div",{class:"panel"},
      h("label",{class:"label", for:"bulk"},"Agregar cartas"),
      h("p",{class:"small muted"},"Una carta por renglón, o decí \"otra\" entre carta y carta si dictás con el micrófono del teclado. Las dos opciones se separan solas por la \"o\"; si sale mal, separalas con \" / \". Para el remate, decí \"frase\" y leelo."),
      h("textarea",{id:"bulk", rows:"7", placeholder:"¿Ser mediocre en el laburo o en la cama?\nCada vez que salís, ¿perder las llaves o perder el celu?", oninput:onInput("bulk")}),
      h("button",{class:"ghost", onclick:()=>{ const r = parseCards(S.form.bulk || ""); S.parsed = r; if (!r.ok.length && !r.bad.length) toast("Escribí o dictá alguna carta"); render(); }},"Revisar")
    ),
    preview && (preview.ok.length || preview.bad.length) ? h("div",{class:"panel"},
      h("span",{class:"label"}, `Se van a agregar ${preview.ok.length}`),
      preview.ok.map((c,i) => h("div",{class:"card", style:"transform:none"},
        c.q ? h("p",{class:"q"}, c.q) : null,
        h("div",{class:"opt"}, h("span",{class:"num n1"},"1"), h("p",null,c.a)),
        h("div",{class:"opt"}, h("span",{class:"num n2"},"2"), h("p",null,c.b)),
        c.note ? h("p",{class:"q", style:"font-style:italic"}, c.note) : null,
        h("button",{class:"link", style:"align-self:flex-end;color:#6d6488", onclick:()=>{ preview.ok.splice(i,1); render(); }},"Quitar")
      )),
      preview.bad.length ? h("div",{class:"notice"}, "No pude separar las opciones de estas (agregá \" / \" entre las dos y revisá de nuevo):", h("ul",null, preview.bad.map(b => h("li",null,b)))) : null,
      h("button",{class:"primary wide", disabled:!preview.ok.length, onclick:()=>{
        saveMyCards(mine.concat(preview.ok)); toast(preview.ok.length === 1 ? "Carta guardada" : preview.ok.length + " cartas guardadas");
        S.form.bulk = preview.bad.join("\n"); const ta = document.getElementById("bulk"); if (ta) ta.value = S.form.bulk;
        S.parsed = null; render(); }}, "Guardar " + preview.ok.length)
    ) : null,
    mine.length ? h("div",{class:"panel"},
      h("span",{class:"label"},"Guardadas"),
      h("ul",{class:"players"}, mine.map((c,i) => h("li",null,
        h("span",{class:"nm", style:"white-space:normal"}, (c.q ? c.q + " " : "") + "1) " + c.a + " · 2) " + c.b),
        h("button",{class:"x", onclick:()=>{ const l = myCards(); l.splice(i,1); saveMyCards(l); render(); }, "aria-label":"Borrar carta"},"✕")))),
      h("button",{class:"link", onclick:()=>{ if (!S.confirmWipe){ S.confirmWipe = true; render(); setTimeout(()=>{ S.confirmWipe=false; render(); }, 4000); return; } S.confirmWipe=false; saveMyCards([]); render(); }},
        S.confirmWipe ? "¿Seguro? Tocá de nuevo para borrar todas" : "Borrar todas")
    ) : null,
    h("div",{class:"panel"},
      h("span",{class:"label"},"Pasar a otro dispositivo"),
      h("p",{class:"small muted"},"Exportá tus cartas a un archivo, mandátelo (por WhatsApp o mail) y en el otro celu o compu tocá Importar. También sirve de copia de seguridad."),
      h("div",{class:"row", style:"display:flex;gap:10px"},
        h("button",{class:"ghost", style:"flex:1", disabled:!mine.length, onclick:exportMyCards},"Exportar"),
        h("button",{class:"ghost", style:"flex:1", onclick:()=>document.getElementById("importFile").click()},"Importar")),
      h("input",{type:"file", id:"importFile", accept:".json,.txt,application/json,text/plain", hidden:true, onchange:e=>{ importMyCards(e.target.files[0]); e.target.value=""; }})
    )
  );
}

function resumeHost(){
  if (!saveName() || !peerReady()) return;
  let saved = null; try{ saved = JSON.parse(ls.get("dm_host")); }catch{}
  if (!saved || !saved.code){ toast("No encontré la partida guardada"); return; }
  S.busy = true; render();
  startHost(saved.code, saved, 0);
}

function shareLink(){
  const url = location.origin + location.pathname + "#" + net.code;
  const text = "Sumate a Lo Peor de Dos, código " + net.code;
  if (navigator.share){ navigator.share({title:"Lo Peor de Dos", text, url}).catch(()=>{}); return; }
  navigator.clipboard?.writeText(url).then(() => toast("Link copiado"), () => toast(url));
}

function topBar(){
  return h("div",{class:"top"},
    h("button",{class:"link", onclick:()=>{ if (isHost() && !S.confirmClose){ S.confirmClose = true; render(); setTimeout(()=>{ S.confirmClose=false; render(); }, 4000); return; } S.confirmClose=false; leaveGame(); }},
      isHost() ? (S.confirmClose ? "¿Cerrar para todos?" : "← Cerrar partida") : "← Salir"),
    h("span",{class:"row", style:"gap:8px"},
      net.role === "client" && !S.connected ? h("span",{class:"small", style:"color:var(--bad)"},"Reconectando…") : null,
      h("span",{class:"code-badge", title:"Código de la partida"}, net.code))
  );
}

function vLobby(){
  if (!G) return h("div",{class:"stack", style:"gap:18px"},
    h("div",{class:"top"}, h("button",{class:"link", onclick:()=>leaveGame(true)},"← Cancelar"), h("span",{class:"code-badge"}, net.code||"")),
    h("div",{class:"panel"}, h("p",null,"Conectando con la mesa…"), h("p",{class:"small muted"},"Puede tardar unos segundos.")));
  const host = isHost();
  return h("div",{class:"stack", style:"gap:18px"},
    topBar(),
    h("div",{class:"panel", style:"align-items:center;text-align:center"},
      h("span",{class:"label"},"Código de la partida"),
      h("div",{class:"bigcode"}, net.code),
      h("p",{class:"small muted"},"Los demás abren esta misma página y entran con el código."),
      h("button",{class:"ghost", onclick:shareLink},"Compartir link")
    ),
    h("div",{class:"panel"},
      h("div",{class:"row", style:"justify-content:space-between"}, h("h2",null,"Jugadores"), h("span",{class:"muted"}, G.players.length)),
      h("ul",{class:"players"},
        G.players.map(p => h("li",{class: p.id===S.pid ? "me" : ""},
          h("span",{class:"dot" + (p.on ? " on" : ""), title: p.on ? "Conectado" : "Desconectado"}),
          h("span",{class:"nm"}, p.name),
          p.id===G.hostId ? h("span",{class:"tag-host"},"MESA") : null,
          host && p.id!==S.pid ? h("button",{class:"x", onclick:()=>act({t:"kick", id:p.id}), "aria-label":"Sacar a "+p.name},"✕") : null
        ))
      )
    ),
    host
      ? h("div",{class:"panel"},
          modePicker(m => act({t:"mode", m}), G.mode || "guess"),
          (G.mode || "guess") === "guess" ? targetPicker(n => act({t:"target", n}), G.target) : null,
          h("button",{class:"primary wide", onclick:()=>act({t:"start"}), disabled:G.players.length<2}, G.players.length<2 ? "Esperando jugadores…" : "Empezar")
        )
      : h("div",{class:"panel"},
          h("p",null,"Modo: ", h("b",null, MODES[G.mode || "guess"].label), ". ", MODES[G.mode || "guess"].desc),
          (G.mode || "guess") === "guess" ? h("p",null,"Se juega a ", h("b",null,G.target), G.target===1?" punto.":" puntos.") : null,
          h("p",{class:"muted"},"Esperando que ", h("b",null,nameOf(G.hostId)), " arranque la partida…")
        )
  );
}

function cardView(card){
  if (!card) return null;
  return h("div",{class:"card"},
    card.sample ? h("span",{class:"sample"},"Carta de ejemplo") : null,
    card.q ? h("p",{class:"q"}, card.q) : null,
    h("div",{class:"opt"}, h("span",{class:"num n1"},"1"), h("p",null,card.a)),
    h("div",{class:"opt"}, h("span",{class:"num n2"},"2"), h("p",null,card.b)),
  );
}

function scoreStrip(players, scores, target, guesser){
  return h("div",{class:"scorestrip"},
    players.map(p => h("span",{class: p.id===guesser ? "guesser" : ""}, p.name, h("b",null, (scores[p.id]||0) + "/" + target)))
  );
}

function voteButtons(myVote, onVote){
  return h("div",{class:"vote"},
    [1,2].map(n => h("button",{class:"v"+n+(myVote===n?" on":""), onclick:()=>onVote(n), "aria-pressed":String(myVote===n)}, n)));
}
function guessButtons(cur, onGuess){
  return h("div",{class:"guess"},
    ["M1","M2","T1","T2"].map(k => h("button",{class:"g"+GUESSES[k].n+(cur===k?" on":""), onclick:()=>onGuess(k), "aria-pressed":String(cur===k)},
      h("span",{class:"gl"}, GUESSES[k].label), h("small",null,GUESSES[k].hint))));
}

function vGame(){
  if (!G) return vLobby();
  if (G.status === "over") return vOver();
  const iGuess = G.guesserId === S.pid;
  const guessMode = (G.mode || "guess") === "guess";
  const head = h("div",{class:"stack"}, topBar(),
    guessMode ? scoreStrip(G.players, G.scores, G.target, G.guesserId) : h("span",{class:"label"}, MODES[G.mode].label + " · ronda " + G.round));
  if (G.status === "reveal") return h("div",{class:"stack", style:"gap:18px"}, head, cardView(G.card), vReveal());

  const votedIds = G.players.filter(p => G.votes[p.id]).map(p => p.id);
  const allIn = G.players.length > 0 && votedIds.length === G.players.length;
  const myVote = G.votes[S.pid];
  const progress = h("div",{class:"stack"},
    h("span",{class:"label"}, `Votaron ${votedIds.length} de ${G.players.length}`),
    h("div",{class:"waitlist"}, G.players.map(p => h("span",{class: votedIds.includes(p.id) ? "done" : ""}, p.name)))
  );
  const vb = voteButtons(myVote, n => act({t:"vote", n}));

  let panel;
  if (!guessMode){
    panel = h("div",{class:"panel"},
      h("p",{style:"font-weight:700"},"¿Qué preferís vos?"),
      vb,
      h("p",{class:"small muted"}, myVote ? `Votaste la ${myVote}. Podés cambiar hasta que se revele.` : "Nadie ve tu voto hasta el final."),
      progress,
      h("button",{class:"primary wide", onclick:()=>act({t:"reveal"}), disabled:!allIn}, allIn ? "Ver qué votaron" : "Esperando votos…")
    );
  } else if (iGuess){
    panel = h("div",{class:"panel"},
      h("div",{class:"role"}, h("span",{class:"who"},"Te toca adivinar")),
      h("p",{style:"font-weight:700"},"1. ¿Qué preferís vos?"),
      vb,
      h("p",{style:"font-weight:700"},"2. ¿Qué votó el grupo?"),
      h("p",{class:"muted small"},"Tu voto también cuenta. Elegí antes de ver los resultados."),
      guessButtons(G.guess, k => act({t:"guess", k})),
      progress,
      h("button",{class:"primary wide", onclick:()=>act({t:"reveal"}), disabled:!G.guess || !allIn},
        !myVote ? "Falta tu voto" : !G.guess ? "Elegí tu apuesta" : !allIn ? "Esperando votos…" : "Ver qué votaron")
    );
  } else {
    panel = h("div",{class:"panel"},
      h("div",{class:"role"}, h("span",{class:"label"},"Adivina"), h("span",{class:"who"}, nameOf(G.guesserId))),
      h("p",{style:"font-weight:700"},"¿Qué preferís vos?"),
      vb,
      h("p",{class:"small muted"}, myVote ? `Votaste la ${myVote}. Podés cambiar hasta que se revele.` : "Nadie ve tu voto hasta el final."),
      progress,
      h("p",{class:"small muted"}, G.guess ? `${nameOf(G.guesserId)} ya hizo su apuesta.` : `${nameOf(G.guesserId)} todavía está pensando.`)
    );
  }
  const hostTools = isHost() ? h("div",{class:"row", style:"justify-content:center"},
    ((G.guess || !guessMode) && votedIds.length && !allIn) ? h("button",{class:"link", onclick:()=>act({t:"reveal"})},"Revelar sin esperar a todos") : null,
    h("button",{class:"link", onclick:()=>act({t:"next"})},"Cambiar carta / saltar turno")
  ) : null;
  return h("div",{class:"stack", style:"gap:18px"}, head, cardView(G.card), panel, hostTools);
}

function resultBlock(r, guesserName, nameFn){
  const total = r.c1 + r.c2;
  return h("div",{class:"panel result"},
    h("div",{class:"verdict " + (r.correct ? "ok" : "bad")}, r.correct ? "¡Acertó!" : "Le erró"),
    h("p",null, h("b",null,guesserName), " apostó ", h("span",{class:"pill"}, outcomeLabel(r.guess)), " y salió ", h("span",{class:"pill"}, total ? outcomeLabel(r.outcome) : "sin votos")),
    total ? h("div",{class:"split", role:"img", "aria-label":`${r.c1} votaron la 1, ${r.c2} votaron la 2`},
      r.c1 ? h("div",{class:"s1", style:`flex-grow:${r.c1}`}, "1 · " + r.c1) : null,
      r.c2 ? h("div",{class:"s2", style:`flex-grow:${r.c2}`}, "2 · " + r.c2) : null
    ) : null,
    r.picks ? h("div",{class:"votelist"},
      Object.entries(r.picks).map(([id,c]) => h("div",null, h("span",{class:"num n"+c, style:"width:26px;height:26px;font-size:.9rem"}, c), h("span",null,nameFn(id))))
    ) : null,
    r.correct ? h("p",{class:"muted"}, guesserName + " suma un punto.") : null
  );
}

function drinkBlock(r, mode, nameFn){
  const total = r.c1 + r.c2;
  const drinks = Object.entries(r.drinks || {});
  const drinking = mode === "oveja" || mode === "distinto";
  return h("div",{class:"panel result"},
    h("div",{class:"verdict"}, !total ? "Sin votos" : r.outcome==="E" ? "¡Empate!" : r.outcome==="T1"||r.outcome==="T2" ? "¡Unánime!" : "Ganó la " + (r.c1 > r.c2 ? 1 : 2)),
    total ? h("div",{class:"split", role:"img", "aria-label":`${r.c1} votaron la 1, ${r.c2} votaron la 2`},
      r.c1 ? h("div",{class:"s1", style:`flex-grow:${r.c1}`}, "1 · " + r.c1) : null,
      r.c2 ? h("div",{class:"s2", style:`flex-grow:${r.c2}`}, "2 · " + r.c2) : null
    ) : null,
    h("div",{class:"votelist"},
      Object.entries(r.picks || {}).map(([id,c]) => h("div",null, h("span",{class:"num n"+c, style:"width:26px;height:26px;font-size:.9rem"}, c), h("span",null,nameFn(id))))),
    drinking ? (drinks.length
      ? h("div",{class:"stack", style:"width:100%"},
          h("span",{class:"label"}, r.outcome==="E" ? "Empate: todos toman 2" : "Toman"),
          h("ul",{class:"players"}, drinks.map(([id,n]) => h("li",null, h("span",{class:"nm"}, nameFn(id)), h("span",{class:"pts"}, n + (n===1?" sorbo":" sorbos"))))))
      : h("p",{class:"muted"},"Esta vez no toma nadie.")) : null
  );
}

function vReveal(){
  if ((G.mode || "guess") !== "guess") return h("div",{class:"stack", style:"gap:14px"},
    drinkBlock(G.result, G.mode, nameOf),
    G.card?.note ? h("p",{class:"quip"}, G.card.note) : null,
    h("button",{class:"primary wide", onclick:()=>act({t:"next"})},"Siguiente carta"),
    isHost() ? h("button",{class:"link", onclick:()=>act({t:"lobby"})},"Terminar y volver a la sala") : null
  );
  const ids = G.players.map(p => p.id);
  const nextG = ids[(ids.indexOf(G.guesserId) + 1) % ids.length];
  return h("div",{class:"stack", style:"gap:14px"},
    resultBlock(G.result, nameOf(G.result.guesserId), nameOf),
    G.card?.note ? h("p",{class:"quip"}, G.card.note) : null,
    h("button",{class:"primary wide", onclick:()=>act({t:"next"})},"Siguiente ronda"),
    h("p",{class:"small muted", style:"text-align:center"},"Adivina ", h("b",null, nameOf(nextG)), ".")
  );
}

function standings(list){
  return h("ul",{class:"players"},
    list.map(p => h("li",{class:p.me?"me":""},
      h("span",{class:"nm"}, p.name),
      h("div",{class:"bar", style:"flex:1"}, h("i",{style:`width:${Math.min(100, p.score/p.target*100)}%`})),
      h("span",{class:"pts"}, p.score)
    ))
  );
}

function vOver(){
  const list = G.players.map(p => ({name:p.name, score:G.scores[p.id]||0, target:G.target, me:p.id===S.pid})).sort((a,b)=>b.score-a.score);
  return h("div",{class:"stack", style:"gap:18px"},
    topBar(),
    cardView(G.card),
    G.result ? resultBlock(G.result, nameOf(G.result.guesserId), nameOf) : null,
    G.card?.note ? h("p",{class:"quip"}, G.card.note) : null,
    h("div",{class:"panel", style:"text-align:center;align-items:center"},
      h("span",{class:"label"},"Ganó"),
      h("div",{class:"bigcode", style:"letter-spacing:0;font-size:2.6rem"}, nameOf(G.result?.guesserId)),
    ),
    h("div",{class:"panel"}, standings(list)),
    isHost() ? h("button",{class:"primary wide", onclick:()=>act({t:"lobby"})},"Jugar otra vez")
             : h("p",{class:"muted", style:"text-align:center"},"Esperando que ", nameOf(G.hostId), " arranque otra.")
  );
}

/* ---------- modo un solo celu ---------- */
function vLocal(){
  const L = S.local;
  const back = h("div",{class:"top"},
    h("button",{class:"link", onclick:()=>{ S.local=null; S.view="home"; render(); }},"← Salir"),
    L ? h("span",{class:"muted small"},"Ronda " + L.round) : null);
  if (!L){
    const names = S.localNames;
    return h("div",{class:"stack", style:"gap:18px"},
      back,
      h("h2",null,"Un solo celu"),
      h("p",{class:"muted"},"Se pasan el celu: cada uno vota a escondidas y al final adivina el que le toca."),
      h("div",{class:"panel"},
        h("span",{class:"label"},"Jugadores"),
        names.map((n,i) => h("div",{class:"row", style:"flex-wrap:nowrap"},
          h("input",{type:"text", id:"ln"+i, maxlength:"20", placeholder:"Jugador "+(i+1), value:n, oninput:e=>{ names[i]=e.target.value; S.form["ln"+i]=e.target.value; }}),
          names.length>2 ? h("button",{class:"x", onclick:()=>{ names.splice(i,1); Object.keys(S.form).filter(k=>/^ln\d+$/.test(k)).forEach(k=>delete S.form[k]); render(); }, "aria-label":"Quitar"},"✕") : null
        )),
        h("button",{class:"ghost", onclick:()=>{ names.push(""); render(); }},"+ Agregar jugador")
      ),
      h("div",{class:"panel"},
        modePicker(m=>{ S.localMode=m; render(); }, S.localMode || "guess"),
        (S.localMode || "guess") === "guess" ? targetPicker(n=>{ S.target=n; render(); }, S.target) : null),
      h("button",{class:"primary wide", onclick:localStart},"Empezar")
    );
  }
  const G1 = L.players[L.gi];
  const lguess = L.mode === "guess";
  const strip = lguess ? h("div",{class:"scorestrip"}, L.players.map((p,i)=>h("span",{class:i===L.gi?"guesser":""}, p.name, h("b",null,p.score+"/"+L.target))))
                       : h("span",{class:"label"}, MODES[L.mode].label);

  if (L.phase === "card") return h("div",{class:"stack", style:"gap:18px"}, back, strip, cardView(L.card),
    h("div",{class:"panel"},
      lguess ? h("div",{class:"role"}, h("span",{class:"label"},"Adivina"), h("span",{class:"who"}, G1.name)) : null,
      h("p",{class:"muted"},"Lean la carta. Ahora cada uno vota a escondidas."),
      h("button",{class:"primary wide", onclick:()=>{ L.phase="pass"; render(); }},"Empezar a votar")
    ),
    h("button",{class:"link", onclick:()=>{ L.gi = (L.gi - 1 + L.players.length) % L.players.length; L.round--; localNext(); }},"Cambiar carta"));

  if (L.phase === "pass"){
    const vi = L.queue[0];
    if (vi == null && !lguess) return h("div",{class:"pass"},
      h("div",{class:"who"},"Ya votaron todos"),
      h("button",{class:"primary", onclick:localReveal},"Ver qué votaron"));
    const who = vi == null ? G1.name : L.players[vi].name;
    return h("div",{class:"pass"},
      h("p",{class:"muted"},"Pasale el celu a"),
      h("div",{class:"who"}, who),
      vi == null ? h("p",null,"Te toca votar y adivinar qué votó el grupo.") : null,
      h("button",{class:"primary", onclick:()=>{ L.phase = vi == null ? "guess" : "vote"; render(); }},"Soy " + who));
  }
  if (L.phase === "vote"){
    const vi = L.queue[0];
    return h("div",{class:"stack", style:"gap:18px"}, back, cardView(L.card),
      h("div",{class:"panel"},
        h("p",{style:"font-weight:700"}, L.players[vi].name + ", ¿qué preferís?"),
        voteButtons(null, n => { L.votes[vi] = n; L.queue.shift(); L.phase = "pass"; render(); window.scrollTo(0,0); })
      ));
  }
  if (L.phase === "guess") return h("div",{class:"stack", style:"gap:18px"}, back, cardView(L.card),
    h("div",{class:"panel"},
      h("div",{class:"role"}, h("span",{class:"who"}, G1.name + ", te toca")),
      h("p",{style:"font-weight:700"},"1. ¿Qué preferís vos?"),
      voteButtons(L.votes[L.gi], n => { L.votes[L.gi]=n; render(); }),
      h("p",{style:"font-weight:700"},"2. ¿Qué votó el grupo?"),
      guessButtons(L.guess, k => { L.guess=k; render(); }),
      h("button",{class:"primary wide", disabled:!L.guess || !L.votes[L.gi], onclick:localReveal}, !L.votes[L.gi] ? "Falta tu voto" : !L.guess ? "Elegí tu apuesta" : "Ver qué votaron")
    ));
  const r = {...L.result, guess:L.guess, picks:{...L.votes}};
  const lname = i => L.players[i]?.name || "?";
  if (L.phase === "reveal" && !lguess) return h("div",{class:"stack", style:"gap:18px"}, back, strip, cardView(L.card),
    drinkBlock(L.result, L.mode, lname),
    L.card.note ? h("p",{class:"quip"}, L.card.note) : null,
    h("button",{class:"primary wide", onclick:()=>{ localNext(); window.scrollTo(0,0); }},"Siguiente carta"));
  if (L.phase === "reveal") return h("div",{class:"stack", style:"gap:18px"}, back, strip, cardView(L.card),
    resultBlock(r, G1.name, lname),
    L.card.note ? h("p",{class:"quip"}, L.card.note) : null,
    h("button",{class:"primary wide", onclick:()=>{ localNext(); window.scrollTo(0,0); }},"Siguiente ronda"));
  return h("div",{class:"stack", style:"gap:18px"}, back, resultBlock(r, G1.name, lname),
    h("div",{class:"panel", style:"text-align:center;align-items:center"}, h("span",{class:"label"},"Ganó"), h("div",{class:"bigcode", style:"letter-spacing:0;font-size:2.6rem"}, G1.name)),
    h("div",{class:"panel"}, standings(L.players.map(p=>({...p, target:L.target})).sort((a,b)=>b.score-a.score))),
    h("button",{class:"primary wide", onclick:()=>{ L.players.forEach(p=>p.score=0); L.gi=0; L.round=0; localNext(true); }},"Jugar otra vez"));
}

/* ================= arranque ================= */
(function boot(){
  const hash = (location.hash || "").replace("#","").toUpperCase();
  if (/^[A-Z]{4}$/.test(hash)) S.form.code = hash;
  render();
  // si se recargó la página en medio de una partida, volver solo
  const role = ls.get("dm_role"), code = ls.get("dm_code");
  if (S.name && code && typeof Peer !== "undefined"){
    if (role === "client" && !hash) joinGame(code, true);
    else if (role === "host" && ls.get("dm_host")) resumeHost();
  }
})();
