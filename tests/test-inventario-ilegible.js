// NO PODER LEER EL INVENTARIO NO ES «NO TIENES NADA» (2026-12-13).
//
// `_gqlGetInventory` devuelve null cuando ninguno de los dos hashes contesta. Hasta 1.3.43
// `fetchInventoryProgress` lo trataba como un inventario vacio:
//   A. al cargar, daba el inventario por leido y apagaba el aviso de «Sin inventario», que
//      existe justo para ese caso: el panel se quedaba sin ✓ ni 🎁 y sin decir por que;
//   B. en la relectura tras reclamar, borraba lo reclamado de la lectura anterior y el
//      tramo ya cobrado perdia su ✓.
// Ahora se conserva la lectura anterior; si no habia ninguna, el aviso lo sigue diciendo.
//
// El arnes no ejercitaba ese camino: un `gql` sin payload deja la peticion colgada, que es
// el caso del temporizador, no el de «contesto con errores». Aqui los dos hashes contestan
// `PersistedQueryNotFound`, que es lo que Twitch devuelve al retirar uno.
//
// CONTROL NEGATIVO (sin tocar el fichero del repo):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-inventario-ilegible.js
//     -> 2 en rojo (2026-12-13): el aviso se apaga, y el tramo cobrado vuelve a «🎁 (1 h)».
const { run } = require('./harness');

const CAMP = 'f00dbabe-7777-4c2a-9a01-000000000007';
const DROP = 'drop-cobrado-1';
const BENE = 'bene-cobrado-1';
const NOMBRE = 'Casco de prueba';
const AYER = new Date(Date.now() - 86400e3).toISOString();
const MAÑANA = new Date(Date.now() + 86400e3).toISOString();

const dashboard = [{
    data: {
        currentUser: {
            id: '1', login: 'prueba',
            dropCampaigns: [{
                id: CAMP, name: 'Temporada de prueba', status: 'ACTIVE',
                startAt: AYER, endAt: MAÑANA,
                game: { id: '30921', displayName: 'Rocket League',
                        boxArtURL: 'https://static-cdn.jtvnw.net/ttv-boxart/30921-{width}x{height}.jpg' },
                owner: { id: '9', name: 'Epic Games', login: 'epicgames' }
            }]
        },
        rewardCampaignsAvailableToUser: []
    }
}];
const beneficio = { id: BENE, name: NOMBRE, distributionType: 'DIRECT_ENTITLEMENT',
                    imageAssetURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/x.png' };
const detalles = [{
    data: { user: { dropCampaign: { id: CAMP, timeBasedDrops: [{
        id: DROP, name: NOMBRE, requiredMinutesWatched: 60, benefitEdges: [{ benefit: beneficio }]
    }] } } }
}];
// El tramo, cumplido y RECLAMADO: el chip va con ✓ y tachado.
const inventarioBueno = [{
    data: { currentUser: { inventory: {
        dropCampaignsInProgress: [{
            id: CAMP, name: 'Temporada de prueba', status: 'ACTIVE',
            game: { id: '30921', displayName: 'Rocket League' },
            timeBasedDrops: [{
                id: DROP, name: NOMBRE, requiredMinutesWatched: 60,
                benefitEdges: [{ benefit: beneficio }],
                self: { currentMinutesWatched: 60, isClaimed: true }
            }]
        }],
        gameEventDrops: [],
        earnedDropRewards: { edges: [] }
    } } }
}];
const PQNF = [{ errors: [{ message: 'PersistedQueryNotFound' }] }];

function chipDelTramo(w) {
    const card = Array.from(w.document.querySelectorAll('#twitch-drops-active-pane [data-notif-title]'))
        .find(c => /rocket league/i.test(c.getAttribute('data-notif-title') || ''));
    if (!card) return null;
    for (const chip of card.querySelectorAll('.drop-api-names > span')) {
        const premio = Array.from(chip.querySelectorAll('span')).find(sp => (sp.textContent || '').trim() === NOMBRE);
        if (premio) return {
            texto: (chip.textContent || '').replace(/\s+/g, ' ').trim(),
            tachado: premio.style.textDecoration === 'line-through'
        };
    }
    return null;
}
const avisoVisible = (w) => {
    const el = w.document.getElementById('twitch-drops-inventory-warning');
    return !!el && el.style.display !== 'none';
};
const espera = (w, ms) => new Promise(res => w.setTimeout(res, ms));
const reclamarPorGql = (w) => w.fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    body: JSON.stringify([{ operationName: 'DropsPage_ClaimDropRewards',
        variables: { input: { dropInstanceID: '1#' + CAMP + '#' + DROP } } }])
});

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };

(async () => {
    console.log('\n=== A. el inventario no se puede leer al cargar ===');
    {
        const r = await run({
            cargaUnica: true, waitMs: 10000, ocultarCerrados: false, keywords: ['rocket league'],
            gql: { ViewerDropsDashboard: dashboard, DropCampaignDetails: detalles, Inventory: PQNF }
        });
        const consultas = r.pedidas.filter(op => op === 'Inventory').length;
        comprobar(consultas >= 2, 'se probaron los dos hashes — ' + consultas + ' consultas');
        comprobar(avisoVisible(r.w), 'a los 10 s el aviso de «Sin inventario» sigue a la vista');
    }

    console.log('\n=== B. la relectura tras reclamar falla ===');
    {
        let llamadas = 0;
        const r = await run({
            cargaUnica: true, waitMs: 8000, ocultarCerrados: false, keywords: ['rocket league'],
            gql: {
                ViewerDropsDashboard: dashboard, DropCampaignDetails: detalles,
                // La primera lectura contesta; las siguientes, con el hash ya retirado.
                Inventory: () => (++llamadas === 1 ? inventarioBueno : PQNF),
                DropsPage_ClaimDropRewards: [{ data: { claimDropRewards: { status: 'ELIGIBLE_FOR_ALL', dropID: DROP } } }]
            }
        });
        const antes = chipDelTramo(r.w);
        comprobar(!!antes && antes.tachado && /✓/.test(antes.texto),
            'tras la primera lectura: ✓ y tachado (control) — ' + (antes && antes.texto));
        comprobar(!avisoVisible(r.w), 'y sin el aviso de «Sin inventario» (control)');
        await reclamarPorGql(r.w);
        await espera(r.w, 3000);
        comprobar(llamadas >= 2, 'hubo relectura — ' + llamadas + ' consultas de inventario');
        const despues = chipDelTramo(r.w);
        comprobar(!!despues && despues.tachado && /✓/.test(despues.texto) && !/🎁/.test(despues.texto),
            'con la relectura fallida conserva el ✓ — ' + (despues && despues.texto));
    }

    console.log(fallos === 0 ? '\nTODO EN VERDE' : '\n' + fallos + ' COMPROBACIONES EN ROJO');
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
