'use strict';
// ── Respaldo del MES desde el PC (2026-12-01) ────────────────────────────────────────────────────────────────────────────────────
// El 1-dic a las 6:19 pm el servidor de datos de TastyTrade (dxLink) empezó a responder "502" a las conexiones que salen de
// Railway, mientras desde el PC conectaba bien. Sin velas del MES no hay señales de noche ni operaciones. Este script corre en el
// PC: se conecta a dxLink con las credenciales del .env (src/mes.js, la misma clase del servidor) y cada 30 s le manda al servidor
// las últimas velas de 1 min de cada contrato. El servidor las junta con las suyas (las que lleguen primero sirven).
//
// Firma: HMAC-SHA256 con TT_CLIENT_SECRET (lo tienen el PC y Railway), así no hace falta una clave nueva.
// Uso: node scripts/mes_respaldo.js            (queda corriendo; Ctrl+C para parar)
//      MES_RESPALDO_URL=http://localhost:3000 node scripts/mes_respaldo.js   (otro servidor)
const path = require('path');
const crypto = require('crypto');
const RAIZ = path.join(__dirname, '..');
process.chdir(RAIZ);
require('dotenv').config({ path: path.join(RAIZ, '.env') });
const { TastytradeClient } = require('../src/tastytrade');
const { Mes } = require('../src/mes');

const URL_SERVIDOR = process.env.MES_RESPALDO_URL || 'https://web-production-23473.up.railway.app';
const SECRETO = process.env.TT_CLIENT_SECRET;
if (!SECRETO) { console.error('falta TT_CLIENT_SECRET en el .env'); process.exit(1); }
const hora = () => new Date().toLocaleTimeString('es-CO', { timeZone: 'America/New_York', hour12: false });

const tt = new TastytradeClient({ clientSecret: SECRETO, refreshToken: process.env.TT_REFRESH_TOKEN, sessionToken: process.env.TT_SESSION_TOKEN, accountNumber: process.env.TT_ACCOUNT_NUMBER });
tt.startAutoRefresh && tt.startAutoRefresh();
const mes = new Mes({ tt, dataDir: path.join(RAIZ, 'mes_respaldo'), log: (m) => console.log(hora(), m) });
mes.start();

const firmar = (ts, simbolo, velas) => crypto.createHmac('sha256', SECRETO).update(`${ts}|${simbolo}|${velas.length}|${velas.length ? velas[velas.length - 1][0] : 0}`).digest('hex');
async function enviar() {
  for (const simbolo of mes.subs) {
    const velas = [...mes.mapa(simbolo).values()].sort((a, b) => a[0] - b[0]).slice(-180);   // últimas 3 horas
    if (!velas.length) continue;
    const ts = Date.now();
    try {
      const r = await fetch(URL_SERVIDOR + '/api/mes/velas', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-mes-firma': firmar(ts, simbolo, velas) }, body: JSON.stringify({ ts, simbolo, velas }) });
      const j = await r.json().catch(() => ({}));
      console.log(hora(), simbolo, r.status, j.ok ? `+${j.nuevas} nuevas · el servidor tiene la última de ${j.ultima || '—'}` : (j.error || 'error'));
    } catch (e) { console.log(hora(), simbolo, 'no se pudo enviar:', e.message); }
  }
}
setTimeout(enviar, 15000);
setInterval(() => { if (process.env.MES_RESPALDO_DEBUG) console.log(hora(), 'estado', JSON.stringify(mes.estado())); }, 10000);
setInterval(enviar, 30000);
console.log(hora(), 'respaldo del MES →', URL_SERVIDOR);
