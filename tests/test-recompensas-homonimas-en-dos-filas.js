// DOS CAMPAÑAS DE RECOMPENSAS CON EL MISMO NOMBRE, EN DOS FILAS: UNA TARJETA, NO DOS.
//
// Reportado el 2026-12-01 con captura: el panel enseñaba DOS tarjetas «Fallout 76: World
// Pets» identicas, cada una con los dos premios («World Pets Sub Drops (sub)» y «World Pets
// Watch Drops 1 (1 h)»). En la pagina habia, ademas, dos filas con ese titulo, y las dos con
// «⏱ 1h».
//
// No es un duplicado de Twitch: son dos campañas de verdad (leidas ese dia de la cache de
// Apollo de la pagina), del mismo juego, con el mismo nombre y las mismas fechas:
//     f7c29de9-627f-40d6-99a6-dc08f9011f8b  World Pets Watch Drops 1  minuteWatchedGoal 60
//     cb3735f2-9f18-4a14-a3b1-b3727e41f96e  World Pets Sub Drops      subsGoal 1
// y la pagina pinta UNA FILA POR CAMPAÑA (fixture-campanas-recompensas-homonimas.html, del
// mismo dia).
//
// Tres sintomas de la misma causa —que el nombre no separa a las dos—:
//   1. cada fila hacia su tarjeta, y como todo lo de la tarjeta se busca por titulo y la
//      API junta las homonimas en una entrada, las dos salian iguales;
//   2. la marca de la pagina se calculaba con esa entrada entera, asi que la fila de la sub
//      decia «⏱ 1h», que es lo que pide la otra;
//   3. el enlace de categoria de las DOS filas se llevaba el id de la primera campaña.
//
// El CONTROL POSITIVO es la fila de 60 min, que tiene que seguir con su «⏱ 1h» y su id: sin
// el, «la fila de la sub ya no dice 1 h» se cumpliria tambien quitando todas las marcas.
//
// Control negativo (tiene que salir en ROJO con el codigo publicado):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-recompensas-homonimas-en-dos-filas.js
const { run, readFixture } = require('./harness');

const ID_HORA = 'f7c29de9-627f-40d6-99a6-dc08f9011f8b';
const ID_SUB = 'cb3735f2-9f18-4a14-a3b1-b3727e41f96e';

const JUEGO = {
    id: '506246', slug: 'fallout-76', displayName: 'Fallout 76',
    boxArtURL: 'https://static-cdn.jtvnw.net/ttv-boxart/506246-120x160.jpg', __typename: 'Game'
};

// La forma de `rewardCampaignsAvailableToUser`, con los datos de ese dia. El cierre va a
// 2099 para que el test no caduque: el de verdad es el 28 de diciembre.
const campaña = (id, premioId, premio, minutos, subs) => ({
    id, name: 'Fallout 76: World Pets', brand: '',
    startsAt: '2026-12-01T17:00:00Z', endsAt: '2099-12-28T16:59:59.999Z',
    status: 'UNKNOWN', isSitewide: false, game: JUEGO,
    unlockRequirements: { subsGoal: subs, minuteWatchedGoal: minutos },
    image: { image1xURL: '' },
    rewards: [{ id: premioId, name: premio }],
    rewardGroups: [{
        id: 'g-' + premioId,
        unlockRequirements: { subsGoal: subs, minuteWatchedGoal: minutos, turboSubsGoal: 0, eventTriggerGoal: 0 },
        rewards: [{ id: premioId, name: premio }]
    }],
    __typename: 'RewardCampaign'
});

const dashboard = [{
    data: {
        currentUser: { id: '1', login: 'prueba', dropCampaigns: [] },
        rewardCampaignsAvailableToUser: [
            campaña(ID_HORA, '8f15122a-edd7-11f1-a130-0a58a9feac02', 'World Pets Watch Drops 1', 60, 0),
            campaña(ID_SUB, '7ac86b73-ed05-11f1-9c79-0a58a9feac02', 'World Pets Sub Drops', 0, 1)
        ]
    }
}];

const inventory = [{
    data: { currentUser: { inventory: {
        dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] }
    } } }
}];

let fallos = 0;
const comprobar = (ok, msg, extra) => {
    console.log((ok ? '  ok    ' : '  FALLA ') + msg + (ok || extra === undefined ? '' : ` -> ${JSON.stringify(extra)}`));
    if (!ok) fallos++;
};

(async () => {
    const r = await run({
        url: 'https://www.twitch.tv/drops/campaigns',
        dump: readFixture('fixture-campanas-recompensas-homonimas.html'),
        keywords: ['fallout'],
        gql: { ViewerDropsDashboard: dashboard, Inventory: inventory },
        waitMs: 14000
    });
    const d = r.w.document;

    // 1. UNA tarjeta, con los dos premios.
    const tarjetas = r.chips.filter(c => c.titulo === 'Fallout 76: World Pets');
    console.log('  tarjetas:', JSON.stringify(r.chips.map(c => [c.titulo, c.badges.map(b => b.texto)])));
    comprobar(tarjetas.length === 1, 'el panel enseña UNA tarjeta «Fallout 76: World Pets», no dos', tarjetas.length);
    const texto = (tarjetas[0] ? tarjetas[0].badges.map(b => b.texto) : []).join(' | ');
    comprobar(/World Pets Watch Drops 1/.test(texto) && /World Pets Sub Drops/.test(texto),
        'y lleva los premios de las DOS campañas', texto);

    // Las dos filas de la pagina siguen marcadas: lo que sobraba era la tarjeta, no la fila.
    const filas = [...d.querySelectorAll('div.accordion-header')];
    comprobar(filas.length === 2 && filas.every(f => /^drop-match-/.test(f.id || '')),
        'las DOS filas de la pagina siguen marcadas', filas.map(f => f.id));

    // 2. La marca de cada fila habla de SU campaña.
    const marcaDe = (fila) => {
        const m = [...fila.querySelectorAll('.twitch-drop-page-mark')].map(x => (x.textContent || '').trim());
        return m.join(' ');
    };
    const [filaHora, filaSub] = filas;
    console.log('  marcas:', JSON.stringify(filas.map(marcaDe)));
    comprobar(!!filaHora && /⏱\s*1h/.test(marcaDe(filaHora)),
        'CONTROL: la fila de 60 min sigue diciendo «⏱ 1h»', filaHora && marcaDe(filaHora));
    comprobar(!!filaSub && !/⏱/.test(marcaDe(filaSub)),
        'y la de la sub ya no: no pide tiempo de visionado', filaSub && marcaDe(filaSub));

    // 3. El enlace de categoria de cada fila lleva el id de SU campaña.
    const enlaceDe = (fila) => {
        let n = fila;
        while (n.parentElement && n.parentElement.querySelectorAll('div.accordion-header').length === 1) n = n.parentElement;
        const a = n.querySelector('a[href*="/directory/category/"]');
        return a ? a.getAttribute('href') : '';
    };
    console.log('  enlaces:', JSON.stringify(filas.map(enlaceDe)));
    comprobar(enlaceDe(filaHora) === '/directory/category/fallout-76?filter=drops&dropID=' + ID_HORA,
        'CONTROL: el enlace de la fila de 60 min lleva el id de la de 60 min', enlaceDe(filaHora));
    comprobar(enlaceDe(filaSub) === '/directory/category/fallout-76?filter=drops&dropID=' + ID_SUB,
        'y el de la fila de la sub, el de la sub (no el de la otra)', enlaceDe(filaSub));

    console.log(fallos ? `\n  FALLOS: ${fallos}` : '\n  TODO OK');
    process.exit(fallos ? 1 : 0);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
