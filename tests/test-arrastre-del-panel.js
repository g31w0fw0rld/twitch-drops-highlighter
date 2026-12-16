// EL PANEL SE QUEDA DONDE LO ARRASTRASTE Y NO ACUMULA OYENTES (2026-12-13).
//
// buildPanel corre en cada vuelta a campañas y al cambiar de tema. Hasta 1.3.43 cada vez
// colgaba de `document` otro mousemove y otro mouseup que no se quitaban nunca —y cada uno
// retenia el panel viejo con todas sus tarjetas—, y el panel nuevo nacia en la esquina,
// aunque lo hubieras movido. Ahora los dos oyentes se enganchan una sola vez y el panel
// nuevo hereda left/top del anterior.
//
// CONTROL NEGATIVO (sin tocar el fichero del repo):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-arrastre-del-panel.js
//     -> 2 en rojo (2026-12-13): otro mousemove por reconstruccion, y el panel vuelve a la esquina.
const { run } = require('./harness');

const dashboard = [{
    data: { currentUser: { id: '1', login: 'prueba', dropCampaigns: [] }, rewardCampaignsAvailableToUser: [] }
}];
const inventario = [{
    data: { currentUser: { inventory: { dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] } } } }
}];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };
const espera = (ms) => new Promise(res => setTimeout(res, ms));

(async () => {
    let movimientos = 0;
    const r = await run({
        cargaUnica: true, waitMs: 5000, keywords: ['pokemon'],
        gql: { ViewerDropsDashboard: dashboard, Inventory: inventario },
        preparar: (w) => {
            const real = w.document.addEventListener.bind(w.document);
            w.document.addEventListener = (tipo, ...resto) => {
                if (tipo === 'mousemove') movimientos++;
                return real(tipo, ...resto);
            };
        }
    });
    const w = r.w;
    const panel1 = w.document.getElementById('twitch-drops-panel');
    comprobar(!!panel1, 'el panel esta montado');
    if (!panel1) { process.exit(1); }

    // Arrastrar la cabecera: jsdom no hace layout, asi que el rect es 0,0 y el desplazamiento
    // es el propio punto de agarre.
    const cabecera = panel1.firstElementChild;
    cabecera.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
    w.document.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 400, clientY: 300 }));
    w.document.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
    comprobar(panel1.style.left === '300px' && panel1.style.top === '200px',
        'el arrastre mueve el panel (control) — ' + panel1.style.left + ', ' + panel1.style.top);
    const antes = movimientos;

    // Volver a campañas reconstruye el panel.
    w.history.pushState({}, '', '/drops/campaigns');
    await espera(3000);
    const panel2 = w.document.getElementById('twitch-drops-panel');
    comprobar(!!panel2 && panel2 !== panel1, 'el panel se reconstruyo (control)');
    comprobar(movimientos === antes, 'sin colgar otro mousemove de document — ' + (movimientos - antes) + ' nuevos');
    comprobar(!!panel2 && panel2.style.left === '300px' && panel2.style.top === '200px',
        'y el panel nuevo sale donde lo dejaste — ' + (panel2 ? panel2.style.left + ', ' + panel2.style.top : '-'));

    // Y el arrastre sigue funcionando sobre el panel nuevo, no sobre el viejo.
    if (panel2) {
        panel2.firstElementChild.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
        w.document.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 60, clientY: 90 }));
        w.document.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
        comprobar(panel2.style.left === '50px' && panel2.style.top === '80px',
            'y se sigue arrastrando — ' + panel2.style.left + ', ' + panel2.style.top);
    }

    console.log(fallos === 0 ? '\nTODO EN VERDE' : '\n' + fallos + ' COMPROBACIONES EN ROJO');
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
