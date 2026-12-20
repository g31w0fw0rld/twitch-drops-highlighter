// EL FILTRO ⭐ Y «LO MÁS BARATO» SOLO POR TIEMPO (pedido el 2026-12-17).
//
// Un tramo que se desbloquea con suscripciones llega con `requiredMinutesWatched` 0, y
// el orden por lo más barato lo leía como «ya ganado, solo falta pulsar»: una campaña de
// solo subs subía la primera, por delante de lo que de verdad se saca con un rato. El
// arreglo cuenta solo los tramos de tiempo, y un filtro nuevo, ⭐, enseña las campañas
// que piden suscripción.
//
// Tres campañas de juegos distintos, para que cada una tenga su tarjeta:
//   Apex Legends  — un solo tramo, de 1 sub y 0 minutos.
//   Marvel Rivals — un tramo de sub y otro de 120 minutos: la mixta.
//   Rust          — un tramo de 60 minutos y nada de subs.
//
// Con el inventario vacío los minutos vistos son 0, así que lo barato es el tramo de
// tiempo más corto: Rust (60), Marvel (120) y Apex al final, sin tramos que contar. El
// script de antes daba Apex y Marvel a 0, delante de Rust.
//
// El caso 3 es el control de «lo que te QUEDA»: con el tramo de sub de Marvel ya
// reclamado, ⭐ deja de enseñarla.
//
// El caso 5 es «algo pendiente» sin lo de subs (pedido el 2026-12-19): Apex, a la que solo
// le queda la sub, sale de ☑ y se encuentra con ⭐.
//
// Control negativo: TW_SCRIPT=<script de antes> node tests/test-filtro-subs-y-orden-barato.js
// tiene que fallar en los casos 1, 2 y 3 (el filtro desconocido se descarta al leerlo
// y no esconde nada). Contra 1.4.0, solo en el 5.
const { run } = require('./harness');

const campaña = (id, nombre, juego) => ({
    id, name: nombre, status: 'ACTIVE',
    startAt: '2026-12-01T17:00:00Z', endAt: '2099-10-01T07:00:00Z',
    game: { id: 'g-' + id, displayName: juego, boxArtURL: 'https://x/box-' + id + '.jpg' },
    owner: { id: 'o-' + id, login: 'o' + id, displayName: 'Estudio ' + juego },
    self: { isAccountConnected: true },
    image: { image1xURL: 'https://x/campaign-' + id + '.png' }
});

const APEX = campaña('apex-0001', 'Apex Sub Drops', 'Apex Legends');
const MARVEL = campaña('marvel-0002', 'Marvel Rivals Drops', 'Marvel Rivals');
const RUST = campaña('rust-0003', 'Rust Drops', 'Rust');

const tramo = (id, nombre, minutos, subs) => Object.assign(
    { id, name: nombre, requiredMinutesWatched: minutos,
      benefitEdges: [{ benefit: { id: 'b-' + id, name: nombre, distributionType: 'DIRECT_ENTITLEMENT' } }] },
    subs ? { requiredSubs: subs } : {});

const tramos = {
    'apex-0001': [tramo('apex-sub', 'Apex Sub Skin', 0, 1)],
    'marvel-0002': [tramo('marvel-sub', 'Marvel Sub Spray', 0, 1), tramo('marvel-120', 'Marvel Hour Skin', 120, 0)],
    'rust-0003': [tramo('rust-60', 'Rust Hour Door', 60, 0)]
};

const detallesDe = (cuerpo) => {
    const id = (((cuerpo || [])[0] || {}).variables || {}).dropID || '';
    return [{ data: { user: { id: 'u-' + id, dropCampaign: { id, name: id, timeBasedDrops: tramos[id] || [] } } } }];
};

const dashboard = [{
    data: {
        currentUser: { id: '1', login: 'prueba', dropCampaigns: [APEX, MARVEL, RUST] },
        rewardCampaignsAvailableToUser: []
    }
}];

const inventarioVacio = [{
    data: { currentUser: { inventory: {
        dropCampaignsInProgress: [], gameEventDrops: [], earnedDropRewards: { edges: [] }
    } } }
}];

// Marvel en curso: el tramo de sub reclamado y 30 de los 120 minutos vistos.
const inventarioMarvelSubReclamado = [{
    data: { currentUser: { inventory: {
        dropCampaignsInProgress: [{
            id: MARVEL.id, name: MARVEL.name, status: 'ACTIVE', endAt: MARVEL.endAt,
            timeBasedDrops: [
                Object.assign({}, tramos['marvel-0002'][0], { self: { isClaimed: true, currentMinutesWatched: 0 } }),
                Object.assign({}, tramos['marvel-0002'][1], { self: { isClaimed: false, currentMinutesWatched: 30 } })
            ]
        }],
        gameEventDrops: [], earnedDropRewards: { edges: [] }
    } } }
}];

let fallos = 0;
const comprobar = (ok, msg) => { console.log((ok ? '  ok    ' : '  FALLA ') + msg); if (!ok) fallos++; };

const juegoDe = (titulo) => {
    const t = String(titulo || '').toLowerCase();
    return /apex/.test(t) ? 'Apex' : /marvel/.test(t) ? 'Marvel' : /rust/.test(t) ? 'Rust' : '?(' + titulo + ')';
};
const orden = (r) => r.chips.map(c => juegoDe(c.titulo));

const correr = (almacen, inventario) => run({
    waitMs: 9000,
    keywords: ['apex', 'marvel', 'rust'],
    almacen,
    gql: { ViewerDropsDashboard: dashboard, Inventory: inventario, DropCampaignDetails: detallesDe }
});

(async () => {
    // 1. LO MÁS BARATO, SOLO POR TIEMPO.
    console.log('\n=== 1. orden «lo más barato» ===');
    const r1 = await correr({ twitch_drops_sort_mode: 'cheapest' }, inventarioVacio);
    const o1 = orden(r1);
    console.log('  orden: ' + JSON.stringify(o1));
    comprobar(o1.length === 3, 'las tres campañas están en abiertos');
    comprobar(JSON.stringify(o1) === JSON.stringify(['Rust', 'Marvel', 'Apex']),
        'Rust (60 min) primero, Marvel (120 min) después y Apex (solo subs) al final');

    // 2. EL FILTRO ⭐.
    console.log('\n=== 2. filtro ⭐ ===');
    const r2 = await correr({ twitch_drops_view_filters: JSON.stringify(['subs']) }, inventarioVacio);
    const doc2 = r2.w.document;
    const chip = doc2.querySelector('.twitch-view-filter[data-filter-id="subs"]');
    comprobar(!!chip, 'la barra trae el chip ⭐' + (chip ? ': «' + chip.textContent + '»' : ''));
    comprobar(!!chip && chip.textContent.startsWith('⭐ ') && chip.textContent.length > 2, 'con su etiqueta traducida detrás de la estrella');
    const ids = Array.from(doc2.querySelectorAll('.twitch-view-filter')).map(c => c.getAttribute('data-filter-id'));
    comprobar(JSON.stringify(ids) === JSON.stringify(['pending', 'soon', 'unclaimed', 'quick', 'subs']),
        'va el último de la barra: ' + JSON.stringify(ids));
    const o2 = orden(r2);
    console.log('  se ven: ' + JSON.stringify(o2));
    comprobar(o2.includes('Apex') && o2.includes('Marvel'), 'pasan las que piden subs: Apex y la mixta Marvel');
    comprobar(!o2.includes('Rust'), 'y no pasa Rust, que no pide ninguna');

    // 3. LO QUE TE QUEDA: con la sub de Marvel reclamada, ⭐ ya no la enseña, y en el
    //    orden barato cuenta su tramo de tiempo, al que le faltan 90.
    console.log('\n=== 3. tramo de sub ya reclamado ===');
    const r3 = await correr({ twitch_drops_view_filters: JSON.stringify(['subs']) }, inventarioMarvelSubReclamado);
    const o3 = orden(r3);
    console.log('  se ven: ' + JSON.stringify(o3));
    comprobar(o3.includes('Apex') && !o3.includes('Marvel') && !o3.includes('Rust'),
        'solo queda Apex: a Marvel ya no le falta ninguna sub');
    const r3b = await correr({ twitch_drops_sort_mode: 'cheapest' }, inventarioMarvelSubReclamado);
    const o3b = orden(r3b);
    console.log('  orden: ' + JSON.stringify(o3b));
    comprobar(JSON.stringify(o3b) === JSON.stringify(['Rust', 'Marvel', 'Apex']),
        'Rust (60) por delante de Marvel (le faltan 90) y Apex al final');

    // 4. EL CONTROL DEL ORDEN: el de por defecto no cambia. Con «lo que antes cierra» y
    //    las tres cerrando el mismo día, se queda el orden de la API.
    console.log('\n=== 4. el orden por defecto no se toca ===');
    const r4 = await correr({}, inventarioVacio);
    const o4 = orden(r4);
    console.log('  orden: ' + JSON.stringify(o4));
    comprobar(JSON.stringify(o4) === JSON.stringify(['Apex', 'Marvel', 'Rust']),
        'sin elegir orden sale el de la API, con Apex delante');

    // 5. «ALGO PENDIENTE» NO CUENTA LO QUE PIDE SUSCRIPCIÓN: eso es de ⭐.
    console.log('\n=== 5. ☑ algo pendiente, sin las subs ===');
    const r5 = await correr({ twitch_drops_view_filters: JSON.stringify(['pending']) }, inventarioVacio);
    const o5 = orden(r5);
    console.log('  se ven: ' + JSON.stringify(o5));
    comprobar(!o5.includes('Apex'), 'no pasa Apex: solo le queda la sub');
    comprobar(o5.includes('Marvel') && o5.includes('Rust'), 'pasan Marvel (le queda su tramo de 120) y Rust');
    const r5b = await correr({ twitch_drops_view_filters: JSON.stringify(['pending']) }, inventarioMarvelSubReclamado);
    const o5b = orden(r5b);
    console.log('  se ven: ' + JSON.stringify(o5b));
    comprobar(JSON.stringify(o5b.slice().sort()) === JSON.stringify(['Marvel', 'Rust']),
        'con la sub de Marvel reclamada siguen Marvel y Rust, y Apex fuera');
    const r5c = await correr({ twitch_drops_view_filters: JSON.stringify(['pending', 'subs']) }, inventarioVacio);
    const o5c = orden(r5c);
    console.log('  se ven: ' + JSON.stringify(o5c));
    comprobar(JSON.stringify(o5c) === JSON.stringify(['Marvel']),
        'con ☑ y ⭐ a la vez queda solo la que tiene de las dos cosas: Marvel');
    const tab5 = r5.w.document.getElementById('twitch-drops-tab-active');
    comprobar(!!tab5 && /\(2\/3\)/.test(tab5.textContent), 'la pestaña lo dice: ' + (tab5 ? tab5.textContent : '(sin pestaña)'));

    console.log(fallos ? `\nFALLOS: ${fallos}` : '\nTODO OK');
    process.exit(fallos ? 1 : 0);
})();
