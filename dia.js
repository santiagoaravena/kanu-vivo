// Resumen del día a partir del historial por minuto del collar. Misma lógica que
// scripts/resumen_dia.py (comprobado con node scripts/probar_dia.mjs) y que la tarjeta
// "Últimas 24 h" de app/index.html.
//
// Cada minuto recibe una letra:
//   d duerme:    actividad <= 8 y mediana de 10 min <= 4
//   q descansa:  actividad <= 30
//   m se mueve:  30 a 150
//   a activa:    > 150 (caminando, jugando o corriendo)
//   x sin collar: actividad y pico quietos en 0 durante 60 min o más (dormida da 1-3), o cargando
//                 (el voltaje sube estando quieta)

const mediana = (xs) => {
  const s = xs.filter((v) => v != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

// mediana móvil centrada de w minutos (igual que pandas rolling("w min", center=True) con
// minutos seguidos: toma los minutos con hora dentro de (t - w/2, t + w/2])
function movil(vals, w) {
  const out = new Array(vals.length);
  const antes = Math.floor(w / 2) - (w % 2 ? 0 : 1), despues = Math.floor(w / 2);
  for (let i = 0; i < vals.length; i++) out[i] = mediana(vals.slice(Math.max(0, i - antes), i + despues + 1));
  return out;
}

// minutos: [{t, actividad, pico, bateria, pasos, caminando}] seguidos, de a uno por minuto
export function letras(minutos) {
  const act = minutos.map((m) => m.actividad);
  const med = movil(act, 10), pico = movil(minutos.map((m) => m.pico), 10);
  const L = act.map((a) => (a <= 30 ? "q" : a <= 150 ? "m" : "a"));
  for (let i = 0; i < L.length; i++) if (med[i] <= 4 && act[i] <= 8) L[i] = "d";
  // sin collar: rachas de 60 min o más con todo en 0 (dormida profunda llegó a 33 min)
  const quieto = med.map((m, i) => m === 0 && pico[i] <= 2);
  for (let i = 0; i < L.length;) {
    let j = i;
    while (j < L.length && quieto[j] === quieto[i]) j++;
    if (quieto[i] && j - i >= 60) for (let k = i; k < j; k++) L[k] = "x";
    i = j;
  }
  // en el cargador: el voltaje (mediana de 15 min) sube más de 3 mV en 10 min, estando quieta
  const v = movil(minutos.map((m) => m.bateria), 15);
  for (let i = 10; i < L.length; i++) if (v[i] - v[i - 10] > 3 && med[i] <= 2) L[i] = "x";
  return L;
}

// episodios de la letra l, unidos si el hueco es <= gap min
export function episodios(L, t0, l, gap, desde = -Infinity, hasta = Infinity) {
  const out = [];
  let cur = null;
  for (let i = 0; i < L.length; i++) {
    const t = t0 + i * 60000;
    if (t < desde || t > hasta || L[i] !== l) continue;
    if (cur && i - cur.b - 1 <= gap) { cur.b = i; cur.n++; } else { cur = { a: i, b: i, n: 1 }; out.push(cur); }
  }
  return out.map((e) => ({ ...e, ini: t0 + e.a * 60000, fin: t0 + (e.b + 1) * 60000 }));
}

// la última noche: el episodio de sueño más largo (>= 2 h) entre las 20:00 y las 10:00, uniendo
// huecos de hasta 30 min (16-12: se despertó 25 min a las 04:05 y la noche quedaba cortada en dos)
export function noche(L, t0) {
  const fin0 = t0 + L.length * 60000;
  let n = null, ep = [];
  for (let d = new Date(fin0); +d >= t0 - 86400000; d.setDate(d.getDate() - 1)) {
    const ini = new Date(d); ini.setHours(20, 0, 0, 0);
    if (ini > d) ini.setDate(ini.getDate() - 1);
    const fin = new Date(ini); fin.setDate(fin.getDate() + 1); fin.setHours(10);
    ep = episodios(L, t0, "d", 30, +ini, +fin);
    if (ep.length) { const m = ep.reduce((a, b) => (b.n > a.n ? b : a)); if (m.n >= 120) { n = m; break; } }
  }
  if (!n) return null;
  // despertares: 3 min o más seguidos sin dormir dentro de la noche
  let despertares = 0, run = 0;
  for (let i = n.a; i <= n.b; i++) {
    if (L[i] === "d" || L[i] === "x") { if (run >= 3) despertares++; run = 0; } else run++;
  }
  return { ini: n.ini, fin: n.fin, min: n.n, despertares };
}

// salidas: tramos activos de 8 min o más (paseos o juego intenso), con pasos y minutos caminando
export function salidas(L, t0, minutos) {
  return episodios(L, t0, "a", 5).filter((e) => e.n >= 8).map((e) => {
    const tramo = minutos.slice(e.a, e.b + 1);
    return {
      ...e,
      pasos: tramo.reduce((s, m) => s + (m.pasos || 0), 0),
      caminando: tramo.reduce((s, m) => s + (m.caminando || 0), 0) / 60,
    };
  });
}

// % aproximado de una LiPo por voltaje en reposo (sin validar con multímetro)
export function bateriaPct(mv) {
  const T = [[3450, 0], [3550, 10], [3650, 25], [3730, 40], [3800, 50], [3900, 65], [4000, 80], [4150, 100]];
  if (mv <= T[0][0]) return 0;
  for (let i = 1; i < T.length; i++) if (mv <= T[i][0]) {
    const [a, pa] = T[i - 1], [b, pb] = T[i];
    return Math.round(pa + ((mv - a) / (b - a)) * (pb - pa));
  }
  return 100;
}
