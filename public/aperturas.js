// Aperturas de Asia (Tokio 9:00), Londres (8:00) y NY (9:30) HACIA ADELANTE (6-dic-2026, Guillermo: "marquemos las sesiones de
// asia y londres con la línea punteada... hagámoslo siempre con 2 días hacia adelante..., también apertura de NY").
// Cada bolsa en su propia zona horaria (el horario de verano se ajusta solo). Para dibujarlas en la zona vacía a la derecha del
// gráfico (donde todavía no hay velas) se cuenta cuántos minutos de MERCADO hay entre la última vela y cada apertura:
//   MES: abierto salvo de 5 a 6 pm de NY y del viernes 5 pm al domingo 6 pm · SPX: lunes a viernes de 9:30 a 4 pm.
// Los feriados no se descuentan (la marca de un feriado sale igual, y las siguientes se corren unas velas).
(function (raiz) {
  const BOLSAS = [['Asia', 'Asia/Tokyo', '09:00'], ['Londres', 'Europe/London', '08:00'], ['NY', 'America/New_York', '09:30']];
  const DS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const fmts = {};
  const partes = (tz, ms) => {
    const f = fmts[tz] || (fmts[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, wd: DS[p.weekday] };
  };
  // ms UTC de las hh:mm locales de `zona` en el día local y-mo-d
  function utcDe(zona, y, mo, d, hhmm) {
    let t = Date.UTC(y, mo - 1, d, +hhmm.slice(0, 2), +hhmm.slice(3, 5));
    const p = partes(zona, t);
    return t - (Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - t);
  }
  const abiertoMes = (q) => { const m = q.h * 60 + q.mi; if (m >= 1020 && m < 1080) return false; if (q.wd === 6) return false; if (q.wd === 5 && m >= 1020) return false; if (q.wd === 0 && m < 1080) return false; return true; };
  const abiertoSpx = (q) => { const m = q.h * 60 + q.mi; return q.wd >= 1 && q.wd <= 5 && m >= 570 && m < 960; };
  // aperturas en (desde, desde + dias] con mercado abierto. min = minutos de mercado desde la vela `desde` (exclusiva) hasta la
  // de la apertura (inclusiva): en un gráfico de 1 min la apertura cae `min` velas a la derecha de la última.
  function aperturasFuturas(desde, { dias = 2, mercado = 'MES', nombres = null } = {}) {
    const abierto = mercado === 'SPX' ? abiertoSpx : abiertoMes, hasta = desde + dias * 86400000, out = [];
    for (const [nombre, zona, hhmm] of BOLSAS) {
      if (nombres && !nombres.includes(nombre)) continue;
      for (let k = -1; k <= dias + 1; k++) {
        const p = partes(zona, desde + k * 86400000), t = utcDe(zona, p.y, p.mo, p.d, hhmm);
        if (t <= desde || t > hasta || !abierto(partes('America/New_York', t)) || out.some((x) => x.t === t)) continue;
        out.push({ nombre, t });
      }
    }
    out.sort((a, b) => a.t - b.t);
    if (!out.length) return out;
    let n = 0, i = 0, off = 0, offT = -Infinity;
    const ultimo = out[out.length - 1].t;
    for (let t = Math.floor(desde / 60000) * 60000 + 60000; t <= ultimo && i < out.length; t += 60000) {
      if (t - offT >= 3600000) { const p = partes('America/New_York', t); off = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - t; offT = t; }
      const L = new Date(t + off);
      if (abierto({ wd: L.getUTCDay(), h: L.getUTCHours(), mi: L.getUTCMinutes() })) n++;
      while (i < out.length && out[i].t <= t) { out[i].min = n; i++; }
    }
    return out;
  }
  // texto corto de la fecha y hora de NY de una apertura: "lun 7-dic 7:00 pm"
  function rotuloNY(t) {
    const p = partes('America/New_York', t), dia = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][p.wd], mes = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][p.mo - 1];
    return `${dia} ${p.d}-${mes} ${((p.h + 11) % 12) + 1}:${String(p.mi).padStart(2, '0')} ${p.h < 12 ? 'am' : 'pm'} (NY)`;
  }
  const api = { BOLSAS, aperturasFuturas, utcDe, rotuloNY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.Aperturas = api;
})(typeof window !== 'undefined' ? window : globalThis);
