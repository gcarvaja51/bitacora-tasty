// Volcado de SOLO LECTURA de todos los canales del servidor Iron Balls (27-nov-2026).
// Para cada canal: mensajes de los últimos N días (autor, hora, texto, embeds, enlaces de imágenes) y descarga de las
// imágenes del día pedido (y de #tradytics-bot de todo el rango, que es donde salen los gráficos /gexz).
// NO entra a stages ni hace clic en nada. NUNCA correrlo mientras el barrido (--continuo) está vivo: mismo discord_profile.
// Uso: node volcado_discord.mjs [AAAA-MM-DD] [dias]   → capturas/<fecha>/volcado/{canales.json, <canal>.jsonl, imgs/}
// Lo lanza confluencia_diaria.cmd al terminar la sesión (1 día), antes de guardar_historicos.py (27-nov).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const require = createRequire('C:/Users/gcarv/bitacora-tasty/gamma_daemon/package.json');
const puppeteer = require('puppeteer');

const BASE = path.dirname(fileURLToPath(import.meta.url));
const GUILD = '1247978347665948673';
const TRADYTICS_BOT = '1247978348697616580';
const FECHA = process.argv[2] || new Date().toISOString().slice(0, 10);
const DIAS = Number(process.argv[3] || 1);   // el cierre diario baja solo el día; para repasar más: 2.º argumento
const desde = new Date(new Date(FECHA + 'T00:00:00Z').getTime() - (DIAS - 1) * 86400000);
const OUT = path.join(BASE, 'capturas', FECHA, 'volcado');   // dentro del día: archivar_mega.py lo sube con las fotos
fs.mkdirSync(path.join(OUT, 'imgs'), { recursive: true });
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const b = await puppeteer.launch({ headless: 'new', userDataDir: path.join(BASE, 'discord_profile'), defaultViewport: { width: 1600, height: 1400 }, args: ['--mute-audio'] });
const resumen = [];
try {
  const page = await b.newPage();
  try { await page.setUserAgent((await b.userAgent()).replace('HeadlessChrome', 'Chrome')); } catch {}
  await page.goto(`https://discord.com/channels/${GUILD}/${TRADYTICS_BOT}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('[data-list-item-id^="channels___"]', { timeout: 90000 });
  await esperar(5000);
  // lista de canales: la barra lateral es virtual → se recorre de arriba abajo juntando ids y nombres
  const canales = new Map();
  for (let i = 0; i < 30; i++) {
    const vis = await page.evaluate(() => [...document.querySelectorAll('[data-list-item-id^="channels___"]')].map((e) => ({
      id: e.getAttribute('data-list-item-id').replace('channels___', ''),
      etiqueta: (e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) })));
    vis.forEach((c) => { if (/^\d+$/.test(c.id) && !canales.has(c.id)) canales.set(c.id, c.etiqueta); });
    const fin = await page.evaluate(() => {
      const nav = document.querySelector('[data-list-item-id^="channels___"]')?.closest('[class*="scroller"]');
      if (!nav) return true;
      const antes = nav.scrollTop; nav.scrollTop += 500; return nav.scrollTop === antes;
    });
    await esperar(400);
    if (fin) break;
  }
  log('canales encontrados:', canales.size);

  const SOLO = (process.env.SOLO || '').split(',').filter(Boolean);   // SOLO=id1,id2 → solo esos canales (pruebas)
  for (const [id, etiqueta] of canales) {
    if (SOLO.length && !SOLO.includes(id)) continue;
    const t0 = Date.now();
    try {
      await page.goto(`https://discord.com/channels/${GUILD}/${id}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      const hay = await page.waitForSelector('[id^="chat-messages-"]', { timeout: 20000 }).then(() => true).catch(() => false);
      const nombre = (await page.title()).split('|')[0].replace(/^\(\d+\)\s*/, '').trim();
      if (!hay) { resumen.push({ id, etiqueta, nombre, mensajes: 0, nota: 'sin chat de texto visible' }); log('—', etiqueta, 'sin chat'); continue; }
      await esperar(3000);
      const msgs = new Map();
      let quietos = 0;
      for (let i = 0; i < 300; i++) {
        const lote = await page.evaluate(() => {
          let autor = null;
          return [...document.querySelectorAll('li[id^="chat-messages-"]')].map((li) => {
            const u = li.querySelector('h3 [class*="username"]');
            if (u) autor = u.innerText.trim();
            const t = li.querySelector('time');
            const cont = li.querySelector('[id^="message-content-"]');
            const emb = [...li.querySelectorAll('article')].map((a) => a.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
            const imgs = new Set();
            li.querySelectorAll('a[href*="cdn.discordapp.com/attachments"], a[href*="media.discordapp.net/attachments"]').forEach((a) => imgs.add(a.href));
            li.querySelectorAll('img').forEach((im) => {
              const s = im.currentSrc || im.src || '';
              if (/attachments|external/.test(s) && !/avatars|emojis|icons/.test(s)) imgs.add(s);
            });
            const resp = li.querySelector('[id^="message-reply-context-"]');
            return { id: li.id.split('-').pop(), autor: u ? autor : (autor ? autor + ' (cont.)' : null), hora: t ? t.getAttribute('datetime') : null,
              texto: cont ? cont.innerText.trim() : '', embeds: emb, imgs: [...imgs],
              comando: (li.querySelector('[class*="interaction"]')?.innerText || '').replace(/\s+/g, ' ').trim() || null,
              respondeA: resp ? resp.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) : null };
          });
        });
        const n0 = msgs.size;
        lote.forEach((m) => { if (!msgs.has(m.id)) msgs.set(m.id, m); });
        const horas = [...msgs.values()].map((m) => m.hora).filter(Boolean).sort();
        if (horas.length && new Date(horas[0]) < desde) break;
        quietos = msgs.size === n0 ? quietos + 1 : 0;
        if (quietos >= 7) break;   // llegó al principio del canal
        // el contenedor que hace scroll es el primer ancestro del primer mensaje con contenido más alto que su caja
        // (el selector por clase "scroller" agarraba un envoltorio sin scroll y nunca subía: 27-nov)
        await page.evaluate(() => {
          let el = document.querySelector('li[id^="chat-messages-"]');
          while (el && !(el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
          if (el) { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); }
        });
        await esperar(2200);
      }
      const lista = [...msgs.values()].filter((m) => !m.hora || new Date(m.hora) >= desde).sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));
      // imágenes: las del día pedido en todos los canales, y todo el rango en #tradytics-bot
      let bajadas = 0;
      for (const m of lista) {
        const hoy = (m.hora || '').slice(0, 10) === FECHA;
        if (!(hoy || id === TRADYTICS_BOT)) continue;
        m.archivos = [];
        for (const [k, u] of m.imgs.entries()) {
          try {
            const url = u.replace(/[?&](width|height|format|quality)=[^&]*/g, '');
            const r = await fetch(url);
            if (!r.ok) continue;
            const ext = ((r.headers.get('content-type') || '').split('/')[1] || 'png').split(';')[0].replace('jpeg', 'jpg');
            const nom = `${id}_${(m.hora || '').replace(/[-:]/g, '').slice(0, 15)}_${m.id}_${k}.${ext}`;
            fs.writeFileSync(path.join(OUT, 'imgs', nom), Buffer.from(await r.arrayBuffer()));
            m.archivos.push(nom); bajadas++;
          } catch {}
        }
      }
      fs.writeFileSync(path.join(OUT, `${id}.jsonl`), lista.map((m) => JSON.stringify(m)).join('\n') + (lista.length ? '\n' : ''));
      const hoyN = lista.filter((m) => (m.hora || '').slice(0, 10) === FECHA).length;
      resumen.push({ id, etiqueta, nombre, mensajes: lista.length, hoy: hoyN, imagenes: bajadas, primero: lista[0]?.hora, ultimo: lista.at(-1)?.hora });
      log('✓', nombre, '| msgs', lista.length, '| hoy', hoyN, '| imgs', bajadas, '|', Math.round((Date.now() - t0) / 1000) + 's');
    } catch (e) {
      resumen.push({ id, etiqueta, error: String(e.message || e).slice(0, 200) });
      log('✗', etiqueta, String(e.message || e).slice(0, 120));
    }
    fs.writeFileSync(path.join(OUT, 'canales.json'), JSON.stringify({ fecha: FECHA, desde: desde.toISOString(), canales: resumen }, null, 1));
  }
} finally { await b.close(); }
log('listo →', OUT);
