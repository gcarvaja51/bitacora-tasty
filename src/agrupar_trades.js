'use strict';
// 8-dic-2026 (Guillermo: "en el registro de trades, debemos poner la información de un mismo trade en un solo resultado,
// aunque salgamos con la mitad de los contratos y luego la otra mitad"): la simulación guarda una pierna por cierre
// (la mitad y el resto por separado, `parcial: true`); esto las junta en UNA operación por entrada para mostrar y contar.
// Puro: no cambia la simulación ni el saldo (la suma de usd es la misma).
//
// Una operación = misma entrada: hora, señal, lado, orden, temporalidad, precio de entrada y si es el extra del +1
// (el extra tiene su propia entrada y su propio stop: va aparte).

const r2 = (x) => Math.round(x * 100) / 100;
// 16-dic: contratos agregados en TradingView a una posición ya abierta (`suma` = hora de la entrada a la que se suman) van en la
// MISMA operación, con el precio de entrada promedio
const claveOperacion = (t) => (t.suma ? ['suma', t.suma, t.lado].join('|')
  : [t.hora, t.senal ?? '', t.lado, t.orden ?? '', t.tt ?? '', t.entrada, t.extra ? 'x' : ''].join('|'));

// trades: piernas cerradas; abiertas: posiciones vivas (si el resto de una operación sigue abierto, la operación queda `abierta`)
function agruparPiernas(trades = [], abiertas = []) {
  const ops = new Map();   // en orden de aparición: las piernas ya vienen en orden de cierre
  for (const t of trades) {
    const k = claveOperacion(t);
    if (!ops.has(k)) ops.set(k, { piernas: [], base: t });
    ops.get(k).piernas.push(t);
  }
  const vivas = new Map((abiertas || []).map((a) => [claveOperacion(a), a]));
  const out = [];
  for (const [k, { piernas, base }] of ops) {
    const n = piernas.reduce((x, p) => x + (p.contratos || 0), 0);
    const viva = vivas.get(k);
    const { parcial, salida, horaSalida, motivo, pts, usd, contratos, ...resto } = base;   // eslint-disable-line no-unused-vars
    out.push({
      ...resto,
      ...(base.suma && n ? { entrada: r2(piernas.reduce((x, p) => x + p.entrada * p.contratos, 0) / n) } : {}),
      contratos: n + (viva ? viva.contratos : 0),
      contratosCerrados: n,
      salida: n ? r2(piernas.reduce((x, p) => x + p.salida * p.contratos, 0) / n) : null,   // precio promedio de salida
      horaSalida: piernas[piernas.length - 1].horaSalida,
      motivo: piernas.length > 1 && new Set(piernas.map((p) => p.motivo)).size > 1 ? piernas.map((p) => `${p.motivo} (${p.contratos})`).join(' → ') : piernas[0].motivo,
      pts: n ? r2(piernas.reduce((x, p) => x + p.pts * p.contratos, 0) / n) : 0,   // puntos promedio por contrato
      usd: r2(piernas.reduce((x, p) => x + p.usd, 0)),
      piernas: piernas.map((p) => ({ contratos: p.contratos, salida: p.salida, horaSalida: p.horaSalida, motivo: p.motivo, pts: p.pts, usd: p.usd })),
      // 8-dic: recorrido a favor / en contra de la operación entera (el mayor de sus partes; la prueba de fondeo lo guarda desde ese día)
      ...([...piernas, viva].some((p) => p && p.mfe != null) ? { mfe: Math.max(...[...piernas, viva].filter(Boolean).map((p) => p.mfe || 0)), mae: Math.max(...[...piernas, viva].filter(Boolean).map((p) => p.mae || 0)) } : {}),
      ...(viva ? { abierta: true, abiertos: viva.contratos, usdAbierto: viva.usd } : {}),
    });
  }
  return out;   // en el orden de la simulación (la sesión cruza la medianoche: ordenar por hora la desordenaría)
}

module.exports = { agruparPiernas, claveOperacion };
