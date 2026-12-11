// EL RESPALDO DE LA API PUBLICA, CON LA RESPUESTA DE dropsalerts.com.
//
// Cuando la consulta a GQL falla, el panel se llena de la API publica de SunkwiBOT
// (github.com/SunkwiBOT/twitch-drops-api). Se mudo: el host viejo,
// twitch-drops-api.sunkwi.com, se apaga el 2027-05-05 (cabecera `Sunset`, y su
// `Link: rel="successor-version"` apunta a dropsalerts.com/api/twitch/drops). La ruta
// nueva cambia dos cosas que rompen el codigo viejo EN SILENCIO:
//
//   1. Ya no devuelve una lista sino { games, refreshedAt, rateLimit }. El codigo viejo
//      hacia `if (!Array.isArray(allDrops)) return;` y se quedaba sin nada, sin error.
//   2. Trae tambien las campañas anunciadas (status UPCOMING). Medido el 2026-12-11:
//      16 de 171. Sin filtrarlas, un juego que aun no ha empezado sale en el panel como
//      si se pudiera ganar algo ya: Path of Exile 2 es la comprobacion que lo distingue.
//      Stonestorm, con la semana 4 en curso y la 5 anunciada con los MISMOS seis cofres,
//      NO lo distingue: el panel junta los tramos por nombre y salen 6 chips con filtro y
//      sin el (medido con el control de abajo). Se queda como caso de juego mixto, no
//      como prueba del filtro.
//
// El fixture (`fixture-api-publica-dropsalerts.json`) es la respuesta REAL del
// 2026-12-11, recortada a tres juegos y sin `liveChannels`, que es dato en vivo y aqui
// no pinta nada. Las fechas se reescriben al arrancar, relativas a ahora, para que el
// test no caduque: lo que decide es el `status` que trae cada campaña.
//
// Controles negativos (2026-12-11), los dos con una copia y sin tocar el fichero:
//   git show HEAD:twitch-drops-highlighter.user.js > /tmp/pub.js
//   TW_SCRIPT=/tmp/pub.js node tests/test-api-publica-dropsalerts.js
//     -> 7 en rojo: pide el host viejo y el panel no pinta nada
//   grep -v "if (_campaignStatus(reward) !== 'active') continue;" \
//     twitch-drops-highlighter.user.js > /tmp/sin-filtro.js
//   TW_SCRIPT=/tmp/sin-filtro.js node tests/test-api-publica-dropsalerts.js
//     -> 1 en rojo: sale Path of Exile 2
const fs = require('fs');
const path = require('path');
const { run } = require('./harness');

const RESPUESTA = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture-api-publica-dropsalerts.json'), 'utf8'));
const URL_NUEVA = 'https://dropsalerts.com/api/twitch/drops';

const dia = 864e5, ahora = Date.now(), iso = ms => new Date(ms).toISOString();
for (const g of RESPUESTA.games) {
    for (const c of g.rewards) {
        const empieza = c.status === 'UPCOMING' ? ahora + dia : ahora - dia;
        c.startAt = iso(empieza);
        c.endAt = iso(empieza + 7 * dia);
    }
}

// Inventario vacio: lo que se mide aqui es el panel que llena la API, no el cruce con
// lo que ya tienes.
const inventory = [{
    data: { currentUser: { inventory: { dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] } } } }
}];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok   ' : '  FALLA') + ' ' + msg); if (!ok) fallos++; };

(async () => {
    const pedidasFuera = [];
    const r = await run({
        waitMs: 9000,
        keywords: ['overwatch', 'path of exile', 'stonestorm'],
        gql: {
            // Que GQL falle es lo que hace entrar al respaldo. Lanzar desde aqui es lo
            // que ve el script cuando la peticion revienta.
            ViewerDropsDashboard: () => { throw new Error('GQL caido a proposito'); },
            Inventory: inventory
        },
        // Lo que no va a gql.twitch.tv lo contesta este envoltorio, y apunta la URL: el
        // arnes solo sabe de consultas GQL y dejaria la peticion colgada para siempre.
        preparar: (w) => {
            const delArnes = w.fetch;
            w.fetch = (u, opts) => {
                const url = typeof u === 'string' ? u : (u && u.url) || '';
                if (!/^https:\/\/gql\.twitch\.tv\//.test(url)) {
                    pedidasFuera.push(url);
                    if (url === URL_NUEVA) {
                        return Promise.resolve({ ok: true, status: 200, json: async () => RESPUESTA });
                    }
                    return new Promise(() => {});
                }
                return delArnes(u, opts);
            };
        }
    });

    console.log('  peticiones fuera de GQL:', JSON.stringify(pedidasFuera));
    comprobar(pedidasFuera.includes(URL_NUEVA), 'el respaldo pide ' + URL_NUEVA);
    comprobar(!pedidasFuera.some(u => /twitch-drops-api\.sunkwi\.com/.test(u)), 'ya no pide el host viejo, que se apaga el 2027-05-05');

    const tarjeta = (re) => r.chips.find(c => re.test(c.titulo || ''));
    for (const c of r.chips) console.log('  tarjeta:', JSON.stringify(c.titulo), '->', c.badges.length, 'chips:', c.badges.map(b => b.texto).join(' | '));

    const ow = tarjeta(/overwatch/i);
    comprobar(!!ow, 'Overwatch (campaña activa) sale en el panel');
    comprobar(!!ow && ow.badges.length === 5, 'Overwatch trae sus 5 tramos (salen ' + (ow ? ow.badges.length : '-') + ')');
    comprobar(!!ow && ow.badges.some(b => /Pachiqueen Avatar/.test(b.texto)), 'con el nombre de la recompensa tal como viene en benefitEdges');

    const ss = tarjeta(/stonestorm/i);
    comprobar(!!ss, 'Stonestorm (semana 4 activa) sale en el panel');
    comprobar(!!ss && ss.badges.length === 6, 'Stonestorm trae los 6 tramos de la semana en curso (salen ' + (ss ? ss.badges.length : '-') + ')');

    comprobar(!tarjeta(/path of exile/i), 'Path of Exile 2, que solo tiene una campaña anunciada, NO sale');

    console.log(fallos === 0 ? '\nTODO EN VERDE' : '\n' + fallos + ' COMPROBACIONES EN ROJO');
    process.exit(fallos === 0 ? 0 : 1);
})();
