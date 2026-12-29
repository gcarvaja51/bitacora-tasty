// 28-dic-2026 (Guillermo: "quiero que en la sesion de asia y de londres me envie un audio con las senales de 5 min y 15 min
// primera senal....similar a lo que pasa en NY" · "en las senales tambien debe decir el activo, MES o MNQ para diferenciar....
// aplica tambien para NY"): de las señales de noche del MES (las que dibuja Discord data, `senalesSesionMes` en server.js) salen
// las que se avisan por ntfy y en voz alta en el PC (vigilante del clic maestro, `voz_bot_b`). Solo avisa: no abre nada.
// Puro: sin red ni archivos (lo prueba scripts/pruebas.js).
'use strict';

/** Sesión de una hora de NY («HH:MM», la de la vela de 2 min que da la señal): Asia de 7 pm a 3 am, Londres de 3 am a 9:30 am. */
const sesionDe = (hm) => (!/^\d\d:\d\d$/.test(String(hm)) ? null : hm >= '19:00' || hm < '03:00' ? 'Asia' : hm < '09:30' ? 'Londres' : null);

/**
 * Las señales que se avisan: de noche, en Asia o Londres, de 15 y de 5 min, solo la primera de cada tanda (no las reentradas),
 * sin las maduras y sin las que caen en las ventanas de apertura (lo mismo que los demás avisos de señales). `activo` = la raíz
 * del futuro sobre el que salió la señal (hoy solo MES: el MNQ no tiene señales de 15/2 ni de 5/2).
 */
function senalesAsiaLondres(senales, fecha, activo = 'MES') {
  return (senales || [])
    .filter((x) => x && x.noche && (x.tt === 15 || x.tt === 5) && !x.reentrada && (x.orden || 1) === 1 && !x.madura && !x.ventana
      && sesionDe(x.hm) && Number.isFinite(x.c))
    .map((x) => {
      const sube = x.lado === 'C', quince = x.tt === 15, sesion = sesionDe(x.hm);
      return {
        clave: `${fecha}|noche|${activo}|${x.tt}|${x.lado}|${x.ms}`, hora: x.hm, ms: x.ms, tt: x.tt, lado: x.lado, precio: x.c, activo, sesion,
        frase: `Trade ${sube ? 'alcista' : 'bajista'} en ${activo}, señal ${quince ? 'quince' : 'cinco'} dos`,
        audio: `senal_${activo.toLowerCase()}_${sube ? 'alcista' : 'bajista'}_${quince ? 'quince' : 'cinco'}`,
        texto: `Señal ${activo} · ${sube ? '▲ COMPRA' : '▼ VENTA'} ${x.tt}/2 (${sesion}) · ${x.hm} NY · ${activo} ${x.c}`,
      };
    });
}

module.exports = { sesionDe, senalesAsiaLondres };
