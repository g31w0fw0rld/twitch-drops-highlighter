// EL AVISO DE CIERRE MIDE CADA TRAMO CONTRA EL CIERRE DE SU PROPIA CAMPAÑA.
//
// La tarjeta del panel va por JUEGO y funde todas sus campañas, pero la entrada solo
// guardaba el `endAt` de la primera. Reportado el 2026-11-29 con Marvel Rivals: la
// campaña del 28-29 de noviembre, completa, y «2026 Grand Finals IV», que cierra el 27
// de diciembre con cuatro tramos a medias (ULTS FORBIDDEN Spray al 90% de 2 h, Black
// Widow Costume al 22% de 8 h…). El panel decia «⏳ cierra en 3 h · te faltan 6h 34m
// (34m lo mínimo)»: los tramos de diciembre medidos contra el cierre de la terminada.
//
// Los datos imitan ese reporte: los nombres, los requisitos y lo visto (108 min de la
// campaña de diciembre) son los de la pagina de ese dia; los ids y las fechas, inventados
// y relativos a ahora, porque el aviso se calcula contra el reloj.
//
// Tres pasadas:
//   1. LA DEL REPORTE: la que cierra pronto, entera; la otra, a medias y lejos. No puede
//      salir ninguna linea de urgencia.
//   2. EL CONTROL POSITIVO: la misma, pero a la que cierra pronto le queda un tramo. El
//      aviso SI sale, y su «te faltan» es solo el de ese tramo (40m), no los 6h 12m de
//      diciembre. Sin esta pasada, la primera pasaria con un aviso que no sale nunca.
//   3. EL FORMATO CON DIAS (pedido el mismo dia): a partir de 24 h se escribe con `d`,
//      tanto el cierre como lo que te falta: «cierra en 2 d 15 h · te faltan 1d 11h».
//
// Y LA FECHA DE LA TARJETA, en las dos primeras: decia la de la primera campaña que
// llegaba («28 nov 2026 - 29 nov 2026») y tiene que decir el rango de todas, del inicio
// mas temprano al cierre mas tardio. Por eso el inicio sale de una (la de noviembre
// empieza antes) y el cierre de la otra (Grand Finals IV), y la segunda pasada manda
// las campañas al reves: el rango no puede depender del orden de la API. Con las dos
// fechas de la misma campaña, la pasada al reves acertaba por casualidad con el codigo
// viejo, que se quedaba con la primera.
//
// Control negativo (tiene que salir en ROJO con el codigo publicado):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-cierre-por-campana-del-tramo.js
const { run } = require('./harness');

const MARVEL = { id: '1264310518', displayName: 'Marvel Rivals', boxArtURL: 'https://x/mr.jpg' };
const OW = { id: '488552', displayName: 'Overwatch', boxArtURL: 'https://x/ow.jpg' };

const AHORA = Date.now();
const H = 3600 * 1000;
const iso = ms => new Date(ms).toISOString();

const campaña = (id, nombre, juego, owner, finMs, inicioMs = AHORA - 24 * H) => ({
    id, name: nombre, status: 'ACTIVE',
    startAt: iso(inicioMs), endAt: iso(finMs),
    game: juego,
    owner: { id: 'o-' + id, login: owner.toLowerCase().replace(/\s+/g, ''), name: owner, displayName: owner },
    self: { isAccountConnected: true },
    image: { image1xURL: 'https://x/campaign.png' }
});

// [nombre, minutos que pide]
const TRAMOS = {
    'mr-1128': [['Devil Dinosaur Spray', 30], ['Devil Dinosaur Nameplate', 60]],
    'mr-gf4':  [['Navi Jeff Mood', 60], ['ULTS FORBIDDEN Spray', 120], ['Black Widow Costume', 480]],
    'ow-larga': [['Overwatch Legendary Skin', 2100]]
};
const idTramo = (camp, i) => camp + '-t' + i;

const detallesDe = (cuerpo) => {
    const id = (((cuerpo || [])[0] || {}).variables || {}).dropID || '';
    return [{ data: { user: { id: 'o-' + id, dropCampaign: {
        id, name: id,
        timeBasedDrops: (TRAMOS[id] || []).map(([n, min], i) => ({
            id: idTramo(id, i), name: n, requiredMinutesWatched: min, requiredSubs: 0,
            benefitEdges: [{ benefit: { id: idTramo(id, i) + '-b', name: n, distributionType: 'DIRECT_ENTITLEMENT' } }]
        }))
    } } } }];
};

// Lo que dice el inventario de cada tramo: [minutos vistos, reclamado].
const enCurso = (camp, juego, estados) => ({
    id: camp, name: camp, status: 'ACTIVE', game: juego,
    timeBasedDrops: (TRAMOS[camp] || []).map(([n, min], i) => ({
        id: idTramo(camp, i), name: n, requiredMinutesWatched: min,
        benefitEdges: [{ benefit: { id: idTramo(camp, i) + '-b', name: n, distributionType: 'DIRECT_ENTITLEMENT' } }],
        self: { currentMinutesWatched: estados[i][0], isClaimed: estados[i][1] }
    }))
});

const inventario = (campañas) => [{ data: { currentUser: { inventory: {
    dropCampaignsInProgress: campañas, gameEventDrops: [], earnedDropRewards: { edges: [] }
} } } }];

// La de noviembre va PRIMERO: es la que daba su `endAt` a la entrada del juego.
const NOV = campaña('mr-1128', 'Marvel Rivals', MARVEL, 'Marvel Rivals', AHORA + 3 * H, AHORA - 10 * 24 * H);
const GF4 = campaña('mr-gf4', '2026 Grand Finals IV', MARVEL, 'Marvel Rivals', AHORA + 28 * 24 * H);

// El rango que tiene que decir la tarjeta: el inicio de la de noviembre (el mas temprano)
// y el cierre de Grand Finals IV (el mas tardio), en el formato del script —`lang` sale del `<html lang="es">`
// del arnes—. El que decia antes era el de la primera que llegaba: o el de noviembre
// (hace 10 dias - dentro de 3 h) o el de Grand Finals IV (ayer - dentro de 28 dias).
const fecha = ms => new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
const RANGO = `${fecha(AHORA - 10 * 24 * H)} - ${fecha(AHORA + 28 * 24 * H)}`;
const dashboard = (campañas) => [{ data: {
    currentUser: { id: '1', login: 'prueba', dropCampaigns: campañas },
    rewardCampaignsAvailableToUser: []
} }];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };

function lineaDe(w, patron) {
    const card = Array.from(w.document.querySelectorAll('#twitch-drops-active-pane [data-notif-title]'))
        .find(c => patron.test(c.getAttribute('data-notif-title') || ''));
    if (!card) return { card: null, linea: null };
    const u = card.querySelector('.drop-urgency');
    return { card, linea: u ? (u.textContent || '').trim() : null };
}

(async () => {
    // 1. LA DEL REPORTE
    const r1 = await run({
        waitMs: 12000, keywords: ['marvel'],
        gql: {
            ViewerDropsDashboard: dashboard([NOV, GF4]),
            Inventory: inventario([
                enCurso('mr-1128', MARVEL, [[60, true], [60, true]]),
                enCurso('mr-gf4', MARVEL, [[108, true], [108, false], [108, false]])
            ]),
            DropCampaignDetails: detallesDe
        }
    });
    const a = lineaDe(r1.w, /marvel rivals/i);
    console.log('  1) linea de urgencia:', JSON.stringify(a.linea));
    comprobar(!!a.card, 'la tarjeta de Marvel Rivals esta en el panel');
    if (a.card) {
        const chips = (a.card.querySelector('.drop-api-names') || {}).textContent || '';
        console.log('     chips:', JSON.stringify(chips));
        comprobar(/ULTS FORBIDDEN Spray/.test(chips) && /Devil Dinosaur Spray/.test(chips),
            'la tarjeta junta las dos campañas del juego (si no, el caso no se reproduce)');
        comprobar(a.linea === null,
            'sin aviso de cierre: lo que cierra en 3 h ya es tuyo, y lo pendiente cierra en 28 dias');
        const texto = a.card.textContent || '';
        console.log('     fecha esperada:', JSON.stringify(RANGO));
        comprobar(texto.includes(RANGO),
            'la tarjeta dice el rango de las dos campañas, no el de la primera');
    }

    // 2. EL CONTROL POSITIVO, con las campañas al reves
    const r2 = await run({
        waitMs: 12000, keywords: ['marvel'],
        gql: {
            ViewerDropsDashboard: dashboard([GF4, NOV]),
            Inventory: inventario([
                enCurso('mr-1128', MARVEL, [[20, true], [20, false]]),
                enCurso('mr-gf4', MARVEL, [[108, true], [108, false], [108, false]])
            ]),
            DropCampaignDetails: detallesDe
        }
    });
    const b = lineaDe(r2.w, /marvel rivals/i);
    console.log('\n  2) linea de urgencia:', JSON.stringify(b.linea));
    comprobar(!!b.linea && /\b3 h\b/.test(b.linea), 'con un tramo pendiente en la que cierra pronto, el aviso SI sale');
    comprobar(!!b.linea && /\b40m\b/.test(b.linea),
        'y su «te faltan» es el de ese tramo: 60 - 20 = 40m');
    comprobar(!!b.linea && !/6h 12m|1h 12m/.test(b.linea),
        'sin mezclar los tramos de la que cierra en diciembre (6h 12m)');
    comprobar(!!b.card && (b.card.textContent || '').includes(RANGO),
        'y la fecha de la tarjeta es el mismo rango con las campañas al reves');

    // 3. EL FORMATO CON DIAS
    const LARGA = campaña('ow-larga', 'Larga', OW, 'Blizzard', AHORA + 63 * H + 30 * 60 * 1000);
    const r3 = await run({
        waitMs: 12000, keywords: ['overwatch'],
        gql: {
            ViewerDropsDashboard: dashboard([LARGA]),
            Inventory: inventario([enCurso('ow-larga', OW, [[0, false]])]),
            DropCampaignDetails: detallesDe
        }
    });
    const c = lineaDe(r3.w, /overwatch/i);
    console.log('\n  3) linea de urgencia:', JSON.stringify(c.linea));
    comprobar(!!c.linea && /\b2 d 15 h\b/.test(c.linea), 'el cierre a 63 h se escribe «2 d 15 h»');
    comprobar(!!c.linea && /\b1d 11h\b/.test(c.linea), 'y lo que te falta, 2100 min, «1d 11h»');

    console.log(fallos ? `\n  ${fallos} FALLAN` : '\n  todo en verde');
    process.exit(fallos ? 1 : 0);
})();
