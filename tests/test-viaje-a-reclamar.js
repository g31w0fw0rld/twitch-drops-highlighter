// DE CAMPAÑAS AL INVENTARIO A RECLAMAR, Y DE VUELTA.
//
// Pedido el 2026-12-01: «si en twitch esta activo auto reclamar y se esta en la pestaña de
// campañas, que se mueva a inventarios, reclame y de ahi vuelva a campañas». Los botones de
// reclamar solo existen en el inventario, asi que una pestaña que se queda en campañas —la
// que se deja abierta con el panel, y que se recarga sola cada 15 min— no cobraba nada.
//
// Lo que se simula y por que:
//   · las PESTAÑAS de la pagina son navegacion de SPA, asi que aqui un clic en
//     `[role=tablist] a[role=tab]` hace `history.pushState` —el que el script vigila— y
//     apunta la ruta pulsada;
//   · el RECLAMO es la mutacion `DropsPage_ClaimDropRewards`, que es por donde el script se
//     entera de verdad (el barrido del inventario esta probado aparte, y aqui el DOM del
//     inventario no existe: lo que se mide es el viaje, no el barrido).
//
// Casos:
//   A. con la casilla y un tramo ganado sin reclamar: va, reclama y vuelve, y deja apuntado
//      el tramo para no repetir el viaje;
//   B. si en el inventario no se cobra nada, vuelve igual (al tope de «nada que reclamar»);
//   C. CONTROL: el mismo tramo ya apuntado de un viaje anterior -> no viaja (sin esto, un
//      tramo que pide «Conectar» te sacaria de campañas en cada recarga);
//   D. CONTROL: sin la casilla -> no viaja;
//   E. CONTROL: un emote cumplido —Twitch lo concede solo, no hay boton— -> no viaja;
//   F. si a medio viaje te vas a otra ruta, no se te devuelve a campañas.
//
// Control negativo (tiene que salir en ROJO con el codigo publicado):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-viaje-a-reclamar.js
const { run } = require('./harness');

const CAMP = 'f00dbabe-7777-4c2a-9a01-000000000007';
const DROP = 'drop-viaje-1';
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

const beneficio = (tipo) => ({ id: 'bene-viaje-1', name: 'Casco de prueba', distributionType: tipo,
    imageAssetURL: 'https://static-cdn.jtvnw.net/twitch-quests-assets/REWARD/x.png' });

const detalles = (tipo) => [{
    data: { user: { dropCampaign: { id: CAMP, timeBasedDrops: [{
        id: DROP, name: 'Casco de prueba', requiredMinutesWatched: 60, benefitEdges: [{ benefit: beneficio(tipo) }]
    }] } } }
}];

// El tramo CUMPLIDO: 60 de 60. `estado.reclamado` cambia «en el servidor» al reclamar.
const inventario = (estado, tipo) => () => ([{
    data: { currentUser: { inventory: {
        dropCampaignsInProgress: [{
            id: CAMP, name: 'Temporada de prueba', status: 'ACTIVE',
            game: { id: '30921', displayName: 'Rocket League' },
            timeBasedDrops: [{
                id: DROP, name: 'Casco de prueba', requiredMinutesWatched: 60,
                benefitEdges: [{ benefit: beneficio(tipo) }],
                self: { currentMinutesWatched: 60, isClaimed: estado.reclamado }
            }]
        }],
        gameEventDrops: [],
        earnedDropRewards: { edges: [] }
    } } }
}]);

const respuestaReclamo = [{ data: { claimDropRewards: { status: 'ELIGIBLE_FOR_ALL', dropID: DROP } } }];

// La cabecera de /drops: las dos pestañas de verdad (`role=tab` dentro de la `tablist`) y,
// como en la pagina, un «inventario de Drops» suelto en un texto, que NO debe pulsarse.
const DOM = `
  <div role="tablist">
    <a role="tab" href="/drops/inventory">Inventario</a>
    <a role="tab" href="/drops/campaigns">Todas las campañas</a>
  </div>
  <p>Encuentra las recompensas en el <a class="tw-link" id="suelto" href="/drops/inventory">inventario de Drops</a></p>`;

let fallos = 0;
const comprobar = (ok, msg, extra) => {
    console.log((ok ? '  ok    ' : '  FALLA ') + msg + (ok || extra === undefined ? '' : ` -> ${JSON.stringify(extra)}`));
    if (!ok) fallos++;
};
const espera = (w, ms) => new Promise(res => w.setTimeout(res, ms));

// `reclamar`: si al llegar al inventario Twitch «cobra» (la mutacion). `salirA`: una ruta a
// la que el usuario se va a mitad de viaje.
async function viaje({ tipo = 'DIRECT_ENTITLEMENT', casilla = true, almacen = {}, reclamar = true, salirA = null, waitMs = 9000 }) {
    const estado = { reclamado: false };
    const pulsadas = [];
    const rutas = [];
    const r = await run({
        url: 'https://www.twitch.tv/drops/campaigns',
        dump: DOM,
        cargaUnica: true,
        keywords: ['rocket league'],
        ocultarCerrados: casilla,
        almacen,
        waitMs,
        gql: {
            ViewerDropsDashboard: dashboard,
            DropCampaignDetails: detalles(tipo),
            Inventory: inventario(estado, tipo),
            DropsPage_ClaimDropRewards: respuestaReclamo
        },
        preparar: (w) => {
            w.document.addEventListener('click', (e) => {
                const a = e.target && e.target.closest ? e.target.closest('a[href^="/drops/"]') : null;
                if (!a) return;
                e.preventDefault();
                const ruta = a.getAttribute('href');
                pulsadas.push((a.getAttribute('role') === 'tab' ? 'tab:' : 'suelto:') + ruta);
                w.history.pushState({}, '', ruta);
                rutas.push(w.location.pathname);
                if (ruta === '/drops/inventory') {
                    if (salirA) {
                        w.setTimeout(() => { w.history.pushState({}, '', salirA); rutas.push(w.location.pathname); }, 1000);
                    } else if (reclamar) {
                        w.setTimeout(() => {
                            estado.reclamado = true;
                            w.fetch('https://gql.twitch.tv/gql', {
                                method: 'POST',
                                body: JSON.stringify([{ operationName: 'DropsPage_ClaimDropRewards',
                                    variables: { input: { dropInstanceID: '1#' + CAMP + '#' + DROP } } }])
                            });
                        }, 1200);
                    }
                }
            }, true);
        }
    });
    return { r, pulsadas, rutas };
}

const hechosDe = (r) => {
    try { return JSON.parse(r.w.GM_getValue('twitch_drops_viajes_reclamo_hechos', '{}')); } catch (e) { return {}; }
};

(async () => {
    console.log('\n=== A. ganado sin reclamar: al inventario, reclama y vuelve ===');
    {
        const { r, pulsadas } = await viaje({});
        console.log('  pulsadas:', JSON.stringify(pulsadas), '| ruta final:', r.w.location.pathname);
        comprobar(pulsadas[0] === 'tab:/drops/inventory', 'va al inventario pulsando su PESTAÑA', pulsadas);
        comprobar(!pulsadas.some(p => p.startsWith('suelto:')), 'y no el enlace suelto de un texto', pulsadas);
        comprobar(pulsadas[1] === 'tab:/drops/campaigns' && pulsadas.length === 2,
            'tras reclamar vuelve a campañas, una sola vez', pulsadas);
        comprobar(r.w.location.pathname === '/drops/campaigns', 'y se queda en campañas', r.w.location.pathname);
        comprobar(!!hechosDe(r)[DROP], 'el tramo queda apuntado para no repetir el viaje', hechosDe(r));
    }

    console.log('\n=== B. en el inventario no se cobra nada: vuelve igual ===');
    {
        const { r, pulsadas } = await viaje({ reclamar: false, waitMs: 19000 });
        console.log('  pulsadas:', JSON.stringify(pulsadas), '| ruta final:', r.w.location.pathname);
        comprobar(pulsadas.join(',') === 'tab:/drops/inventory,tab:/drops/campaigns',
            'va y, sin reclamo a la vista, vuelve a campañas', pulsadas);
    }

    console.log('\n=== C. CONTROL: el mismo tramo, ya apuntado de un viaje anterior ===');
    {
        const almacen = { twitch_drops_viajes_reclamo_hechos: JSON.stringify({ [DROP]: Date.now() - 3600e3 }) };
        const { r, pulsadas } = await viaje({ almacen });
        comprobar(pulsadas.length === 0 && r.w.location.pathname === '/drops/campaigns',
            'no viaja: ese tramo ya tuvo su viaje', pulsadas);
    }

    console.log('\n=== D. CONTROL: sin la casilla ===');
    {
        const { r, pulsadas } = await viaje({ casilla: false });
        comprobar(pulsadas.length === 0 && r.w.location.pathname === '/drops/campaigns',
            'no viaja: sin la casilla el script no reclama', pulsadas);
    }

    console.log('\n=== E. CONTROL: un emote cumplido (Twitch lo concede solo) ===');
    {
        const { r, pulsadas } = await viaje({ tipo: 'EMOTE' });
        comprobar(pulsadas.length === 0 && r.w.location.pathname === '/drops/campaigns',
            'no viaja: no hay boton que pulsar', pulsadas);
    }

    console.log('\n=== F. te vas a otra parte a medio viaje ===');
    {
        const { r, pulsadas, rutas } = await viaje({ salirA: '/directory', waitMs: 19000 });
        console.log('  pulsadas:', JSON.stringify(pulsadas), '| rutas:', JSON.stringify(rutas));
        comprobar(pulsadas.join(',') === 'tab:/drops/inventory', 'solo la ida: no se te arrastra de vuelta', pulsadas);
        comprobar(r.w.location.pathname === '/directory', 'y te quedas donde fuiste', r.w.location.pathname);
    }

    console.log(fallos ? `\n  FALLOS: ${fallos}` : '\n  TODO OK');
    process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
