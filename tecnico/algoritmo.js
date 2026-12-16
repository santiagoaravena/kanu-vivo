// Algoritmo de Kanu: estado, ritmo y pasos a partir de las lecturas crudas (25 por segundo).
//
// v2 (12-12-2026). Probado contra 3 videos: casa (IMG_4487, 11-12) y paseo con correa
// (IMG_4490 e IMG_4491, 12-12). Correr: node scripts/probar_algoritmo.mjs MEDICION TRAMOS.
// Sigue siendo PROVISIONAL: pocos datos y los pasos aun no se validan contra video.
//
// Cada 0,5 s:
//   intensidad: promedio, en los ultimos 1,5 s, de |aceleracion total - su promedio movil de ~2 s|,
//               en milesimas de g (la medida del collar por minuto).
//   ritmo:      si el movimiento de los ultimos 3 s se repite (autocorrelacion), cuantas
//               veces por minuto. Caminando parejo en la calle da ~214 por minuto.
//   estado:     el ritmo manda: si hay ritmo y no es intensidad de carrera, camina. Sin ritmo,
//               decide la intensidad. "Duerme" = quieta y el 90 % de los ultimos 3 min bajo 5 mg.
//
// Por que el ritmo va primero: en la calle, caminar con correa da 200-330 mg, lo mismo que
// jugar en la casa; v1 llamaba "juega" al 90 % del paseo. Acierto contra video (v1 -> v2):
// casa 83 % -> 75 %, paseo 14 % -> 94 %. El costo es que parte del juego suave en la casa
// queda como "se mueve". Aun no distingue rascarse ni mordisquear de jugar.
//
// Pasos (v3, 12-12-2026 noche): v2 sumaba ritmo x tiempo cada vez que el estado era "camina",
// y contaba pasos echada mordiendo, rascandose o con movimientos chicos (casa: 33-61 por minuto).
// Ahora: un paso = un golpe vertical (la aceleracion en la direccion de la gravedad), uno por pisada
// de las patas delanteras, y solo dentro de una racha de marcha: el movimiento vertical de los
// ultimos 2 s debe ser fuerte (rms >= 0,24 g) sin cortarse por 5 s. Los pasos de la racha se suman
// recien al cumplir esos 5 s, como en un podometro de celular. Resultado (v2 -> v3): casa 21:56
// 493 -> 28, 22:20 103 -> 0, 22:26 (mordisquea) 221 -> 78, noche 18 -> 0; caminata pareja con
// correa 181 -> 214 por minuto (el ritmo que se ve en el video); paseo de 2,5 h 12.086 -> 10.541.
// Sin validar contra pasos contados en video; mordisquear fuerte aun suma algunos.
//
// Duerme: dos episodios (11-12 23:45 y 12-12 12:45). Dormida: mediana 2,2 mg, 98 % bajo 6 mg;
// quieta despierta (casa): 6,5-15 mg, 3 % bajo 6 mg. Falta confirmarlo con mas noches.

export const HZ = 25;
export const UMBRALES = {
  quieta: 20,        // mg: por debajo, quieta
  juega: 350,        // mg: sin ritmo y desde aqui, juega (o se rasca: aun no se distingue)
  corre: 600,        // mg: desde aqui, corre
  ritmoMinimo: 0.2,
  caminaVertical: 0.15, // g: con ritmo pero golpe vertical mas debil (comer, beber, mordisquear echada) = se mueve  // autocorrelacion minima para aceptar que hay ritmo
  duerme: 5,         // mg: si el 90 % de los ultimos DUERME_S esta por debajo, duerme
};
export const ESTADOS = {
  duerme: "Duerme",
  quieta: "Quieta",
  camina: "Camina",
  mueve: "Se mueve",
  juega: "Juega",
  corre: "Corre",
};
const CADA = HZ / 2;   // resultado cada 0,5 s
const DUERME_S = 180;

// ritmo por autocorrelacion entre 0,8 y 4 ciclos por segundo
export function ritmo(mags) {
  const n = mags.length;
  if (n < HZ * 2) return null;
  const media = mags.reduce((a, b) => a + b, 0) / n;
  const v = mags.map((m) => m - media);
  const energia = v.reduce((a, b) => a + b * b, 0);
  if (energia === 0) return null;
  let mejor = null;
  for (let lag = Math.round(HZ / 4); lag <= Math.round(HZ / 0.8); lag++) {
    let r = 0;
    for (let i = lag; i < n; i++) r += v[i] * v[i - lag];
    r /= energia;
    if (!mejor || r > mejor.r) mejor = { lag, r };
  }
  if (!mejor || mejor.r < UMBRALES.ritmoMinimo) return null;
  return { porMinuto: (60 * HZ) / mejor.lag, confianza: mejor.r };
}

export function clasificar(intensidad, r) {
  if (intensidad < UMBRALES.quieta) return "quieta";
  if (intensidad >= UMBRALES.corre) return "corre";
  if (r) return "camina";
  return intensidad >= UMBRALES.juega ? "juega" : "mueve";
}

// Podometro v4 (igual que el firmware): caminando de olfateo en olfateo la pisada no deja un golpe
// claro en el cuello (video del 16-12), asi que se cuenta el TIEMPO caminando por el ritmo de Kuna.
export const PODOMETRO = {
  rmsMinimo: 0.18,   // g: movimiento vertical (rms de 4 s) para estar "en marcha"
  rmsMaximo: 0.6,    // g: mas que esto es olfatear con fuerza, sacudirse o jugar
  ventanaS: 60,      // s de contexto
  enMarchaMin: 36,   // modo paseo: al menos 36 de los ultimos 60 s en marcha
  pasosPorS: 3.6,    // ritmo de las patas delanteras caminando (video y senal del 16-12)
};

// cuenta pasos con las lecturas crudas (una a la vez, en g)
export function crearPodometro(o = PODOMETRO) {
  const g = [0, 0, 0];
  let iniciado = false;
  const v = [];            // aceleracion vertical de los ultimos 4 s
  const enMarcha = new Array(o.ventanaS).fill(false), acreditado = new Array(o.ventanaS).fill(false);
  let muestra = 0, seg = 0, suma = 0, modo = false, total = 0;
  return {
    rms: 0,        // movimiento vertical de los ultimos 2 s, en g (lo usa la regla de "camina")
    caminando: 0,  // segundos caminando en modo paseo
    agregar(x, y, z) {
      if (!iniciado) { g[0] = x; g[1] = y; g[2] = z; iniciado = true; }
      // gravedad = promedio movil de ~1 s; vertical = lo que queda, proyectado sobre ella
      g[0] += 0.04 * (x - g[0]); g[1] += 0.04 * (y - g[1]); g[2] += 0.04 * (z - g[2]);
      const ng = Math.hypot(g[0], g[1], g[2]);
      v.push(((x - g[0]) * g[0] + (y - g[1]) * g[1] + (z - g[2]) * g[2]) / ng);
      if (v.length > 4 * HZ) v.shift();
      const rmsDe = (w) => { const m = w.reduce((a, b) => a + b, 0) / w.length; return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length); };
      if (v.length >= 2 * HZ) this.rms = rmsDe(v.slice(-2 * HZ));
      if (++muestra < HZ) return Math.floor(total);   // se decide una vez por segundo
      muestra = 0;
      if (v.length < 4 * HZ) return Math.floor(total);
      const r = rmsDe(v), en = r >= o.rmsMinimo && r <= o.rmsMaximo;
      if (enMarcha[seg]) suma--;
      enMarcha[seg] = en; acreditado[seg] = false;
      if (en) suma++;
      const acreditar = (k) => { acreditado[k] = true; total += o.pasosPorS; this.caminando++; };
      if (!modo && suma >= o.enMarchaMin) {
        modo = true;
        for (let k = 0; k < o.ventanaS; k++) if (k !== seg && enMarcha[k] && !acreditado[k]) acreditar(k);
      } else if (modo && suma < o.enMarchaMin) modo = false;
      if (en && modo) acreditar(seg);
      seg = (seg + 1) % o.ventanaS;
      return Math.floor(total);
    },
  };
}

export const OPCIONES = {
  medida: "desvio", // "desvio": promedio de |total - promedio movil de ~2 s|; "std": desviacion estandar
  ventana: 1.5,   // segundos usados para la intensidad
  suavizado: 1,   // el estado mostrado es el mas repetido en los ultimos N resultados (N x 0,5 s)
};

export function crearAnalizador(opciones = OPCIONES) {
  const { medida, ventana, suavizado } = { ...OPCIONES, ...opciones };
  const mags = [];          // ultimos 3 s de aceleracion total
  const devs = [];          // desvio de cada lectura respecto del promedio movil
  let base = -1;
  const recientes = [];     // ultimos estados sin suavizar
  let podometro = crearPodometro();
  let pasos = 0;
  let desdeUltimo = 0;
  const muyQuieta = [];     // ultimos DUERME_S: 1 si la intensidad estuvo bajo UMBRALES.duerme
  let sumaMuyQuieta = 0;

  return {
    // agrega una lectura (en g); cada 0,5 s devuelve un resultado, si no null
    agregar(x, y, z) {
      pasos = podometro.agregar(x, y, z);
      const mag = Math.sqrt(x * x + y * y + z * z);
      if (base < 0) base = mag;
      devs.push(Math.abs(mag - base));
      base += 0.02 * (mag - base);
      mags.push(mag);
      if (mags.length > HZ * 3) mags.shift();
      if (devs.length > HZ * 3) devs.shift();
      if (++desdeUltimo < CADA || mags.length < HZ) return null;
      desdeUltimo = 0;

      const k = Math.round(HZ * ventana);
      let intensidad;
      if (medida === "desvio") {
        const d = devs.slice(-k);
        intensidad = (d.reduce((a, b) => a + b, 0) / d.length) * 1000;
      } else {
        const ultimo = mags.slice(-k), n = ultimo.length;
        const media = ultimo.reduce((a, b) => a + b, 0) / n;
        intensidad = Math.sqrt(ultimo.reduce((a, b) => a + (b - media) ** 2, 0) / n) * 1000;
      }
      const r = intensidad >= UMBRALES.quieta ? ritmo(mags) : null;
      let e = clasificar(intensidad, r);
      if (e === "camina" && podometro.rms < UMBRALES.caminaVertical) e = "mueve";
      recientes.push(e);
      if (recientes.length > suavizado) recientes.shift();
      // el mas repetido; en empate gana el mas reciente
      const cuenta = {};
      for (const e of recientes) cuenta[e] = (cuenta[e] || 0) + 1;
      let estado = [...recientes].reverse().reduce((a, b) => (cuenta[b] > cuenta[a] ? b : a));
      const bajo = intensidad < UMBRALES.duerme ? 1 : 0;
      muyQuieta.push(bajo);
      sumaMuyQuieta += bajo;
      if (muyQuieta.length > DUERME_S * 2) sumaMuyQuieta -= muyQuieta.shift();
      // un movimiento chico al dormir (respirar hondo, acomodarse) no la despierta
      if (estado === "quieta" && muyQuieta.length === DUERME_S * 2 && sumaMuyQuieta >= 0.9 * muyQuieta.length) estado = "duerme";
      return { intensidad, ritmo: r, estado, pasos, duracion: 0.5 };
    },
    reiniciarPasos() { podometro = crearPodometro(); pasos = 0; },
  };
}
