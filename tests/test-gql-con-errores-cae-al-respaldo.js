// UNA RESPUESTA DE GQL CON ERRORES Y SIN DATOS ES UN FALLO, NO UNA LISTA VACIA (2026-12-13).
//
// Cuando Twitch retira el hash de una persisted query contesta 200 con
// `[{ errors: [{ message: 'PersistedQueryNotFound' }] }]`. Hasta 1.3.43 `_gqlRequest`
// devolvia eso tal cual, `dropCampaigns` salia undefined y el panel decia «No se
// encontraron campañas» sin pasar nunca por el respaldo de dropsalerts.com, que es para
// eso. Lo mismo con un HTTP 500. Ahora las dos cosas lanzan.
//
// Y si tampoco contesta el respaldo, el panel dice que no tiene datos en vez de afirmar que
// no hay campañas. La ultima respuesta buena del respaldo se guarda 5 minutos: con GQL caido,
// editar una keyword recarga la pagina y la segunda peticion se comia el 429 de dropsalerts
// (una por IP cada 5 min).
//
// El fixture es la respuesta REAL de dropsalerts del 2026-12-11 (ver
// test-api-publica-dropsalerts.js). El error de GQL es el texto que Twitch devuelve.
//
// CONTROL NEGATIVO (sin tocar el fichero del repo):
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-gql-con-errores-cae-al-respaldo.js
//     -> 11 en rojo (2026-12-13): no cae al respaldo y escribe «No se encontraron campanas».
// Con 1.3.43 el «no pide» de D pasa por construccion —ese codigo nunca llegaba al
// respaldo—, asi que la cache tiene su propio control, una copia que no la lee:
//   sed 's/Date.now() - c.t < PUBLIC_API_CACHE_MS/false/' \
//     twitch-drops-highlighter.user.js > /tmp/sin-cache.js
//   TW_SCRIPT=/tmp/sin-cache.js node tests/test-gql-con-errores-cae-al-respaldo.js
//     -> 2 en rojo: pide a dropsalerts teniendo la respuesta de hace 1 min.
const fs = require('fs');
const path = require('path');
const { run } = require('./harness');

const RESPUESTA = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture-api-publica-dropsalerts.json'), 'utf8'));
const URL_PUBLICA = 'https://dropsalerts.com/api/twitch/drops';
const dia = 864e5, ahora = Date.now(), iso = ms => new Date(ms).toISOString();
for (const g of RESPUESTA.games) {
    for (const c of g.rewards) {
        const empieza = c.status === 'UPCOMING' ? ahora + dia : ahora - dia;
        c.startAt = iso(empieza);
        c.endAt = iso(empieza + 7 * dia);
    }
}
const inventory = [{
    data: { currentUser: { inventory: { dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] } } } }
}];
const PQNF = [{ errors: [{ message: 'PersistedQueryNotFound' }], extensions: { durationMilliseconds: 1 } }];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };

// `dashboard`: 'pqnf' | 'http500'. `publica`: 'ok' | '429'. `almacen`: lo guardado antes.
async function correr({ dashboard, publica, almacen = {} }) {
    const fuera = [];
    const avisos = [];
    const r = await run({
        waitMs: 9000, cargaUnica: true, almacen,
        keywords: ['overwatch', 'stonestorm'],
        gql: {
            ViewerDropsDashboard: dashboard === 'pqnf' ? PQNF : [{ data: null }],
            Inventory: inventory
        },
        preparar: (w) => {
            const realWarn = w.console.warn.bind(w.console);
            w.console.warn = (...a) => { avisos.push(a.map(String).join(' ')); return realWarn(...a); };
            const delArnes = w.fetch;
            w.fetch = (u, opts) => {
                const url = typeof u === 'string' ? u : (u && u.url) || '';
                if (!/^https:\/\/gql\.twitch\.tv\//.test(url)) {
                    fuera.push(url);
                    if (url === URL_PUBLICA && publica === 'ok') {
                        return Promise.resolve({ ok: true, status: 200, json: async () => RESPUESTA });
                    }
                    if (url === URL_PUBLICA) {
                        return Promise.resolve({ ok: false, status: 429, json: async () => ({}) });
                    }
                    return new Promise(() => {});
                }
                // El 500 se finge aqui: el arnes contesta siempre `ok: true`.
                let op = '';
                try { op = JSON.parse(opts.body)[0].operationName; } catch (e) { /* siembra */ }
                if (dashboard === 'http500' && op === 'ViewerDropsDashboard') {
                    return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
                }
                return delArnes(u, opts);
            };
        }
    });
    const doc = r.w.document;
    const aviso = doc.getElementById('twitch-drops-api-warning');
    return {
        r, fuera, avisos,
        overwatch: r.chips.some(c => /overwatch/i.test(c.titulo || '')),
        avisoVisible: !!aviso && aviso.style.display !== 'none',
        // La pestaña de activos, que es donde se escribe el «No se encontraron campañas».
        textoPanel: (doc.getElementById('twitch-drops-active-pane') || {}).textContent || '',
        textoAviso: aviso ? aviso.textContent : ''
    };
}

(async () => {
    console.log('\n=== A. PersistedQueryNotFound ===');
    {
        const x = await correr({ dashboard: 'pqnf', publica: 'ok' });
        console.log('  fuera de GQL:', JSON.stringify(x.fuera));
        comprobar(x.fuera.includes(URL_PUBLICA), 'cae al respaldo de dropsalerts');
        comprobar(x.overwatch, 'y el panel se llena con el (Overwatch)');
        comprobar(x.avisos.some(a => /ViewerDropsDashboard/.test(a) && /PersistedQueryNotFound/.test(a)),
            'avisa en consola nombrando la operacion y el error');
        comprobar(!x.avisoVisible, 'sin el aviso de «sin datos», porque si los hay (control)');
        const guardada = x.r.w.GM_getValue('twitch_drops_api_publica', null);
        comprobar(!!guardada, 'y guarda la respuesta del respaldo');
    }

    console.log('\n=== B. HTTP 500 ===');
    {
        const x = await correr({ dashboard: 'http500', publica: 'ok' });
        comprobar(x.fuera.includes(URL_PUBLICA), 'cae al respaldo de dropsalerts');
        comprobar(x.overwatch, 'y el panel se llena con el (Overwatch)');
    }

    console.log('\n=== C. no contesta nadie ===');
    {
        const x = await correr({ dashboard: 'pqnf', publica: '429' });
        comprobar(x.fuera.includes(URL_PUBLICA), 'intento el respaldo');
        comprobar(x.avisoVisible && /Sin datos/.test(x.textoAviso),
            'el panel avisa de que no tiene datos — ' + JSON.stringify(x.textoAviso.slice(0, 40)));
        comprobar(!/No se encontraron campa/i.test(x.textoPanel),
            'y no dice «No se encontraron campañas» — ' + JSON.stringify(x.textoPanel.slice(0, 80)));
    }

    console.log('\n=== D. la respuesta guardada hace 1 min no se vuelve a pedir ===');
    {
        const games = RESPUESTA.games;
        const reciente = JSON.stringify({ t: Date.now() - 60e3, games });
        const x = await correr({ dashboard: 'pqnf', publica: '429', almacen: { twitch_drops_api_publica: reciente } });
        comprobar(!x.fuera.includes(URL_PUBLICA), 'no pide a dropsalerts — ' + JSON.stringify(x.fuera));
        comprobar(x.overwatch, 'y el panel se llena con la guardada (Overwatch)');

        const vieja = JSON.stringify({ t: Date.now() - 10 * 60e3, games });
        const y = await correr({ dashboard: 'pqnf', publica: 'ok', almacen: { twitch_drops_api_publica: vieja } });
        comprobar(y.fuera.includes(URL_PUBLICA), 'la de hace 10 min si se vuelve a pedir (control)');
    }

    console.log(fallos === 0 ? '\nTODO EN VERDE' : '\n' + fallos + ' COMPROBACIONES EN ROJO');
    process.exit(fallos === 0 ? 0 : 1);
})().catch(e => { console.error('FALLO', e); process.exit(1); });
