Tarea corta y fija (sin análisis, sin preguntar nada): traer las noticias de 3 estrellas de EE.UU. de HOY del calendario de Investing y mandarlas a la Bitácora.

1. Carga las herramientas de Chrome con ToolSearch (query "select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_create_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__javascript_tool,mcp__claude-in-chrome__tabs_close_mcp"). Con Claude in Chrome abre una pestaña nueva en https://es.investing.com/economic-calendar/ (es el Chrome de Guillermo, con su sesión y su filtro de EE.UU. y 3 estrellas). No hagas clic en nada, no aceptes ni cambies nada en la página.
2. Ejecuta EXACTAMENTE este JavaScript en esa pestaña con javascript_tool y toma su resultado:

```js
await new Promise(r => setTimeout(r, 4000));
const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
const pad = n => String(n).padStart(2, '0');
const fecha = `${et.getFullYear()}-${pad(et.getMonth() + 1)}-${pad(et.getDate())}`;
const eventos = [];
for (const tr of document.querySelectorAll('table tr')) {
  if (!/UnitedStates/.test(tr.id || '')) continue;
  const td = tr.querySelector('td'); if (!td) continue;
  const toros = td.querySelectorAll('[class*="icon-star-filled"]').length;
  const txt = td.innerText.replace(/\s+/g, ' ').trim();
  let hora = null;
  const m1 = txt.match(/^(\d{1,2}):(\d{2})/);
  const m2 = txt.match(/^(?:(\d+)\s*h)?\s*(\d+)\s*m\b/);
  if (m1) hora = `${pad(+m1[1])}:${m1[2]}`;
  else if (m2) { const d = new Date(et.getTime() + ((+(m2[1] || 0)) * 60 + (+m2[2])) * 60000); const mm = Math.round(d.getMinutes() / 5) * 5; d.setMinutes(mm, 0, 0); hora = `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  const nombre = (tr.querySelector('a[href*="economic-calendar/"]') || {}).innerText || '';
  if (toros === 3 && hora && nombre.trim()) eventos.push({ hora_et: hora, evento: nombre.trim(), toros: 3, hora_confirmada: true });
}
JSON.stringify({ fecha, eventos, filas: document.querySelectorAll('table tr').length });
```

3. Cierra la pestaña que abriste.
4. Tu respuesta final es UNA sola línea, sin nada más ni bloques de código:
   `NOTICIAS {"fecha":"FECHA","fuente":"investing_chrome_745","eventos":EVENTOS}` con FECHA y EVENTOS tal como los devolvió el JavaScript.
   Si la página no cargó (filas ≤ 10 o error), responde solo `NOTICIAS_FALLO` y el motivo.
