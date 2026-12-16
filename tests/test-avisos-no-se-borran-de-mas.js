// LOS AVISOS DE UNA CAMPAÑA QUE SIGUE CASANDO NO SE BORRAN (2026-12-13).
//
// Dos caminos borraban el aviso guardado de una campaña viva, y en los dos la siguiente
// lectura de la API la tomaba por NUEVA: 🔔, «(N)» en el titulo y pitido.
//
//   A. Borrar una keyword desde su chip. Hasta 1.3.43 se borraban los avisos cuyo titulo
//      contenia la palabra quitada, aunque otra keyword siguiera casando: con «lego» y
//      «batman», quitar «lego» se llevaba el de «LEGO Batman». Ahora se purga con la lista
//      que queda, como al editarlas en bloque.
//   B. La poda de 60 dias. La marca de tiempo solo se mueve cuando la campaña cambia o la
//      marcas como vista, y hay campañas de mas de 60 dias: se podaba viva. Ahora la edad
//      solo poda lo que la API ya no lista.
//
// El nombre del juego es el de una campaña real del volcado de campañas
// (fixture-campanas-acordeon-expandido.html); los payloads de GQL son sinteticos.
//
// CONTROL NEGATIVO (sin tocar el fichero del repo):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-avisos-no-se-borran-de-mas.js
//     -> 3 en rojo (2026-12-13): quitar «lego» se lleva el aviso de LEGO Batman, y la poda
//        lo tira y la API lo vuelve a crear como nuevo, sin ver y con fecha de hoy.
const { run } = require('./harness');

const AYER = new Date(Date.now() - 86400e3).toISOString();
const MAÑANA = new Date(Date.now() + 86400e3).toISOString();
const DIA = 86400e3;

const CAMPAÑAS = [
    { id: 'f00dbabe-8888-4c2a-9a01-000000000008', juego: 'LEGO Batman: Legacy of the Dark Knight', gid: '1', premio: 'Capa de prueba' },
    { id: 'f00dbabe-9999-4c2a-9a01-000000000009', juego: 'Rocket League', gid: '30921', premio: 'Casco de prueba' }
];
const dashboard = [{
    data: {
        currentUser: {
            id: '1', login: 'prueba',
            dropCampaigns: CAMPAÑAS.map(c => ({
                id: c.id, name: 'Temporada de prueba', status: 'ACTIVE', startAt: AYER, endAt: MAÑANA,
                game: { id: c.gid, displayName: c.juego },
                owner: { id: '9', name: 'Editor', login: 'editor' }
            }))
        },
        rewardCampaignsAvailableToUser: []
    }
}];
const detalles = (cuerpo) => {
    const id = cuerpo && cuerpo[0] && cuerpo[0].variables && cuerpo[0].variables.dropID;
    const c = CAMPAÑAS.find(x => x.id === id) || CAMPAÑAS[0];
    return [{ data: { user: { dropCampaign: { id: c.id, timeBasedDrops: [{
        id: 'drop-' + c.gid, name: c.premio, requiredMinutesWatched: 60,
        benefitEdges: [{ benefit: { id: 'bene-' + c.gid, name: c.premio, distributionType: 'DIRECT_ENTITLEMENT' } }]
    }] } } } }];
};
const inventario = [{
    data: { currentUser: { inventory: { dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] } } } }
}];
const KEYWORDS = ['lego', 'batman', 'rocket league'];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };
const espera = (w, ms) => new Promise(res => w.setTimeout(res, ms));
const clic = (w, n) => n.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
const lista = (w, clave) => { try { return JSON.parse(w.GM_getValue(clave, '[]')) || []; } catch (e) { return []; } };
const avisos = (w) => lista(w, 'twitch_drop_notifications');
const avisoDe = (w, re) => avisos(w).find(n => re.test(n.title || ''));
// El chip de la keyword en el panel, no las etiquetas de keyword de cada tarjeta.
const chipDe = (w, kw) => Array.from(w.document.querySelectorAll('#twitch-drops-panel span'))
    .find(s => !s.closest('[data-notif-title]') && (s.textContent || '').trim() === kw);
const botonDelModal = (w, ...textos) => Array.from(w.document.querySelectorAll('button'))
    .filter(b => !b.closest('#twitch-drops-panel'))
    .find(b => textos.includes((b.textContent || '').trim()));
async function borrarChip(w, kw) {
    const chip = chipDe(w, kw);
    if (!chip) return false;
    clic(w, chip);
    await espera(w, 300);
    // «Sí» con tilde desde 2026-12-13; «Si» para la copia anterior (TW_SCRIPT).
    const si = botonDelModal(w, 'Sí', 'Si');
    if (!si) return false;
    clic(w, si);
    await espera(w, 500);
    return true;
}
const arrancar = (almacen = {}) => run({
    cargaUnica: true, waitMs: 9000, ocultarCerrados: false, keywords: KEYWORDS, almacen,
    gql: { ViewerDropsDashboard: dashboard, DropCampaignDetails: detalles, Inventory: inventario }
});

(async () => {
    console.log('\n=== A. borrar «lego» con «batman» todavia en la lista ===');
    const r = await arrancar();
    const w = r.w;
    const lego = avisoDe(w, /lego/i), rocket = avisoDe(w, /rocket/i);
    comprobar(!!lego && !!rocket, 'hay aviso de las dos campañas — ' + JSON.stringify(avisos(w).map(n => n.title)));
    // Copias para B, tomadas antes de borrar nada.
    const legoGuardado = lego && JSON.parse(JSON.stringify(lego));
    const rocketGuardado = rocket && JSON.parse(JSON.stringify(rocket));

    comprobar(await borrarChip(w, 'lego'), 'se borra el chip «lego» y se confirma');
    comprobar(JSON.stringify(lista(w, 'twitch_drop_keywords')) === JSON.stringify(['batman', 'rocket league']),
        'la keyword se quita — ' + JSON.stringify(lista(w, 'twitch_drop_keywords')));
    comprobar(!!avisoDe(w, /lego/i), 'el aviso de «LEGO Batman» sigue: «batman» todavia casa');

    comprobar(await borrarChip(w, 'rocket league'), 'se borra el chip «rocket league» y se confirma');
    comprobar(!avisoDe(w, /rocket/i), 'el de Rocket League si se va: ya no casa con ninguna (control)');
    comprobar(!!avisoDe(w, /lego/i), 'y el de LEGO Batman sigue');

    console.log('\n=== B. la poda de 60 dias y una campaña que sigue viva ===');
    if (!legoGuardado || !rocketGuardado) {
        comprobar(false, 'sin los avisos de A no hay con que sembrar B');
    } else {
        const hace70 = Date.now() - 70 * DIA;
        const sembrados = [
            // Vista y sin cambios, pero tocada por ultima vez hace 70 dias.
            Object.assign({}, legoGuardado, { seen: true, changed: false, createdAt: hace70, updatedAt: hace70 }),
            // Con la foto cambiada: obliga a guardar, y guardar es lo que deja ver la poda.
            Object.assign({}, rocketGuardado, { dataSnapshot: 'foto-anterior' }),
            // Una campaña que la API ya no lista, igual de vieja: esta SI se poda.
            { id: 'api-cerrada', title: 'Juego cerrado de prueba', key: 'Juego cerrado de prueba|api',
              dataSnapshot: '', seen: false, changed: true, createdAt: hace70, updatedAt: hace70 }
        ];
        const r2 = await arrancar({ twitch_drop_notifications: JSON.stringify(sembrados) });
        const w2 = r2.w;
        const lego2 = avisoDe(w2, /lego/i);
        console.log('  guardados:', JSON.stringify(avisos(w2).map(n => ({ t: n.title, visto: n.seen, edadDias: Math.round((Date.now() - n.createdAt) / DIA) }))));
        comprobar(!!avisoDe(w2, /rocket/i) && avisoDe(w2, /rocket/i).changed === true,
            'el cambio de Rocket League se guardo (sin esto lo de abajo no probaria nada)');
        comprobar(!avisoDe(w2, /cerrado de prueba/i), 'el aviso viejo de una campaña que ya no esta se poda (control)');
        comprobar(!!lego2 && lego2.createdAt === hace70 && lego2.seen === true,
            'el de LEGO Batman, viva, se conserva tal cual: visto y con su fecha');
    }

    console.log(fallos === 0 ? '\nTODO EN VERDE' : '\n' + fallos + ' COMPROBACIONES EN ROJO');
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
