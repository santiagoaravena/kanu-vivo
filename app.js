// Kanu en vivo: se conecta al collar por Web Bluetooth, recibe las lecturas crudas
// (25 por segundo) y muestra el estado de Kuna en tiempo real. Protocolo en ../CLAUDE.md.
import { crearAnalizador, ESTADOS, HZ } from "./algoritmo.js";

const SERVICIO = "6b616e75-0000-4000-8000-000000000000";
const INFO = "6b616e75-0001-4000-8000-000000000001";
const VIVO = "6b616e75-0006-4000-8000-000000000006";
const CMD = "6b616e75-0005-4000-8000-000000000005";
const ESCALA = 0.000488;   // g por unidad (rango de +-16 g)
const VENTANA_S = 30;

const $ = (id) => document.getElementById(id);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

let dispositivo = null;
let caracInfo = null;
let analizador = crearAnalizador();
let ultimoContador = null;
let perdidos = 0;
// hora de cada paquete segun el contador del collar (uno cada 120 ms), no segun cuando
// llega: el Bluetooth a veces entrega paquetes atrasados de golpe
let ancla = null;   // { hora, paquetes }
let paquetes = 0;   // paquetes desde la conexion, contando los perdidos
const tiempos = { duerme: 0, quieta: 0, camina: 0, mueve: 0, juega: 0, corre: 0 };
const grabacion = [];      // [hora_ms, x, y, z, estado]
let estadoActual = null;

// ---- grafico de los ultimos 30 s ----
const graf = { t: [], mag: [] };
const plot = new uPlot({
  width: $("grafico").clientWidth || 300,
  height: 180,
  legend: { show: false },
  cursor: { show: false },
  scales: { x: { time: true }, y: { range: (u, a, b) => [Math.min(0.5, a), Math.max(1.5, b)] } },
  axes: [
    { stroke: css("--muted"), grid: { stroke: css("--grid"), width: 1 }, ticks: { stroke: css("--axis"), width: 1 },
      values: (u, ts) => ts.map((t) => new Date(t * 1000).toLocaleTimeString("es-CL", { hour12: false })) },
    { stroke: css("--muted"), grid: { stroke: css("--grid"), width: 1 }, ticks: { show: false }, size: 44 },
  ],
  series: [{}, { stroke: css("--ink"), width: 1.5, points: { show: false } }],
}, [[], []], $("grafico"));
new ResizeObserver(() => plot.setSize({ width: $("grafico").clientWidth, height: 180 })).observe($("grafico"));

let pendienteDibujo = false;
function dibujar() {
  if (pendienteDibujo) return;
  pendienteDibujo = true;
  requestAnimationFrame(() => {
    pendienteDibujo = false;
    plot.setData([graf.t, graf.mag]);
  });
}

// ---- inclinacion del cuello ----
// El collar gira alrededor del cuello, asi que la inclinacion se mide respecto de una
// referencia tomada con Kuna de pie (boton "Kuna esta de pie"): angulo entre la gravedad
// promedio de los ultimos 2 s y la de la referencia. Echada con la cabeza abajo da ~50 grados.
const inclinacion = (() => {
  const ventana = [];          // ultimas 2 s de lecturas
  let referencia = null;
  let calibrando = null;       // lecturas reunidas durante la calibracion
  const promedio = (ls) => {
    const s = ls.reduce((a, l) => [a[0] + l[0], a[1] + l[1], a[2] + l[2]], [0, 0, 0]);
    const n = Math.hypot(...s);
    return n ? s.map((v) => v / n) : null;
  };
  return {
    agregar(x, y, z) {
      ventana.push([x, y, z]);
      if (ventana.length > HZ * 2) ventana.shift();
      if (calibrando) {
        calibrando.push([x, y, z]);
        if (calibrando.length >= HZ * 3) {
          referencia = promedio(calibrando);
          calibrando = null;
          $("calibrar").textContent = "Recalibrar (de pie)";
          $("inclinacion-nota").textContent = "respecto de cuando estaba de pie";
        }
      }
      if (!referencia) return null;
      const g = promedio(ventana);
      const cos = Math.min(1, Math.max(-1, g[0] * referencia[0] + g[1] * referencia[1] + g[2] * referencia[2]));
      return (Math.acos(cos) * 180) / Math.PI;
    },
    calibrar() {
      calibrando = [];
      $("inclinacion-nota").textContent = "calibrando: que siga de pie 3 s…";
    },
  };
})();
setInterval(() => {
  const v = grabacion.length ? grabacion[grabacion.length - 1][5] : "";
  $("inclinacion").textContent = v === "" ? "—" : `${Math.round(+v)}°`;
}, 500);
$("calibrar").addEventListener("click", () => inclinacion.calibrar());

// ---- cronometro de la sesion: desde el primer dato o desde "Empezar de cero" ----
let inicioSesion = null;
setInterval(() => {
  if (!inicioSesion) return;
  const s = Math.floor((Date.now() - inicioSesion) / 1000);
  const p = (n) => String(n).padStart(2, "0");
  $("cronometro").textContent = `Sesión ${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}, 1000);

// ---- interfaz ----
function mostrarResultado(r) {
  estadoActual = r.estado;
  tiempos[r.estado] += r.duracion;
  $("estado").textContent = ESTADOS[r.estado];
  $("estado-card").style.setProperty("--c", `var(--s-${r.estado})`);
  $("ritmo").textContent = r.ritmo ? Math.round(r.ritmo.porMinuto) : "—";
  $("pasos").textContent = Math.round(r.pasos).toLocaleString("es-CL");
  $("intensidad").textContent = Math.round(r.intensidad);
  pintarTiempos();
}

function fmtDur(s) {
  s = Math.round(s);
  const m = Math.floor(s / 60);
  return m ? `${m} min ${s % 60} s` : `${s} s`;
}

function pintarTiempos() {
  const total = Object.values(tiempos).reduce((a, b) => a + b, 0) || 1;
  $("barra").replaceChildren(...Object.keys(tiempos).filter((k) => tiempos[k]).map((k) => {
    const s = document.createElement("span");
    s.style.setProperty("--c", `var(--s-${k})`);
    s.style.flex = String(tiempos[k] / total);
    return s;
  }));
  $("leyenda").replaceChildren(...Object.keys(tiempos).map((k) => {
    const li = document.createElement("li"), i = document.createElement("i"), t = document.createElement("span");
    i.style.setProperty("--c", `var(--s-${k})`);
    t.className = "t";
    t.textContent = fmtDur(tiempos[k]);
    li.append(i, document.createTextNode(ESTADOS[k]), t);
    return li;
  }));
}

function estadoConexion(texto) { $("conexion").textContent = texto; }

// ---- Bluetooth ----
function alLlegar(evento) {
  const v = evento.target.value;
  const contador = v.getUint16(0, true);
  const salto = ultimoContador === null ? 0 : (contador - ultimoContador + 65536) % 65536;
  ultimoContador = contador;
  perdidos += Math.max(0, salto - 1);
  paquetes += salto;
  let ahora = ancla ? ancla.hora + (paquetes - ancla.paquetes) * 120 : Date.now();
  // se reancla si se desfasa mas de 2 s (reconexion larga o collar reiniciado)
  if (!ancla || Math.abs(Date.now() - ahora) > 2000) {
    ancla = { hora: Date.now(), paquetes };
    ahora = ancla.hora;
  }
  if (!inicioSesion) inicioSesion = Date.now();
  for (let k = 0; k < 3; k++) {
    const x = v.getInt16(2 + 6 * k, true) * ESCALA;
    const y = v.getInt16(4 + 6 * k, true) * ESCALA;
    const z = v.getInt16(6 + 6 * k, true) * ESCALA;
    // las 3 lecturas del paquete estan separadas 40 ms; la ultima es la mas reciente
    const t = ahora - (2 - k) * (1000 / HZ);
    graf.t.push(t / 1000);
    graf.mag.push(Math.sqrt(x * x + y * y + z * z));
    const r = analizador.agregar(x, y, z);
    if (r) mostrarResultado(r);
    const inc = inclinacion.agregar(x, y, z);
    grabacion.push([t, x.toFixed(4), y.toFixed(4), z.toFixed(4), estadoActual ?? "", inc == null ? "" : inc.toFixed(1)]);
  }
  while (graf.t.length && graf.t[0] < ahora / 1000 - VENTANA_S) { graf.t.shift(); graf.mag.shift(); }
  $("guardar").disabled = false;
  $("grabacion").textContent = `${(grabacion.length / HZ / 60).toFixed(1)} min grabados` + (perdidos ? ` · ${perdidos} paquetes perdidos` : "");
  ultimoDato = Date.now();
  dibujar();
}

async function leerBateria() {
  if (!caracInfo) return;
  try {
    const v = await caracInfo.readValue();
    const mv = v.getUint16(8, true), carga = v.getUint8(10);
    $("bateria").hidden = false;
    $("bateria").textContent = `Batería ${(mv / 1000).toFixed(2)} V${carga ? " · cargando" : ""}`;
    if (v.byteLength >= 24) pintarRespaldo(v.getUint8(19), v.getUint32(20, true));
  } catch {}
}

// ---- respaldo: sesion cruda en la flash del collar, en paralelo con la transmision ----
let caracCmd = null;
let respaldoActivo = false;
function pintarRespaldo(estado, paginas) {
  respaldoActivo = estado === 1;
  const min = (paginas * 41 * 0.04) / 60;
  $("respaldo-estado").textContent =
    estado === 2 ? "Respaldo: la memoria del collar no está disponible." :
    estado === 1 ? `Respaldo grabando en el collar: ${min.toFixed(0)} min guardados.` :
    "Respaldo detenido.";
  $("respaldo").textContent = respaldoActivo ? "Detener respaldo" : "Grabar respaldo en el collar";
  $("respaldo").disabled = estado === 2 || !caracCmd;
}
let confirmarBorrado = false;
$("respaldo").addEventListener("click", async () => {
  if (!caracCmd) return;
  const orden = new DataView(new ArrayBuffer(9));
  if (respaldoActivo) {
    orden.setUint8(0, 2);
  } else {
    // iniciar borra el respaldo anterior del collar: se pide confirmar con un segundo toque
    if (!confirmarBorrado) {
      confirmarBorrado = true;
      $("respaldo").textContent = "¿Borrar el respaldo anterior y empezar? Toca de nuevo";
      setTimeout(() => { confirmarBorrado = false; leerBateria(); }, 5000);
      return;
    }
    confirmarBorrado = false;
    orden.setUint8(0, 1);
    orden.setBigUint64(1, BigInt(Date.now()), true);
  }
  try {
    await caracCmd.writeValue(orden.buffer);
  } catch (e) {
    $("respaldo-estado").textContent = "No se pudo: " + e.message;
  }
  setTimeout(leerBateria, 600);
});

// Conectar, buscar el servicio y activar la transmision, con tiempo limite: en el Mac,
// Chrome a veces se queda esperando en alguno de esos pasos y nunca responde.
function conectarConLimite() {
  return Promise.race([
    conectarGatt(),
    new Promise((_, no) => setTimeout(() => no(new Error("no terminó de conectar en 15 s")), 15000)),
  ]);
}

async function conectarGatt() {
  estadoConexion("Conectando…");
  // en el Mac, gatt.connect() a veces no responde nunca: se corta a los 10 s
  const servidor = await Promise.race([
    dispositivo.gatt.connect(),
    new Promise((_, no) => setTimeout(() => no(new Error("el collar no respondió")), 10000)),
  ]);
  const servicio = await servidor.getPrimaryService(SERVICIO);
  caracInfo = await servicio.getCharacteristic(INFO);
  caracCmd = await servicio.getCharacteristic(CMD);
  const vivo = await servicio.getCharacteristic(VIVO);
  vivo.addEventListener("characteristicvaluechanged", alLlegar);
  await vivo.startNotifications();
  ultimoContador = null;
  ancla = null;
  const abierto = cortes[cortes.length - 1];
  if (abierto && !abierto.fin) { abierto.fin = Date.now(); pintarCortes(); }
  estadoConexion("Conectado a " + dispositivo.name);
  $("calibrar").disabled = false;
  $("conectar").textContent = "Desconectar";
  leerBateria();
}

// Registro de cortes: cuando empezo cada uno y cuanto duro
const cortes = [];
function pintarCortes() {
  const total = cortes.reduce((a, c) => a + ((c.fin ?? Date.now()) - c.inicio), 0) / 1000;
  $("cortes").textContent = cortes.length
    ? `${cortes.length} corte${cortes.length > 1 ? "s" : ""}, ${Math.round(total)} s sin datos en total.`
    : "Sin cortes.";
  $("lista-cortes").replaceChildren(...cortes.slice(-5).reverse().map((c) => {
    const li = document.createElement("li");
    const hora = new Date(c.inicio).toLocaleTimeString("es-CL", { hour12: false });
    li.textContent = c.fin ? `${hora} · duró ${Math.round((c.fin - c.inicio) / 1000)} s` : `${hora} · sigue cortado`;
    return li;
  }));
}

// Reconecta hasta lograrlo mientras el collar siga elegido. Se llama cuando Chrome avisa el
// corte o cuando el vigilante ve 5 s sin datos (en el Mac, Chrome a veces no avisa).
let reconectando = false;
async function reconectar() {
  if (reconectando || !dispositivo) return;
  reconectando = true;
  cortes.push({ inicio: Date.now(), fin: null });
  pintarCortes();
  let intento = 0;
  while (dispositivo) {
    intento++;
    estadoConexion(`Se cortó la conexión. Reintentando (${intento})…`);
    try { dispositivo.gatt.disconnect(); } catch {}
    try {
      // tiempo limite para todo el proceso: conectar, buscar el servicio y activar la transmision
      await conectarConLimite();
      ultimoDato = Date.now();
      break;
    } catch (e) {
      estadoConexion(`Reintento ${intento} falló: ${e.message}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  reconectando = false;
}

$("conectar").addEventListener("click", async () => {
  if (dispositivo?.gatt.connected) {
    const d = dispositivo;
    dispositivo = null;
    d.gatt.disconnect();
    estadoConexion("Sin conectar");
    $("conectar").textContent = "Conectar collar";
    return;
  }
  try {
    dispositivo = await navigator.bluetooth.requestDevice({ filters: [{ name: "Kanu-Kuna" }], optionalServices: [SERVICIO] });
    dispositivo.addEventListener("gattserverdisconnected", () => { if (dispositivo) reconectar(); });
    await conectarConLimite();
  } catch (e) {
    dispositivo = null;
    estadoConexion(e.name === "NotFoundError" ? "No elegiste el collar." : "No se pudo conectar: " + e.message);
  }
});

// Empieza una medicion nueva: tiempos, pasos y grabacion en cero
$("reiniciar").addEventListener("click", () => {
  for (const k in tiempos) tiempos[k] = 0;
  analizador.reiniciarPasos();
  grabacion.length = 0;
  inicioSesion = Date.now();
  perdidos = 0;
  $("pasos").textContent = "0";
  $("guardar").disabled = true;
  $("grabacion").textContent = "Grabación reiniciada: lo que llegue desde ahora queda grabado.";
  pintarTiempos();
});

$("guardar").addEventListener("click", () => {
  const filas = ["fecha_hora_ms,x,y,z,estado,inclinacion_grados", ...grabacion.map((f) => f.join(","))];
  const blob = new Blob([filas.join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  const inicio = new Date(grabacion[0][0]);
  const p = (n) => String(n).padStart(2, "0");
  a.download = `kanu_vivo_${inicio.getFullYear()}-${p(inicio.getMonth() + 1)}-${p(inicio.getDate())}_${p(inicio.getHours())}${p(inicio.getMinutes())}.csv`;
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

setInterval(leerBateria, 30000);

// Si dejan de llegar datos, se dice en pantalla en vez de dejar el ultimo estado como si fuera actual
let ultimoDato = 0;
setInterval(() => {
  if (!ultimoDato || Date.now() - ultimoDato < 2500) return;
  $("estado").textContent = "Sin señal";
  $("estado-card").style.setProperty("--c", "var(--muted)");
  $("ritmo").textContent = "—";
  $("intensidad").textContent = "—";
  if (dispositivo && !reconectando && Date.now() - ultimoDato > 5000) reconectar();
}, 1000);
pintarTiempos();
if (!navigator.bluetooth) {
  $("sin-bluetooth").hidden = false;
  $("conectar").disabled = true;
}
