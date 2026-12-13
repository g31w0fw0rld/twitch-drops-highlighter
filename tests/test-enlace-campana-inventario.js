// EL NOMBRE DE UNA CAMPAÑA EN EL INVENTARIO LLEVA AL LISTADO, COMO SU TARJETA (2026-12-12).
//
// Twitch enlaza el nombre de cada campaña del inventario a /drops/campaigns?dropID=<uuid>,
// que abre el listado arriba del todo sin enfocar nada. Pedido: que el clic haga lo mismo
// que la tarjeta del panel —ir a «Todas las campañas» con el destino apuntado y la marca
// de «vino del panel»—. Lo que pasa al llegar ya lo cubre test-foco-panel-tras-navegar;
// aqui se mira la salida: que el enlace de Twitch no navega, que el destino lleva el
// titulo de la TARJETA (no el de la sub-campaña) y que se pulsa la pestaña.
//
//   A. clic simple en una campaña abierta: cancelado, no llega a React, destino con su
//      titulo de tarjeta, estado y marca del panel, y la pestaña pulsada;
//   B. una cerrada viaja con su estado, que es lo que decide en que lado de la pagina
//      se busca;
//   C. con ctrl el enlace de Twitch sigue como siempre (otra pestaña la decide el navegador);
//   D. una campaña que la API no devuelve: el enlace de Twitch, sin destino colgado;
//   E. una REWARD CAMPAIGN —«Pokémon Holiday Collection», que Twitch enlaza igual, con su
//      id en `dropID`— va como su tarjeta, con el titulo «nombre - marca» que compone la
//      otra rama de la API (sin juego: `game` llega a null), y con la MARCA aparte, que es
//      lo que la encuentra al llegar: la pagina le traduce el nombre (eso lo cubre
//      test-foco-recompensa-traducida).
// En A y E se comprueba ademas que el titulo del destino ES el de una tarjeta del panel:
// es lo que cruza al llegar, y lo que hace que el enlace y la tarjeta sean lo mismo.
//
// CONTROL DE SENSIBILIDAD:
//     git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//     TW_SCRIPT=/tmp/pub.js node tests/test-enlace-campana-inventario.js
// Con 1.3.42 A, B y E fallan: el clic no se cancela y no se apunta ningun destino. Y con
// la primera version del arreglo —solo la rama de drops— falla E.
const { run } = require('./harness');

const dia = 864e5, ahora = Date.now(), iso = ms => new Date(ms).toISOString();
// Los ids son los de los enlaces del volcado del inventario por defecto (Pokemon).
const ID_SQUADRA = '4c219285-bcf7-422a-9e2e-1603ced3d10c';
const ID_SORCERER = '8ac3cc4f-870f-4f72-a6e7-f9aebd1f8d5a';
const ID_POKEMON = '92f516f7-f6d5-4fa6-909a-48c5b94d2a43';
const ID_DESCONOCIDO = '00000000-0000-4000-8000-000000000000';
// La reward campaign con la forma del volcado de 2026-09 (test-emblema-por-subs) y el
// nombre que la API le daba el 2026-12-12: en INGLES, aunque la pagina este en español y
// la fila diga «Colección navideña de Pokémon» (visto en Chrome).
const premioRc = { id: 'r-pokeball', name: 'Poké Ball',
    thumbnailImage: { image1xURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/y.png' },
    earnableUntil: iso(ahora + 20 * dia) };
const rewardCampaign = {
    id: ID_POKEMON, name: 'Pokémon Holiday Collection', brand: 'Pokemon',
    startsAt: iso(ahora - 2 * dia), endsAt: iso(ahora + 20 * dia), status: 'UNKNOWN',
    isSitewide: true, game: null,
    unlockRequirements: { subsGoal: 0, minuteWatchedGoal: 20 },
    image: { image1xURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/CAMPAIGN/x.png' },
    rewards: [premioRc],
    rewardGroups: [{ id: 'grupo-0', rewards: [premioRc],
        unlockRequirements: { subsGoal: 0, minuteWatchedGoal: 20, turboSubsGoal: 0, eventTriggerGoal: 0 } }]
};
const campaña = (id, nombre, juego, estado, fin) => ({
    id, name: nombre, status: estado, startAt: iso(ahora - 5 * dia), endAt: iso(fin),
    game: { id: 'g-' + id.slice(0, 4), displayName: juego },
    owner: { id: '9', name: 'Estudio', login: 'estudio' }
});
const dashboard = [{
    data: {
        currentUser: {
            id: '1', login: 'prueba',
            dropCampaigns: [
                campaña(ID_SQUADRA, 'SQUADRA SEASON 6.2 Drops', 'Squadra', 'ACTIVE', ahora + 5 * dia),
                campaña(ID_SORCERER, "Sorcerer's Grassy Garb", 'Sorcerer', 'EXPIRED', ahora - dia)
            ]
        },
        rewardCampaignsAvailableToUser: [rewardCampaign]
    }
}];
// Los tramos de cada campaña, para que el panel pinte sus tarjetas: sin premios, la de
// drops no sale y no habria tarjeta con la que comparar el titulo del destino.
const detalles = (cuerpo) => {
    const id = (((cuerpo || [])[0] || {}).variables || {}).dropID || '';
    return [{ data: { user: { dropCampaign: { id, timeBasedDrops: [{
        id: id + '-t', name: 'Premio ' + id, requiredMinutesWatched: 60,
        benefitEdges: [{ benefit: { id: id + '-b', name: 'Premio ' + id, distributionType: 'DIRECT_ENTITLEMENT' } }]
    }] } } } }];
};
const inventario = [{ data: { currentUser: { inventory: {
    dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] } } } } }];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };

// `enRaiz` mira solo el clic en ESE enlace: el script pulsa a su vez la pestaña, y ese
// otro clic si sube hasta la raiz, como tiene que ser.
const pulsar = (w, a, extra = {}) => {
    let enRaiz = false;
    const oye = (e) => { if (a.contains(e.target)) enRaiz = true; };
    w.document.addEventListener('click', oye);
    const sigue = a.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...extra }));
    w.document.removeEventListener('click', oye);
    return { cancelado: !sigue, enRaiz };
};

(async () => {
    const r = await run({
        cargaUnica: true, waitMs: 9000,
        keywords: ['squadra', 'sorcerer', 'pokemon'],
        gql: { ViewerDropsDashboard: dashboard, DropCampaignDetails: detalles, Inventory: inventario }
    });
    const w = r.w, d = w.document;
    const enlace = id => d.querySelector(`a.tw-link[href="/drops/campaigns?dropID=${id}"]`);
    const destino = () => { const v = w.GM_getValue('twitch_drops_focus_target', null); return v ? JSON.parse(v) : null; };
    // Las del panel ANTES de pulsar nada, que es el panel que tenias delante: el clic
    // pulsa la pestaña y el arnés repinta.
    const titulosTarjetas = (r.tarjetas || []).map(t => t.titulo);
    const tarjetas = () => titulosTarjetas;
    const pestañas = [];
    d.addEventListener('click', e => {
        const a = e.target && e.target.closest && e.target.closest('a[href="/drops/campaigns"]');
        if (a) pestañas.push(a.getAttribute('href'));
    }, true);

    comprobar(!!enlace(ID_SQUADRA) && !!enlace(ID_SORCERER) && !!enlace(ID_POKEMON),
        'el volcado trae los tres enlaces de campaña');

    // A. Abierta.
    const a = pulsar(w, enlace(ID_SQUADRA));
    const dA = destino();
    console.log('  A:', JSON.stringify({ clic: a, destino: dA, pestañas }));
    comprobar(a.cancelado && !a.enRaiz, 'A: el enlace de Twitch no navega ni llega a React');
    comprobar(!!dA && dA.title === 'Squadra - Estudio', `A: el destino lleva el titulo de la tarjeta: ${dA && dA.title}`);
    comprobar(!!dA && dA.status === 'active', `A: y su estado: ${dA && dA.status}`);
    comprobar(!!dA && dA.panel === true, 'A: con la marca de «vino del panel», como la tarjeta');
    comprobar(!!dA && !dA.marca, `A: y sin marca, que es solo de las de recompensas: ${dA && dA.marca}`);
    comprobar(pestañas.length === 1, `A: se pulsa la pestaña «Todas las campañas»: ${JSON.stringify(pestañas)}`);
    comprobar(!!dA && tarjetas().includes(dA.title), `A: y es el titulo de una tarjeta del panel: ${JSON.stringify(tarjetas())}`);

    // B. Cerrada.
    w.GM_deleteValue('twitch_drops_focus_target');
    pestañas.length = 0;
    const b = pulsar(w, enlace(ID_SORCERER));
    const dB = destino();
    console.log('  B:', JSON.stringify({ clic: b, destino: dB }));
    comprobar(b.cancelado && !!dB && dB.title === 'Sorcerer - Estudio' && dB.status === 'expired',
        `B: la cerrada viaja con su estado: ${JSON.stringify(dB)}`);

    // C. Con ctrl.
    w.GM_deleteValue('twitch_drops_focus_target');
    pestañas.length = 0;
    const c = pulsar(w, enlace(ID_SQUADRA), { ctrlKey: true });
    comprobar(!c.cancelado && !destino() && pestañas.length === 0, 'C: con ctrl decide el navegador y no se apunta nada');

    // E. Reward campaign.
    w.GM_deleteValue('twitch_drops_focus_target');
    pestañas.length = 0;
    const e = pulsar(w, enlace(ID_POKEMON));
    const dE = destino();
    console.log('  E:', JSON.stringify({ clic: e, destino: dE, pestañas }));
    comprobar(e.cancelado && !e.enRaiz, 'E: la reward campaign tampoco usa el enlace de Twitch');
    comprobar(!!dE && dE.title === 'Pokémon Holiday Collection - Pokemon' && dE.status === 'active' && dE.panel === true,
        `E: destino con el titulo «nombre - marca», abierta y con la marca del panel: ${JSON.stringify(dE)}`);
    comprobar(!!dE && dE.marca === 'Pokemon', `E: y con la marca aparte, la mitad que no se traduce: ${dE && dE.marca}`);
    comprobar(!!dE && tarjetas().includes(dE.title), `E: y es el titulo de su tarjeta del panel: ${JSON.stringify(tarjetas())}`);
    comprobar(pestañas.length === 1, `E: se pulsa la pestaña: ${JSON.stringify(pestañas)}`);

    // D. Desconocida para la API: el mismo enlace, con un id que ninguna rama devuelve.
    w.GM_deleteValue('twitch_drops_focus_target');
    pestañas.length = 0;
    const enlaceD = enlace(ID_POKEMON);
    enlaceD.setAttribute('href', `/drops/campaigns?dropID=${ID_DESCONOCIDO}`);
    const dd = pulsar(w, enlaceD);
    comprobar(!dd.cancelado && !destino() && pestañas.length === 0,
        'D: una campaña que la API no devuelve sigue con el enlace de Twitch, sin destino colgado');

    console.log(fallos ? `\nFALLOS: ${fallos}` : '\nTODO OK');
    process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
