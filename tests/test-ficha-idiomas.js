// «Saber más» en los 28 idiomas: la cifra de idiomas va en la ficha y ningún párrafo se
// queda con una frase suelta. (Eran 16 hasta el 2026-12-13, cuando entraron los 14 de la
// lista de Twitch que faltaban; el 2026-12-14 salieron hindi e indonesio, que Twitch no
// ofrece, y quedaron 28. Lo de abajo cuenta la historia con los 16 de entonces.)
//
// Lo que se vio el 2026-09-23: la descripción terminaba en «16 idiomas.» y el modal agrupa
// las frases de dos en dos, así que con un número impar esa frase salía sola, como un
// párrafo de dos palabras que parecía un resto. En Twitch pasaba en 15 de los 16 idiomas
// desde la 1.3.0 (una frase más cambió la paridad) y en Kick solo en japonés. Dos arreglos,
// y este test mira los dos:
//
//   1. La cifra deja de ser prosa: la ficha trae una fila «Idiomas» contada del propio
//      i18n, y la frase se quita de los 16 textos.
//   2. El agrupado une al párrafo anterior la frase que quede sola al final. Sin esto no
//      vale con cuadrar el texto: cada frase que se añade cambia la paridad.
//
// No se prueba una copia de las funciones: se sacan del script y se corren con su i18n
// real, en todos los idiomas. La primera comprobación es el control —el mismo agrupado SIN la
// guarda deja frases sueltas en algún idioma—, porque si no las dejara, el caso 2 pasaría
// en verde sin ejercitar nada.
const fs = require('fs');
const path = require('path');

const FICHERO = process.env.TW_SCRIPT || process.env.KICK_SCRIPT ||
    path.join(__dirname, '..', path.basename(path.join(__dirname, '..')) + '.user.js');
const src = fs.readFileSync(FICHERO, 'utf8');

// El literal del i18n, con un escáner que se salta cadenas y comentarios para no contar
// las llaves que haya dentro del texto.
function literalDesde(s, inicio) {
    let prof = 0;
    for (let i = inicio; i < s.length; i++) {
        const c = s[i];
        if (c === '"' || c === "'" || c === '`') {
            for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++;
            continue;
        }
        if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
        if (c === '/' && s[i + 1] === '*') { i = s.indexOf('*/', i + 2) + 1; continue; }
        if (c === '{') prof++;
        if (c === '}' && --prof === 0) return s.slice(inicio, i + 1);
    }
    throw new Error('literal sin cerrar');
}
const i18n = new Function('return ' + literalDesde(src, src.indexOf('{', src.indexOf('const i18n = {'))))();
const LANGS = Object.keys(i18n);

// Las dos funciones del agrupado, tal cual están en el script. `lang` es una variable del
// script: se les pasa como parámetro del envoltorio.
const desde = src.indexOf('function _splitSentences');
const hasta = src.indexOf('function showInfoModal');
if (desde < 0 || hasta < desde) throw new Error('no se encuentran _splitSentences/_infoParagraphs');
const funciones = src.slice(desde, hasta).replace(/\/\*\*[\s\S]*?\*\/\s*$/, '');
const cargar = (codigo) => new Function('lang', codigo + '\nreturn { _splitSentences, _infoParagraphs };');
const conGuarda = lang => cargar(funciones)(lang);
// El control: la misma función sin el bloque de la guarda.
// Se busca la guarda por su código y no por el comentario que la explica: los comentarios
// largos pueden irse a NOTAS-DEL-CODIGO.md, y con ellos el ancla.
const sinGuardaSrc = funciones.replace(/\n\s*if \(perPara > 1 && out\.length > 1[\s\S]*?out\.pop\(\);\n\s*\}/, '');
if (sinGuardaSrc === funciones) throw new Error('no se encuentra la guarda del agrupado en _infoParagraphs');
const sinGuarda = lang => cargar(sinGuardaSrc)(lang);

const fallos = [];
const ok = m => console.log('  ok    ' + m);

// La cifra se escribe aqui a mano a proposito: si alguien borra un idioma sin querer, el
// test lo dice, y si se añade uno, se sube este numero en el mismo cambio.
const IDIOMAS = 28;
if (LANGS.length !== IDIOMAS) fallos.push(`se esperaban ${IDIOMAS} idiomas en el i18n y hay ${LANGS.length}`);
else ok(`${IDIOMAS} idiomas en el i18n: ${LANGS.join(' ')}`);

// --- La fila de la ficha -------------------------------------------------------------
if (!/value: String\(Object\.keys\(i18n\)\.length\)/.test(src)) {
    fallos.push('la ficha no trae la fila de idiomas contada del i18n');
} else ok('la fila de idiomas de la ficha sale de Object.keys(i18n).length');

// La etiqueta en todos, y traducida: los dos fallos de siempre son la clave que falta y
// la que lleva el inglés copiado dentro.
const enLabel = (i18n.en || {}).scriptInfoLanguages;
const sinEtiqueta = LANGS.filter(l => !String((i18n[l] || {}).scriptInfoLanguages || '').trim());
const copiadas = LANGS.filter(l => l !== 'en' && i18n[l].scriptInfoLanguages === enLabel);
if (sinEtiqueta.length) fallos.push(`sin etiqueta de idiomas: ${sinEtiqueta.join(', ')}`);
if (copiadas.length) fallos.push(`etiqueta con el inglés copiado: ${copiadas.join(', ')}`);
if (!sinEtiqueta.length && !copiadas.length) ok(`la etiqueta está en los ${IDIOMAS} y traducida`);

// Con la misma puntuación que la de «Autor», que es la fila de al lado.
const puntuacion = s => (String(s).match(/\s*[:：]\s*$/) || [''])[0];
const distinta = LANGS.filter(l => puntuacion(i18n[l].scriptInfoLanguages) !== puntuacion(i18n[l].scriptInfoAuthor));
if (distinta.length) fallos.push(`etiqueta con otra puntuación que «Autor»: ${distinta.join(', ')}`);
else ok('y con los mismos dos puntos que «Autor» en cada idioma');

// --- La pregunta de borrar una keyword ----------------------------------------------------
// Va entera en el i18n, con un solo {kw}, y cierra con el signo de las otras preguntas del
// idioma (confirmReset): «;» en griego, «؟» en árabe, «？» en chino y japonés. Hasta el
// 2026-12-14 el código le pegaba un «?» fijo detrás de la keyword.
const SIGNOS = ['?', ';', '؟', '？'];
const malPregunta = LANGS.filter(l => {
    const p = String(i18n[l].deleteKeywordQuestion || '');
    const fin = String(i18n[l].confirmReset || '').slice(-1);
    return p.split('{kw}').length !== 2 || p.slice(-1) !== (SIGNOS.includes(fin) ? fin : '?');
});
if (malPregunta.length) fallos.push(`pregunta de borrar keyword sin un {kw} o con otro signo que sus preguntas: ${malPregunta.join(', ')}`);
else ok(`la pregunta de borrar una keyword lleva {kw} y el signo de su idioma en los ${LANGS.length}`);
if (!/deleteKeywordQuestion\.replace\('\{kw\}'/.test(src)) fallos.push('el código no rellena {kw} en la pregunta de borrar');
else ok('y el código rellena {kw} al preguntar');

// --- La frase ya no está en la prosa -----------------------------------------------------
// La palabra puede llevar espacio dentro («16 ngôn ngữ.», «16개 언어.»), así que no vale \S.
const COLA = /(?:支持\s*)?16\s*[^.。।]{0,14}[.。।]$/;
const conCola = LANGS.filter(l => COLA.test(String(i18n[l].scriptInfoDescriptionText || '').trim()));
if (conCola.length) fallos.push(`la descripción sigue terminando en la cifra de idiomas: ${conCola.join(', ')}`);
else ok('ninguna descripción termina ya en «16 idiomas.»');

// --- El agrupado ---------------------------------------------------------------------
// CADA IDIOMA SE PRUEBA DOS VECES: con su texto y con su texto mas una frase de control.
// La guarda solo actua con un numero IMPAR de frases, y el texto real cambia de paridad con
// cada frase que se añade a «Saber más»: el 2026-10-03, la de los canales en vivo dejo los
// 16 de Kick en par, y el control de abajo se quedo sin ningun caso que ejercitar —sin que
// la guarda hubiera cambiado—. Con las dos variantes siempre hay una impar por idioma, asi
// que el control ya no depende de cuantas frases tenga hoy el texto.
// La frase de control cierra como cierra cada idioma: en tailandés, que no usa punto, va
// detrás de un \n; con un espacio se pegaría a la última frase y no cambiaría la paridad.
const FRASE_CONTROL = ' Frase de control.';
const FRASE_CONTROL_TH = '\nประโยคควบคุม';
const variantes = l => ['', l === 'th' ? FRASE_CONTROL_TH : FRASE_CONTROL];
const sueltas = (mod, l, extra = '') => {
    const { _splitSentences, _infoParagraphs } = mod(l);
    const texto = i18n[l].scriptInfoDescriptionText + extra;
    const parrafos = _infoParagraphs(texto, 2);
    const ultima = parrafos[parrafos.length - 1];
    return parrafos.length > 1 && _splitSentences(ultima).length === 1 ? ultima : null;
};

const control = LANGS.filter(l => variantes(l).some(v => sueltas(sinGuarda, l, v)));
if (control.length !== LANGS.length) {
    fallos.push('CONTROL: sin la guarda deberia quedar una frase sola en una de las dos variantes de cada idioma, y no pasa en: ' +
        LANGS.filter(l => !control.includes(l)).join(' '));
} else ok(`CONTROL: sin la guarda quedaria una frase sola en los ${control.length} idiomas (en la variante impar)`);

const conFrase = LANGS.flatMap(l => variantes(l).map(v => [l + (v ? '+1' : ''), sueltas(conGuarda, l, v)])).filter(([, u]) => u);
if (conFrase.length) {
    fallos.push('queda una frase sola al final de «Saber más»: ' +
        conFrase.map(([l, u]) => `${l} «${u.slice(0, 50)}»`).join(' · '));
} else ok('con la guarda, ningún idioma termina en una frase suelta');

// Y la guarda no pierde texto: lo unido es exactamente lo que había. Se cuenta párrafo a
// párrafo y no uniendo los párrafos con un espacio, porque en tailandés el espacio no
// cierra frase (ver «El tailandés», abajo) y esa unión fundiría dos en una.
const perdido = LANGS.filter(l => {
    const { _splitSentences, _infoParagraphs } = conGuarda(l);
    const texto = i18n[l].scriptInfoDescriptionText;
    const enParrafos = _infoParagraphs(texto, 2).reduce((n, p) => n + _splitSentences(p).length, 0);
    return enParrafos !== _splitSentences(texto).length;
});
if (perdido.length) fallos.push(`el agrupado pierde o parte frases en: ${perdido.join(', ')}`);
else ok('y no pierde ni parte ninguna frase');

// --- Ningún idioma en un solo bloque ------------------------------------------------------
// El tailandés no cierra las frases con punto, así que su texto las separa con \n y el
// partidor cuenta el \n como fin de frase. Si un texto se escribe sin cierres que el
// partidor reconozca, «Saber más» lo pinta como un párrafo de miles de caracteres, y nada
// de lo de arriba lo ve: una sola frase no deja ninguna «suelta». Aquí se compara con el
// español, que es el texto maestro.
{
    const { _splitSentences } = conGuarda('es');
    const nEs = _splitSentences(i18n.es.scriptInfoDescriptionText).length;
    const pocas = LANGS.map(l => [l, conGuarda(l)._splitSentences(i18n[l].scriptInfoDescriptionText).length])
        .filter(([, n]) => n < nEs * 0.6);
    if (pocas.length) fallos.push(`descripción partida en muy pocas frases (el español tiene ${nEs}): ` +
        pocas.map(([l, n]) => `${l}=${n}`).join(' '));
    else ok(`todos los idiomas se parten en frases como el español (${nEs}), también el tailandés`);
    // Y el \n solo lo lleva el tailandés: en otro idioma sería un error de copia.
    const conSalto = LANGS.filter(l => l !== 'th' && /\n/.test(i18n[l].scriptInfoDescriptionText + i18n[l].scriptInfoPrivacyText));
    if (conSalto.length) fallos.push(`salto de línea en la ficha de: ${conSalto.join(', ')}`);
}

// --- Y en pantalla: la ficha abierta de verdad, en español ----------------------------
// Lo de arriba lee el dato; esto comprueba que la fila se pinta —`i18n` tiene que estar al
// alcance de showInfoModal, o el clic en ℹ️ lanza— y que los párrafos del modal son los
// que dice el agrupado.
(async () => {
    const { run } = require('./harness');
    const r = await run({ clicarSelector: '#twitch-drops-info-btn', clicarEnMs: 4000, waitMs: 7000 });
    const d = r.w.document;
    const etiqueta = Array.from(d.querySelectorAll('div')).find(n => n.children.length === 0 && n.textContent === 'Idiomas:');
    const valor = etiqueta && etiqueta.nextElementSibling ? etiqueta.nextElementSibling.textContent : null;
    if (!etiqueta) fallos.push('en pantalla: la ficha no trae la fila «Idiomas:»');
    else if (valor !== String(IDIOMAS)) fallos.push(`en pantalla: la fila «Idiomas:» dice ${JSON.stringify(valor)}`);
    else ok(`en pantalla: la ficha dice «Idiomas: ${IDIOMAS}»`);
    const parrafos = Array.from(d.querySelectorAll('div')).filter(n => n.style && n.style.marginBottom === '8px')
        .map(n => n.textContent);
    const desc = parrafos.slice(0, parrafos.findIndex(p => /keywords y ajustes/i.test(p)));
    const ultimo = desc[desc.length - 1] || '';
    if (!desc.length) fallos.push('en pantalla: no se encuentran los párrafos de la descripción');
    else if (/^\s*16 idiomas\.\s*$/.test(ultimo) || !/\.\s+\S/.test(ultimo)) {
        fallos.push(`en pantalla: el último párrafo de la descripción es una frase suelta: «${ultimo.slice(0, 60)}»`);
    } else ok(`en pantalla: ${desc.length} párrafos, y el último no está solo`);
    try { r.dom.window.close(); } catch (e) { }

    if (fallos.length) {
        console.log('\nFALLOS:\n - ' + fallos.join('\n - '));
        process.exit(1);
    }
    console.log('\nTODO EN VERDE');
    process.exit(0);
})();
