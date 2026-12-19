// Kuna (app del dueño, versión de validación): se conecta al collar por Web Bluetooth (Bluefy en
// el iPhone, Chrome en el Mac). Muestra en vivo qué hace Kuna (lecturas crudas + web/algoritmo.js)
// y baja el historial por minuto del collar para el resumen de las últimas 24 h (dia.js).
// Solo muestra lo que el collar mide hoy. Protocolo en ../CLAUDE.md.
import { crearAnalizador } from "./algoritmo.js";
import { letras, noche, salidas, bateriaPct } from "./dia.js";

const SERVICIO = "6b616e75-0000-4000-8000-000000000000";
const UUID = (n) => `6b616e75-000${n}-4000-8000-00000000000${n}`;
const ESCALA = 0.000488;   // g por unidad (+-16 g)
const MAX_MIN = 1440;

const $ = (id) => document.getElementById(id);
const P = {
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  home: '<path d="M4 11l8-7 8 7v9H4z"/><path d="M10 20v-5h4v5"/>',
  steps: '<path d="M8 3c1.7 0 2.6 2 2.6 4.4S9.6 12 8 12 5.4 9.8 5.4 7.4 6.3 3 8 3zM5.8 14.5h4.4V16a2.2 2.2 0 0 1-4.4 0zM16 7c1.7 0 2.6 2 2.6 4.4S17.6 16 16 16s-2.6-2.2-2.6-4.6S14.3 7 16 7zM13.8 18.5h4.4v.3a2.2 2.2 0 0 1-4.4 0z"/>',
  paw: '<circle cx="6.5" cy="10" r="1.8"/><circle cx="10" cy="5.8" r="1.8"/><circle cx="14" cy="5.8" r="1.8"/><circle cx="17.5" cy="10" r="1.8"/><path d="M7.5 17.5c0-3 2.2-5.5 4.5-5.5s4.5 2.5 4.5 5.5c0 1.6-1.3 2.6-2.7 2.2-.9-.3-1.1-.7-1.8-.7s-.9.4-1.8.7c-1.4.4-2.7-.6-2.7-2.2z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  signal: '<path d="M5 19v-3M10 19v-7M15 19V9M20 19V5"/>',
};
const I = (n, s = 20, w = 1.9) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
document.querySelectorAll("[data-icono]").forEach((el) => (el.innerHTML = I(el.dataset.icono, 18)));

// en vivo: "se mueve", "juega" y "corre" van juntos como "Activa" (aún no se distingue jugar de rascarse)
const VIVO = {
  duerme: { n: "Durmiendo", i: "moon", h: ["#5A6FBF", "#2D3A73"] },
  quieta: { n: "Quieta", i: "home", h: ["#7E8AA0", "#48526A"] },
  camina: { n: "Caminando", i: "steps", h: ["#3A9478", "#1D5546"] },
  activa: { n: "Activa", i: "paw", h: ["#D9683F", "#94381A"] },
  nada: { n: "Sin señal", i: "signal", h: ["#8A847A", "#55504A"] },
};
const grupo = (e) => (e === "mueve" || e === "juega" || e === "corre" ? "activa" : e);
// letras del día -> nombre y color
const DIA = {
  d: { n: "durmió", c: "var(--sleep)" }, q: { n: "descansó", c: "var(--rest)" },
  m: { n: "se movió", c: "var(--sniff)" }, a: { n: "activa", c: "var(--walk)" }, x: { n: "sin collar", c: "var(--chip)" },
};
const hm = (m) => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? `${h} h${r ? " " + String(r).padStart(2, "0") : ""}` : `${r} min`; };
const hora = (t) => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const nf = (n) => Math.round(n).toLocaleString("es-CL");
const guardar = (k, v) => { try { localStorage.setItem("kuna." + k, JSON.stringify(v)); } catch {} };
const leer = (k) => { try { return JSON.parse(localStorage.getItem("kuna." + k)); } catch { return null; } };

// ---------- en vivo ----------
let analizador = crearAnalizador();
let mostrado = null, desde = 0;
const recientes = [];   // últimos 6 resultados (3 s), ya agrupados
const BARRAS = 40, barras = [];
let seg = { suma: 0, n: 0, t: 0 };
$("barras").innerHTML = "<b></b>".repeat(BARRAS);

function pintarVivo(clave) {
  const k = VIVO[clave];
  $("vivo").style.setProperty("--h1", k.h[0]);
  $("vivo").style.setProperty("--h2", k.h[1]);
  $("vivo-icono").innerHTML = I(k.i, 28);
  $("vivo-estado").textContent = clave === "nada" && !dispositivo ? "Sin conectar" : k.n;
  $("vivo-tag").style.visibility = clave === "nada" ? "hidden" : "visible";
}
function pintarDesde() {
  if (!mostrado || mostrado === "nada") return;
  const s = Math.round((Date.now() - desde) / 1000);
  $("vivo-desde").textContent = s < 60 ? "desde hace un momento" : `desde hace ${hm(s / 60)}`;
}
// el estado mostrado es el que más se repite en los últimos 3 s; cambia cuando el nuevo
// junta 4 de 6 resultados (2 s), para que no parpadee sin quedarse atrás
function nuevoEstado(e) {
  const g = grupo(e);
  recientes.push(g);
  if (recientes.length > 6) recientes.shift();
  if (!mostrado || mostrado === "nada") { mostrado = g; desde = Date.now(); pintarVivo(g); pintarDesde(); return; }
  const c = {};
  for (const x of recientes) c[x] = (c[x] || 0) + 1;
  const top = Object.keys(c).reduce((a, b) => (c[b] > c[a] ? b : a));
  if (top !== mostrado && c[top] >= 4) { mostrado = top; desde = Date.now() - 2000; pintarVivo(top); pintarDesde(); }
}
function barra(intensidad) {
  const ahora = Math.floor(Date.now() / 1000);
  if (seg.t && ahora !== seg.t) {
    barras.push(seg.suma / seg.n);
    if (barras.length > BARRAS) barras.shift();
    const els = $("barras").children;
    for (let i = 0; i < BARRAS; i++) {
      const v = barras[i - (BARRAS - barras.length)];
      els[i].style.height = v == null ? "2px" : `${Math.max(4, Math.min(100, (v / 400) * 100))}%`;
    }
    seg = { suma: 0, n: 0, t: ahora };
  }
  if (!seg.t) seg.t = ahora;
  seg.suma += intensidad; seg.n++;
}

let ultimoContador = null, ultimoDato = 0;
function alLlegar(ev) {
  const d = ev.target.value;
  if (d.byteLength < 20) return;
  const c = d.getUint16(0, true);
  if (ultimoContador !== null && ((c - ultimoContador) & 0xffff) > 1) { /* paquetes perdidos: el algoritmo sigue */ }
  ultimoContador = c;
  ultimoDato = Date.now();
  for (let i = 0; i < 3; i++) {
    const o = 2 + i * 6;
    const r = analizador.agregar(d.getInt16(o, true) * ESCALA, d.getInt16(o + 2, true) * ESCALA, d.getInt16(o + 4, true) * ESCALA);
    if (r) { nuevoEstado(r.estado); barra(r.intensidad); }
  }
}

// ---------- conexión ----------
let dispositivo = null, car = {};
// Web Bluetooth no acepta dos operaciones a la vez: se encolan
let cola = Promise.resolve();
const enCola = (f) => (cola = cola.then(f, f));

function estadoConexion(txt, on = false) {
  $("conexion").lastChild.textContent = txt;
  $("conexion").classList.toggle("on", on);
}
const conLimite = (p, ms, msg) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);

async function conectarGatt() {
  estadoConexion("Conectando…");
  const servidor = await conLimite(dispositivo.gatt.connect(), 10000, "el collar no respondió");
  const servicio = await servidor.getPrimaryService(SERVICIO);
  for (const [k, n] of [["info", 1], ["req", 3], ["data", 4], ["cmd", 5], ["vivo", 6]]) car[k] = await servicio.getCharacteristic(UUID(n));
  // le pasa la hora al collar (CMD 3): así el Mac puede fechar este encendido desde la memoria
  // permanente aunque el collar se reinicie antes de bajar los datos
  const ancla = new DataView(new ArrayBuffer(9));
  ancla.setUint8(0, 3); ancla.setBigUint64(1, BigInt(Date.now()), true);
  try { await car.cmd.writeValue(ancla.buffer); } catch { /* firmware anterior */ }
  car.vivo.addEventListener("characteristicvaluechanged", alLlegar);
  await car.vivo.startNotifications();
  ultimoContador = null;
  ultimoDato = Date.now();
  estadoConexion("Conectado", true);
  $("conectar").textContent = "Desconectar";
  actualizarHistorial();
}

let reconectando = false;
async function reconectar() {
  if (reconectando || !dispositivo) return;
  reconectando = true;
  for (let intento = 1; dispositivo; intento++) {
    estadoConexion(`Reconectando (${intento})…`);
    try { dispositivo.gatt.disconnect(); } catch {}
    try { await conLimite(conectarGatt(), 15000, "no terminó de conectar"); break; }
    catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
  reconectando = false;
}

$("conectar").addEventListener("click", async () => {
  if (dispositivo) {
    const d = dispositivo; dispositivo = null;
    try { d.gatt.disconnect(); } catch {}
    estadoConexion("Sin conectar");
    $("conectar").textContent = "Conectar collar";
    mostrado = null; pintarVivo("nada"); $("vivo-desde").textContent = "Conecta el collar para ver qué hace ahora";
    return;
  }
  try {
    dispositivo = await navigator.bluetooth.requestDevice({ filters: [{ name: "Kanu-Kuna" }], optionalServices: [SERVICIO] });
    dispositivo.addEventListener("gattserverdisconnected", () => { if (dispositivo) reconectar(); });
    analizador = crearAnalizador();
    await conLimite(conectarGatt(), 15000, "no terminó de conectar");
  } catch (e) {
    dispositivo = null;
    estadoConexion(e.name === "NotFoundError" ? "Sin conectar" : "No se pudo conectar");
  }
});

// vigilante: con señal débil llegan menos paquetes, pero la conexión sigue viva; reconectar a la
// fuerza tarda más que esperar. Sin datos por 3 s se avisa; solo se reconecta a la fuerza tras 20 s
// (si el teléfono avisa que se cortó, gattserverdisconnected reconecta de inmediato)
let debil = false;
setInterval(() => {
  pintarDesde();
  if (!dispositivo || !ultimoDato) return;
  const sin = Date.now() - ultimoDato;
  if (sin > 3000 && !debil) { debil = true; estadoConexion("Señal débil", false); $("vivo-desde").textContent = "Señal débil: acércate al collar"; }
  if (sin <= 3000 && debil) { debil = false; estadoConexion("Conectado", true); pintarDesde(); }
  if (sin > 20000 && !reconectando) { debil = false; mostrado = "nada"; pintarVivo("nada"); $("vivo-desde").textContent = "Sin señal; reconectando"; reconectar(); }
}, 1000);

// ---------- historial por minuto ----------
// guardado en el teléfono por arranque del collar: al reconectar solo baja los minutos nuevos
// el teléfono guarda lo que bajó de cada arranque del collar (hasta 7 días), así no se pierde si el
// collar se reinicia: { [boot]: { origen, primero, regs: [[actividad, activos, pico, mv, pasos, caminando]] } }
const GUARDA_MIN = 7 * 1440;
let arranques = leer("arranques") || {};
const viejo = leer("historial");   // formato anterior (un solo arranque)
if (viejo && !arranques[viejo.boot]) arranques[viejo.boot] = { origen: viejo.origen, primero: viejo.primero, regs: viejo.regs };
let hist = null;                   // el arranque actual del collar
let bateria = leer("bateria");  // { mv, cargando, t }
let ocupado = false;

async function leerInfo() {
  const antes = Date.now();
  const v = await enCola(() => car.info.readValue());
  const despues = Date.now();
  const ahora = v.getUint32(11, true), inicio = v.getUint32(15, true);
  return {
    boot: v.getUint32(0, true), total: v.getUint32(4, true), mv: v.getUint16(8, true), cargando: v.getUint8(10) === 1,
    // hora del teléfono en que empezó el minuto 0 (error de ~1 s)
    origen: Math.round((antes + despues) / 2 - ahora + inicio),
    tam: v.byteLength >= 25 ? v.getUint8(24) : 8,
  };
}

async function leerTramo(minuto, tam) {
  const pedido = new DataView(new ArrayBuffer(4));
  pedido.setUint32(0, minuto, true);
  await enCola(() => car.req.writeValue(pedido.buffer));
  // si el collar aún no preparó el tramo pedido, DATA trae el anterior: reintenta
  for (let i = 0; i < 5; i++) {
    const d = await enCola(() => car.data.readValue());
    const desdeM = d.getUint32(0, true), n = d.getUint16(4, true);
    if (desdeM >= minuto) {
      const regs = [];
      for (let k = 0; k < n; k++) {
        const o = 6 + k * tam, r = [];
        for (let c = 0; c < 6; c++) r.push(c * 2 < tam ? d.getUint16(o + c * 2, true) : 0);
        regs.push(r);
      }
      return { desde: desdeM, regs };
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error("el collar no entregó el minuto " + minuto);
}

async function actualizarHistorial() {
  if (ocupado || !dispositivo?.gatt.connected) return;
  ocupado = true;
  try {
    const info = await leerInfo();
    bateria = { mv: info.mv, cargando: info.cargando, t: Date.now() };
    guardar("bateria", bateria);
    pintarBateria();
    const primero = Math.max(0, info.total - MAX_MIN);
    hist = arranques[info.boot] ||= { origen: info.origen, primero, regs: [] };
    hist.origen = info.origen;
    // si el teléfono estuvo más de 24 h sin conectarse, el collar ya borró parte: lo que falta queda
    // como hueco y lo nuevo va en un tramo aparte
    let m = hist.primero + hist.regs.length;
    if (m < primero) { hist = arranques[`${info.boot}:${primero}`] = { origen: info.origen, primero, regs: [] }; m = primero; }
    $("dia-cuerpo").firstElementChild?.classList.contains("vacio") && info.total - m > 60 && ($("dia-cuerpo").innerHTML = '<p class="vacio">Bajando el historial del collar…</p>');
    while (m < info.total && dispositivo?.gatt.connected) {
      const { desde: d0, regs } = await leerTramo(m, info.tam);
      if (!regs.length) break;
      hist.regs.push(...regs.slice(m - d0));
      m = hist.primero + hist.regs.length;
    }
    recortar();
    guardar("arranques", arranques);
    pintarDia();
  } catch { /* se reintenta en el próximo ciclo */ }
  ocupado = false;
}
setInterval(actualizarHistorial, 60000);

// deja solo los últimos 7 días entre todos los arranques
function recortar() {
  const fin = Math.max(...Object.values(arranques).map((a) => a.origen + (a.primero + a.regs.length) * 60000));
  for (const [b, a] of Object.entries(arranques)) {
    const sobra = Math.ceil((fin - GUARDA_MIN * 60000 - (a.origen + a.primero * 60000)) / 60000);
    if (sobra >= a.regs.length) delete arranques[b];
    else if (sobra > 0) { a.regs.splice(0, sobra); a.primero += sobra; }
  }
}

// línea de tiempo continua de los últimos `largo` minutos (24 h por defecto): cada arranque se
// clasifica aparte y los huecos (collar apagado o sin bajar) quedan como "sin collar"
function ultimas24h(largo = 1440) {
  const segs = Object.values(arranques).filter((a) => a.regs.length).map((a) => {
    const minutos = a.regs.map((r, i) => ({ t: a.origen + (a.primero + i) * 60000, actividad: r[0], pico: r[2], bateria: r[3], pasos: r[4], caminando: r[5] }));
    return { minutos, L: letras(minutos) };
  }).sort((x, y) => x.minutos[0].t - y.minutos[0].t);
  if (!segs.length) return null;
  const ultimo = segs[segs.length - 1].minutos, fin = ultimo[ultimo.length - 1].t + 60000;
  const t0 = Math.max(segs[0].minutos[0].t, fin - largo * 60000);
  const n = Math.round((fin - t0) / 60000);
  const L = new Array(n).fill("x"), minutos = Array.from({ length: n }, (_, i) => ({ t: t0 + i * 60000, pasos: 0, caminando: 0 }));
  for (const sg of segs) sg.minutos.forEach((m, k) => {
    const i = Math.round((m.t - t0) / 60000);
    if (i >= 0 && i < n) { L[i] = sg.L[k]; minutos[i] = m; }
  });
  return { L, minutos, t0, n };
}

// ---------- pintar ----------
function pintarBateria() {
  if (!bateria) return;
  const el = $("bateria");
  el.hidden = false;
  el.textContent = bateria.cargando ? "Cargando" : `Batería ~${bateriaPct(bateria.mv)}%`;
  el.title = `${(bateria.mv / 1000).toFixed(2)} V (porcentaje aproximado)`;
}

function pintarDia() {
  const u = ultimas24h();
  if (!u) return;
  const { L, minutos, t0, n } = u;
  const cnt = {};
  for (const l of L) cnt[l] = (cnt[l] || 0) + 1;
  // franja: bloques de 15 min con la letra más repetida
  const bloques = [];
  for (let i = 0; i < n; i += 15) {
    const c = {};
    for (const l of L.slice(i, i + 15)) c[l] = (c[l] || 0) + 1;
    bloques.push(Object.keys(c).reduce((a, b) => (c[b] > c[a] ? b : a)));
  }
  $("dia-titulo").textContent = n >= 90 ? `Últimas ${Math.round(n / 60)} h` : `Últimos ${n} min`;
  const cifra = (l) => `<div><p class="n" style="font-size:18px;color:${DIA[l].c}">${hm(cnt[l] || 0)}</p><p class="s">${DIA[l].n}</p></div>`;
  $("dia-cuerpo").innerHTML = `
    <div class="franja" role="img" aria-label="Qué hizo Kuna en las últimas horas">${bloques.map((l) => `<i style="background:${DIA[l].c}"></i>`).join("")}</div>
    <div class="row s" style="margin-top:6px"><span>${hora(t0)}</span><span>${hora(t0 + (n * 60000) / 2)}</span><span>${hora(t0 + n * 60000)}</span></div>
    <div class="g4" style="margin-top:12px">${cifra("d")}${cifra("q")}${cifra("m")}${cifra("a")}</div>
    ${cnt.x ? `<p class="s" style="margin-top:10px">Gris: sin collar o cargando (${hm(cnt.x)})</p>` : ""}`;

  // hoy desde las 00:00
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const deHoy = minutos.filter((m) => m.t >= +hoy);
  $("pasos-hoy").textContent = deHoy.length ? nf(deHoy.reduce((s, m) => s + m.pasos, 0)) : "—";
  $("caminando-hoy").textContent = deHoy.length ? hm(deHoy.reduce((s, m) => s + m.caminando, 0) / 60) : "—";

  const nt = noche(L, t0);
  $("noche").innerHTML = nt
    ? `<div class="li"><span class="ic" style="--c:var(--sleep);--b:var(--sleepbg)">${I("moon", 18)}</span><div class="grow">
        <p class="t">${hora(nt.ini)} → ${hora(nt.fin)}</p><p class="s">${hm(nt.min)} dormida · ${nt.despertares} ${nt.despertares === 1 ? "despertar" : "despertares"}</p></div></div>`
    : '<p class="vacio">Sin una noche completa en el historial (necesita 2 h de sueño entre las 20:00 y las 10:00).</p>';

  pintarPaseos();

  $("actualizado").textContent = `Datos del collar hasta las ${hora(t0 + n * 60000)}`;
}

// historial de paseos: salidas activas de los últimos 7 días guardados en el teléfono, con sus
// estadísticas del collar. Al abrir uno se ven los puntos de la red de Apple de ese rato (aproximados:
// ±50-100 m, sin unir con línea porque no es el camino exacto).
function dia(t) {
  const d = new Date(t), hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const dias = Math.round((hoy - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  return dias === 0 ? "Hoy" : dias === 1 ? "Ayer" : d.toLocaleDateString("es-CL", { weekday: "long", day: "numeric" });
}
let paseos = [];
function pintarPaseos() {
  const u = ultimas24h(7 * 1440);
  if (!u) return;
  paseos = salidas(u.L, u.t0, u.minutos).reverse().slice(0, 20);
  if (!paseos.length) { $("salidas").innerHTML = '<p class="vacio">Sin paseos en los últimos días.</p>'; return; }
  let ultimoDia = "";
  $("salidas").innerHTML = paseos.map((e, k) => {
    const d = dia(e.ini), cab = d !== ultimoDia ? `<p class="s" style="margin:10px 0 2px;text-transform:capitalize">${d}</p>` : "";
    ultimoDia = d;
    return `${cab}<details class="paseo" data-k="${k}"><summary class="li" style="list-style:none;cursor:pointer">
        <span class="ic" style="--c:var(--walk);--b:var(--walkbg)">${I("steps", 18)}</span><div class="grow">
        <p class="t">${hora(e.ini)} → ${hora(e.fin)} · ${hm(e.n)}</p><p class="s">${nf(e.pasos)} pasos · ${hm(e.caminando)} caminando</p></div>
        <span class="s" aria-hidden="true">›</span></summary>
        <div class="paseo-mapa" style="height:170px;border-radius:14px;overflow:hidden;background:var(--chip);margin:4px 0 6px"></div>
        <p class="s paseo-nota"></p></details>`;
  }).join("");
  document.querySelectorAll("details.paseo").forEach((el) => el.addEventListener("toggle", () => el.open && mapaPaseo(el)));
}

async function mapaPaseo(el) {
  const e = paseos[+el.dataset.k], nota = el.querySelector(".paseo-nota");
  if (!MAPA) { el.querySelector(".paseo-mapa").hidden = true; nota.textContent = "Sin ubicación: falta conectar el Mac de la casa."; return; }
  if (!ubicFM) await actualizarDonde();
  const pts = (ubicFM || []).filter((x) => x.t >= e.ini - 5 * 60000 && x.t <= e.fin + 5 * 60000);
  if (!pts.length) { el.querySelector(".paseo-mapa").hidden = true; nota.textContent = "Ningún iPhone reportó la ubicación durante este paseo (o pasaron más de 7 días)."; return; }
  if (el._mapa) return;
  await cargarLeaflet();
  const m = el._mapa = L.map(el.querySelector(".paseo-mapa"), { zoomControl: false, attributionControl: false });
  baseMapa(m);
  const azul = "#1A73E8";
  for (const x of pts) {
    L.circle([x.lat, x.lon], { radius: x.precision_m, color: azul, weight: 0, fillOpacity: .08 }).addTo(m);
    L.circleMarker([x.lat, x.lon], { radius: 6, color: "#fff", weight: 2, fillColor: azul, fillOpacity: 1 }).bindTooltip(horaDia(x.t)).addTo(m);
  }
  m.fitBounds(L.latLngBounds(pts.map((x) => [x.lat, x.lon])), { padding: [30, 30], maxZoom: 16 });
  nota.textContent = `${pts.length} punto${pts.length === 1 ? "" : "s"} de la red de Apple · aproximados (±${Math.min(...pts.map((x) => x.precision_m))}–${Math.max(...pts.map((x) => x.precision_m))} m), no es el camino exacto`;
}

// ---------- inicio ----------
pintarVivo("nada");
$("vivo-desde").textContent = "Conecta el collar para ver qué hace ahora";
pintarBateria();
pintarDia();
if (!navigator.bluetooth) { $("sin-bluetooth").hidden = false; $("conectar").disabled = true; }

// ---------- dónde está (red Find My de Apple) ----------
// Las ubicaciones las descifra el Mac de la casa (scripts/mapa_kuna.mjs) y llegan por Tailscale
// (https privado): nunca pasan por GitHub. La dirección se configura una vez abriendo la app con
// ?mapa=https://<mac>.<red>.ts.net  (queda guardada en el teléfono).
const pMapa = new URLSearchParams(location.search).get("mapa");
if (pMapa) guardar("mapa", pMapa.replace(/\/$/, ""));
const MAPA = leer("mapa");
let mapaDonde = null, capaDonde = null, ubicFM = null;
// mapa base simple tipo Google Maps / Waze: Esri gris (claro u oscuro según el teléfono) + nombres de calles
function baseMapa(m) {
  const oscuro = matchMedia("(prefers-color-scheme: dark)").matches;
  const esri = (c) => `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${c}/MapServer/tile/{z}/{y}/{x}`;
  L.tileLayer(esri(oscuro ? "World_Dark_Gray_Base" : "World_Light_Gray_Base"), { maxZoom: 19, maxNativeZoom: 16 }).addTo(m);
  L.tileLayer(esri(oscuro ? "World_Dark_Gray_Reference" : "World_Light_Gray_Reference"), { maxZoom: 19, maxNativeZoom: 16 }).addTo(m);
}
const horaDia = (ms) => new Date(ms).toLocaleString("es-CL", { weekday: "short", hour: "2-digit", minute: "2-digit" });
function haceTexto(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "Visto recién";
  if (m < 60) return `Visto hace ${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `Visto hace ${h} h ${m % 60} min` : `Visto hace ${Math.floor(h / 24)} días`;
}
function cargarLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((ok, no) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";
    document.head.append(css);
    const js = document.createElement("script");
    js.src = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
    js.onload = ok; js.onerror = no;
    document.head.append(js);
  });
}
async function actualizarDonde() {
  if (!MAPA) return;
  $("donde").hidden = false;
  try {
    const r = await conLimite(fetch(MAPA + "/ubicaciones", { cache: "no-store" }), 15000, "sin respuesta");
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    ubicFM = d.ubicaciones;
    const u = d.ubicaciones[0];
    if (!u) { $("donde-hace").textContent = "Sin ubicaciones"; $("donde-det").textContent = "Aún no pasa un iPhone cerca del collar."; return; }
    await cargarLeaflet();
    if (!mapaDonde) {
      mapaDonde = L.map("donde-mapa", { zoomControl: false, attributionControl: false }).setView([u.lat, u.lon], 16);
      baseMapa(mapaDonde);
      capaDonde = L.layerGroup().addTo(mapaDonde);
    }
    capaDonde.clearLayers();
    const azul = "#1A73E8";
    L.circle([u.lat, u.lon], { radius: Math.max(u.precision_m, 10), color: azul, weight: 1, opacity: .4, fillOpacity: .12 }).addTo(capaDonde);
    L.circleMarker([u.lat, u.lon], { radius: 9, color: "#fff", weight: 3, fillColor: azul, fillOpacity: 1 }).addTo(capaDonde);
    mapaDonde.setView([u.lat, u.lon], 16);
    $("donde-hace").textContent = haceTexto(u.t);
    $("donde-det").textContent = `${horaDia(u.t)} · ±${u.precision_m} m`;
    $("donde-ir").href = `https://maps.apple.com/?q=${u.lat},${u.lon}`;
    $("donde-ir").hidden = false;
  } catch {
    $("donde-hace").textContent = "Sin conexión con el Mac";
    $("donde-det").textContent = "Revisa que Tailscale esté activo en el iPhone y el Mac encendido.";
  }
}
actualizarDonde();
setInterval(actualizarDonde, 120000);
