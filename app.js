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
let mostrado = null, desde = 0, candidato = null, candidatoN = 0;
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
// un estado nuevo se muestra recién cuando dura 4 s (8 resultados), para que no parpadee
function nuevoEstado(e) {
  const g = grupo(e);
  if (!mostrado || mostrado === "nada") { mostrado = g; desde = Date.now(); pintarVivo(g); pintarDesde(); return; }
  if (g === mostrado) { candidato = null; return; }
  if (g !== candidato) { candidato = g; candidatoN = 0; }
  if (++candidatoN >= 8) { mostrado = g; desde = Date.now() - 4000; candidato = null; pintarVivo(g); pintarDesde(); }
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
  for (const [k, n] of [["info", 1], ["req", 3], ["data", 4], ["vivo", 6]]) car[k] = await servicio.getCharacteristic(UUID(n));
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

// vigilante: sin datos por 3 s se dice; por 6 s se reconecta
setInterval(() => {
  pintarDesde();
  if (!dispositivo || !ultimoDato) return;
  const sin = Date.now() - ultimoDato;
  if (sin > 3000 && mostrado !== "nada") { mostrado = "nada"; pintarVivo("nada"); $("vivo-desde").textContent = "Se cortó la señal; reconectando"; }
  if (sin > 6000 && !reconectando) reconectar();
}, 1000);

// ---------- historial por minuto ----------
// guardado en el teléfono por arranque del collar: al reconectar solo baja los minutos nuevos
let hist = leer("historial");   // { boot, origen, regs: [[actividad, activos, pico, mv, pasos, caminando]], primero }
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
    if (!hist || hist.boot !== info.boot) hist = { boot: info.boot, origen: info.origen, primero, regs: [] };
    hist.origen = info.origen;
    // descarta lo que el collar ya no guarda
    if (hist.primero < primero) { hist.regs.splice(0, primero - hist.primero); hist.primero = primero; }
    let m = hist.primero + hist.regs.length;
    if (m < primero) { hist.primero = primero; hist.regs = []; m = primero; }
    $("dia-cuerpo").firstElementChild?.classList.contains("vacio") && info.total - m > 60 && ($("dia-cuerpo").innerHTML = '<p class="vacio">Bajando el historial del collar…</p>');
    while (m < info.total && dispositivo?.gatt.connected) {
      const { desde: d0, regs } = await leerTramo(m, info.tam);
      if (!regs.length) break;
      hist.regs.push(...regs.slice(m - d0));
      m = hist.primero + hist.regs.length;
    }
    guardar("historial", hist);
    pintarDia();
  } catch { /* se reintenta en el próximo ciclo */ }
  ocupado = false;
}
setInterval(actualizarHistorial, 60000);

// ---------- pintar ----------
function pintarBateria() {
  if (!bateria) return;
  const el = $("bateria");
  el.hidden = false;
  el.textContent = bateria.cargando ? "Cargando" : `Batería ~${bateriaPct(bateria.mv)}%`;
  el.title = `${(bateria.mv / 1000).toFixed(2)} V (porcentaje aproximado)`;
}

function pintarDia() {
  if (!hist || !hist.regs.length) return;
  const minutos = hist.regs.map((r, i) => ({
    t: hist.origen + (hist.primero + i) * 60000,
    actividad: r[0], pico: r[2], bateria: r[3], pasos: r[4], caminando: r[5],
  }));
  const L = letras(minutos), n = L.length, t0 = minutos[0].t;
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

  const sal = salidas(L, t0, minutos).slice(-6).reverse();
  $("salidas").innerHTML = sal.length
    ? sal.map((e) => `<div class="li"><span class="ic" style="--c:var(--walk);--b:var(--walkbg)">${I("steps", 18)}</span><div class="grow">
        <p class="t">${hora(e.ini)} → ${hora(e.fin)} · ${hm(e.n)}</p><p class="s">${nf(e.pasos)} pasos · ${hm(e.caminando)} caminando</p></div></div>`).join("")
    : '<p class="vacio">Sin salidas en las últimas 24 h.</p>';

  $("actualizado").textContent = `Datos del collar hasta las ${hora(t0 + n * 60000)}`;
}

// ---------- inicio ----------
pintarVivo("nada");
$("vivo-desde").textContent = "Conecta el collar para ver qué hace ahora";
pintarBateria();
pintarDia();
if (!navigator.bluetooth) { $("sin-bluetooth").hidden = false; $("conectar").disabled = true; }
