// 18-dic-2026 (Guillermo: "déjame la opción en alguna parte de ver la bitácora en fondo blanco o en fondo negro"): tema claro / oscuro
// de la Bitácora Futuros. Se guarda en este navegador (localStorage 'temaFuturos') y aplica a futuros.html y a las hojas que carga
// dentro (tradier.html?incrustado=fondeo, fondeo.html). Abiertas sueltas, esas páginas siguen oscuras. Solo pantalla.
(function () {
  const K = 'temaFuturos';
  let dentro = false;
  try { dentro = location.pathname === '/futuros.html' || (window.parent !== window && window.parent.location.pathname === '/futuros.html'); } catch (e) {}
  if (!dentro) return;
  const aplicar = () => { document.documentElement.dataset.tema = localStorage.getItem(K) === 'claro' ? 'claro' : 'oscuro'; };
  aplicar();
  window.addEventListener('storage', (e) => { if (e.key === K) aplicar(); });   // el cambio llega solo a las hojas abiertas (iframes)
  window.cambiarTema = () => { localStorage.setItem(K, localStorage.getItem(K) === 'claro' ? 'oscuro' : 'claro'); aplicar(); return document.documentElement.dataset.tema; };
})();
