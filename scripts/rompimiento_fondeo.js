// 23-dic noche (Guillermo: rango horizontal 7438–7454): si una vela de 5 min del MES cierra > 7455 o < 7437, se reanudan todas
// las cuentas de fondeo (además de la tarea de las 3:15 am, lo que llegue primero). Lo corre una Tarea Programada cada minuto;
// tras el primer rompimiento solo deja anotado, para comparar las dos opciones mañana.
const fs = require('fs'), path = require('path');
const B = 'https://web-production-23473.up.railway.app', ARRIBA = 7455, ABAJO = 7437, DESDE = 1798082700000; // 21:45 ET 23-dic
const LOG = path.join(__dirname, 'rompimiento_fondeo.log'), EST = path.join(__dirname, 'rompimiento_fondeo.json');
const log = (m) => fs.appendFileSync(LOG, `${new Date().toISOString()} ${m}\n`);
(async () => {
  try {
    if (fs.existsSync(EST)) return; // ya rompió
    const j = await (await fetch(`${B}/api/mes?fecha=2026-12-24`)).json();
    const v = (j.velas || []).filter((x) => x[0] >= DESDE), g = new Map();
    for (const x of v) { const k = Math.floor(x[0] / 300000) * 300000; (g.get(k) || g.set(k, []).get(k)).push(x); }
    const ahora = Date.now();
    for (const [k, vs] of [...g].sort((a, b) => a[0] - b[0])) {
      if (k + 300000 > ahora - 5000) continue; // vela de 5 min todavía abierta
      const c = vs[vs.length - 1][4];
      if (c > ARRIBA || c < ABAJO) {
        const hora = new Date(k + 300000).toLocaleTimeString('es-CO', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
        const r = await (await fetch(`${B}/api/fondeo-demo/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cuenta: 'todas', accion: 'reanudar' }) })).json();
        fs.writeFileSync(EST, JSON.stringify({ vela5mCierra: hora, cierre: c, lado: c > ARRIBA ? 'arriba' : 'abajo', respuesta: r }, null, 1));
        log(`ROMPIMIENTO ${c > ARRIBA ? 'arriba' : 'abajo'}: vela 5m que cierra ${hora} ET en ${c} → reanudar ok=${r.ok} hechas=${(r.hechas || []).join(',') || '(ya estaban activas)'}`);
        return;
      }
    }
  } catch (e) { log('ERROR ' + e.message); }
})();
