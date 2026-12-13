// AL LLEGAR A UNA REWARD CAMPAIGN CUYO NOMBRE TRADUCE LA PAGINA (2026-12-12).
//
// La API da el nombre de las reward campaigns en ingles —«Pokémon Holiday Collection»— y
// la pagina de campañas lo pinta traducido —«Colección navideña de Pokémon», con «Pokemon»
// debajo—. Visto en Chrome el 2026-12-12. Asi que el destino que deja el enlace del
// inventario (o la tarjeta del panel, que lleva el mismo titulo) no casaba al llegar: ni
// el titulo entero ni su primera mitad. La pagina se quedaba arriba y el panel sin marcar.
// Lo que si coincide es la otra mitad, la MARCA, que Twitch no traduce. Viaja aparte en el
// destino y es la ultima red de _findPageHeaderByTitle y de _aplicarFocoPanel.
//
// El volcado es el de verdad (fixture-campanas-recompensas): su fila de Pokemon se titula
// «Pokémon» / «Pokemon», y la campaña de la API «Pokémon Holiday Collection». Es el mismo
// desencuentro: el nombre no se parece y la marca si.
//
//   A. con la marca: la pagina va a la fila de Pokemon y el panel marca su tarjeta;
//   B. control: el mismo destino SIN marca no encuentra nada. Es lo que demuestra que A
//      no sale verde por otra via;
//   C. con DOS filas de esa marca no se elige ninguna: seria adivinar.
//
// CONTROL DE SENSIBILIDAD:
//     git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//     TW_SCRIPT=/tmp/pub.js node tests/test-foco-recompensa-traducida.js
// Con 1.3.42 A falla (no hay red por marca) y B y C pasan, que es lo esperado.
const { run, readFixture } = require('./harness');

const dia = 864e5, ahora = Date.now(), iso = ms => new Date(ms).toISOString();
const premio = { id: 'r-pokeball', name: 'Poké Ball',
    thumbnailImage: { image1xURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/y.png' },
    earnableUntil: iso(ahora + 20 * dia) };
const dashboard = [{ data: {
    currentUser: { id: '1', login: 'prueba', dropCampaigns: [] },
    rewardCampaignsAvailableToUser: [{
        id: '668eb1c7-2ad8-4727-83c7-31103733ed55', name: 'Pokémon Holiday Collection', brand: 'Pokemon',
        startsAt: iso(ahora - 2 * dia), endsAt: iso(ahora + 80 * dia), status: 'UNKNOWN',
        isSitewide: true, game: null,
        unlockRequirements: { subsGoal: 0, minuteWatchedGoal: 20 },
        image: { image1xURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/CAMPAIGN/x.png' },
        rewards: [premio],
        rewardGroups: [{ id: 'g0', rewards: [premio],
            unlockRequirements: { subsGoal: 0, minuteWatchedGoal: 20, turboSubsGoal: 0, eventTriggerGoal: 0 } }]
    }]
} }];
const inventario = [{ data: { currentUser: { inventory: {
    dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] } } } } }];

const destino = (marca) => JSON.stringify({ title: 'Pokémon Holiday Collection - Pokemon', status: 'active',
    panel: true, marca, ts: Date.now() });

// El acordeon entero de una cabecera, como _acordeonDeLaCabecera del script.
const acordeon = (cab) => {
    let n = cab;
    while (n.parentElement && n.parentElement.querySelectorAll('div.accordion-header').length === 1) n = n.parentElement;
    return n;
};
const esPokemon = (cab) => {
    const ps = cab.querySelectorAll('p');
    return ps.length >= 2 && ps[1].textContent.trim() === 'Pokemon';
};

const arrancar = (marca, duplicar = false) => run({
    url: 'https://www.twitch.tv/drops/campaigns',
    dump: readFixture('fixture-campanas-recompensas.html'),
    cargaUnica: true, waitMs: 12000, ocultarCerrados: false,
    keywords: ['pokemon'],
    almacen: { twitch_drops_focus_target: destino(marca) },
    gql: { ViewerDropsDashboard: dashboard, Inventory: inventario },
    preparar: (w) => {
        w.__scrolls = [];
        w.Element.prototype.scrollIntoView = function () { w.__scrolls.push(this); };
        if (duplicar) {
            const cab = Array.from(w.document.querySelectorAll('div.accordion-header')).find(esPokemon);
            const bloque = acordeon(cab);
            bloque.parentElement.insertBefore(bloque.cloneNode(true), bloque.nextSibling);
        }
    }
});

const filasEnfocadas = (w) => w.__scrolls.filter(n => n.matches && n.matches('div.accordion-header'));
const marcadas = (w) => Array.from(w.document.querySelectorAll('[data-panel-focus]'))
    .map(c => c.getAttribute('data-notif-title'));

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };

(async () => {
    console.log('\n=== A. con la marca ===');
    {
        const r = await arrancar('Pokemon');
        const w = r.w;
        const pok = Array.from(w.document.querySelectorAll('div.accordion-header')).filter(esPokemon);
        comprobar(pok.length === 1, 'el volcado trae una fila de Pokemon, con «Pokemon» en su segundo <p>');
        const filas = filasEnfocadas(w);
        console.log('  filas enfocadas:', JSON.stringify(filas.map(n => n.textContent.trim().slice(0, 40))));
        comprobar(filas.length >= 1 && filas.every(n => n === pok[0]), 'la pagina va a la fila de Pokemon, y solo a ella');
        const m = marcadas(w);
        comprobar(m.length === 1 && / - Pokemon$/.test(m[0]), 'el panel marca su tarjeta: ' + JSON.stringify(m));
        comprobar(w.GM_getValue('twitch_drops_focus_target', null) === null, 'el destino se consumio');
    }

    console.log('\n=== B. control: el mismo destino sin marca ===');
    {
        const r = await arrancar('');
        comprobar(filasEnfocadas(r.w).length === 0, 'sin marca no se encuentra la fila: ' + filasEnfocadas(r.w).length);
        comprobar(marcadas(r.w).length === 0, 'ni la tarjeta: ' + JSON.stringify(marcadas(r.w)));
    }

    console.log('\n=== C. dos filas de la misma marca ===');
    {
        const r = await arrancar('Pokemon', true);
        const pok = Array.from(r.w.document.querySelectorAll('div.accordion-header')).filter(esPokemon);
        comprobar(pok.length === 2, 'la copia deja dos filas de Pokemon');
        comprobar(filasEnfocadas(r.w).length === 0, 'y no se enfoca ninguna: ' + filasEnfocadas(r.w).length);
    }

    console.log(fallos === 0 ? '\nTODO OK' : `\nFALLOS: ${fallos}`);
    process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
