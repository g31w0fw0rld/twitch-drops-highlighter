// FUERA DE /drops/ EL SCRIPT NO HACE NADA (2026-12-13).
//
// El @match solo carga el script en /drops/*, pero Twitch es una SPA: un canal de la barra
// lateral se abre sin recargar y el script sigue vivo en el directo. Hasta 1.3.43,
// `onUrlChange` repartia por descarte —«no es campañas, luego es el inventario»— y al
// abrir un canal:
//   · corria el barrido del inventario, que a los 2 s abria el centro de notificaciones de
//     Twitch encima del directo (la campana del volcado es la que se espia aqui);
//   · el panel se quedaba flotando sobre el chat;
//   · los enlaces a canales de la pagina se abrian en pestaña nueva, que es una regla
//     pensada para la lista de drops y no para la navegacion de Twitch entera;
//   · y la recarga de cada 15 minutos cortaba el directo.
// Al volver a /drops/ el panel tiene que volver. Y la recarga, ya en drops, espera si hay un
// dialogo abierto: recargar con el de «Reclamar oferta» delante perdia el codigo.
//
// La recarga no se puede ver en jsdom (location.reload no esta implementado y no se puede
// espiar), asi que se mira lo que hace en su lugar: volver a programarse. Fuera de drops se
// reprograma a 15 min; con un dialogo, a 30 s; y en drops sin dialogo recarga y no programa
// nada mas.
//
// CONTROL NEGATIVO (sin tocar el fichero del repo):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-fuera-de-drops.js
// Con 1.3.43 salen 7 en rojo (2026-12-13): la campana se pulsa, el panel se queda, el
// enlace se abre en pestaña nueva y la recarga es un setInterval que no mira nada.
const { run, readFixture } = require('./harness');

const RECARGA_MS = 15 * 60 * 1000;
const REINTENTO_MS = 30 * 1000;

const dashboard = [{
    data: { currentUser: { id: '1', login: 'prueba', dropCampaigns: [] }, rewardCampaignsAvailableToUser: [] }
}];
const inventario = [{
    data: { currentUser: { inventory: {
        dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] }
    } } }
}];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };
const espera = (ms) => new Promise(res => setTimeout(res, ms));
const panel = (w) => w.document.getElementById('twitch-drops-panel');

// Un enlace a un canal dentro de <main>, que es lo que el enganche de «pestaña nueva»
// reconoce como canal nombrado por la pagina.
function clicEnCanal(w, login) {
    let main = w.document.querySelector('main');
    if (!main) { main = w.document.createElement('main'); w.document.body.appendChild(main); }
    const a = w.document.createElement('a');
    a.href = '/' + login;
    a.textContent = login;
    main.appendChild(a);
    const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(ev);
    return ev.defaultPrevented;
}

(async () => {
    const abiertas = [];
    // Las recargas programadas, capturadas en vez de esperarlas: { fn, ms }.
    const programadas = [];
    const r = await run({
        url: 'https://www.twitch.tv/drops/campaigns',
        dump: readFixture('fixture-notificaciones-drop.html'),
        keywords: ['pokemon'],
        cargaUnica: true,
        waitMs: 3000,
        gql: { ViewerDropsDashboard: dashboard, Inventory: inventario },
        // La campana de Twitch: si se pulsa, el barrido ha abierto el centro de notificaciones.
        espiaClics: 'button[aria-label="Notificaciones"]',
        preparar: (w) => {
            w.open = (...args) => { abiertas.push(String(args[0])); return null; };
            const real = w.setTimeout.bind(w);
            w.setTimeout = (fn, ms, ...rest) => {
                if (ms === RECARGA_MS || ms === REINTENTO_MS) {
                    programadas.push({ fn: () => fn(...rest), ms });
                    return 0;
                }
                return real(fn, ms, ...rest);
            };
        }
    });
    const w = r.w;
    const clicsCampana = () => (r.clicsEspiados || []).length;

    console.log('\n=== en /drops/campaigns (control positivo) ===');
    comprobar(!!panel(w), 'el panel esta montado');
    comprobar(clicEnCanal(w, 'canaldeprueba') && abiertas.length === 1,
        'un canal nombrado por la pagina se abre en pestaña nueva — ' + JSON.stringify(abiertas));
    const recargas = programadas.filter(p => p.ms === RECARGA_MS).length;
    comprobar(recargas === 1, 'hay una recarga programada a 15 min — ' + recargas);
    const campanaAntes = clicsCampana();

    console.log('\n=== se abre un canal sin recargar ===');
    w.history.pushState({}, '', '/otrocanal');
    await espera(4000);
    comprobar(!panel(w), 'el panel ya no esta');
    comprobar(clicsCampana() === campanaAntes,
        'no se abre el centro de notificaciones — clics en la campana: ' + (clicsCampana() - campanaAntes));
    const prevenido = clicEnCanal(w, 'tercercanal');
    comprobar(!prevenido && abiertas.length === 1,
        'un enlace a un canal sigue la navegacion de Twitch — ' + JSON.stringify(abiertas));

    const antes = programadas.length;
    const ultima = programadas.filter(p => p.ms === RECARGA_MS).pop();
    if (ultima) ultima.fn();
    const nuevas = programadas.slice(antes);
    comprobar(nuevas.length === 1 && nuevas[0].ms === RECARGA_MS,
        'la recarga no recarga: se vuelve a programar a 15 min — ' + JSON.stringify(nuevas.map(p => p.ms)));

    console.log('\n=== de vuelta al inventario ===');
    w.history.pushState({}, '', '/drops/inventory');
    await espera(3000);
    comprobar(!!panel(w), 'el panel vuelve');

    // Un dialogo abierto: la recarga espera.
    const dialogo = w.document.createElement('div');
    dialogo.setAttribute('role', 'dialog');
    dialogo.textContent = 'Reclamar oferta';
    w.document.body.appendChild(dialogo);
    const antes2 = programadas.length;
    const ultima2 = programadas.filter(p => p.ms === RECARGA_MS).pop();
    if (ultima2) ultima2.fn();
    const nuevas2 = programadas.slice(antes2);
    comprobar(nuevas2.length === 1 && nuevas2[0].ms === REINTENTO_MS,
        'con un dialogo abierto no recarga: lo vuelve a mirar a los 30 s — ' + JSON.stringify(nuevas2.map(p => p.ms)));

    // Cerrado el dialogo, recarga: ya no se programa nada mas.
    dialogo.remove();
    const antes3 = programadas.length;
    if (nuevas2[0]) nuevas2[0].fn();
    comprobar(nuevas2.length === 1 && programadas.length === antes3,
        'sin dialogo, en drops, recarga (no se reprograma) — ' + JSON.stringify(programadas.slice(antes3).map(p => p.ms)));

    console.log(fallos === 0 ? '\nTODO EN VERDE' : '\n' + fallos + ' COMPROBACIONES EN ROJO');
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
