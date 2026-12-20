// ==UserScript==
// @name         Twitch Drops Highlighter + Keywords (Full + i18n)
// @namespace    http://tampermonkey.net/
// @version      1.4.1
// @description  Drops panel for Twitch. Twitch hands you a wall of campaigns with no way to say which games you care about, and never tells you how much watch time a drop still needs — only a bar that says it is in progress. This outlines the ones your keywords match on the page itself and puts the exact time left on every card. Its queries only read; claiming is optional and ships off. The rest is in "Script Information", in the panel, and in the repository. 28 languages.
// @icon         data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAETSURBVHgB7ZU7DoJAEIb/JV7MBq/hCVROIJ7AqI2t0d5WsTF2dhzBI1hbsLIYwyPADgzrFvI1PJbk+5lZBoEaNq6cR4APA0wDIdTRgQV5lgGI8skZnbAe5a8ditwkjk15LoANeS5AW7nqabGvdfcrA9iiD9AHsB5gACZVI5o6uv+rBbct7AW4H4Dw+DmPp+7ipwGU/L5P5V4g/O8aexM2kkusvEsqVxitQOHNd7F8VnyGXIHiny37mWVFZSTyQIzL1tgV0MljQrwwq1pkBaDIoxeG3lU80XUAgvyhk/MC6OSOXs4KoJWfxIPysACRlSslV1YGpwIhV65oOwlDygYzEqBuqLShUQuSWd6hvBFLV/owwBuAI3t8NBey8QAAAABJRU5ErkJggg==
// @match        https://www.twitch.tv/drops/*
// @author       g31w0fw0rld
// @license      MIT
// @downloadURL  https://github.com/g31w0fw0rld/twitch-drops-highlighter/raw/main/twitch-drops-highlighter.user.js
// @updateURL    https://github.com/g31w0fw0rld/twitch-drops-highlighter/raw/main/twitch-drops-highlighter.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
	"use strict";
	const SCRIPT_VERSION = "1.4.1";
	console.log("Twitch Drops Highlighter cargado. Version:", SCRIPT_VERSION);

	// =============================================
	// GQL STATE CAPTURE (runs before page loads)
	// =============================================
	// El token OAuth y el client-integrity viven SOLO en memoria: persistirlos en…
	// Más en NOTAS-DEL-CODIGO.md, nota 107.
	const LEGACY_GQL_STORAGE_KEY = '__twitch_gql_state__';
	try { localStorage.removeItem(LEGACY_GQL_STORAGE_KEY); } catch (e) {}

	const _gqlState = {
		integrity: null,
		token: null,
		deviceId: null,
		sessionId: null,
		clientVersion: null
	};

	// `instanceof Headers` no basta: el script corre en el sandbox de Tampermonkey y
	// los `Headers` que crea la pagina son de OTRO realm, asi que la comprobacion da
	// false y se caia a `Object.keys`, que en un Headers no ve nada. Se reconoce por
	// la forma —tiene `forEach` y `get`—, que es lo que se usa de el.
	function _normalizeHeaders(headers) {
		if (!headers) return {};
		if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
			const obj = {};
			headers.forEach((v, k) => obj[k.toLowerCase()] = v);
			return obj;
		}
		if (Array.isArray(headers)) {
			const obj = {};
			headers.forEach(([k, v]) => obj[k.toLowerCase()] = v);
			return obj;
		}
		const obj = {};
		Object.keys(headers).forEach(k => { obj[k.toLowerCase()] = headers[k]; });
		return obj;
	}

	// Cuantas peticiones a gql.twitch.tv ha visto pasar el interceptor. Solo para el
	// mensaje de cuando falta el token: cero dice que la pagina no pasa por `fetch`.
	let _gqlVistas = 0;
	function _captureGqlHeaders(headers) {
		if (!headers) return;
		if (headers['client-integrity']) _gqlState.integrity = headers['client-integrity'];
		if (headers['authorization']) _gqlState.token = headers['authorization'].replace('OAuth ', '');
		if (headers['x-device-id']) _gqlState.deviceId = headers['x-device-id'];
		if (headers['client-session-id']) _gqlState.sessionId = headers['client-session-id'];
		if (headers['client-version']) _gqlState.clientVersion = headers['client-version'];
	}

	// fetch acepta string, URL o Request. Con un URL, .url es undefined, asi que
	// hay que caer a String(input) para no perder el href.
	function _urlOf(input) {
		if (typeof input === 'string') return input;
		if (input == null) return '';
		return input.url || String(input);
	}

	// Comparamos host y path, no substring: con includes('gql.twitch.tv/gql')
	// cualquier URL ajena que llevara esa cadena (p. ej. en el query string)
	// pasaba el filtro, y le habriamos robado el Authorization a un tercero para
	// despues mandarlo a Twitch.
	function _isTwitchGqlUrl(url) {
		if (!url) return false;
		try {
			const u = new URL(url, location.href);
			return u.hostname === 'gql.twitch.tv' && u.pathname === '/gql';
		} catch (e) { return false; }
	}

	// EL RECLAMO, VISTO PASAR.
	// Más en NOTAS-DEL-CODIGO.md, nota 1.
	let _onDropClaimed = null; // lo pone el script cuando ya puede releer el inventario
	function _esReclamoDeDrop(body) {
		return typeof body === 'string'
			&& /"operationName"\s*:\s*"[^"]*Claim[^"]*Drop[^"]*"/i.test(body);
	}

	// Non-async fetch interceptor — MUST NOT wrap in new Promise (breaks React)
	// Por eso el reclamo se escucha con un .then() colgado de la MISMA promesa que se
	// devuelve, sin envolverla: React recibe exactamente lo que habria recibido.
	const _realFetch = unsafeWindow.fetch;
	unsafeWindow.fetch = function(...args) {
		const [url, options] = args;
		if (_isTwitchGqlUrl(_urlOf(url))) {
			_gqlVistas++;
			// Las cabeceras pueden venir en las opciones o DENTRO de un `Request`, cuando
			// la pagina llama `fetch(new Request(url, init))`. Hasta aqui solo se leian
			// las opciones, y con un Request no llegaba ni el token ni el integrity.
			if (url && typeof url === 'object' && url.headers) _captureGqlHeaders(_normalizeHeaders(url.headers));
			_captureGqlHeaders(_normalizeHeaders(options?.headers));
			if (_esReclamoDeDrop(options?.body)) {
				const p = _realFetch.apply(this, args);
				p.then(() => { if (_onDropClaimed) _onDropClaimed('mutacion'); }, () => { });
				return p;
			}
			// Y EL CUERPO TAMBIEN PUEDE VENIR DENTRO DEL `Request`, igual que las
			// cabeceras de arriba: con `fetch(new Request(url, init))` las opciones no
			// existen y el reclamo pasaba sin verse, dejando solo el respaldo del clic.
			// Más en NOTAS-DEL-CODIGO.md, nota 108.
			if (options?.body == null && url && typeof url === 'object' && typeof url.clone === 'function') {
				let cuerpo = null;
				try { cuerpo = url.clone().text(); } catch (e) { /* sin copia no se opina */ }
				const p = _realFetch.apply(this, args);
				if (cuerpo) {
					Promise.all([cuerpo, p]).then(([t]) => {
						if (_esReclamoDeDrop(t) && _onDropClaimed) _onDropClaimed('mutacion (en Request)');
					}, () => { });
				}
				return p;
			}
		}
		return _realFetch.apply(this, args);
	};

	// =============================================
	// WAIT FOR PAGE LOAD
	// =============================================
	window.addEventListener("load", () => {

		// =============================================
		// INTERNACIONALIZACION (i18n)
		// =============================================

		const userLang = document.documentElement.getAttribute("lang") || navigator.language || "en";
		// La region se cae (pt-BR lee portugues), salvo en dos casos: el chino tradicional
		// tiene su propio bloque —Twitch sirve zh-TW, y zh-HK, zh-MO o zh-Hant leen ese—, y el
		// noruego llega del navegador como nb o nn, que son el mismo bloque «no».
		const _langBase = userLang.split("-")[0].toLowerCase();
		const lang = /^zh-(tw|hk|mo|hant)\b/i.test(userLang) ? "zh-TW"
			: (_langBase === "nb" || _langBase === "nn") ? "no" : _langBase;
		const i18n = {
			es: {

				addKeyword: "Añadir Keyword",
				deleteKeywordTooltip: "Haga click para eliminar keyword",
				deleteKeywordQuestion: "¿Eliminar la keyword \"{kw}\"?",
				editKeywords: "Editar Keywords",
				resetKeywords: "Restaurar Predeterminadas",
				confirmReset: "¿Restaurar las keywords por defecto?",
				keywordsRestored: "Keywords restauradas. Recargando...",
				keywordsModified: "Las keywords han sido modificadas, estas son las actuales: ",
				reloading: "Recargando...",
				currentKeywords: "Keywords actuales (haga clic en una para eliminar):",
				noResults: "No se encontraron campañas relacionadas con tus keywords.",
				dropsActive: "Drops Abiertos",
				dropsExpired: "Drops Cerrados",
				editPrompt: "Palabras clave separadas por coma:",
				reload: "Recargar drops",
				resetAlertsHidden: "Restablecer alertas y ocultos",
				confirmResetAlertsHidden: "¿Restablecer las alertas y devolver al inventario lo descartado con la ✕? Todas las campañas que casen con tus keywords volverán a salir como nuevas (🔔).",
				hideExpired: "Ocultar cerrados/completados del inventario, reclamación de drops automática",
				hideActive: "Ocultar abiertos del inventario",
				removeInventory: "Haz clic para eliminar del inventario; para volver a mostrarlo pulsa «Restablecer alertas y ocultos»",
				changes_detected: "Cambios detectados",
				viewed: "Mostrar",
				markAllAsViewed: "Marcar todas como vistas",
				accept: "Aceptar",
				cancel: "Cancelar",
				yes: "Sí",
				no: "No",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Copiar para compartir",
				collapsePanel: "Ocultar el panel",
				expandPanel: "Mostrar el panel",
				shareCopied: "Copiado",

				scriptInfoTitle: "Información del script",
				scriptInfoName: "Nombre:",
				scriptInfoVersion: "Versión:",
				scriptInfoDescription: "Descripción:",
				scriptInfoDescriptionText: "Resalta en la propia página las campañas de drops que coinciden con tus keywords: morado las abiertas, rojo las cerradas. El panel las lista separadas en abiertos y cerrados, con la ventana de fechas, la keyword que la encontró y cada recompensa con las horas que pide. Se llena de la propia API de Twitch, así que funciona igual en el inventario sin sacarte a campañas, y mientras la respuesta viene de camino se calla en vez de cantar un cero que todavía no sabe. Las recompensas que ya tienes van con ✓ y tachadas, una a una, y el badge que no tiene nada pendiente se queda sin su tiempo. Y un cofre que se abre varias veces —uno al día, por ejemplo— dice cuántas lleva, «3/6», según lo cuenta Twitch, porque el historial solo apunta la primera. Lo que ya te ganaste y no has recogido va aparte, con 🎁 y sin atenuar, porque solo le falta un clic, y el aviso de cierre también los cuenta. Lo que está por cerrar va primero: cuando a una recompensa que aún no tienes se le acaba el tiempo en menos de 72 h, su tarjeta dice cuánto queda y cuánto te falta por ver —rojo por debajo de 24 h— o que ya no da tiempo, y el mismo ⏳ cae en la tarjeta de la campaña en la página. Keywords editables: clic en una para borrarla, + para añadir, editarlas en bloque o restaurar las predeterminadas. Una keyword que empieza por «-» descarta: «-console» deja fuera la campaña aunque otra keyword la hubiera encontrado, y se lleva con ella el resaltado, la tarjeta y el aviso. Y cinco filtros de vista recortan la lista de abiertos sin tocar nada más —lo que aún te falta, lo que cierra pronto, lo que ya ganaste y no has recogido, lo que se saca en una hora o menos, y lo que pide suscripción—: se combinan, y una tarjeta tiene que pasarlos todos; se recuerdan, y la pestaña dice cuántas tarjetas se ven de cuántas hay. «☑ Algo pendiente» no cuenta lo que pide suscripción: una campaña a la que solo le queda eso sale con «⭐ Con subs». La lista de abiertos se ordena por lo que antes cierra o por lo que menos tiempo te pide, a elección; ahí solo cuenta el tiempo, así que lo que pide suscripción no pasa por barato y lo que solo se saca con subs va al final. Y cada campaña abierta lleva en su propia tarjeta de la página el tiempo que te falta para llevarte todo lo que queda —su recompensa más cara, porque el tiempo visto es por campaña—, de modo que el coste se ve haciendo scroll. Si el inventario no llega —sin él no se sabe qué tienes ni cuánto llevas visto—, el panel lo dice en vez de quedarse callado con las marcas apagadas. Apuntar un drop en curso dice exactamente cuánto tiempo de visualización falta —Twitch solo da una barra y un porcentaje redondeado—, y lo dice en la caja propia del script, la misma que usan todos sus avisos, con la cifra recalculada cada vez que lo apuntas. En el inventario puedes ver el detalle de un drop (progreso y tiempo restante), descartar entradas con la ✕ —«Restablecer alertas y ocultos» las devuelve— y marcar una casilla que oculta lo cerrado/completado y activa la reclamación automática. Y con ella marcada, si estás en «Todas las campañas» y hay algo ganado sin reclamar, cambia a «Inventario», lo reclama y vuelve; una vez por drop, para que lo que no se puede cobrar desde ahí no te saque de campañas en cada recarga. Un 🔗 en cada campaña abierta copia su nombre, sus fechas, cada recompensa con lo que pide y un enlace que la abre en Twitch: texto y no imagen, así que se sigue pudiendo buscar y el enlace se pulsa. Marca con 🔔 —en el panel y en la propia tarjeta— las campañas que cambiaron desde la última vez, con una cuenta de pendientes y un botón 👁️ que además te lleva hasta la campaña. Y pulsar una tarjeta del panel te lleva a su campaña en la página —desde otra página, como el inventario, pasando antes a la vista de campañas—, y al llegar el panel vuelve a esa tarjeta y la resalta unos segundos con el color de su sección, para que no la pierdas de vista. Y el nombre de una campaña en el inventario hace lo mismo que su tarjeta: en vez del enlace de Twitch, que abre el listado arriba del todo, te deja delante de la campaña y con su tarjeta resaltada. Y la campaña que cerró sin que llegaras a completarla también desaparece del inventario —se le pregunta por su propio id cuando el panel ya ha dejado de listarla—, salvo que le quede dentro un botón de reclamar o un «Conectar». Y lo que ya ganaste y solo espera a que vincules la cuenta del juego —Twitch le pone «Conectar» donde iría «Reclamar»— no se esconde nunca: no está cobrado, y la casilla no puede cobrarlo por ti. El enlace de «canal en vivo que participe» deja de apuntar al tag de drops y apunta a la propia campaña, en negrita para que se vea cuál cambió: donde la campaña tiene lista de canales, el clic la abre en una caja —con ctrl se abre el enlace de siempre—, y donde participa toda la categoría el aviso lo dice. Y las campañas de recompensas que enlazan su categoría a secas reciben lo mismo. Al apuntar el enlace, un aviso dice cuántos canales trae la lista, y en esa caja cada canal lleva su foto y una marca de si está en vivo —morada con sus espectadores, gris si no transmite el juego de la campaña, un signo de interrogación si no se pudo saber—, y la lista se ordena sola: primero los que transmiten, de más a menos espectadores, y luego los demás por orden alfabético; se vuelve a consultar cada minuto mientras la caja sigue abierta. Las marcas solo corren en campañas abiertas: en una próxima o cerrada la caja enseña la lista con sus fotos, en el orden de la campaña, sin marcas y sin volver a consultar. En las de recompensas, que no tienen lista, el aviso dice que Twitch no la publica. Y el clic en un enlace que el script reescribió lo abre en una pestaña nueva, con la campaña incluida. Y los canales que nombra la propia página —«Ve a un canal participante en vivo, como…» y los del inventario— también se abren en una pestaña nueva, para que la lista de drops siga donde la dejaste. Y en la ventana «Reclamar oferta» de una recompensa que se entrega como código, un botón «Copiar» entre el código y «Canjear» lo deja entero en el portapapeles —el campo lo corta—; solo sale si la ventana trae código.",
				scriptInfoAuthor: "Autor:",
				scriptInfoLanguages: "Idiomas:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Privacidad:",
				scriptInfoPrivacyText: "Tus keywords y ajustes se guardan solo en tu navegador. Las consultas de drops van a gql.twitch.tv con tu propia sesión (el token nunca se guarda en disco); si eso falla, se usa la API pública dropsalerts.com, que solo recibe una petición sin datos tuyos. No se envía nada al autor del script.",

				readingApiDrops: "Leyendo cambios en drops desde GQL/API...",
				timeRemaining: "Tiempo restante",
				progress: "Progreso",
				rewards: "Recompensas",
				minutesShort: "min",
				dropDetails: "Detalle del drop",
				participatingChannels: "Canales participantes",
				participatingChannelsHint: "Mira cualquiera de estos canales para ganar las recompensas de esta campaña.",
				seeAllChannels: "Ver los {n} canales participantes",
				liveBadgeOffline: "Desconectado",
				liveTipLive: "En vivo · {n} espectadores",
				liveTipOffline: "No está transmitiendo el juego de esta campaña",
				liveTipUnknown: "No se pudo saber si está en vivo",
				liveTipChecking: "Comprobando si está en vivo…",
				whoIsLiveNow: "Ver quién está en directo ahora",
				wholeCategoryChannels: "En esta campaña participa toda la categoría, no una lista de canales.",
				rewardCampaignNoList: "Twitch no publica la lista de canales de esta campaña de recompensas: el enlace lleva a quien está en directo en la categoría.",
				copyCode: "Copiar",
				copyCodeDone: "¡Copiado!",
				copyCodeFailed: "Falló",
				earnedUnclaimed: "ganado, falta reclamar",
				urgentUnclaimed: "sin reclamar",
				filterPending: "Algo pendiente",
				filterSoon: "Cierra pronto",
				filterUnclaimed: "Sin reclamar",
				filterQuick: "Tramo ≤ 1 h",
				filterSubs: "Con subs",
				filterBarHint: "Filtra solo la pestaña de abiertos. Los filtros se combinan: una tarjeta tiene que pasarlos todos.",
				noResultsFiltered: "Nada pasa los filtros activos.",
				clearFilters: "Quitar filtros",
				negativeKeywordHint: "escribe -palabra para descartar",
				sortLabel: "Orden:",
				sortUrgent: "Lo que antes cierra",
				sortCheapest: "Lo más barato",
				sortCheapestHint: "Ordena por lo que menos tiempo te pide para sacar algo. Solo cuenta el tiempo: lo que pide suscripción no pasa por barato, y lo que solo se saca con subs va al final. El ⏱ de la tarjeta es otra cuenta: lo que cuesta llevárselo todo.",
				remainingToFinish: "lo que te falta para llevártelo todo de aquí",
				noInventoryData: "Sin inventario: no se sabe qué tienes reclamado ni cuánto llevas visto.",
				noApiData: "Sin datos: no se pudieron leer los drops ni de Twitch ni de la API pública. No es que no haya campañas; prueba a recargar en unos minutos.",
				noNotifications: "Sin alertas",
				urgentClosesIn: "cierra en",
				urgentNeed: "te faltan",
				urgentMinimum: "lo mínimo",
				urgentNoTime: "no da tiempo",
				claimedInventoryTitle: "Reclamados",
				subShort: "sub",
				subsRequirement: "Se desbloquea con suscripciones, no viendo"
			},
			en: {

				addKeyword: "Add Keyword",
				deleteKeywordTooltip: "Click to delete keyword",
				deleteKeywordQuestion: "Delete keyword \"{kw}\"?",
				editKeywords: "Edit Keywords",
				resetKeywords: "Reset to Default",
				confirmReset: "Reset keywords to default?",
				keywordsRestored: "Keywords restored. Reloading...",
				keywordsModified: "Keywords modified. These are the current keywords: ",
				reloading: "Reloading...",
				currentKeywords: "Current keywords (click on one to delete):",
				noResults: "No drops matched your keywords.",
				dropsActive: "Active Drops",
				dropsExpired: "Expired Drops",
				editPrompt: "Comma-separated keywords:",
				reload: "Reload drops",
				resetAlertsHidden: "Reset alerts & hidden",
				confirmResetAlertsHidden: "Reset alerts and bring back what you dismissed from the inventory with the ✕? Every campaign matching your keywords will show up as new again (🔔).",
				hideExpired: "Hide expired/completed from inventory, automatic drops claiming",
				hideActive: "Hide active from inventory",
				removeInventory: "Click to remove from inventory; to show it again press \"Reset alerts & hidden\"",
				changes_detected: "Changes detected",
				viewed: "Shown",
				markAllAsViewed: "Mark all as viewed",
				accept: "Accept",
				cancel: "Cancel",
				yes: "Yes",
				no: "No",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Copy to share",
				collapsePanel: "Hide the panel",
				expandPanel: "Show the panel",
				shareCopied: "Copied",

				scriptInfoTitle: "Script Information",
				scriptInfoName: "Name:",
				scriptInfoVersion: "Version:",
				scriptInfoDescription: "Description:",
				scriptInfoDescriptionText: "Highlights the drop campaigns matching your keywords on the page itself: purple for open, red for closed. The panel lists them split into active and expired, with the date window, the keyword that matched and each reward with the hours it needs. It fills from Twitch's own API, so it works the same in the inventory without pulling you over to campaigns, and while the answer is on its way it stays quiet instead of reporting a zero it does not know yet. Rewards you already own are ticked and struck through one by one, and a badge with nothing left to earn drops the watch time it asked for. And a chest that opens several times —once a day, say— shows how many it has given, «3/6», as Twitch counts it, because the history only records the first. What you already earned but have not collected is flagged apart with 🎁 —not dimmed— because it only needs a click, and the closing warning counts those too. What is about to close comes first: when a reward you do not own yet runs out of time within 72 hours, its card says how long is left and how much watch time you still need —red under 24 hours— or that it no longer fits, and the same ⏳ lands on the campaign's card on the page. Keywords are editable: click one to delete it, + to add, edit them in bulk or reset to the defaults. A keyword starting with \"-\" excludes: \"-console\" drops the campaign even if another keyword had found it, and takes the highlight, the card and the alert with it. And five view filters trim the open list without touching anything else —what you still have left, what closes soon, what you already earned and have not collected, what takes an hour or less, and what asks for a subscription—: they combine, so a card has to pass all of them; they are remembered, and the tab says how many cards are showing out of how many there are. \"☑ Something left\" does not count what asks for a subscription: a campaign with only that left shows up under \"⭐ Needs subs\". The open list is sorted by whatever closes first or by whatever asks the least time, your choice; there only time counts, so what asks for a subscription does not pass for cheap and what you can only get with subs goes last. And every open campaign carries, on its own card on the page, the time you still need to take everything that is left —its most expensive reward, because the watch time is per campaign—, so the cost is visible while scrolling. If the inventory never arrives —without it there is no telling what you own or how much you have watched— the panel says so instead of going quiet with its marks switched off. Pointing at a drop in progress says exactly how much watch time is left —Twitch only gives a bar and a rounded percentage—, and it says it in the script's own box, the same one every hint it writes uses, with the figure recomputed each time you point. In the inventory you can see a drop's details (progress and time remaining), dismiss entries with the ✕ —\"Reset alerts & hidden\" brings them back— and tick a checkbox that hides expired/completed and turns on automatic claiming. And with it ticked, if you are on \"All Campaigns\" and something is earned but not claimed, it switches to \"Inventory\", claims it and comes back; once per drop, so that what cannot be collected from there does not pull you off the campaigns on every reload. A 🔗 on every open campaign copies its name, its dates, every reward with what it asks and a link that opens it on Twitch: text and not an image, so it stays searchable and the link stays clickable. It flags campaigns that changed since you last looked with a 🔔 —in the panel and on the card itself— plus a pending count and an 👁️ button that also takes you to the campaign. And clicking a panel card takes you to its campaign on the page —from another page, such as the inventory, switching to the campaigns view first—, and on arrival the panel goes back to that card and highlights it for a few seconds in its section's color, so you don't lose sight of it. And a campaign's name in the inventory does the same as its card: instead of Twitch's link, which opens the list at the top, it leaves you in front of the campaign with its card highlighted. And a campaign that closed without you finishing it disappears from the inventory too —asked about by its own id once the panel has stopped listing it— unless it still has a claim button or a Connect button inside. And what you already earned that only waits for you to link the game's account —Twitch puts Connect where Claim would go— is never hidden: it is not collected, and the checkbox cannot collect it for you. The «participating live channel» link stops pointing at the drops tag and points at the campaign itself, in bold so you can see which one changed: where the campaign has a channel list, clicking opens it in a box —ctrl-click still opens the usual link—, and where the whole category takes part the hint says so. And reward campaigns that link their category bare get the same. Pointing at the link, a hint says how many channels the list holds, and in that box each channel shows its picture and a mark saying whether it is live —purple with its viewer count, grey if it is not streaming the campaign's game, a question mark if it could not be found out—, and the list sorts itself: those streaming first, from most to fewest viewers, then the rest alphabetically; it is checked again every minute while the box stays open. The marks only run on open campaigns: on an upcoming or closed one the box shows the list with its pictures, in the campaign's order, with no marks and no repeat queries. On reward campaigns, which have no list, the hint says Twitch does not publish one. And clicking a link the script rewrote opens it in a new tab, campaign included. And the channels the page itself names —«Go to a participating live channel, including…» and those in the inventory— open in a new tab too, so the drops list stays where you left it. And in the «Claim Offer» window of a reward delivered as a code, a «Copy» button between the code and «Redeem» puts the whole code on the clipboard —the field cuts it short—; it only appears when the window does carry a code.",
				scriptInfoAuthor: "Author:",
				scriptInfoLanguages: "Languages:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Privacy:",
				scriptInfoPrivacyText: "Your keywords and settings stay in your browser only. Drop queries go to gql.twitch.tv using your own session (the token is never written to disk); if that fails, the public API dropsalerts.com is used, which only receives a request with none of your data. Nothing is sent to the script author.",

				readingApiDrops: "Reading drop changes from GQL/API...",
				timeRemaining: "Time remaining",
				progress: "Progress",
				rewards: "Rewards",
				minutesShort: "min",
				dropDetails: "Drop details",
				participatingChannels: "Participating channels",
				participatingChannelsHint: "Watch any of these channels to earn this campaign's rewards.",
				seeAllChannels: "See all {n} participating channels",
				liveBadgeOffline: "Offline",
				liveTipLive: "Live · {n} viewers",
				liveTipOffline: "Not streaming this campaign's game",
				liveTipUnknown: "Could not tell whether it is live",
				liveTipChecking: "Checking whether it is live…",
				whoIsLiveNow: "See who is live right now",
				wholeCategoryChannels: "This campaign is open to the whole category, not a list of channels.",
				rewardCampaignNoList: "Twitch does not publish this reward campaign's channel list: the link takes you to who is live in the category.",
				copyCode: "Copy",
				copyCodeDone: "Copied!",
				copyCodeFailed: "Failed",
				earnedUnclaimed: "earned, not claimed",
				urgentUnclaimed: "unclaimed",
				filterPending: "Something left",
				filterSoon: "Closing soon",
				filterUnclaimed: "Unclaimed",
				filterQuick: "Tier ≤ 1 h",
				filterSubs: "Needs subs",
				filterBarHint: "Filters the active tab only. Filters combine: a card has to pass all of them.",
				noResultsFiltered: "Nothing matches the active filters.",
				clearFilters: "Clear filters",
				negativeKeywordHint: "type -word to exclude",
				sortLabel: "Sort:",
				sortUrgent: "Closing first",
				sortCheapest: "Cheapest first",
				sortCheapestHint: "Sorts by what asks the least watch time to get something. Only time counts: what asks for a subscription does not pass for cheap, and what you can only get with subs goes last. The ⏱ on the card is a different figure: what it costs to take everything.",
				remainingToFinish: "what you still need to take everything from here",
				noInventoryData: "No inventory: what you own and how much you have watched are unknown.",
				noApiData: "No data: the drops could not be read from Twitch or from the public API. It does not mean there are no campaigns; try reloading in a few minutes.",
				noNotifications: "No alerts",
				urgentClosesIn: "closes in",
				urgentNeed: "you still need",
				urgentMinimum: "minimum",
				urgentNoTime: "not enough time",
				claimedInventoryTitle: "Claimed",
				subShort: "sub",
				subsRequirement: "Unlocked with subscriptions, not by watching"
			},
			de: {
				scriptInfoPrivacyText: "Deine Schlüsselwörter und Einstellungen bleiben nur in deinem Browser. Drop-Abfragen gehen an gql.twitch.tv mit deiner eigenen Sitzung (das Token wird nie auf die Festplatte geschrieben); scheitert das, wird die öffentliche API dropsalerts.com genutzt, die nur eine Anfrage ohne jegliche Daten von dir erhält. An den Autor des Skripts wird nichts gesendet.",
				urgentMinimum: "mindestens",
				remainingToFinish: "was dir noch fehlt, um hier alles mitzunehmen",
				scriptInfoPrivacy: "Datenschutz:",
				addKeyword: "Keyword hinzufügen",
				deleteKeywordTooltip: "Klicken um Keyword zu löschen", deleteKeywordQuestion: "Keyword löschen \"{kw}\"?",
				editKeywords: "Keywords bearbeiten", resetKeywords: "Standard wiederherstellen",
				confirmReset: "Keywords auf Standard zurücksetzen?",
				keywordsRestored: "Keywords wiederhergestellt. Neu laden...",
				keywordsModified: "Schlüsselwörter geändert. Das sind die aktuellen: ",
				reloading: "Neu laden...", currentKeywords: "Aktuelle Keywords (klicken zum Löschen):",
				noResults: "Keine Drops gefunden.", dropsActive: "Offene Drops",
				dropsExpired: "Geschlossene Drops",
				editPrompt: "Kommagetrennte Keywords:",
				reload: "Drops neu laden",
				resetAlertsHidden: "Hinweise & Ausgeblendete zurücksetzen",
				confirmResetAlertsHidden: "Hinweise zurücksetzen und das mit ✕ aus dem Inventar Verworfene zurückholen? Jede Kampagne, die zu deinen Keywords passt, erscheint wieder als neu (🔔).",
				hideExpired: "Abgelaufene/erledigte aus dem Inventar ausblenden, Drops automatisch abholen",
				hideActive: "Aktive aus dem Inventar ausblenden",
				removeInventory: "Zum Entfernen aus dem Inventar klicken; zum erneuten Anzeigen „Hinweise & Ausgeblendete zurücksetzen“ drücken",
				changes_detected: "Änderungen erkannt", viewed: "Anzeigen",
				markAllAsViewed: "Alle als gesehen markieren",
				accept: "Akzeptieren", cancel: "Abbrechen", yes: "Ja", no: "Nein",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Zum Teilen kopieren",
				collapsePanel: "Panel ausblenden",
				expandPanel: "Panel anzeigen",
				shareCopied: "Kopiert",
				scriptInfoTitle: "Skript-Informationen", scriptInfoName: "Name:",
				scriptInfoVersion: "Version:", scriptInfoDescription: "Beschreibung:",
				scriptInfoDescriptionText: "Hebt die Drop-Kampagnen, die zu deinen Schlüsselwörtern passen, direkt auf der Seite hervor: violett für offene, rot für geschlossene. Das Panel listet sie getrennt nach aktiv und beendet auf, mit dem Datumsfenster, dem Schlüsselwort, das sie gefunden hat, und jeder Belohnung samt der Stunden, die sie verlangt. Es füllt sich aus der eigenen API von Twitch, funktioniert also im Inventar genauso, ohne dich zu den Kampagnen zu ziehen, und solange die Antwort unterwegs ist, bleibt es still, statt eine Null zu melden, die es noch nicht kennt. Belohnungen, die du schon hast, sind einzeln abgehakt und durchgestrichen, und ein Abzeichen, bei dem nichts mehr offen ist, verliert seine Zeitangabe. Und eine Truhe, die sich mehrmals öffnet —etwa einmal am Tag—, zeigt, wie oft schon, «3/6», so wie Twitch zählt, denn der Verlauf vermerkt nur das erste Mal. Was du bereits verdient, aber nicht abgeholt hast, steht separat mit 🎁 und ungedimmt, weil nur ein Klick fehlt, und die Schlusswarnung zählt es mit. Was kurz vor dem Ende steht, kommt zuerst: läuft einer Belohnung, die du noch nicht hast, in weniger als 72 Stunden die Zeit ab, sagt ihre Karte, wie viel bleibt und wie viel Sehzeit dir noch fehlt —unter 24 Stunden in Rot— oder dass es nicht mehr reicht, und dasselbe ⏳ landet auf der Karte der Kampagne auf der Seite. Schlüsselwörter sind bearbeitbar: eines anklicken, um es zu löschen, + zum Hinzufügen, alle auf einmal bearbeiten oder die Standardliste wiederherstellen. Ein Schlüsselwort, das mit „-“ beginnt, schließt aus: „-console“ lässt die Kampagne draußen, auch wenn ein anderes Schlüsselwort sie gefunden hätte, und nimmt Hervorhebung, Karte und Warnung mit. Und fünf Ansichtsfilter kürzen die Liste der offenen, ohne sonst etwas anzurühren —was dir noch fehlt, was bald schließt, was du verdient und nicht abgeholt hast, was in einer Stunde oder weniger zu holen ist, und was ein Abo verlangt—: sie werden kombiniert, eine Karte muss also alle erfüllen; sie werden gemerkt, und der Reiter sagt, wie viele Karten von wie vielen zu sehen sind. „☑ Noch offen“ zählt nicht mit, was ein Abo verlangt: Eine Kampagne, bei der nur das übrig ist, erscheint unter „⭐ Mit Abo“. Die Liste der offenen wird nach dem sortiert, was zuerst schließt, oder nach dem, was am wenigsten Zeit verlangt, wie du willst; dabei zählt nur die Zeit, also gilt, was ein Abo verlangt, nicht als günstig, und was es nur mit Abos gibt, kommt ans Ende. Und jede offene Kampagne trägt auf ihrer eigenen Karte auf der Seite die Zeit, die dir fehlt, um alles Verbleibende mitzunehmen —ihre teuerste Belohnung, denn die Sehzeit gilt pro Kampagne—, sodass die Kosten beim Scrollen sichtbar sind. Kommt das Inventar nicht an —ohne es lässt sich nicht sagen, was du hast oder wie viel du gesehen hast—, sagt das Panel es, statt mit abgeschalteten Markierungen zu schweigen. Auf einen laufenden Drop zu zeigen sagt genau, wie viel Zuschauzeit noch fehlt —Twitch gibt nur einen Balken und einen gerundeten Prozentwert—, und es sagt es in der eigenen Box des Skripts, derselben, die alle seine Hinweise benutzen, mit der Zahl bei jedem Zeigen neu berechnet. Im Inventar kannst du die Details eines Drops ansehen (Fortschritt und Restzeit), Einträge mit dem ✕ verwerfen —„Hinweise & Ausgeblendete zurücksetzen“ bringt sie zurück— und ein Kästchen ankreuzen, das Beendetes/Erledigtes ausblendet und das automatische Abholen einschaltet. Und angekreuzt wechselt es, wenn du auf „Alle Kampagnen“ bist und etwas verdient, aber nicht abgeholt ist, zu „Inventar“, holt es ab und kommt zurück; einmal pro Drop, damit dich, was sich dort nicht abholen lässt, nicht bei jedem Neuladen von den Kampagnen wegholt. Ein 🔗 auf jeder offenen Kampagne kopiert ihren Namen, ihre Daten, jede Belohnung mit dem, was sie verlangt, und einen Link, der sie auf Twitch öffnet: Text und kein Bild, also bleibt es durchsuchbar und der Link klickbar. Kampagnen, die sich seit deinem letzten Blick geändert haben, markiert es mit einem 🔔 —im Panel und auf der Karte selbst— dazu eine Zahl offener Änderungen und eine 👁️-Schaltfläche, die dich außerdem zur Kampagne bringt. Und ein Klick auf eine Karte im Panel bringt dich zu ihrer Kampagne auf der Seite —von einer anderen Seite wie dem Inventar wird zuerst zur Kampagnenansicht gewechselt—, und nach der Ankunft kehrt das Panel zu dieser Karte zurück und hebt sie einige Sekunden in der Farbe ihres Bereichs hervor, damit du sie nicht aus den Augen verlierst. Und der Name einer Kampagne im Inventar macht dasselbe wie ihre Karte: Statt des Twitch-Links, der die Liste ganz oben öffnet, landest du direkt bei der Kampagne, mit hervorgehobener Karte. Und eine Kampagne, die endete, ohne dass du sie abgeschlossen hast, verschwindet ebenfalls aus dem Inventar —sie wird über ihre eigene ID abgefragt, sobald das Panel sie nicht mehr listet—, außer es steckt noch eine Abhol- oder eine „Verknüpfen“-Schaltfläche darin. Und was du schon verdient hast und nur darauf wartet, dass du das Spielkonto verknüpfst —Twitch setzt dort „Verknüpfen“ hin, wo „Abholen“ stünde—, wird nie ausgeblendet: Es ist nicht abgeholt, und das Kästchen kann es nicht für dich abholen. Der Link «teilnehmenden Live-Kanal» zeigt nicht mehr auf das Drops-Tag, sondern auf die Kampagne selbst, fett, damit man sieht, welcher sich geändert hat: Hat die Kampagne eine Kanalliste, öffnet ein Klick sie in einem Kasten —mit Strg öffnet sich der gewohnte Link—, und nimmt die ganze Kategorie teil, sagt es der Hinweis. Und Belohnungskampagnen, die ihre Kategorie ohne Filter verlinken, bekommen dasselbe. Zeigt man auf den Link, nennt ein Hinweis, wie viele Kanäle die Liste hat, und in diesem Fenster zeigt jeder Kanal sein Profilbild und eine Markierung, ob er live ist —lila mit seiner Zuschauerzahl, grau, wenn er das Spiel der Kampagne nicht streamt, ein Fragezeichen, wenn es sich nicht feststellen ließ—, und die Liste sortiert sich selbst: zuerst die, die streamen, von den meisten zu den wenigsten Zuschauern, dann der Rest alphabetisch; solange es offen ist, wird jede Minute neu nachgesehen. Die Markierungen laufen nur bei offenen Kampagnen: bei einer kommenden oder beendeten zeigt das Fenster die Liste mit ihren Bildern, in der Reihenfolge der Kampagne, ohne Markierungen und ohne erneute Abfrage. Bei Belohnungskampagnen, die keine Liste haben, sagt der Hinweis, dass Twitch keine veröffentlicht. Und ein Klick auf einen vom Skript umgeschriebenen Link öffnet ihn in einem neuen Tab, samt Kampagne. Und die Kanäle, die die Seite selbst nennt —«Geh zu einem teilnehmenden Live-Kanal, zum Beispiel…» und die im Inventar—, öffnen sich ebenfalls in einem neuen Tab, damit die Drops-Liste bleibt, wo du sie verlassen hast. Und im Fenster «Hol dir jetzt dein Loot ab» einer Belohnung, die als Code ausgeliefert wird, legt ein Knopf «Kopieren» zwischen dem Code und «Erhalten» den ganzen Code in die Zwischenablage —das Feld schneidet ihn ab—; er erscheint nur, wenn das Fenster wirklich einen Code enthält.",
				scriptInfoAuthor: "Autor:", scriptInfoLanguages: "Sprachen:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "Drop-Änderungen werden von GQL/API gelesen...",
				timeRemaining: "Restzeit",
				progress: "Fortschritt",
				rewards: "Belohnungen",
				minutesShort: "min",
				dropDetails: "Drop-Details",
				participatingChannels: "Teilnehmende Kanäle",
				participatingChannelsHint: "Schau einen dieser Kanäle, um die Belohnungen dieser Kampagne zu erhalten.",
				seeAllChannels: "Alle {n} teilnehmenden Kanäle ansehen",
				liveBadgeOffline: "Offline",
				liveTipLive: "Live · {n} Zuschauer",
				liveTipOffline: "Streamt das Spiel dieser Kampagne gerade nicht",
				liveTipUnknown: "Konnte nicht feststellen, ob live gestreamt wird",
				liveTipChecking: "Prüfe, ob live gestreamt wird…",
				whoIsLiveNow: "Sehen, wer gerade live ist",
				wholeCategoryChannels: "Diese Kampagne gilt für die gesamte Kategorie, nicht für eine Kanalliste.",
				rewardCampaignNoList: "Twitch veröffentlicht die Kanalliste dieser Belohnungskampagne nicht: Der Link führt zu denen, die in der Kategorie live sind.",
				copyCode: "Kopieren",
				copyCodeDone: "Kopiert!",
				copyCodeFailed: "Fehlgeschlagen",
				earnedUnclaimed: "verdient, nicht abgeholt",
				urgentUnclaimed: "nicht abgeholt",
				filterPending: "Noch offen",
				filterSoon: "Endet bald",
				filterUnclaimed: "Nicht abgeholt",
				filterQuick: "Stufe ≤ 1 Std.",
				filterSubs: "Mit Abo",
				filterBarHint: "Filtert nur den Tab „Offene Drops“. Die Filter werden kombiniert: Eine Karte muss alle erfüllen.",
				noResultsFiltered: "Nichts entspricht den aktiven Filtern.",
				clearFilters: "Filter entfernen",
				negativeKeywordHint: "-wort schreiben zum Ausschließen",
				sortLabel: "Sortierung:",
				sortUrgent: "Endet zuerst",
				sortCheapest: "Günstigstes zuerst",
				sortCheapestHint: "Sortiert danach, was am wenigsten Zuschauzeit verlangt, um überhaupt etwas zu bekommen. Es zählt nur die Zeit: Was ein Abo verlangt, gilt nicht als günstig, und was es nur mit Abos gibt, kommt ans Ende. Das ⏱ auf der Karte ist eine andere Rechnung: was es kostet, alles mitzunehmen.",
				noInventoryData: "Kein Inventar: unbekannt, was du hast und wie viel du geschaut hast.",
				noApiData: "Keine Daten: Die Drops ließen sich weder von Twitch noch von der öffentlichen API lesen. Das heißt nicht, dass es keine Kampagnen gibt; lade in ein paar Minuten neu.",
				noNotifications: "Keine Hinweise",
				urgentClosesIn: "endet in",
				urgentNeed: "dir fehlen",
				urgentNoTime: "Zeit reicht nicht",
				claimedInventoryTitle: "Beansprucht",
				subShort: "Abo",
				subsRequirement: "Wird mit Abos freigeschaltet, nicht durch Zuschauen"
			},
			fr: {
				scriptInfoPrivacyText: "Tes mots-clés et tes réglages restent uniquement dans ton navigateur. Les requêtes de drops vont à gql.twitch.tv avec ta propre session (le jeton n'est jamais écrit sur le disque) ; si cela échoue, l'API publique dropsalerts.com est utilisée, et elle ne reçoit qu'une requête sans aucune donnée te concernant. Rien n'est envoyé à l'auteur du script.",
				urgentMinimum: "au minimum",
				remainingToFinish: "ce qu'il te manque pour tout emporter d'ici",
				scriptInfoPrivacy: "Confidentialité :",
				addKeyword: "Ajouter un mot-clé",
				deleteKeywordTooltip: "Cliquez pour supprimer le mot-clé", deleteKeywordQuestion: "Supprimer le mot-clé \"{kw}\"?",
				editKeywords: "Modifier les mots-clés", resetKeywords: "Réinitialiser par défaut",
				confirmReset: "Réinitialiser les mots-clés par défaut ?",
				keywordsRestored: "Mots-clés restaurés. Rechargement...",
				keywordsModified: "Mots-clés modifiés. Voici les actuels : ",
				reloading: "Rechargement...", currentKeywords: "Mots-clés actuels (cliquez pour supprimer) :",
				noResults: "Aucun drop ne correspond à vos mots-clés.",
				dropsActive: "Drops ouverts", dropsExpired: "Drops fermés",
				editPrompt: "Mots-clés séparés par des virgules :",
				reload: "Recharger les drops",
				resetAlertsHidden: "Réinitialiser alertes et masqués",
				confirmResetAlertsHidden: "Réinitialiser les alertes et ramener ce que tu as écarté de l'inventaire avec le ✕ ? Chaque campagne qui correspond à tes mots-clés réapparaîtra comme nouvelle (🔔).",
				hideExpired: "Masquer les terminés/complétés de l'inventaire, réclamation automatique des drops",
				hideActive: "Masquer les actifs de l'inventaire",
				removeInventory: "Clique pour retirer de l'inventaire ; pour le réafficher, appuie sur « Réinitialiser alertes et masqués »",
				changes_detected: "Changements détectés", viewed: "Afficher",
				markAllAsViewed: "Tout marquer comme vu",
				accept: "Accepter", cancel: "Annuler", yes: "Oui", no: "Non",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Copier pour partager",
				collapsePanel: "Masquer le panneau",
				expandPanel: "Afficher le panneau",
				shareCopied: "Copié",
				scriptInfoTitle: "Informations du script", scriptInfoName: "Nom :",
				scriptInfoVersion: "Version :", scriptInfoDescription: "Description :",
				scriptInfoDescriptionText: "Met en évidence, sur la page même, les campagnes de drops qui correspondent à tes mots-clés : violet pour les ouvertes, rouge pour les fermées. Le panneau les liste séparées en actives et terminées, avec la fenêtre de dates, le mot-clé qui l'a trouvée et chaque récompense avec les heures qu'elle demande. Il se remplit depuis l'API de Twitch elle-même, il fonctionne donc pareil dans l'inventaire sans t'emmener vers les campagnes, et pendant que la réponse est en route il se tait au lieu d'annoncer un zéro qu'il ne connaît pas encore. Les récompenses que tu as déjà sont cochées et barrées une à une, et un badge qui n'a plus rien à gagner perd son temps de visionnage. Et un coffre qui s'ouvre plusieurs fois —une fois par jour, par exemple— indique combien il en a déjà donné, «3/6», selon le compte de Twitch, car l'historique ne note que la première. Ce que tu as déjà gagné sans l'avoir récupéré est à part, avec 🎁 et sans être atténué, parce qu'il ne manque qu'un clic, et l'avertissement de fermeture les compte aussi. Ce qui est sur le point de fermer passe en premier : quand le temps d'une récompense que tu n'as pas encore s'épuise en moins de 72 heures, sa carte dit combien il reste et combien de visionnage il te manque —en rouge sous 24 heures— ou que ça ne rentre plus, et le même ⏳ se pose sur la carte de la campagne sur la page. Les mots-clés sont modifiables : clique sur l'un pour le supprimer, + pour en ajouter, modifie-les en bloc ou rétablis ceux d'origine. Un mot-clé qui commence par « - » exclut : « -console » écarte la campagne même si un autre mot-clé l'avait trouvée, et emporte avec lui la mise en évidence, la carte et l'alerte. Et cinq filtres d'affichage réduisent la liste des ouvertes sans rien toucher d'autre —ce qu'il te reste, ce qui ferme bientôt, ce que tu as gagné sans le récupérer, ce qui se prend en une heure ou moins, et ce qui demande un abonnement— : ils se combinent, et une carte doit tous les satisfaire ; ils sont mémorisés, et l'onglet dit combien de cartes s'affichent sur combien il y en a. « ☑ Reste à faire » ne compte pas ce qui demande un abonnement : une campagne à laquelle il ne reste que cela apparaît avec « ⭐ Avec abo ». La liste des ouvertes se trie par ce qui ferme le plus tôt ou par ce qui demande le moins de temps, à ton choix ; là, seul le temps compte, donc ce qui demande un abonnement ne passe pas pour bon marché et ce qu'on n'obtient qu'avec des abonnements passe à la fin. Et chaque campagne ouverte porte, sur sa propre carte de la page, le temps qu'il te manque pour tout emporter —sa récompense la plus chère, parce que le visionnage compte par campagne—, si bien que le coût se voit en défilant. Si l'inventaire n'arrive pas —sans lui, impossible de savoir ce que tu as ni combien tu as regardé—, le panneau le dit au lieu de rester muet avec ses marques éteintes. Pointer un drop en cours dit exactement combien de temps de visionnage il manque —Twitch ne donne qu'une barre et un pourcentage arrondi— et il le dit dans la boîte propre du script, la même que tous ses messages, avec le chiffre recalculé chaque fois que tu pointes. Dans l'inventaire tu peux voir le détail d'un drop (progression et temps restant), écarter des entrées avec le ✕ —« Réinitialiser alertes et masqués » les ramène— et cocher une case qui masque les terminés/complétés et active la réclamation automatique. Et une fois cochée, si tu es sur « Toutes les campagnes » et qu'il y a quelque chose de gagné mais pas réclamé, il passe à « Inventaire », le réclame et revient ; une fois par drop, pour que ce qui ne peut pas être récupéré là-bas ne te sorte pas des campagnes à chaque rechargement. Un 🔗 sur chaque campagne ouverte copie son nom, ses dates, chaque récompense avec ce qu'elle demande et un lien qui l'ouvre sur Twitch : du texte et non une image, donc ça reste cherchable et le lien reste cliquable. Il signale avec un 🔔 —dans le panneau et sur la carte elle-même— les campagnes qui ont changé depuis ta dernière visite, avec un compte d'éléments en attente et un bouton 👁️ qui t'emmène en plus jusqu'à la campagne. Et cliquer sur une carte du panneau t'emmène à sa campagne sur la page —depuis une autre page, comme l'inventaire, en passant d'abord à la vue des campagnes—, et à l'arrivée le panneau revient à cette carte et la met en évidence quelques secondes avec la couleur de sa section, pour que tu ne la perdes pas de vue. Et le nom d'une campagne dans l'inventaire fait la même chose que sa carte : au lieu du lien de Twitch, qui ouvre la liste tout en haut, il t'amène devant la campagne, avec sa carte mise en évidence. Et une campagne fermée sans que tu l'aies terminée disparaît aussi de l'inventaire —on l'interroge par son propre identifiant dès que le panneau cesse de la lister— sauf s'il y reste un bouton de réclamation ou un « Se connecter ». Et ce que tu as déjà gagné et qui attend seulement que tu lies le compte du jeu —Twitch met « Se connecter » là où irait « Obtenir »— n'est jamais masqué : ce n'est pas récupéré, et la case ne peut pas le récupérer à ta place. Le lien « chaîne en live participante » ne pointe plus vers le tag des drops mais vers la campagne elle-même, en gras pour qu'on voie lequel a changé : si la campagne a une liste de chaînes, le clic l'ouvre dans une boîte —avec Ctrl, le lien habituel s'ouvre—, et si toute la catégorie participe, l'infobulle le dit. Et les campagnes de récompenses qui lient leur catégorie sans filtre reçoivent la même chose. En pointant le lien, une info-bulle indique combien de chaînes compte la liste, et dans cette fenêtre, chaque chaîne affiche sa photo et une marque indiquant si elle est en direct —violette avec son nombre de spectateurs, grise si elle ne diffuse pas le jeu de la campagne, un point d'interrogation si on n'a pas pu le savoir—, et la liste se trie toute seule : d'abord celles qui diffusent, du plus au moins de spectateurs, puis les autres par ordre alphabétique ; tant qu'elle reste ouverte, c'est revérifié chaque minute. Les marques ne servent que pour les campagnes ouvertes : pour une campagne à venir ou terminée, la fenêtre montre la liste avec ses photos, dans l'ordre de la campagne, sans marques ni nouvelle requête. Pour les campagnes de récompenses, qui n'ont pas de liste, l'info-bulle dit que Twitch n'en publie pas. Et un clic sur un lien réécrit par le script l'ouvre dans un nouvel onglet, campagne comprise. Et les chaînes que la page cite elle-même —« Rendez-vous sur une chaîne participante en live, dont… » et celles de l'inventaire— s'ouvrent aussi dans un nouvel onglet, pour que la liste des drops reste là où tu l'as laissée. Et dans la fenêtre «Obtenir» d'une récompense livrée sous forme de code, un bouton «Copier» entre le code et le bouton «Obtenir» met le code entier dans le presse-papiers —le champ le coupe— ; il n'apparaît que si la fenêtre contient bien un code.",
				scriptInfoAuthor: "Auteur :", scriptInfoLanguages: "Langues :", scriptInfoGitHub: "GitHub :",
				readingApiDrops: "Lecture des changements de drops depuis GQL/API...",
				timeRemaining: "Temps restant",
				progress: "Progression",
				rewards: "Récompenses",
				minutesShort: "min",
				dropDetails: "Détail du drop",
				participatingChannels: "Chaînes participantes",
				participatingChannelsHint: "Regarde n'importe laquelle de ces chaînes pour obtenir les récompenses de cette campagne.",
				seeAllChannels: "Voir les {n} chaînes participantes",
				liveBadgeOffline: "Hors ligne",
				liveTipLive: "En direct · {n} spectateurs",
				liveTipOffline: "Ne diffuse pas le jeu de cette campagne",
				liveTipUnknown: "Impossible de savoir si la chaîne est en direct",
				liveTipChecking: "Vérification du direct…",
				whoIsLiveNow: "Voir qui est en direct maintenant",
				wholeCategoryChannels: "Cette campagne concerne toute la catégorie, pas une liste de chaînes.",
				rewardCampaignNoList: "Twitch ne publie pas la liste des chaînes de cette campagne de récompenses : le lien mène à ceux qui sont en direct dans la catégorie.",
				copyCode: "Copier",
				copyCodeDone: "Copié !",
				copyCodeFailed: "Échec",
				earnedUnclaimed: "gagné, non réclamé",
				urgentUnclaimed: "non réclamés",
				filterPending: "Reste à faire",
				filterSoon: "Se termine bientôt",
				filterUnclaimed: "Non réclamés",
				filterQuick: "Palier ≤ 1 h",
				filterSubs: "Avec abo",
				filterBarHint: "Ne filtre que l’onglet « Drops ouverts ». Les filtres se combinent : une carte doit tous les satisfaire.",
				noResultsFiltered: "Rien ne passe les filtres actifs.",
				clearFilters: "Retirer les filtres",
				negativeKeywordHint: "écrivez -mot pour exclure",
				sortLabel: "Tri :",
				sortUrgent: "Ce qui ferme en premier",
				sortCheapest: "Le moins cher",
				sortCheapestHint: "Trie par ce qui demande le moins de temps de visionnage pour obtenir quelque chose. Seul le temps compte : ce qui demande un abonnement ne passe pas pour bon marché, et ce qu'on n'obtient qu'avec des abonnements passe à la fin. Le ⏱ de la carte est un autre calcul : ce que coûte tout emporter.",
				noInventoryData: "Sans inventaire : impossible de savoir ce que tu as ni combien tu as regardé.",
				noApiData: "Pas de données : impossible de lire les drops ni depuis Twitch ni depuis l'API publique. Ça ne veut pas dire qu'il n'y a pas de campagnes ; recharge dans quelques minutes.",
				noNotifications: "Aucune alerte",
				urgentClosesIn: "se termine dans",
				urgentNeed: "il te manque",
				urgentNoTime: "pas assez de temps",
				claimedInventoryTitle: "Réclamés",
				subShort: "sub",
				subsRequirement: "Se débloque avec des abonnements, pas en regardant"
			},
			pt: {
				scriptInfoPrivacyText: "As tuas palavras-chave e definições ficam apenas no teu navegador. As consultas de drops vão para gql.twitch.tv com a tua própria sessão (o token nunca é gravado no disco); se isso falhar, é usada a API pública dropsalerts.com, que apenas recebe um pedido sem quaisquer dados teus. Nada é enviado ao autor do script.",
				urgentMinimum: "no mínimo",
				remainingToFinish: "o que te falta para levar tudo daqui",
				scriptInfoPrivacy: "Privacidade:",
				addKeyword: "Adicionar Keyword",
				deleteKeywordTooltip: "Clique para deletar keyword", deleteKeywordQuestion: "Deletar keyword \"{kw}\"?",
				editKeywords: "Editar Keywords", resetKeywords: "Restaurar Padrão",
				confirmReset: "Restaurar keywords padrão?",
				keywordsRestored: "Keywords restauradas. Recarregando...",
				keywordsModified: "Palavras-chave alteradas. Estas são as atuais: ",
				reloading: "Recarregando...", currentKeywords: "Keywords atuais (clique para deletar):",
				noResults: "Nenhum drop encontrado com suas keywords.",
				dropsActive: "Drops Abertos", dropsExpired: "Drops Fechados",
				editPrompt: "Keywords separadas por vírgula:",
				reload: "Recarregar drops",
				resetAlertsHidden: "Repor alertas e ocultos",
				confirmResetAlertsHidden: "Repor os alertas e devolver ao inventário o que descartaste com o ✕? Todas as campanhas que correspondem às tuas keywords voltam a aparecer como novas (🔔).",
				hideExpired: "Ocultar fechados/completos do inventário, resgate automático de drops",
				hideActive: "Ocultar abertos do inventário",
				removeInventory: "Clica para remover do inventário; para mostrar de novo, carrega em «Repor alertas e ocultos»",
				changes_detected: "Alterações detetadas", viewed: "Mostrar",
				markAllAsViewed: "Marcar todas como vistas",
				accept: "Aceitar", cancel: "Cancelar", yes: "Sim", no: "Não",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Copiar para compartilhar",
				collapsePanel: "Ocultar o painel",
				expandPanel: "Mostrar o painel",
				shareCopied: "Copiado",
				scriptInfoTitle: "Informações do script", scriptInfoName: "Nome:",
				scriptInfoVersion: "Versão:", scriptInfoDescription: "Descrição:",
				scriptInfoDescriptionText: "Realça na própria página as campanhas de drops que correspondem às tuas palavras-chave: roxo as abertas, vermelho as fechadas. O painel lista-as separadas em ativas e fechadas, com a janela de datas, a palavra-chave que a encontrou e cada recompensa com as horas que pede. Enche-se a partir da própria API do Twitch, por isso funciona igual no inventário sem te levar para as campanhas, e enquanto a resposta vem a caminho cala-se em vez de cantar um zero que ainda não sabe. As recompensas que já tens vão com ✓ e riscadas, uma a uma, e o badge que não tem nada pendente fica sem o seu tempo. E um baú que se abre várias vezes —uma por dia, por exemplo— diz quantas já leva, «3/6», como a Twitch as conta, porque o histórico só regista a primeira. O que já ganhaste e não recolheste vai à parte, com 🎁 e sem atenuar, porque só lhe falta um clique, e o aviso de fecho também os conta. O que está a fechar vai primeiro: quando a uma recompensa que ainda não tens acaba o tempo em menos de 72 h, o seu cartão diz quanto falta e quanto te falta ver —vermelho abaixo de 24 h— ou que já não dá tempo, e o mesmo ⏳ cai no cartão da campanha na página. Palavras-chave editáveis: clica numa para a apagar, + para adicionar, edita-as em bloco ou restaura as predefinidas. Uma palavra-chave que começa por «-» descarta: «-console» deixa a campanha de fora mesmo que outra a tivesse encontrado, e leva com ela o realce, o cartão e o aviso. E cinco filtros de vista encurtam a lista de abertas sem tocar em mais nada —o que ainda te falta, o que fecha em breve, o que já ganhaste e não recolheste, o que se tira numa hora ou menos, e o que pede subscrição—: combinam-se, e um cartão tem de passar em todos; são recordados, e o separador diz quantos cartões se veem de quantos há. «☑ Falta algo» não conta o que pede subscrição: uma campanha a que só resta isso aparece com «⭐ Com subs». A lista de abertas ordena-se pelo que fecha primeiro ou pelo que pede menos tempo, à tua escolha; aí só conta o tempo, por isso o que pede subscrição não passa por barato e o que só se tira com subscrições vai para o fim. E cada campanha aberta leva no seu próprio cartão da página o tempo que te falta para levar tudo o que resta —a sua recompensa mais cara, porque o tempo visto é por campanha—, de modo que o custo se vê ao fazer scroll. Se o inventário não chegar —sem ele não se sabe o que tens nem quanto já viste—, o painel di-lo em vez de ficar calado com as marcas apagadas. Apontar um drop em curso diz exatamente quanto tempo de visualização falta —a Twitch só dá uma barra e uma percentagem arredondada— e di-lo na caixa própria do script, a mesma que usam todos os seus avisos, com o número recalculado sempre que o apontas. No inventário podes ver o detalhe de um drop (progresso e tempo restante), descartar entradas com o ✕ —«Repor alertas e ocultos» devolve-as— e marcar uma caixa que oculta o fechado/completo e ativa o resgate automático. E com ela marcada, se estiveres em «Todas as campanhas» e houver algo ganho por resgatar, passa para «Inventário», resgata-o e volta; uma vez por drop, para que o que não se pode resgatar dali não te tire das campanhas a cada recarga. Um 🔗 em cada campanha aberta copia o seu nome, as suas datas, cada recompensa com o que pede e um link que a abre no Twitch: texto e não imagem, por isso continua a poder pesquisar-se e o link continua clicável. Marca com 🔔 —no painel e no próprio cartão— as campanhas que mudaram desde a última vez, com uma contagem de pendentes e um botão 👁️ que ainda te leva até à campanha. E clicar num cartão do painel te leva à sua campanha na página —a partir de outra página, como o inventário, passando primeiro à vista de campanhas—, e ao chegar o painel volta a esse cartão e destaca-o por alguns segundos com a cor da sua secção, para que não o percas de vista. E o nome de uma campanha no inventário faz o mesmo que o seu cartão: em vez da ligação da Twitch, que abre a lista no topo, deixa-te diante da campanha, com o cartão destacado. E a campanha que fechou sem que a completasses também desaparece do inventário —pergunta-se por ela pelo seu próprio id quando o painel já deixou de a listar— a menos que lhe reste dentro um botão de resgate ou um «Conectar». E o que já ganhaste e só espera que ligues a conta do jogo —a Twitch põe «Conectar» onde iria «Resgatar»— nunca se oculta: não está resgatado, e a caixa não o pode resgatar por ti. A ligação «canal participante ao vivo» deixa de apontar para a tag de drops e aponta para a própria campanha, a negrito para se ver qual mudou: onde a campanha tem lista de canais, o clique abre-a numa caixa —com Ctrl abre-se a ligação de sempre—, e onde participa a categoria inteira o aviso di-lo. E as campanhas de recompensas que ligam a sua categoria sem filtro recebem o mesmo. Ao apontar o link, um aviso diz quantos canais tem a lista, e nessa caixa cada canal mostra a sua foto e uma marca que diz se está em direto —roxa com o número de espectadores, cinzenta se não está a transmitir o jogo da campanha, um ponto de interrogação se não foi possível saber—, e a lista ordena-se sozinha: primeiro os que estão a transmitir, de mais para menos espectadores, e depois os restantes por ordem alfabética; enquanto a caixa estiver aberta, volta a ser consultado a cada minuto. As marcas só correm em campanhas abertas: numa próxima ou encerrada, a caixa mostra a lista com as fotos, pela ordem da campanha, sem marcas e sem voltar a consultar. Nas de recompensas, que não têm lista, o aviso diz que a Twitch não a publica. E um clique num link que o script reescreveu abre-o num novo separador, com a campanha incluída. E os canais que a própria página nomeia —«Acesse um canal ao vivo participante, incluindo…» e os do inventário— também abrem num novo separador, para que a lista de drops fique onde a deixaste. E na janela «Receber oferta» de uma recompensa entregue como código, um botão «Copiar» entre o código e «Resgatar» põe o código inteiro na área de transferência —o campo corta-o—; só aparece quando a janela traz mesmo um código.",
				scriptInfoAuthor: "Autor:", scriptInfoLanguages: "Idiomas:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "A ler alterações de drops de GQL/API...",
				timeRemaining: "Tempo restante",
				progress: "Progresso",
				rewards: "Recompensas",
				minutesShort: "min",
				dropDetails: "Detalhe do drop",
				participatingChannels: "Canais participantes",
				participatingChannelsHint: "Assiste a qualquer um destes canais para ganhar as recompensas desta campanha.",
				seeAllChannels: "Ver os {n} canais participantes",
				liveBadgeOffline: "Offline",
				liveTipLive: "Em direto · {n} espectadores",
				liveTipOffline: "Não está a transmitir o jogo desta campanha",
				liveTipUnknown: "Não foi possível saber se está em direto",
				liveTipChecking: "A verificar se está em direto…",
				whoIsLiveNow: "Ver quem está ao vivo agora",
				wholeCategoryChannels: "Esta campanha abrange toda a categoria, não uma lista de canais.",
				rewardCampaignNoList: "A Twitch não publica a lista de canais desta campanha de recompensas: o link leva a quem está em direto na categoria.",
				copyCode: "Copiar",
				copyCodeDone: "Copiado!",
				copyCodeFailed: "Falhou",
				earnedUnclaimed: "ganho, falta resgatar",
				urgentUnclaimed: "sem resgatar",
				filterPending: "Falta algo",
				filterSoon: "Fecha em breve",
				filterUnclaimed: "Sem resgatar",
				filterQuick: "Nível ≤ 1 h",
				filterSubs: "Com subs",
				filterBarHint: "Filtra só a aba «Drops Abertos». Os filtros combinam-se: um cartão tem de passar em todos.",
				noResultsFiltered: "Nada passa nos filtros ativos.",
				clearFilters: "Remover filtros",
				negativeKeywordHint: "escreva -palavra para excluir",
				sortLabel: "Ordem:",
				sortUrgent: "O que fecha antes",
				sortCheapest: "O mais barato",
				sortCheapestHint: "Ordena pelo que menos tempo pede para levar alguma coisa. Só conta o tempo: o que pede subscrição não passa por barato, e o que só se tira com subscrições vai para o fim. O ⏱ do cartão é outra conta: o que custa levar tudo.",
				noInventoryData: "Sem inventário: não se sabe o que tens nem quanto já viste.",
				noApiData: "Sem dados: não foi possível ler os drops nem do Twitch nem da API pública. Não quer dizer que não haja campanhas; experimenta recarregar daqui a uns minutos.",
				noNotifications: "Nenhum alerta",
				urgentClosesIn: "fecha em",
				urgentNeed: "faltam",
				urgentNoTime: "não dá tempo",
				claimedInventoryTitle: "Resgatados",
				subShort: "sub",
				subsRequirement: "Desbloqueia-se com subscrições, não a ver"
			},
			ru: {
				scriptInfoPrivacyText: "Ваши ключевые слова и настройки хранятся только в браузере. Запросы о дропах идут на gql.twitch.tv с вашей собственной сессией (токен никогда не записывается на диск); если это не удаётся, используется публичный API dropsalerts.com, который получает лишь запрос без каких-либо ваших данных. Автору скрипта ничего не отправляется.",
				urgentMinimum: "минимум",
				remainingToFinish: "сколько осталось, чтобы забрать здесь всё",
				scriptInfoPrivacy: "Конфиденциальность:",
				addKeyword: "Добавить ключевое слово",
				deleteKeywordTooltip: "Нажмите для удаления", deleteKeywordQuestion: "Удалить ключевое слово \"{kw}\"?",
				editKeywords: "Редактировать ключевые слова", resetKeywords: "Сбросить по умолчанию",
				confirmReset: "Сбросить ключевые слова по умолчанию?",
				keywordsRestored: "Ключевые слова восстановлены. Перезагрузка...",
				keywordsModified: "Ключевые слова изменены. Текущие: ",
				reloading: "Перезагрузка...", currentKeywords: "Текущие ключевые слова (нажмите для удаления):",
				noResults: "Дропы не найдены.", dropsActive: "Открытые дропы",
				dropsExpired: "Закрытые дропы",
				editPrompt: "Ключевые слова через запятую:",
				reload: "Перезагрузить дропы",
				resetAlertsHidden: "Сбросить оповещения и скрытое",
				confirmResetAlertsHidden: "Сбросить оповещения и вернуть в инвентарь то, что убрано через ✕? Все кампании, подходящие под твои ключевые слова, снова появятся как новые (🔔).",
				hideExpired: "Скрывать закрытые/выполненные из инвентаря, автоматический сбор дропов",
				hideActive: "Скрывать активные из инвентаря",
				removeInventory: "Нажми, чтобы убрать из инвентаря; чтобы показать снова, нажми «Сбросить оповещения и скрытое»",
				changes_detected: "Обнаружены изменения", viewed: "Показать",
				markAllAsViewed: "Отметить все как просмотренные",
				accept: "Принять", cancel: "Отмена", yes: "Да", no: "Нет",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Скопировать, чтобы поделиться",
				collapsePanel: "Скрыть панель",
				expandPanel: "Показать панель",
				shareCopied: "Скопировано",
				scriptInfoTitle: "Информация о скрипте", scriptInfoName: "Имя:",
				scriptInfoVersion: "Версия:", scriptInfoDescription: "Описание:",
				scriptInfoDescriptionText: "Подсвечивает прямо на странице кампании дропов, которые совпали с вашими ключевыми словами: фиолетовым — открытые, красным — закрытые. Панель показывает их отдельно по активным и завершённым, с окном дат, ключевым словом, которое их нашло, и каждой награды с часами, которые она требует. Данные берутся из собственного API Twitch, поэтому в инвентаре всё работает так же, не вытаскивая вас к кампаниям, а пока ответ в пути, панель молчит вместо того, чтобы показать ноль, которого ещё не знает. Награды, которые у вас уже есть, отмечены галочкой и зачёркнуты по одной, а у значка, где ничего не осталось, исчезает требуемое время. А сундук, который открывается несколько раз —например, раз в день,— показывает, сколько раз уже открыт, «3/6», по счёту Twitch, потому что история записывает только первый раз. То, что вы уже заработали, но не забрали, стоит отдельно, с 🎁 и без затемнения, потому что нужен только один клик, и предупреждение о закрытии их тоже считает. То, что скоро закроется, идёт первым: если у награды, которой у вас пока нет, время выходит меньше чем за 72 часа, её карточка говорит, сколько осталось и сколько вам ещё смотреть —красным, если меньше 24 часов— или что уже не успеть, и то же ⏳ появляется на карточке кампании на странице. Ключевые слова редактируются: клик по слову удаляет его, + добавляет, можно править их все сразу или вернуть исходные. Ключевое слово, начинающееся с «-», исключает: «-console» убирает кампанию, даже если её нашло другое слово, и забирает с собой подсветку, карточку и предупреждение. А пять фильтров вида сокращают список открытых, не трогая больше ничего —что вам ещё осталось, что скоро закроется, что вы заработали и не забрали, что берётся за час или меньше, и что требует подписки—: они действуют вместе, и карточка должна пройти их все; они запоминаются, и вкладка говорит, сколько карточек видно из сколького. «☑ Есть незавершённые» не учитывает то, что требует подписки: кампания, в которой осталось только это, видна с «⭐ С подпиской». Список открытых сортируется по тому, что закроется раньше, или по тому, что требует меньше времени — на выбор; там считается только время, так что требующее подписки не сходит за дешёвое, а то, что берётся только подписками, уходит в конец. И каждая открытая кампания несёт на своей карточке на странице время, которого вам не хватает, чтобы забрать всё оставшееся —её самая дорогая награда, потому что просмотр считается по кампании—, так что цена видна прямо при прокрутке. Если инвентарь не приходит —без него не понять, что у вас есть и сколько вы посмотрели—, панель об этом говорит, а не молчит с погашенными метками. Наведение на текущий дроп говорит, сколько именно минут просмотра не хватает —Twitch даёт только полосу и округлённый процент—, и говорит это в собственной рамке скрипта, той же, что и все его подсказки, пересчитывая число при каждом наведении. В инвентаре можно посмотреть подробности дропа (прогресс и остаток времени), убрать записи через ✕ —«Сбросить оповещения и скрытое» их вернёт— и поставить галочку, которая скрывает закрытое/выполненное и включает автоматический сбор. А с ней, если вы на вкладке «Все кампании» и что-то заработано, но не забрано, скрипт переходит в «Инвентарь», забирает это и возвращается; по разу на дроп, чтобы то, что оттуда не забрать, не уводило вас с кампаний при каждой перезагрузке. 🔗 на каждой открытой кампании копирует её название, её даты, каждую награду с её требованием и ссылку, открывающую её на Twitch: это текст, а не картинка, поэтому по нему можно искать, а ссылка остаётся нажимаемой. Кампании, изменившиеся с прошлого раза, помечаются 🔔 —в панели и на самой карточке— вместе со счётчиком непросмотренных и кнопкой 👁️, которая ещё и переносит вас к кампании. А нажатие на карточку в панели переносит вас к её кампании на странице —с другой страницы, например из инвентаря, сначала через переход к списку кампаний—, и по прибытии панель возвращается к этой карточке и на несколько секунд подсвечивает её цветом её раздела, чтобы вы не потеряли её из виду. А название кампании в инвентаре делает то же, что и её карточка: вместо ссылки Twitch, которая открывает список с самого начала, оно приводит вас прямо к кампании и подсвечивает её карточку. И кампания, закрывшаяся до того, как вы её прошли, тоже исчезает из инвентаря: о ней спрашивают по её собственному id, когда панель перестаёт её показывать, — если внутри не осталось кнопки получения или «Подключить». А то, что вы уже заработали и что ждёт только привязки игрового аккаунта, — Twitch ставит «Подключить» там, где была бы «Получить», — не скрывается никогда: оно не получено, и флажок не может получить его за вас. Ссылка «перейдите на канал участника» больше ведёт не на тег дропсов, а на саму кампанию и выделяется жирным, чтобы было видно, какая изменилась: если у кампании есть список каналов, щелчок открывает его в окне —с Ctrl открывается обычная ссылка,— а если участвует вся категория, об этом говорит подсказка. То же получают и кампании наград, которые ссылаются на категорию без фильтра. При наведении на ссылку подсказка показывает, сколько каналов в списке, а в этом окне у каждого канала есть аватар и отметка, идёт ли эфир, —фиолетовая с числом зрителей, серая, если игра кампании не транслируется, вопросительный знак, если узнать не удалось,— и список сортируется сам: сначала те, кто в эфире, от большего числа зрителей к меньшему, затем остальные по алфавиту; пока окно открыто, данные обновляются каждую минуту. Метки работают только для открытых кампаний: для будущей или завершённой окно показывает список с фотографиями, в порядке кампании, без меток и без повторных запросов. У кампаний наград, где списка нет, подсказка говорит, что Twitch его не публикует. А щелчок по ссылке, которую переписал скрипт, открывает её в новой вкладке, вместе с кампанией. А каналы, которые называет сама страница, —«Перейти на канал участника, включая…» и каналы в инвентаре— тоже открываются в новой вкладке, чтобы список дропов оставался там, где вы его оставили. А в окне «Воспользоваться предложением» у награды, которая выдаётся кодом, кнопка «Копировать» между кодом и «Активировать» копирует код целиком в буфер обмена — поле его обрезает; она появляется, только если в окне действительно есть код.",
				scriptInfoAuthor: "Автор:", scriptInfoLanguages: "Языки:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "Читаем изменения дропов из GQL/API...",
				timeRemaining: "Осталось времени",
				progress: "Прогресс",
				rewards: "Награды",
				minutesShort: "мин",
				dropDetails: "Подробности дропа",
				participatingChannels: "Участвующие каналы",
				participatingChannelsHint: "Смотрите любой из этих каналов, чтобы получить награды этой кампании.",
				seeAllChannels: "Все участвующие каналы: {n}",
				liveBadgeOffline: "Не в сети",
				liveTipLive: "В эфире · зрителей: {n}",
				liveTipOffline: "Сейчас не транслирует игру этой кампании",
				liveTipUnknown: "Не удалось узнать, идёт ли эфир",
				liveTipChecking: "Проверяем, идёт ли эфир…",
				whoIsLiveNow: "Посмотреть, кто сейчас в эфире",
				wholeCategoryChannels: "Эта кампания охватывает всю категорию, а не список каналов.",
				rewardCampaignNoList: "Twitch не публикует список каналов этой кампании наград: ссылка ведёт к тем, кто сейчас в эфире в категории.",
				copyCode: "Копировать",
				copyCodeDone: "Скопировано!",
				copyCodeFailed: "Ошибка",
				earnedUnclaimed: "получено, не забрано",
				urgentUnclaimed: "не забрано",
				filterPending: "Есть незавершённые",
				filterSoon: "Скоро закроется",
				filterUnclaimed: "Не забрано",
				filterQuick: "Уровень ≤ 1 ч",
				filterSubs: "С подпиской",
				filterBarHint: "Фильтрует только вкладку «Открытые дропы». Фильтры действуют вместе: карточка должна пройти их все.",
				noResultsFiltered: "Ничего не проходит активные фильтры.",
				clearFilters: "Убрать фильтры",
				negativeKeywordHint: "напишите -слово, чтобы исключить",
				sortLabel: "Сортировка:",
				sortUrgent: "Скоро закрывается",
				sortCheapest: "Самое дешёвое",
				sortCheapestHint: "Сортирует по тому, что требует меньше всего времени просмотра, чтобы получить хоть что-то. Считается только время: то, что требует подписки, не сходит за дешёвое, а то, что берётся только подписками, уходит в конец. ⏱ на карточке — другой расчёт: сколько стоит забрать всё.",
				noInventoryData: "Нет инвентаря: неизвестно, что получено и сколько просмотрено.",
				noApiData: "Нет данных: не удалось прочитать дропы ни из Twitch, ни из публичного API. Это не значит, что кампаний нет; попробуйте перезагрузить через несколько минут.",
				noNotifications: "Нет оповещений",
				urgentClosesIn: "закроется через",
				urgentNeed: "осталось",
				urgentNoTime: "не успеешь",
				claimedInventoryTitle: "Востребованные",
				subShort: "подписка",
				subsRequirement: "Открывается подписками, а не просмотром"
			},
			tr: {
				scriptInfoPrivacyText: "Anahtar kelimelerin ve ayarların yalnızca tarayıcında kalır. Drop sorguları kendi oturumunla gql.twitch.tv adresine gider (token diske hiç yazılmaz); bu başarısız olursa herkese açık dropsalerts.com API’si kullanılır ve o yalnızca sana ait hiçbir veri içermeyen bir istek alır. Betiğin yazarına hiçbir şey gönderilmez.",
				urgentMinimum: "en az",
				remainingToFinish: "buradaki her şeyi almak için kalan süre",
				scriptInfoPrivacy: "Gizlilik:",
				addKeyword: "Anahtar Kelime Ekle",
				deleteKeywordTooltip: "Silmek için tıklayın", deleteKeywordQuestion: "Anahtar kelimeyi sil \"{kw}\"?",
				editKeywords: "Anahtar Kelimeleri Düzenle", resetKeywords: "Varsayılana Sıfırla",
				confirmReset: "Anahtar kelimeleri varsayılana sıfırla?",
				keywordsRestored: "Anahtar kelimeler geri yüklendi. Yeniden yükleniyor...",
				keywordsModified: "Anahtar kelimeler değişti. Şu anki liste: ",
				reloading: "Yeniden yükleniyor...", currentKeywords: "Mevcut anahtar kelimeler (silmek için tıklayın):",
				noResults: "Anahtar kelimelerinize uygun drop bulunamadı.",
				dropsActive: "Açık Drops", dropsExpired: "Kapalı Drops",
				editPrompt: "Virgülle ayrılmış anahtar kelimeler:",
				reload: "Dropları yeniden yükle",
				resetAlertsHidden: "Uyarıları ve gizlenenleri sıfırla",
				confirmResetAlertsHidden: "Uyarılar sıfırlansın ve envanterden ✕ ile elenenler geri getirilsin mi? Anahtar kelimelerinle eşleşen her kampanya yeniden yeni olarak görünecek (🔔).",
				hideExpired: "Kapananları/tamamlananları envanterden gizle, dropları otomatik al",
				hideActive: "Aktifleri envanterden gizle",
				removeInventory: "Envanterden çıkarmak için tıkla; yeniden göstermek için «Uyarıları ve gizlenenleri sıfırla» düğmesine bas",
				changes_detected: "Değişiklik bulundu", viewed: "Göster",
				markAllAsViewed: "Tümünü görüldü işaretle",
				accept: "Kabul et", cancel: "İptal", yes: "Evet", no: "Hayır",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Paylaşmak için kopyala",
				collapsePanel: "Paneli gizle",
				expandPanel: "Paneli göster",
				shareCopied: "Kopyalandı",
				scriptInfoTitle: "Script Bilgisi", scriptInfoName: "Ad:",
				scriptInfoVersion: "Sürüm:", scriptInfoDescription: "Açıklama:",
				scriptInfoDescriptionText: "Anahtar kelimelerinle eşleşen drop kampanyalarını sayfanın kendisinde vurgular: açık olanlar mor, kapananlar kırmızı. Panel bunları açık ve kapanmış olarak ayrı listeler; tarih aralığıyla, onu bulan anahtar kelimeyle ve her ödülü istediği saatle birlikte. Twitch’in kendi API’sinden doldurulur, yani envanterde de aynı şekilde çalışır ve seni kampanyalara sürüklemez; cevap yoldayken de henüz bilmediği bir sıfırı söylemek yerine susar. Zaten sahip olduğun ödüller tek tek ✓ ile işaretlenip üstü çizilir, bekleyen hiçbir şeyi kalmayan rozet ise istediği süreyi bırakır. Birkaç kez açılan bir sandık —örneğin günde bir kez— Twitch'in saydığı şekilde kaç kez açıldığını gösterir, «3/6», çünkü geçmiş yalnızca ilkini kaydeder. Kazandığın ama almadığın şeyler ayrı durur, 🎁 ile ve soluklaştırılmadan, çünkü tek bir tık kalmıştır; kapanış uyarısı da onları sayar. Kapanmak üzere olan öne geçer: henüz sahip olmadığın bir ödülün süresi 72 saatten az kaldığında kartı ne kadar kaldığını ve daha ne kadar izlemen gerektiğini söyler —24 saatin altında kırmızı— ya da artık yetmediğini, ve aynı ⏳ sayfadaki kampanya kartına da düşer. Anahtar kelimeler düzenlenebilir: silmek için birine tıkla, eklemek için +, hepsini birden düzenle ya da varsayılanları geri getir. «-» ile başlayan bir anahtar kelime dışlar: «-console», başka bir kelime bulmuş olsa bile kampanyayı dışarıda bırakır ve vurguyu, kartı ve uyarıyı da beraberinde götürür. Beş görünüm filtresi de başka hiçbir şeye dokunmadan açıklar listesini kısaltır —hâlâ eksiğin olan, yakında kapanan, kazandığın ama almadığın, bir saat veya daha kısa sürede alınan ve abonelik isteyen—: birlikte uygulanır, yani bir kartın hepsini geçmesi gerekir; hatırlanır ve sekme kaç karttan kaçının göründüğünü söyler. «☑ Eksiği var» abonelik isteyenleri saymaz: yalnızca bu kalmış bir kampanya «⭐ Abonelikli» ile görünür. Açıklar listesi, ilk kapanana göre ya da en az süre isteyene göre sıralanır, sen seç; orada yalnızca süre sayılır, yani abonelik isteyen ucuz sayılmaz ve yalnızca abonelikle alınabilen sona gider. Ve her açık kampanya, sayfadaki kendi kartında, kalan her şeyi almak için eksik olan süreyi taşır —en pahalı ödülü, çünkü izlenen süre kampanya başınadır—, böylece maliyet kaydırırken görünür. Envanter gelmezse —o olmadan neyin var ve ne kadar izlemiş olduğun bilinemez— panel bunu söyler, işaretleri sönmüş halde susmak yerine. Devam eden bir drop'u işaret etmek ne kadar izleme süresi kaldığını tam olarak söyler —Twitch yalnızca bir çubuk ve yuvarlanmış bir yüzde verir— ve bunu betiğin kendi kutusunda söyler, bütün uyarılarının kullandığı kutuda, rakamı her işaret edişinde yeniden hesaplayarak. Envanterde bir drop’un ayrıntısını görebilir (ilerleme ve kalan süre), kayıtları ✕ ile eleyebilir —«Uyarıları ve gizlenenleri sıfırla» onları geri getirir— ve kapananları/tamamlananları gizleyip otomatik almayı açan bir kutuyu işaretleyebilirsin. İşaretliyken «Tüm Kampanyalar»dayken kazanılmış ama alınmamış bir şey varsa «Envanter»e geçer, onu alır ve geri döner; drop başına bir kez, böylece oradan alınamayan şey seni her yenilemede kampanyalardan çekmez. Her açık kampanyadaki 🔗 adını, tarihlerini, her ödülü istediğiyle birlikte ve onu Twitch’te açan bir bağlantıyı kopyalar: resim değil metin, yani aranabilir kalır ve bağlantıya basılabilir. Son bakışından beri değişen kampanyaları 🔔 ile işaretler —panelde ve kartın kendisinde—, bekleyen sayısıyla ve seni ayrıca kampanyaya götüren bir 👁️ düğmesiyle. Ve paneldeki bir karta tıklamak seni sayfadaki kampanyasına götürür —envanter gibi başka bir sayfadan, önce kampanyalar görünümüne geçerek—; vardığında panel o karta döner ve gözden kaçırmaman için onu birkaç saniye bölümünün rengiyle vurgular. Envanterdeki bir kampanya adı da kartıyla aynı şeyi yapar: listeyi en baştan açan Twitch bağlantısı yerine seni doğrudan kampanyaya götürür ve kartını vurgular. Ve tamamlayamadan kapanan bir kampanya da envanterden kaybolur —panel onu listelemeyi bıraktığında kendi id'siyle sorulur—, içinde bir alma düğmesi ya da «Bağla» kalmadıysa. Ve zaten kazandığın, yalnızca oyun hesabını bağlamanı bekleyen şey —Twitch «Al» yerine «Bağla» koyar— asla gizlenmez: alınmış değildir ve kutu onu senin yerine alamaz. Twitch'in «katılan canlı kanallardan birine» bağlantısı artık drops etiketini değil kampanyanın kendisini gösterir ve hangisinin değiştiği görülsün diye kalın yazılır: kampanyanın kanal listesi varsa tıklamak onu bir kutuda açar —Ctrl ile her zamanki bağlantı açılır—, tüm kategori katılıyorsa ipucu bunu söyler. Kategorisine filtresiz bağlantı veren ödül kampanyaları da aynısını alır. Bağlantının üzerine gelince bir ipucu listede kaç kanal olduğunu söyler; o kutuda her kanal profil fotoğrafını ve canlı olup olmadığını gösteren bir işareti taşır —izleyici sayısıyla mor, kampanyanın oyununu yayınlamıyorsa gri, öğrenilemediyse bir soru işareti—, ve liste kendiliğinden sıralanır: önce yayında olanlar, en çok izleyiciden en aza, sonra diğerleri alfabetik sırayla; kutu açık kaldığı sürece her dakika yeniden kontrol edilir. İşaretler yalnızca açık kampanyalarda çalışır: yaklaşan ya da kapanmış bir kampanyada kutu listeyi fotoğraflarıyla, kampanyanın sırasıyla, işaretsiz ve yeniden sorgulamadan gösterir. Listesi olmayan ödül kampanyalarında ipucu, Twitch'in bir liste yayımlamadığını söyler. Betiğin yeniden yazdığı bir bağlantıya tıklamak da onu kampanya dahil yeni bir sekmede açar. Sayfanın kendisinin andığı kanallar da —«… dahil katılan canlı kanallardan birine gidin.» ve envanterdekiler— yeni bir sekmede açılır; böylece drop listesi bıraktığın yerde kalır. Kod olarak verilen bir ödülün «Teklif İste» penceresinde, kodla «Al» arasındaki «Kopyala» düğmesi kodun tamamını panoya kopyalar —alan kodu kesiyor—; düğme yalnızca pencerede gerçekten bir kod varsa çıkar.",
				scriptInfoAuthor: "Yazar:", scriptInfoLanguages: "Diller:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "Drop değişiklikleri GQL/API’den okunuyor...",
				timeRemaining: "Kalan süre",
				progress: "İlerleme",
				rewards: "Ödüller",
				minutesShort: "dk",
				dropDetails: "Drop ayrıntısı",
				participatingChannels: "Katılan kanallar",
				participatingChannelsHint: "Bu kampanyanın ödüllerini kazanmak için bu kanallardan herhangi birini izle.",
				seeAllChannels: "Katılan {n} kanalın tümünü gör",
				liveBadgeOffline: "Çevrimdışı",
				liveTipLive: "Canlı · {n} izleyici",
				liveTipOffline: "Bu kampanyanın oyununu yayınlamıyor",
				liveTipUnknown: "Canlı olup olmadığı öğrenilemedi",
				liveTipChecking: "Canlı olup olmadığı kontrol ediliyor…",
				whoIsLiveNow: "Şu anda kimin yayında olduğunu gör",
				wholeCategoryChannels: "Bu kampanya bir kanal listesini değil, kategorinin tamamını kapsar.",
				rewardCampaignNoList: "Twitch bu ödül kampanyasının kanal listesini yayımlamıyor: bağlantı, kategoride şu an yayında olanlara götürür.",
				copyCode: "Kopyala",
				copyCodeDone: "Kopyalandı!",
				copyCodeFailed: "Başarısız",
				earnedUnclaimed: "kazanıldı, alınmadı",
				urgentUnclaimed: "alınmadı",
				filterPending: "Eksiği var",
				filterSoon: "Yakında kapanıyor",
				filterUnclaimed: "Alınmadı",
				filterQuick: "Kademe ≤ 1 sa.",
				filterSubs: "Abonelikli",
				filterBarHint: "Yalnızca «Açık Drops» sekmesini filtreler. Filtreler birlikte uygulanır: bir kartın hepsini geçmesi gerekir.",
				noResultsFiltered: "Etkin filtrelere uyan bir şey yok.",
				clearFilters: "Filtreleri kaldır",
				negativeKeywordHint: "hariç tutmak için -kelime yazın",
				sortLabel: "Sıralama:",
				sortUrgent: "Önce kapananlar",
				sortCheapest: "Önce en ucuz",
				sortCheapestHint: "Bir şey almak için en az izleme süresi isteyene göre sıralar. Yalnızca süre sayılır: abonelik isteyen ucuz sayılmaz ve yalnızca abonelikle alınabilen sona gider. Karttaki ⏱ başka bir hesap: her şeyi almanın maliyeti.",
				noInventoryData: "Envanter yok: neye sahip olduğun ve ne kadar izlediğin bilinmiyor.",
				noApiData: "Veri yok: droplar ne Twitch'ten ne de herkese açık API'den okunabildi. Bu, kampanya olmadığı anlamına gelmez; birkaç dakika sonra yeniden yüklemeyi dene.",
				noNotifications: "Uyarı yok",
				urgentClosesIn: "kapanışa",
				urgentNeed: "kalan",
				urgentNoTime: "zaman yetmiyor",
				claimedInventoryTitle: "Talep Edilenler",
				subShort: "abone",
				subsRequirement: "İzleyerek değil, abonelikle açılır"
			},
			ja: {
				scriptInfoPrivacyText: "キーワードと設定はブラウザー内にのみ保存されます。ドロップの問い合わせはあなた自身のセッションで gql.twitch.tv に送られます (トークンがディスクに書き込まれることはありません)。それが失敗した場合は公開 API の dropsalerts.com を使いますが、そこにはあなたのデータを含まないリクエストだけが届きます。スクリプトの作者には何も送信されません。",
				urgentMinimum: "最低",
				remainingToFinish: "ここのすべてを受け取るのに足りない分",
				scriptInfoPrivacy: "プライバシー:",
				addKeyword: "キーワード追加",
				deleteKeywordTooltip: "クリックで削除", deleteKeywordQuestion: "キーワードを削除 \"{kw}\"？",
				editKeywords: "キーワード編集", resetKeywords: "デフォルトに戻す",
				confirmReset: "キーワードをデフォルトに戻しますか？",
				keywordsRestored: "キーワード復元。再読み込み中...",
				keywordsModified: "キーワードを変更しました。現在のキーワード: ",
				reloading: "再読み込み中...", currentKeywords: "現在のキーワード（クリックで削除）:",
				noResults: "キーワードに一致するドロップはありません。",
				dropsActive: "アクティブなドロップ", dropsExpired: "終了したドロップ",
				editPrompt: "カンマ区切りのキーワード:",
				reload: "ドロップを再読み込み",
				resetAlertsHidden: "通知と非表示をリセット",
				confirmResetAlertsHidden: "通知をリセットし、✕ でインベントリから除けた項目を戻しますか？ キーワードに一致するすべてのキャンペーンが再び新着として表示されます (🔔)。",
				hideExpired: "終了・完了済みをインベントリから隠す、ドロップの自動受け取り",
				hideActive: "進行中をインベントリから隠す",
				removeInventory: "クリックでインベントリから削除。再表示するには「通知と非表示をリセット」を押してください",
				changes_detected: "変更を検出", viewed: "表示",
				markAllAsViewed: "すべて既読にする",
				accept: "承認", cancel: "キャンセル", yes: "はい", no: "いいえ",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "共有用にコピー",
				collapsePanel: "パネルを隠す",
				expandPanel: "パネルを表示",
				shareCopied: "コピーしました",
				scriptInfoTitle: "スクリプト情報", scriptInfoName: "名前:",
				scriptInfoVersion: "バージョン:", scriptInfoDescription: "説明:",
				scriptInfoDescriptionText: "キーワードに一致したドロップキャンペーンをページ上で強調します。開催中は紫、終了済みは赤です。パネルは開催中と終了済みに分けて一覧にし、期間、見つけたキーワード、そして各報酬に必要な時間を並べます。Twitch 自身の API から取り込むので、インベントリでもキャンペーンに移動せずに同じように動き、応答が届くまではまだ知らないゼロを言わずに黙っています。すでに持っている報酬は一つずつ ✓ と取り消し線が付き、残りがないバッジからは必要時間が消えます。何度か開く宝箱（たとえば1日1回）は、Twitch の数え方で何回開いたかを「3/6」のように示します。履歴には最初の1回しか残らないためです。獲得済みで受け取っていないものは 🎁 を付けて薄くせずに別扱いにします。あと一クリックで済むからで、終了間近の警告もそれを数えます。終了が近いものが先に来ます。まだ持っていない報酬の期限が 72 時間以内なら、そのカードは残り時間とあと何時間見る必要があるかを示し —24 時間を切ると赤— あるいは間に合わないことを示し、同じ ⏳ がページのキャンペーンのカードにも付きます。キーワードは編集できます。クリックで削除、+ で追加、まとめて編集、初期状態に戻す。「-」で始まるキーワードは除外します。「-console」は他のキーワードが見つけていてもキャンペーンを外し、強調表示もカードも警告も一緒に消します。さらに 5 つの表示フィルターが、他に何も触らずに開催中の一覧を絞ります —まだ足りないもの、まもなく終わるもの、獲得済みで未受け取りのもの、1 時間以内で取れるもの、サブスクが必要なもの—。フィルターは組み合わせて適用され（カードはそのすべてを満たす必要があります）、記憶され、タブには全体のうち何枚が表示されているかが出ます。「☑ 未完了あり」はサブスクが必要なものを数えません。それだけが残っているキャンペーンは「⭐ サブスク必要」で表示されます。開催中の一覧は、早く終わる順か、必要時間の少ない順か、好きな方で並べ替えられます。後者で数えるのは時間だけなので、サブスクが必要なものは安いとみなさず、サブスクでしか取れないものは最後に回します。そして開催中の各キャンペーンは、ページ上の自分のカードに、残り全部を取るのに足りない時間を表示します —いちばん高い報酬の分です。視聴時間はキャンペーン単位だからです— ので、スクロールしながら費用が見えます。インベントリが届かないとき —それがないと何を持っているか、どれだけ見たかが分かりません— パネルは印を消して黙るのではなく、そのことを伝えます。進行中のドロップを指すと、残りの視聴時間が正確に分かります。Twitch はバーと丸めた百分率しか出しません。表示はスクリプト自身のボックスで、ほかのすべての説明と同じもので、指すたびに数値を計算し直します。インベントリではドロップの詳細 (進捗と残り時間) を見られ、✕ で項目を除け —「通知と非表示をリセット」で戻ります— 終了・完了済みを隠して自動受け取りを入れるチェックボックスも使えます。チェックを入れた状態で「全キャンペーン」にいるとき、獲得済みで未受け取りのものがあれば「インベントリ」に移って受け取り、戻ってきます。ドロップごとに1回だけなので、そこで受け取れないものがあっても、再読み込みのたびにキャンペーンから連れ出されることはありません。開催中の各キャンペーンの 🔗 は、名前、期間、必要時間付きの各報酬、そして Twitch で開くリンクをコピーします。画像ではなく文字なので検索でき、リンクも押せます。前回から変わったキャンペーンには 🔔 を付け —パネルとカードの両方に— 未確認の件数、そしてキャンペーンまで連れて行く 👁️ ボタンも用意します。さらに、パネルのカードをクリックするとページ上のそのキャンペーンへ移動し —インベントリなど別のページからなら、先にキャンペーン一覧へ切り替えて—、到着するとパネルもそのカードに戻り、見失わないよう数秒間そのセクションの色で強調します。インベントリのキャンペーン名も、そのカードと同じ動きをします。一覧をいちばん上から開く Twitch のリンクの代わりに、そのキャンペーンの前まで連れて行き、カードを強調します。そして、やり終える前に終了したキャンペーンもインベントリから消えます。パネルがもう並べなくなったら、その campaign 自身の id で問い合わせます。ただし中に受け取りボタンか「リンク」ボタンが残っている場合は残します。また、すでに獲得していてゲームアカウントの連携を待つだけのもの(Twitch は「受け取る」の代わりに「リンク」を表示します)は決して隠しません。受け取り済みではなく、チェックボックスが代わりに受け取ることもできないからです。 「参加ライブチャンネル」のリンクは、ドロップのタグではなくキャンペーンそのものを指すようになり、どれが変わったか分かるよう太字になります。キャンペーンにチャンネル一覧があればクリックでボックスに開き(Ctrl で従来のリンク)、カテゴリ全体が対象ならヒントがそう伝えます。カテゴリをフィルターなしでリンクしている報酬キャンペーンも同じ扱いです。リンクにカーソルを合わせると、リストのチャンネル数がヒントで表示されます。そのボックスでは、各チャンネルにプロフィール画像と配信中かどうかの印が付き（配信中は視聴者数付きの紫、キャンペーンのゲームを配信していなければ灰色、確認できなければ疑問符）、リストは自動で並び替わって、配信中のチャンネルが視聴者数の多い順に先頭に、残りはアルファベット順に続きます。ボックスを開いている間は1分ごとに再確認します。印は開催中のキャンペーンでのみ付きます。開始前や終了済みのキャンペーンでは、ボックスはプロフィール画像付きのリストをキャンペーンの順序で表示し、印も再確認もありません。リストのない報酬キャンペーンでは、Twitchが一覧を公開していないことをヒントで示します。また、スクリプトが書き換えたリンクをクリックすると、キャンペーン付きで新しいタブに開きます。さらに、ページ自体が挙げるチャンネル（「…さんなどの参加しているライブチャンネルを開く」や在庫内のもの）も新しいタブで開くので、ドロップの一覧は離れたときのままです。 また、コードとして配布される報酬の「オファーを入手」画面では、コードと「交換」のあいだに「コピー」ボタンが付き、コード全体をクリップボードにコピーします(入力欄ではコードが途中で切れるため)。画面にコードがあるときだけ表示されます。",
				scriptInfoAuthor: "作者:", scriptInfoLanguages: "言語:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "GQL/API からドロップの変更を読み込み中...",
				timeRemaining: "残り時間",
				progress: "進捗",
				rewards: "報酬",
				minutesShort: "分",
				dropDetails: "ドロップの詳細",
				participatingChannels: "参加チャンネル",
				participatingChannelsHint: "これらのチャンネルのいずれかを視聴すると、このキャンペーンの報酬を獲得できます。",
				seeAllChannels: "参加チャンネル {n} 件をすべて見る",
				liveBadgeOffline: "オフライン",
				liveTipLive: "配信中 · 視聴者 {n} 人",
				liveTipOffline: "このキャンペーンのゲームを配信していません",
				liveTipUnknown: "配信中かどうか確認できませんでした",
				liveTipChecking: "配信中か確認しています…",
				whoIsLiveNow: "今配信中のチャンネルを見る",
				wholeCategoryChannels: "このキャンペーンは特定のチャンネルではなく、カテゴリ全体が対象です。",
				rewardCampaignNoList: "Twitchはこの報酬キャンペーンのチャンネル一覧を公開していません。リンク先はカテゴリで配信中のチャンネルです。",
				copyCode: "コピー",
				copyCodeDone: "コピーしました",
				copyCodeFailed: "失敗",
				earnedUnclaimed: "獲得済み、未受け取り",
				urgentUnclaimed: "未受け取り",
				filterPending: "未完了あり",
				filterSoon: "まもなく終了",
				filterUnclaimed: "未受け取り",
				filterQuick: "1時間以内の枠",
				filterSubs: "サブスク必要",
				filterBarHint: "「アクティブなドロップ」タブのみを絞り込みます。フィルターは組み合わせて適用され、カードはそのすべてを満たす必要があります。",
				noResultsFiltered: "有効な絞り込みに合うものがありません。",
				clearFilters: "絞り込みを解除",
				negativeKeywordHint: "除外するには -単語 と入力",
				sortLabel: "並び順:",
				sortUrgent: "終了が近い順",
				sortCheapest: "安い順",
				sortCheapestHint: "何か一つ手に入れるのに一番時間がかからない順に並べます。数えるのは視聴時間だけで、サブスクが必要なものは安いとみなさず、サブスクでしか取れないものは最後に回します。カードの⏱は別の数字で、すべて手に入れるのにかかる時間です。",
				noInventoryData: "インベントリなし: 所持状況と視聴時間が不明です。",
				noApiData: "データなし: Twitch からも公開 API からもドロップを読み込めませんでした。キャンペーンがないという意味ではありません。数分後に再読み込みしてください。",
				noNotifications: "通知はありません",
				urgentClosesIn: "終了まで",
				urgentNeed: "残り",
				urgentNoTime: "時間が足りません",
				claimedInventoryTitle: "受け取り済み",
				subShort: "サブスク",
				subsRequirement: "視聴ではなくサブスクで解除"
			},
			ko: {
				scriptInfoPrivacyText: "키워드와 설정은 브라우저에만 저장됩니다. 드롭 조회는 사용자 본인의 세션으로 gql.twitch.tv에 갑니다(토큰은 디스크에 기록되지 않습니다). 실패하면 공개 API인 dropsalerts.com을 쓰는데, 그쪽에는 사용자 데이터가 없는 요청만 전달됩니다. 스크립트 작성자에게는 아무것도 전송되지 않습니다.",
				urgentMinimum: "최소",
				remainingToFinish: "여기 있는 전부를 받으려면 남은 시간",
				scriptInfoPrivacy: "개인정보:",
				addKeyword: "키워드 추가",
				deleteKeywordTooltip: "클릭하여 삭제", deleteKeywordQuestion: "키워드 삭제 \"{kw}\"?",
				editKeywords: "키워드 편집", resetKeywords: "기본값 복원",
				confirmReset: "키워드를 기본값으로 복원하시겠습니까?",
				keywordsRestored: "키워드 복원됨. 새로고침 중...",
				keywordsModified: "키워드를 변경했습니다. 현재 키워드: ",
				reloading: "새로고침 중...", currentKeywords: "현재 키워드 (클릭하여 삭제):",
				noResults: "키워드와 일치하는 드롭이 없습니다.",
				dropsActive: "활성 드롭", dropsExpired: "종료된 드롭",
				editPrompt: "쉼표로 구분된 키워드:",
				reload: "드롭 새로고침",
				resetAlertsHidden: "알림 및 숨김 초기화",
				confirmResetAlertsHidden: "알림을 초기화하고 ✕로 인벤토리에서 치운 항목을 되돌릴까요? 키워드와 일치하는 모든 캠페인이 다시 새 항목으로 표시됩니다 (🔔).",
				hideExpired: "종료·완료된 항목을 인벤토리에서 숨기기, 드롭 자동 수령",
				hideActive: "진행 중인 항목을 인벤토리에서 숨기기",
				removeInventory: "클릭하면 인벤토리에서 제거됩니다. 다시 보려면 «알림 및 숨김 초기화»를 누르세요",
				changes_detected: "변경 사항 감지", viewed: "표시",
				markAllAsViewed: "모두 확인함으로 표시",
				accept: "수락", cancel: "취소", yes: "예", no: "아니오",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "공유용으로 복사",
				collapsePanel: "패널 숨기기",
				expandPanel: "패널 표시",
				shareCopied: "복사됨",
				scriptInfoTitle: "스크립트 정보", scriptInfoName: "이름:",
				scriptInfoVersion: "버전:", scriptInfoDescription: "설명:",
				scriptInfoDescriptionText: "키워드와 일치하는 드롭 캠페인을 페이지에서 바로 강조합니다. 진행 중은 보라색, 종료는 빨간색입니다. 패널은 진행 중과 종료로 나누어 목록을 만들고, 기간, 그것을 찾은 키워드, 그리고 각 보상과 필요한 시간을 함께 보여 줍니다. Twitch 자체 API에서 채우기 때문에 인벤토리에서도 캠페인으로 넘어가지 않고 똑같이 작동하며, 응답이 오는 동안에는 아직 모르는 0을 말하지 않고 조용히 있습니다. 이미 가진 보상은 하나씩 ✓ 표시와 취소선이 붙고, 남은 것이 없는 배지에서는 요구 시간이 사라집니다. 여러 번 열리는 상자(예: 하루에 한 번)는 Twitch가 센 대로 몇 번 열렸는지 «3/6»처럼 보여 줍니다. 기록에는 첫 번째만 남기 때문입니다. 이미 얻었지만 받지 않은 것은 흐리게 하지 않고 🎁와 함께 따로 둡니다. 클릭 한 번만 남았기 때문이며, 종료 경고도 그것을 셉니다. 곧 닫히는 것이 먼저 옵니다. 아직 없는 보상의 시간이 72시간 안에 끝나면 그 카드는 얼마가 남았고 얼마나 더 봐야 하는지 알려 주고 —24시간 미만이면 빨간색— 또는 이제는 시간이 되지 않는다고 알려 주며, 같은 ⏳가 페이지의 캠페인 카드에도 붙습니다. 키워드는 편집할 수 있습니다. 하나를 클릭하면 삭제, +로 추가, 한꺼번에 편집하거나 기본값으로 되돌릴 수 있습니다. «-»로 시작하는 키워드는 제외합니다. «-console»은 다른 키워드가 찾았더라도 캠페인을 빼고, 강조와 카드와 알림까지 함께 가져갑니다. 그리고 다섯 가지 보기 필터가 다른 것은 건드리지 않고 진행 중 목록을 줄입니다 —아직 부족한 것, 곧 닫히는 것, 이미 얻고 받지 않은 것, 한 시간 이하로 얻는 것, 구독이 필요한 것—. 필터는 함께 적용되고(카드는 모든 필터를 통과해야 합니다) 기억되며, 탭에는 전체 중 몇 장이 보이는지 나옵니다. «☑ 남은 항목»은 구독이 필요한 것을 세지 않습니다. 그것만 남은 캠페인은 «⭐ 구독 필요»로 보입니다. 진행 중 목록은 먼저 닫히는 순서나 시간이 가장 적게 드는 순서로, 원하는 대로 정렬됩니다. 뒤의 것은 시간만 계산하므로 구독이 필요한 것은 저렴한 것으로 치지 않고, 구독으로만 받을 수 있는 것은 맨 뒤로 갑니다. 그리고 진행 중인 각 캠페인은 페이지의 자기 카드에 남은 전부를 가져가는 데 부족한 시간을 담습니다 —가장 비싼 보상 기준입니다. 시청 시간은 캠페인 단위이기 때문입니다—. 그래서 스크롤하면서 비용이 보입니다. 인벤토리가 오지 않으면 —그것이 없으면 무엇을 가졌는지, 얼마나 봤는지 알 수 없습니다— 패널은 표시를 끈 채 침묵하지 않고 그 사실을 말합니다. 진행 중인 드롭을 가리키면 남은 시청 시간이 정확히 나옵니다. Twitch는 막대와 반올림한 백분율만 줍니다. 그 안내는 스크립트 자신의 상자로 나오며, 다른 모든 안내와 같은 상자이고, 가리킬 때마다 숫자를 다시 계산합니다. 인벤토리에서는 드롭의 상세(진행도와 남은 시간)를 볼 수 있고, ✕로 항목을 치울 수 있으며 —«알림 및 숨김 초기화»가 되돌립니다— 종료·완료된 항목을 숨기고 자동 수령을 켜는 확인란도 있습니다. 확인란을 켠 상태에서 «모든 캠페인»에 있을 때 획득했지만 수령하지 않은 것이 있으면 «인벤토리»로 가서 수령하고 돌아옵니다. 드롭마다 한 번뿐이라, 거기서 수령할 수 없는 것 때문에 새로 고칠 때마다 캠페인에서 끌려나가지 않습니다. 진행 중인 각 캠페인의 🔗은 이름, 기간, 요구 시간이 붙은 각 보상, 그리고 Twitch에서 여는 링크를 복사합니다. 이미지가 아니라 텍스트이므로 검색할 수 있고 링크도 누를 수 있습니다. 지난번 이후 바뀐 캠페인은 🔔으로 표시합니다 —패널과 카드 모두에— 대기 개수, 그리고 캠페인까지 데려가는 👁️ 버튼도 함께입니다. 그리고 패널의 카드를 누르면 페이지에서 그 캠페인으로 이동하고 —인벤토리 같은 다른 페이지에서라면 먼저 캠페인 목록으로 전환한 뒤—, 도착하면 패널도 그 카드로 돌아가 놓치지 않도록 몇 초 동안 해당 섹션의 색으로 강조합니다. 인벤토리의 캠페인 이름도 카드와 똑같이 동작합니다. 목록을 맨 위에서 여는 Twitch 링크 대신, 그 캠페인 앞으로 데려가고 카드를 강조합니다. 그리고 끝내지 못한 채 종료된 캠페인도 인벤토리에서 사라집니다. 패널이 더 이상 나열하지 않으면 그 캠페인 자신의 id로 물어봅니다. 다만 안에 수령 버튼이나 「연결」이 남아 있으면 그대로 둡니다. 또한 이미 획득했고 게임 계정 연동만 기다리는 것(Twitch는 「받기」 자리에 「연결」을 띄웁니다)은 절대 숨기지 않습니다. 아직 수령되지 않았고, 체크박스가 대신 수령할 수도 없기 때문입니다. 「참여 중인 생방송 채널」 링크는 드롭 태그가 아니라 캠페인 자체를 가리키며, 무엇이 바뀌었는지 보이도록 굵게 표시됩니다. 캠페인에 채널 목록이 있으면 클릭 시 상자로 열리고(Ctrl을 누르면 기존 링크), 카테고리 전체가 참여하면 안내가 그렇게 알려 줍니다. 카테고리를 필터 없이 링크하는 보상 캠페인도 똑같이 처리됩니다. 링크를 가리키면 목록의 채널 수가 도움말로 표시되며, 그 상자에서 각 채널에는 프로필 사진과 방송 중인지 알려 주는 표시가 붙고 —방송 중이면 시청자 수와 함께 보라색, 캠페인 게임을 방송하지 않으면 회색, 알 수 없으면 물음표— 목록은 저절로 정렬됩니다: 방송 중인 채널이 시청자 수가 많은 순으로 먼저, 나머지는 알파벳순으로 오며, 상자가 열려 있는 동안 1분마다 다시 확인합니다. 표시는 진행 중인 캠페인에서만 동작합니다: 예정되었거나 종료된 캠페인에서는 상자가 프로필 사진과 함께 캠페인 순서대로 목록을 보여 주며, 표시도 재조회도 없습니다. 목록이 없는 보상 캠페인에서는 Twitch가 목록을 공개하지 않는다고 안내에 표시됩니다. 그리고 스크립트가 바꾼 링크를 클릭하면 캠페인을 포함한 채 새 탭에서 열립니다. 그리고 페이지가 직접 언급하는 채널(「참여 중인 … 생방송 채널로 가세요.」와 인벤토리의 채널)도 새 탭에서 열리므로 드롭 목록은 떠난 자리 그대로 남습니다. 그리고 코드로 지급되는 보상의 「혜택 신청」 창에서는 코드와 「사용」 사이에 「복사」 버튼이 생겨 코드 전체를 클립보드에 복사합니다(입력란에서는 코드가 잘려 보입니다). 창에 실제로 코드가 있을 때만 나타납니다.",
				scriptInfoAuthor: "작성자:", scriptInfoLanguages: "언어:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "GQL/API에서 드롭 변경 사항을 읽는 중...",
				timeRemaining: "남은 시간",
				progress: "진행도",
				rewards: "보상",
				minutesShort: "분",
				dropDetails: "드롭 상세",
				participatingChannels: "참여 채널",
				participatingChannelsHint: "이 채널 중 아무거나 시청하면 이 캠페인의 보상을 받을 수 있습니다.",
				seeAllChannels: "참여 채널 {n}개 모두 보기",
				liveBadgeOffline: "오프라인",
				liveTipLive: "방송 중 · 시청자 {n}명",
				liveTipOffline: "이 캠페인의 게임을 방송하고 있지 않습니다",
				liveTipUnknown: "방송 중인지 확인할 수 없습니다",
				liveTipChecking: "방송 중인지 확인하는 중…",
				whoIsLiveNow: "지금 방송 중인 채널 보기",
				wholeCategoryChannels: "이 캠페인은 특정 채널 목록이 아니라 카테고리 전체가 대상입니다.",
				rewardCampaignNoList: "Twitch는 이 보상 캠페인의 채널 목록을 공개하지 않습니다: 링크는 카테고리에서 지금 방송 중인 채널로 이동합니다.",
				copyCode: "복사",
				copyCodeDone: "복사됨!",
				copyCodeFailed: "실패",
				earnedUnclaimed: "획득함, 미수령",
				urgentUnclaimed: "미수령",
				filterPending: "남은 항목",
				filterSoon: "곧 종료",
				filterUnclaimed: "미수령",
				filterQuick: "1시간 이하 단계",
				filterSubs: "구독 필요",
				filterBarHint: "‘활성 드롭’ 탭만 걸러냅니다. 필터는 함께 적용되며, 카드는 모든 필터를 통과해야 합니다.",
				noResultsFiltered: "활성 필터에 맞는 항목이 없습니다.",
				clearFilters: "필터 해제",
				negativeKeywordHint: "제외하려면 -단어 입력",
				sortLabel: "정렬:",
				sortUrgent: "종료 임박순",
				sortCheapest: "저렴한 순",
				sortCheapestHint: "무언가 하나를 얻는 데 시청 시간이 가장 적게 드는 순서로 정렬합니다. 시간만 계산하므로 구독이 필요한 것은 저렴한 것으로 치지 않고, 구독으로만 받을 수 있는 것은 맨 뒤로 갑니다. 카드의 ⏱는 다른 계산으로, 전부 받는 데 드는 시간입니다.",
				noInventoryData: "인벤토리 없음: 보유 여부와 시청 시간을 알 수 없습니다.",
				noApiData: "데이터 없음: Twitch에서도 공개 API에서도 드롭을 읽지 못했습니다. 캠페인이 없다는 뜻은 아닙니다. 몇 분 뒤에 새로고침해 보세요.",
				noNotifications: "알림이 없습니다",
				urgentClosesIn: "종료까지",
				urgentNeed: "남은 시간",
				urgentNoTime: "시간이 부족",
				claimedInventoryTitle: "수령 완료",
				subShort: "구독",
				subsRequirement: "시청이 아니라 구독으로 해금"
			},
			pl: {
				scriptInfoPrivacyText: "Twoje słowa kluczowe i ustawienia zostają tylko w przeglądarce. Zapytania o dropy idą do gql.twitch.tv z twoją własną sesją (token nigdy nie jest zapisywany na dysku); jeśli to się nie uda, używane jest publiczne API dropsalerts.com, które dostaje jedynie zapytanie bez żadnych twoich danych. Do autora skryptu nic nie jest wysyłane.",
				urgentMinimum: "minimum",
				remainingToFinish: "ile brakuje, żeby zabrać stąd wszystko",
				scriptInfoPrivacy: "Prywatność:",
				addKeyword: "Dodaj słowo kluczowe",
				deleteKeywordTooltip: "Kliknij aby usunąć", deleteKeywordQuestion: "Usunąć słowo kluczowe \"{kw}\"?",
				editKeywords: "Edytuj słowa kluczowe", resetKeywords: "Przywróć domyślne",
				confirmReset: "Przywrócić domyślne słowa kluczowe?",
				keywordsRestored: "Słowa kluczowe przywrócone. Przeładowywanie...",
				keywordsModified: "Słowa kluczowe zmienione. Aktualne: ",
				reloading: "Przeładowywanie...", currentKeywords: "Aktualne słowa kluczowe (kliknij aby usunąć):",
				noResults: "Nie znaleziono dropów pasujących do słów kluczowych.",
				dropsActive: "Otwarte dropy", dropsExpired: "Zamknięte dropy",
				editPrompt: "Słowa kluczowe oddzielone przecinkami:",
				reload: "Przeładuj dropy",
				resetAlertsHidden: "Resetuj alerty i ukryte",
				confirmResetAlertsHidden: "Zresetować alerty i przywrócić do ekwipunku to, co odrzucono przez ✕? Każda kampania pasująca do twoich słów kluczowych znów pojawi się jako nowa (🔔).",
				hideExpired: "Ukryj zakończone/ukończone w ekwipunku, automatyczne odbieranie dropów",
				hideActive: "Ukryj aktywne w ekwipunku",
				removeInventory: "Kliknij, aby usunąć z ekwipunku; aby pokazać ponownie, naciśnij «Resetuj alerty i ukryte»",
				changes_detected: "Wykryto zmiany", viewed: "Pokaż",
				markAllAsViewed: "Oznacz wszystkie jako przejrzane",
				accept: "Akceptuj", cancel: "Anuluj", yes: "Tak", no: "Nie",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Kopiuj, aby udostępnić",
				collapsePanel: "Ukryj panel",
				expandPanel: "Pokaż panel",
				shareCopied: "Skopiowano",
				scriptInfoTitle: "Informacje o skrypcie", scriptInfoName: "Nazwa:",
				scriptInfoVersion: "Wersja:", scriptInfoDescription: "Opis:",
				scriptInfoDescriptionText: "Podświetla na samej stronie kampanie dropów, które pasują do twoich słów kluczowych: fioletowe otwarte, czerwone zamknięte. Panel wypisuje je osobno na aktywne i zakończone, z okresem obowiązywania, słowem kluczowym, które je znalazło, i każdą nagrodą wraz z godzinami, których wymaga. Wypełnia się z własnego API Twitcha, więc w ekwipunku działa tak samo, nie wyciągając cię do kampanii, a póki odpowiedź jest w drodze, milczy, zamiast podawać zero, którego jeszcze nie zna. Nagrody, które już masz, są odhaczone i przekreślone jedna po drugiej, a odznaka, w której nie zostało nic, traci swój czas. A skrzynia, która otwiera się kilka razy —na przykład raz dziennie— pokazuje, ile razy już się otworzyła, «3/6», tak jak liczy Twitch, bo historia zapisuje tylko pierwszy raz. To, co już zdobyłeś, a czego nie odebrałeś, stoi osobno, z 🎁 i bez przygaszenia, bo brakuje tylko kliknięcia, a ostrzeżenie o zamknięciu też to liczy. Najpierw idzie to, co zaraz się zamknie: gdy nagrodzie, której jeszcze nie masz, kończy się czas w mniej niż 72 godziny, jej karta mówi, ile zostało i ile jeszcze musisz oglądać —na czerwono poniżej 24 godzin— albo że już się nie zmieści, a to samo ⏳ ląduje na karcie kampanii na stronie. Słowa kluczowe są edytowalne: kliknij, aby usunąć, + aby dodać, edytuj wszystkie razem albo przywróć domyślne. Słowo kluczowe zaczynające się od «-» wyklucza: «-console» zostawia kampanię za drzwiami, nawet jeśli znalazło ją inne słowo, i zabiera z sobą podświetlenie, kartę i alert. A pięć filtrów widoku skracają listę otwartych, nie ruszając niczego więcej —to, czego ci jeszcze brakuje, to, co zaraz się zamyka, to, co zdobyłeś i nie odebrałeś, to, co bierze się w godzinę lub mniej, i to, co wymaga subskrypcji—: działają łącznie, więc karta musi spełniać je wszystkie; są pamiętane, a zakładka mówi, ile kart widać z ilu. «☑ Coś zostało» nie liczy tego, co wymaga suba: kampania, której zostało tylko to, pojawia się pod «⭐ Z subem». Lista otwartych sortuje się po tym, co zamyka się najwcześniej, albo po tym, co wymaga najmniej czasu, jak wolisz; tam liczy się tylko czas, więc to, co wymaga subskrypcji, nie uchodzi za tanie, a to, co zdobywa się tylko subskrypcjami, trafia na koniec. I każda otwarta kampania nosi na swojej własnej karcie na stronie czas, którego ci brakuje, by zabrać wszystko, co zostało —swoją najdroższą nagrodę, bo obejrzany czas liczy się na kampanię—, więc koszt widać przy przewijaniu. Jeśli ekwipunek nie dotrze —bez niego nie wiadomo, co masz ani ile obejrzałeś— panel to mówi, zamiast milczeć z pogaszonymi znacznikami. Wskazanie trwającego dropu mówi dokładnie, ile czasu oglądania brakuje —Twitch daje tylko pasek i zaokrąglony procent— i mówi to we własnym okienku skryptu, tym samym, którego używają wszystkie jego podpowiedzi, przeliczając liczbę przy każdym wskazaniu. W ekwipunku możesz zobaczyć szczegóły dropu (postęp i pozostały czas), odrzucić wpisy przez ✕ —«Resetuj alerty i ukryte» je przywraca— i zaznaczyć pole, które ukrywa zakończone/ukończone i włącza automatyczne odbieranie. A gdy jest zaznaczone i jesteś w «Wszystkie kampanie», a coś jest zdobyte, ale nieodebrane, przechodzi do «Ekwipunek», odbiera to i wraca; raz na drop, żeby to, czego stamtąd nie da się odebrać, nie wyciągało cię z kampanii przy każdym przeładowaniu. 🔗 na każdej otwartej kampanii kopiuje jej nazwę, jej daty, każdą nagrodę z tym, czego wymaga, i link, który otwiera ją na Twitchu: tekst, a nie obrazek, więc da się w nim szukać, a link da się kliknąć. Kampanie, które zmieniły się od ostatniego razu, oznacza 🔔 —w panelu i na samej karcie— wraz z liczbą oczekujących i przyciskiem 👁️, który dodatkowo zabiera cię do kampanii. A kliknięcie karty w panelu zabiera cię do jej kampanii na stronie —z innej strony, takiej jak ekwipunek, najpierw przechodząc do widoku kampanii—, a po dotarciu panel wraca do tej karty i na kilka sekund wyróżnia ją kolorem jej sekcji, żebyś nie stracił jej z oczu. A nazwa kampanii w ekwipunku działa tak samo jak jej karta: zamiast linku Twitcha, który otwiera listę od samej góry, zabiera cię prosto do kampanii i wyróżnia jej kartę. A kampania, która zakończyła się, zanim ją ukończyłeś, też znika z ekwipunku —pyta się o nią po jej własnym id, gdy panel przestaje ją wymieniać— chyba że został w niej przycisk odbioru albo «Połącz». A to, co już zdobyłeś i czeka tylko na połączenie konta gry —Twitch wstawia «Połącz» tam, gdzie byłoby «Odbierz»— nigdy nie jest ukrywane: nie jest odebrane, a pole wyboru nie odbierze go za ciebie. Link «biorącego udział kanału na żywo» nie wskazuje już tagu dropsów, tylko samą kampanię, i jest pogrubiony, żeby było widać, który się zmienił: jeśli kampania ma listę kanałów, kliknięcie otwiera ją w okienku —z Ctrl otwiera się zwykły link—, a jeśli uczestniczy cała kategoria, mówi o tym podpowiedź. To samo dostają kampanie nagród, które linkują swoją kategorię bez filtra. Po wskazaniu linku podpowiedź podaje, ile kanałów jest na liście, a w tym okienku każdy kanał ma swoje zdjęcie i znacznik, czy nadaje na żywo —fioletowy z liczbą widzów, szary, jeśli nie nadaje gry z kampanii, znak zapytania, jeśli nie udało się tego ustalić—, a lista sortuje się sama: najpierw nadające, od największej do najmniejszej liczby widzów, potem reszta alfabetycznie; dopóki okienko jest otwarte, stan jest sprawdzany co minutę. Znaczniki działają tylko dla otwartych kampanii: przy nadchodzącej lub zakończonej okienko pokazuje listę ze zdjęciami, w kolejności kampanii, bez znaczników i bez ponownych zapytań. W kampaniach nagród, które nie mają listy, podpowiedź mówi, że Twitch jej nie publikuje. A kliknięcie linku przepisanego przez skrypt otwiera go w nowej karcie, razem z kampanią. A kanały, które wymienia sama strona —„Przejdź do biorącego udział kanału na żywo, na przykład…” i te w ekwipunku— też otwierają się w nowej karcie, żeby lista dropów została tam, gdzie ją zostawiłeś. A w oknie «Skorzystaj z oferty» nagrody wydawanej jako kod przycisk «Kopiuj» między kodem a «Odbierz» kopiuje cały kod do schowka —pole go ucina—; pojawia się tylko wtedy, gdy okno naprawdę zawiera kod.",
				scriptInfoAuthor: "Autor:", scriptInfoLanguages: "Języki:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "Czytanie zmian dropów z GQL/API...",
				timeRemaining: "Pozostały czas",
				progress: "Postęp",
				rewards: "Nagrody",
				minutesShort: "min",
				dropDetails: "Szczegóły dropu",
				participatingChannels: "Kanały biorące udział",
				participatingChannelsHint: "Oglądaj dowolny z tych kanałów, aby zdobyć nagrody z tej kampanii.",
				seeAllChannels: "Wszystkie kanały biorące udział: {n}",
				liveBadgeOffline: "Offline",
				liveTipLive: "Na żywo · widzowie: {n}",
				liveTipOffline: "Nie nadaje gry z tej kampanii",
				liveTipUnknown: "Nie udało się sprawdzić, czy nadaje",
				liveTipChecking: "Sprawdzanie, czy nadaje…",
				whoIsLiveNow: "Zobacz, kto jest teraz na żywo",
				wholeCategoryChannels: "Ta kampania obejmuje całą kategorię, a nie listę kanałów.",
				rewardCampaignNoList: "Twitch nie publikuje listy kanałów tej kampanii nagród: link prowadzi do tych, którzy nadają na żywo w kategorii.",
				copyCode: "Kopiuj",
				copyCodeDone: "Skopiowano!",
				copyCodeFailed: "Błąd",
				earnedUnclaimed: "zdobyte, nieodebrane",
				urgentUnclaimed: "nieodebrane",
				filterPending: "Coś zostało",
				filterSoon: "Wkrótce koniec",
				filterUnclaimed: "Nieodebrane",
				filterQuick: "Próg ≤ 1 godz.",
				filterSubs: "Z subem",
				filterBarHint: "Filtruje tylko zakładkę «Otwarte dropy». Filtry działają łącznie: karta musi spełniać je wszystkie.",
				noResultsFiltered: "Nic nie przechodzi aktywnych filtrów.",
				clearFilters: "Usuń filtry",
				negativeKeywordHint: "wpisz -słowo, aby wykluczyć",
				sortLabel: "Sortowanie:",
				sortUrgent: "Najpierw kończące się",
				sortCheapest: "Najpierw najtańsze",
				sortCheapestHint: "Sortuje według tego, co wymaga najmniej czasu oglądania, by cokolwiek zdobyć. Liczy się tylko czas: to, co wymaga subskrypcji, nie uchodzi za tanie, a to, co zdobywa się tylko subskrypcjami, trafia na koniec. ⏱ na karcie to inne wyliczenie: ile kosztuje zabranie wszystkiego.",
				noInventoryData: "Brak ekwipunku: nie wiadomo, co masz ani ile obejrzano.",
				noApiData: "Brak danych: nie udało się odczytać dropów ani z Twitcha, ani z publicznego API. To nie znaczy, że nie ma kampanii; spróbuj przeładować za kilka minut.",
				noNotifications: "Brak alertów",
				urgentClosesIn: "kończy się za",
				urgentNeed: "brakuje",
				urgentNoTime: "za mało czasu",
				claimedInventoryTitle: "Odebrane",
				subShort: "sub",
				subsRequirement: "Odblokowuje się subskrypcjami, nie oglądaniem"
			},
			fi: {
				scriptInfoPrivacyText: "Avainsanasi ja asetuksesi pysyvät vain selaimessasi. Drop-kyselyt menevät osoitteeseen gql.twitch.tv omalla istunnollasi (tunnistetta ei kirjoiteta koskaan levylle); jos se ei onnistu, käytetään julkista rajapintaa dropsalerts.com, joka saa vain pyynnön ilman mitään tietojasi. Skriptin tekijälle ei lähetetä mitään.",
				urgentMinimum: "vähintään",
				remainingToFinish: "paljonko puuttuu, jotta saat täältä kaiken",
				scriptInfoPrivacy: "Tietosuoja:",
				addKeyword: "Lisää avainsana",
				deleteKeywordTooltip: "Klikkaa poistaaksesi", deleteKeywordQuestion: "Poista avainsana \"{kw}\"?",
				editKeywords: "Muokkaa avainsanoja", resetKeywords: "Palauta oletukset",
				confirmReset: "Palauta avainsanat oletuksiin?",
				keywordsRestored: "Avainsanat palautettu. Ladataan uudelleen...",
				keywordsModified: "Avainsanat muutettu. Nykyiset: ",
				reloading: "Ladataan uudelleen...", currentKeywords: "Nykyiset avainsanat (klikkaa poistaaksesi):",
				noResults: "Avainsanoihin sopivia droppeja ei löytynyt.",
				dropsActive: "Avoimet dropit", dropsExpired: "Suljetut dropit",
				editPrompt: "Avainsanat pilkulla eroteltuina:",
				reload: "Lataa dropit uudelleen",
				resetAlertsHidden: "Nollaa hälytykset ja piilotetut",
				confirmResetAlertsHidden: "Nollataanko hälytykset ja palautetaanko inventaarioon ✕:llä hylätyt? Jokainen avainsanoihisi osuva kampanja näkyy taas uutena (🔔).",
				hideExpired: "Piilota päättyneet/valmiit inventaariosta, dropien automaattinen lunastus",
				hideActive: "Piilota käynnissä olevat inventaariosta",
				removeInventory: "Napsauta poistaaksesi inventaariosta; näytä uudelleen painamalla «Nollaa hälytykset ja piilotetut»",
				changes_detected: "Muutoksia havaittu", viewed: "Näytä",
				markAllAsViewed: "Merkitse kaikki nähdyiksi",
				accept: "Hyväksy", cancel: "Peruuta", yes: "Kyllä", no: "Ei",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Kopioi jaettavaksi",
				collapsePanel: "Piilota paneeli",
				expandPanel: "Näytä paneeli",
				shareCopied: "Kopioitu",
				scriptInfoTitle: "Skriptin tiedot", scriptInfoName: "Nimi:",
				scriptInfoVersion: "Versio:", scriptInfoDescription: "Kuvaus:",
				scriptInfoDescriptionText: "Korostaa avainsanojasi vastaavat drop-kampanjat suoraan sivulla: violetilla käynnissä olevat, punaisella päättyneet. Paneeli listaa ne erikseen käynnissä oleviin ja päättyneisiin, päivämääräikkunan, sen löytäneen avainsanan ja jokaisen palkinnon vaatimien tuntien kanssa. Se täyttyy Twitchin omasta rajapinnasta, joten se toimii samalla tavalla inventaariossa viemättä sinua kampanjoihin, ja sillä välin kun vastaus on tulossa se on hiljaa sen sijaan että ilmoittaisi nollan, jota se ei vielä tiedä. Palkinnot, jotka sinulla jo on, on merkitty ✓:llä ja yliviivattu yksi kerrallaan, ja merkiltä, jolta ei ole enää mitään kesken, katoaa vaadittu aika. Ja arkku, joka avautuu useita kertoja —vaikkapa kerran päivässä—, näyttää, montako kertaa se on jo auennut, «3/6», Twitchin laskemana, koska historia kirjaa vain ensimmäisen. Se mitä olet jo ansainnut mutta et lunastanut, on erikseen, 🎁:llä eikä himmennettynä, koska siitä puuttuu vain yksi napsautus, ja sulkeutumisvaroitus laskee myös ne. Ensin tulee se, mikä on sulkeutumassa: kun palkinnolta, jota sinulla ei vielä ole, loppuu aika alle 72 tunnissa, sen kortti kertoo paljonko on jäljellä ja paljonko sinun on vielä katsottava —punaisella alle 24 tunnin— tai ettei se enää mahdu, ja sama ⏳ ilmestyy kampanjan korttiin sivulla. Avainsanoja voi muokata: napsauta yhtä poistaaksesi, + lisätäksesi, muokkaa ne kaikki kerralla tai palauta oletukset. Avainsana, joka alkaa «-»-merkillä, jättää pois: «-console» jättää kampanjan ulkopuolelle vaikka toinen avainsana olisi löytänyt sen, ja vie mukanaan korostuksen, kortin ja varoituksen. Ja viisi näkymäsuodatinta lyhentävät käynnissä olevien listaa koskematta mihinkään muuhun —mitä sinulta vielä puuttuu, mikä sulkeutuu pian, minkä olet ansainnut mutta et lunastanut, mikä irtoaa tunnissa tai vähemmässä, ja mikä vaatii tilauksen—: ne toimivat yhdessä, joten kortin on läpäistävä ne kaikki; ne muistetaan, ja välilehti kertoo montako korttia näkyy montako niitä on. «☑ Jotain kesken» ei laske sitä, mikä vaatii tilauksen: kampanja, jossa on jäljellä vain sitä, näkyy suodattimella «⭐ Tilauksella». Käynnissä olevien lista järjestyy sen mukaan mikä sulkeutuu ensin tai sen mukaan mikä vaatii vähiten aikaa, kumpi vain haluat; siinä lasketaan vain aika, joten tilausta vaativaa ei pidetä halpana, ja vain tilauksilla saatava menee loppuun. Ja joka käynnissä oleva kampanja kantaa omassa kortissaan sivulla ajan, joka sinulta puuttuu kaiken jäljellä olevan viemiseen —kalleimman palkintonsa, koska katsottu aika on kampanjaa kohti—, joten hinta näkyy jo selatessa. Jos inventaario ei tule —ilman sitä ei tiedä mitä sinulla on eikä paljonko olet katsonut— paneeli kertoo sen sen sijaan että vaikenisi merkkiensä sammuneina. Käynnissä olevan dropin osoittaminen kertoo tarkalleen, paljonko katseluaikaa puuttuu —Twitch antaa vain palkin ja pyöristetyn prosentin— ja se kertoo sen skriptin omassa laatikossa, samassa jota kaikki sen vihjeet käyttävät, luku joka kerta uudelleen laskettuna. Inventaariossa voit katsoa dropin tiedot (edistyminen ja aikaa jäljellä), hylätä kohtia ✕:llä —«Nollaa hälytykset ja piilotetut» tuo ne takaisin— ja rastittaa ruudun, joka piilottaa päättyneet/valmiit ja kytkee automaattisen lunastuksen. Ja rastitettuna, jos olet «Kaikki kampanjat» -välilehdellä ja jotain on ansaittu mutta lunastamatta, se siirtyy «Varasto»-välilehdelle, lunastaa sen ja palaa; kerran dropia kohden, jottei sieltä lunastamaton vedä sinua pois kampanjoista joka latauksella. 🔗 joka käynnissä olevassa kampanjassa kopioi sen nimen, sen päivät, jokaisen palkinnon vaatimuksineen ja linkin, joka avaa sen Twitchissä: tekstiä eikä kuvaa, joten siitä voi yhä etsiä ja linkkiä voi painaa. Se merkitsee 🔔:llä —paneelissa ja kortissa itsessään— kampanjat jotka ovat muuttuneet viime kerran jälkeen, avoimien lukumäärän ja 👁️-painikkeen kanssa, joka vielä vie sinut kampanjaan. Ja paneelin kortin napsauttaminen vie sinut sen kampanjaan sivulla —toiselta sivulta, kuten inventaariosta, siirrytään ensin kampanjanäkymään—, ja perillä paneeli palaa siihen korttiin ja korostaa sitä muutaman sekunnin osionsa värillä, jotta et kadota sitä näkyvistä. Ja kampanjan nimi inventaariossa toimii samoin kuin sen kortti: Twitchin linkin sijaan, joka avaa listan ylhäältä, se vie sinut suoraan kampanjan kohdalle ja korostaa sen korttia. Ja kampanja, joka sulkeutui ennen kuin sait sen valmiiksi, katoaa sekin inventaariosta —siitä kysytään sen omalla id:llä, kun paneeli ei enää listaa sitä— ellei sen sisällä ole vielä lunastuspainiketta tai «Yhdistä»-painiketta. Ja jo ansaitsemaasi, joka odottaa vain pelitilin yhdistämistä —Twitch näyttää «Yhdistä» siinä, missä olisi «Lunasta»—, ei piiloteta koskaan: sitä ei ole lunastettu, eikä valintaruutu voi lunastaa sitä puolestasi. Linkki «osallistuvalle live-kanavalle» ei enää osoita dropsien tagiin vaan itse kampanjaan, lihavoituna, jotta näkee mikä muuttui: jos kampanjalla on kanavalista, napsautus avaa sen laatikkoon —Ctrl avaa tavallisen linkin—, ja jos koko kategoria osallistuu, vihje kertoo sen. Samoin käy palkintokampanjoille, jotka linkittävät kategoriansa ilman suodatinta. Kun osoitat linkkiä, vihje kertoo, montako kanavaa listalla on, ja siinä ikkunassa jokaisella kanavalla on profiilikuva ja merkki siitä, onko se livenä —violetti katsojamäärän kanssa, harmaa jos se ei lähetä kampanjan peliä, kysymysmerkki jos sitä ei saatu selville—, ja lista järjestyy itsestään: ensin lähettävät kanavat suurimmasta katsojamäärästä pienimpään, sitten muut aakkosjärjestyksessä; tila tarkistetaan uudelleen minuutin välein niin kauan kuin ikkuna on auki. Merkinnät toimivat vain avoimissa kampanjoissa: tulevassa tai päättyneessä ikkuna näyttää listan kuvineen kampanjan järjestyksessä, ilman merkintöjä ja ilman uusia kyselyjä. Palkintokampanjoissa, joilla ei ole listaa, vihje kertoo, ettei Twitch julkaise sellaista. Ja skriptin uudelleenkirjoittaman linkin napsautus avaa sen uuteen välilehteen kampanjoineen. Ja sivun itsensä mainitsemat kanavat —«Siirry osallistuvalle live-kanavalle, kuten…» ja inventaarion kanavat— avautuvat nekin uuteen välilehteen, jotta droppilista pysyy siinä, mihin sen jätit. Ja koodina toimitettavan palkinnon «Tartu tarjoukseen» -ikkunassa koodin ja «Lunasta»-painikkeen väliin tulee «Kopioi»-painike, joka vie koko koodin leikepöydälle —kenttä katkaisee sen—; se näkyy vain, jos ikkunassa todella on koodi.",
				scriptInfoAuthor: "Tekijä:", scriptInfoLanguages: "Kielet:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "Luetaan dropien muutoksia GQL/API:sta...",
				timeRemaining: "Aikaa jäljellä",
				progress: "Edistyminen",
				rewards: "Palkinnot",
				minutesShort: "min",
				dropDetails: "Dropin tiedot",
				participatingChannels: "Osallistuvat kanavat",
				participatingChannelsHint: "Katso mitä tahansa näistä kanavista ansaitaksesi tämän kampanjan palkinnot.",
				seeAllChannels: "Näytä kaikki {n} osallistuvaa kanavaa",
				liveBadgeOffline: "Ei linjoilla",
				liveTipLive: "Livenä · {n} katsojaa",
				liveTipOffline: "Ei lähetä tämän kampanjan peliä",
				liveTipUnknown: "Ei saatu selville, onko livenä",
				liveTipChecking: "Tarkistetaan, onko livenä…",
				whoIsLiveNow: "Katso, kuka on nyt livenä",
				wholeCategoryChannels: "Tämä kampanja koskee koko kategoriaa, ei kanavalistaa.",
				rewardCampaignNoList: "Twitch ei julkaise tämän palkintokampanjan kanavalistaa: linkki vie niihin, jotka lähettävät kategoriassa suorana.",
				copyCode: "Kopioi",
				copyCodeDone: "Kopioitu!",
				copyCodeFailed: "Epäonnistui",
				earnedUnclaimed: "ansaittu, lunastamatta",
				urgentUnclaimed: "lunastamatta",
				filterPending: "Jotain kesken",
				filterSoon: "Päättyy pian",
				filterUnclaimed: "Lunastamatta",
				filterQuick: "Taso ≤ 1 t",
				filterSubs: "Tilauksella",
				filterBarHint: "Suodattaa vain «Avoimet dropit» -välilehden. Suodattimet toimivat yhdessä: kortin on läpäistävä ne kaikki.",
				noResultsFiltered: "Mikään ei läpäise aktiivisia suodattimia.",
				clearFilters: "Poista suodattimet",
				negativeKeywordHint: "kirjoita -sana sulkeaksesi pois",
				sortLabel: "Järjestys:",
				sortUrgent: "Pian päättyvät ensin",
				sortCheapest: "Halvin ensin",
				sortCheapestHint: "Järjestää sen mukaan, mikä vaatii vähiten katseluaikaa, jotta saat edes jotain. Vain aika lasketaan: tilausta vaativaa ei pidetä halpana, ja vain tilauksilla saatava menee loppuun. Kortin ⏱ on eri laskelma: mitä kaiken vieminen maksaa.",
				noInventoryData: "Ei inventaariota: ei tiedetä mitä omistat tai kuinka paljon olet katsonut.",
				noApiData: "Ei tietoja: droppeja ei saatu luettua Twitchistä eikä julkisesta API:sta. Se ei tarkoita, ettei kampanjoita olisi; kokeile ladata uudelleen muutaman minuutin päästä.",
				noNotifications: "Ei hälytyksiä",
				urgentClosesIn: "päättyy",
				urgentNeed: "jäljellä",
				urgentNoTime: "aika ei riitä",
				claimedInventoryTitle: "Lunastettu",
				subShort: "tilaus",
				subsRequirement: "Avautuu tilauksilla, ei katsomalla"
			},
			vi: {
				scriptInfoPrivacyText: "Từ khóa và thiết lập của bạn chỉ nằm trong trình duyệt. Truy vấn drop đi tới gql.twitch.tv bằng phiên đăng nhập của chính bạn (token không bao giờ được ghi ra đĩa); nếu thất bại, script dùng API công khai dropsalerts.com, nơi chỉ nhận một yêu cầu không kèm dữ liệu nào của bạn. Không có gì được gửi cho tác giả script.",
				urgentMinimum: "tối thiểu",
				remainingToFinish: "còn thiếu bao nhiêu để lấy hết ở đây",
				scriptInfoPrivacy: "Quyền riêng tư:",
				addKeyword: "Thêm từ khóa",
				deleteKeywordTooltip: "Nhấp để xóa", deleteKeywordQuestion: "Xóa từ khóa \"{kw}\"?",
				editKeywords: "Sửa từ khóa", resetKeywords: "Khôi phục mặc định",
				confirmReset: "Khôi phục từ khóa mặc định?",
				keywordsRestored: "Từ khóa đã khôi phục. Đang tải lại...",
				keywordsModified: "Đã thay đổi từ khóa. Danh sách hiện tại: ",
				reloading: "Đang tải lại...", currentKeywords: "Từ khóa hiện tại (nhấp để xóa):",
				noResults: "Không tìm thấy drop nào khớp.",
				dropsActive: "Drop đang mở", dropsExpired: "Drop đã đóng",
				editPrompt: "Từ khóa phân cách bằng dấu phẩy:",
				reload: "Tải lại drop",
				resetAlertsHidden: "Đặt lại cảnh báo và mục ẩn",
				confirmResetAlertsHidden: "Đặt lại cảnh báo và đưa về kho những mục đã gạt bỏ bằng ✕? Mọi chiến dịch khớp từ khóa của bạn sẽ lại hiện như mới (🔔).",
				hideExpired: "Ẩn mục đã kết thúc/hoàn thành khỏi kho, tự động nhận drop",
				hideActive: "Ẩn mục đang mở khỏi kho",
				removeInventory: "Nhấp để xóa khỏi kho; để hiện lại, hãy nhấn «Đặt lại cảnh báo và mục ẩn»",
				changes_detected: "Đã phát hiện thay đổi", viewed: "Hiện",
				markAllAsViewed: "Đánh dấu tất cả đã xem",
				accept: "Chấp nhận", cancel: "Hủy", yes: "Có", no: "Không",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "Sao chép để chia sẻ",
				collapsePanel: "Ẩn bảng",
				expandPanel: "Hiện bảng",
				shareCopied: "Đã sao chép",
				scriptInfoTitle: "Thông tin script", scriptInfoName: "Tên:",
				scriptInfoVersion: "Phiên bản:", scriptInfoDescription: "Mô tả:",
				scriptInfoDescriptionText: "Làm nổi bật ngay trên trang những chiến dịch drop khớp với từ khóa của bạn: tím cho đang mở, đỏ cho đã đóng. Bảng liệt kê chúng tách riêng thành đang mở và đã đóng, kèm khoảng ngày, từ khóa đã tìm ra nó và từng phần thưởng với số giờ nó đòi. Bảng lấy dữ liệu từ chính API của Twitch, nên trong kho cũng hoạt động y như vậy mà không kéo bạn sang trang chiến dịch, và trong lúc phản hồi đang trên đường thì nó im lặng thay vì báo một con số không mà nó còn chưa biết. Những phần thưởng bạn đã có được đánh ✓ và gạch ngang từng cái một, còn huy hiệu không còn gì dở dang thì mất luôn phần thời gian nó đòi. Và một rương mở nhiều lần —chẳng hạn mỗi ngày một lần— cho biết đã mở bao nhiêu lần, «3/6», theo cách Twitch đếm, vì lịch sử chỉ ghi lần đầu tiên. Thứ bạn đã kiếm được mà chưa nhận thì để riêng, kèm 🎁 và không làm mờ, bởi nó chỉ còn thiếu một cú nhấp, và cảnh báo sắp đóng cũng đếm chúng. Thứ sắp đóng đi trước: khi một phần thưởng bạn chưa có mà hết thời gian trong vòng 72 giờ, thẻ của nó nói còn bao lâu và bạn còn phải xem bao nhiêu —đỏ khi dưới 24 giờ— hoặc là không còn kịp, và cùng cái ⏳ đó rơi xuống thẻ chiến dịch trên trang. Từ khóa có thể sửa: nhấp vào một từ để xóa, + để thêm, sửa cả loạt hoặc trả về mặc định. Từ khóa bắt đầu bằng «-» sẽ loại bỏ: «-console» gạt chiến dịch ra ngoài dù một từ khóa khác đã tìm thấy nó, và mang theo cả phần nổi bật, thẻ và cảnh báo. Và năm bộ lọc hiển thị rút ngắn danh sách đang mở mà không động tới thứ gì khác —thứ bạn còn thiếu, thứ sắp đóng, thứ bạn đã kiếm mà chưa nhận, thứ lấy được trong một giờ hoặc ít hơn, và thứ cần gói đăng ký—: chúng kết hợp với nhau, nên một thẻ phải vượt qua tất cả; chúng được ghi nhớ, và thẻ tab cho biết đang thấy bao nhiêu thẻ trên tổng bao nhiêu. «☑ Còn dang dở» không tính những gì cần đăng ký: chiến dịch chỉ còn lại thứ đó sẽ hiện ở «⭐ Cần sub». Danh sách đang mở được sắp theo thứ đóng sớm nhất hoặc theo thứ đòi ít thời gian nhất, tùy bạn chọn; ở cách sau chỉ tính thời gian, nên thứ cần gói đăng ký không được coi là rẻ, và thứ chỉ lấy được bằng gói đăng ký sẽ xếp cuối. Và mỗi chiến dịch đang mở đều mang trên thẻ riêng của nó trên trang khoảng thời gian bạn còn thiếu để lấy hết những gì còn lại —phần thưởng đắt nhất của nó, vì thời gian xem tính theo chiến dịch—, nên chi phí thấy được ngay khi cuộn trang. Nếu kho không về —không có nó thì không biết bạn đang có gì và đã xem bao nhiêu— bảng sẽ nói ra thay vì im lặng với các dấu bị tắt. Trỏ vào một drop đang chạy sẽ nói chính xác còn thiếu bao nhiêu thời gian xem —Twitch chỉ cho một thanh và một phần trăm làm tròn— và nó nói trong hộp riêng của script, cùng cái hộp mà mọi lời nhắc của nó dùng, với con số được tính lại mỗi lần bạn trỏ. Trong kho bạn có thể xem chi tiết một drop (tiến độ và thời gian còn lại), gạt bỏ mục bằng ✕ —«Đặt lại cảnh báo và mục ẩn» đưa chúng trở về— và tích một ô để ẩn những mục đã đóng/hoàn thành và bật nhận tự động. Và khi đã tích ô, nếu bạn đang ở «Tất cả các chiến dịch» mà có thứ đã đạt được nhưng chưa nhận, nó chuyển sang «Ví điện tử», nhận rồi quay lại; mỗi drop một lần, để thứ không nhận được từ đó không kéo bạn ra khỏi chiến dịch mỗi lần tải lại. Cái 🔗 trên mỗi chiến dịch đang mở sẽ chép tên, các ngày, từng phần thưởng kèm yêu cầu của nó và một liên kết mở nó trên Twitch: là chữ chứ không phải ảnh, nên vẫn tìm kiếm được và liên kết vẫn nhấp được. Nó đánh dấu 🔔 —trên bảng và trên chính thẻ— cho những chiến dịch đã thay đổi từ lần bạn xem trước, kèm số lượng còn chờ và một nút 👁️ còn đưa bạn tới thẳng chiến dịch. Và bấm vào một thẻ trong bảng sẽ đưa bạn tới chiến dịch của nó trên trang —từ trang khác như kho thì chuyển sang danh sách chiến dịch trước—, và khi tới nơi bảng quay lại đúng thẻ đó và làm nổi bật nó vài giây bằng màu của mục, để bạn không bị lạc mất. Và tên của một chiến dịch trong kho cũng làm giống như thẻ của nó: thay vì liên kết của Twitch, vốn mở danh sách từ đầu, nó đưa bạn tới ngay chiến dịch và làm nổi bật thẻ của nó. Và chiến dịch đã đóng khi bạn chưa hoàn thành cũng biến khỏi kho —được hỏi bằng chính id của nó khi bảng đã thôi liệt kê— trừ khi bên trong vẫn còn nút nhận hoặc nút «Kết nối». Và phần thưởng bạn đã kiếm được nhưng chỉ còn chờ liên kết tài khoản trò chơi —Twitch đặt «Kết nối» vào chỗ của «Nhận»— thì không bao giờ bị ẩn: nó chưa được nhận, và ô đánh dấu không thể nhận thay bạn. Liên kết «kênh tham gia chiến dịch» không còn trỏ tới thẻ drops mà trỏ tới chính chiến dịch, in đậm để thấy liên kết nào đã đổi: nếu chiến dịch có danh sách kênh, bấm vào sẽ mở nó trong một hộp —giữ Ctrl để mở liên kết như cũ—, còn nếu cả danh mục cùng tham gia thì gợi ý sẽ nói vậy. Các chiến dịch phần thưởng liên kết danh mục mà không có bộ lọc cũng được làm như thế. Khi trỏ vào liên kết, một gợi ý cho biết danh sách có bao nhiêu kênh, và trong hộp đó, mỗi kênh có ảnh đại diện và một dấu cho biết có đang phát trực tiếp hay không —màu tím kèm số người xem, màu xám nếu không phát trò chơi của chiến dịch, dấu chấm hỏi nếu không xác định được—, và danh sách tự sắp xếp: kênh đang phát lên trước, từ nhiều đến ít người xem, rồi đến các kênh còn lại theo thứ tự chữ cái; khi hộp còn mở, trạng thái được kiểm tra lại mỗi phút. Dấu trạng thái chỉ chạy với chiến dịch đang mở: với chiến dịch sắp tới hoặc đã đóng, hộp hiển thị danh sách kèm ảnh, theo thứ tự của chiến dịch, không có dấu và không truy vấn lại. Với chiến dịch phần thưởng, vốn không có danh sách, gợi ý cho biết Twitch không công bố danh sách đó. Và nhấp vào liên kết mà script đã viết lại sẽ mở nó trong thẻ mới, kèm cả chiến dịch. Và các kênh mà chính trang nêu tên —«Vào một kênh trực tiếp tham gia chiến dịch, bao gồm…» và các kênh trong kho— cũng mở trong thẻ mới, để danh sách drop vẫn ở nguyên chỗ bạn để lại. Và trong cửa sổ «Xác nhận lời đề nghị» của phần thưởng được trao dưới dạng mã, một nút «Sao chép» nằm giữa mã và «Đổi quà» sẽ chép toàn bộ mã vào bộ nhớ tạm —ô nhập cắt mất một phần mã—; nút chỉ xuất hiện khi cửa sổ thực sự có mã.",
				scriptInfoAuthor: "Tác giả:", scriptInfoLanguages: "Ngôn ngữ:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "Đang đọc thay đổi drop từ GQL/API...",
				timeRemaining: "Thời gian còn lại",
				progress: "Tiến độ",
				rewards: "Phần thưởng",
				minutesShort: "phút",
				dropDetails: "Chi tiết drop",
				participatingChannels: "Các kênh tham gia",
				participatingChannelsHint: "Xem bất kỳ kênh nào trong số này để nhận phần thưởng của chiến dịch.",
				seeAllChannels: "Xem cả {n} kênh tham gia",
				liveBadgeOffline: "Ngoại tuyến",
				liveTipLive: "Đang phát trực tiếp · {n} người xem",
				liveTipOffline: "Không phát trò chơi của chiến dịch này",
				liveTipUnknown: "Không xác định được có đang phát hay không",
				liveTipChecking: "Đang kiểm tra có đang phát không…",
				whoIsLiveNow: "Xem ai đang phát trực tiếp",
				wholeCategoryChannels: "Chiến dịch này áp dụng cho cả danh mục, không phải một danh sách kênh.",
				rewardCampaignNoList: "Twitch không công bố danh sách kênh của chiến dịch phần thưởng này: liên kết dẫn tới những kênh đang phát trực tiếp trong danh mục.",
				copyCode: "Sao chép",
				copyCodeDone: "Đã sao chép!",
				copyCodeFailed: "Thất bại",
				earnedUnclaimed: "đã đạt, chưa nhận",
				urgentUnclaimed: "chưa nhận",
				filterPending: "Còn dang dở",
				filterSoon: "Sắp kết thúc",
				filterUnclaimed: "Chưa nhận",
				filterQuick: "Mốc ≤ 1 giờ",
				filterSubs: "Cần sub",
				filterBarHint: "Chỉ lọc thẻ «Drop đang mở». Các bộ lọc kết hợp với nhau: một thẻ phải vượt qua tất cả.",
				noResultsFiltered: "Không có gì qua được các bộ lọc đang bật.",
				clearFilters: "Bỏ bộ lọc",
				negativeKeywordHint: "gõ -từ để loại trừ",
				sortLabel: "Sắp xếp:",
				sortUrgent: "Sắp kết thúc trước",
				sortCheapest: "Rẻ nhất trước",
				sortCheapestHint: "Sắp xếp theo thứ đòi ít thời gian xem nhất để lấy được một thứ gì đó. Chỉ tính thời gian: thứ cần gói đăng ký không được coi là rẻ, và thứ chỉ lấy được bằng gói đăng ký sẽ xếp cuối. ⏱ trên thẻ là con số khác: chi phí để lấy hết mọi thứ.",
				noInventoryData: "Không có kho đồ: không biết bạn đã có gì hay đã xem bao lâu.",
				noApiData: "Không có dữ liệu: không đọc được drop từ Twitch lẫn từ API công khai. Không có nghĩa là không có chiến dịch nào; hãy thử tải lại sau vài phút.",
				noNotifications: "Không có cảnh báo",
				urgentClosesIn: "kết thúc sau",
				urgentNeed: "còn thiếu",
				urgentNoTime: "không kịp",
				claimedInventoryTitle: "Đã nhận",
				subShort: "sub",
				subsRequirement: "Mở khóa bằng gói đăng ký, không phải bằng xem"
			},
			zh: {
				scriptInfoPrivacyText: "你的关键词和设置只保存在你的浏览器里。掉宝查询会用你自己的会话发往 gql.twitch.tv（令牌从不写入磁盘）；若失败，则改用公开 API dropsalerts.com，那边只会收到一个不含你任何数据的请求。不会向脚本作者发送任何内容。",
				urgentMinimum: "最少",
				remainingToFinish: "还差多少才能拿走这里的全部",
				scriptInfoPrivacy: "隐私：",
				addKeyword: "添加关键词",
				deleteKeywordTooltip: "点击删除", deleteKeywordQuestion: "删除关键词 \"{kw}\"？",
				editKeywords: "编辑关键词", resetKeywords: "恢复默认",
				confirmReset: "恢复默认关键词？",
				keywordsRestored: "关键词已恢复。重新加载...",
				keywordsModified: "关键词已修改。当前关键词：",
				reloading: "重新加载...", currentKeywords: "当前关键词（点击删除）：",
				noResults: "没有找到匹配的掉宝。",
				dropsActive: "活跃掉宝", dropsExpired: "已关闭掉宝",
				editPrompt: "逗号分隔的关键词：",
				reload: "重新加载掉宝",
				resetAlertsHidden: "重置提醒和已隐藏项",
				confirmResetAlertsHidden: "要重置提醒，并把用 ✕ 从库存中撇开的条目找回来吗？所有匹配你关键词的活动都会再次显示为新的（🔔）。",
				hideExpired: "在库存中隐藏已结束/已完成，自动领取掉宝",
				hideActive: "在库存中隐藏进行中",
				removeInventory: "点击从库存中移除；要重新显示，请点击「重置提醒和已隐藏项」",
				changes_detected: "检测到变更", viewed: "显示",
				markAllAsViewed: "全部标记为已看",
				accept: "接受", cancel: "取消", yes: "是", no: "否",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "复制以分享",
				collapsePanel: "隐藏面板",
				expandPanel: "显示面板",
				shareCopied: "已复制",
				scriptInfoTitle: "脚本信息", scriptInfoName: "名称：",
				scriptInfoVersion: "版本：", scriptInfoDescription: "描述：",
				scriptInfoDescriptionText: "在页面上直接高亮与你的关键词匹配的掉宝活动：进行中为紫色，已结束为红色。面板把它们分成进行中和已结束两组列出，附上起止日期、找到它的关键词，以及每个奖励所需的小时数。数据取自 Twitch 自己的 API，所以在库存页也一样能用，不必把你带去活动页；而在响应还在路上时，它会保持安静，而不是报一个自己还不知道的零。你已经拥有的奖励会逐个打上 ✓ 并划掉，已经没有待办的徽章则不再显示它要求的时长。会多次开启的宝箱（例如每天一次）会按 Twitch 的计数显示已开了几次，如「3/6」，因为历史记录只记下第一次。已经赚到但还没领取的会单独列出，带 🎁 且不做淡化，因为只差一次点击，结束提醒也会把它们算进去。快要结束的排在最前：当一个你还没拿到的奖励在 72 小时内到期，它的卡片会说还剩多久、你还需要看多久 —不足 24 小时时转红— 或者说已经来不及了，同一个 ⏳ 也会落在页面上那个活动的卡片上。关键词可以编辑：点一下删除，用 + 添加，整批编辑，或恢复默认。以「-」开头的关键词表示排除：「-console」会把该活动排除在外，即使另一个关键词本来找到了它，并且连高亮、卡片和提醒一起带走。另有五个视图筛选，可在不改动其他任何东西的前提下精简进行中列表 —你还差的、快要结束的、已赚到还没领的、一小时以内就能拿到的，以及需要订阅的—：它们组合生效，一张卡片必须通过所有筛选；它们会被记住，标签页还会显示当前显示了多少张、总共多少张。「☑ 还有未完成」不计算需要订阅的部分：只剩这类内容的活动，用「⭐ 需订阅」就能看到。进行中的列表可按最早结束排序，也可按所需时间最少排序，由你选择；后者只算时间，所以需要订阅的不算省时，只能靠订阅拿到的排在最后。而每个进行中的活动，都会在页面上自己的卡片里写着你还差多少时间才能把剩下的全部拿走 —按它最贵的那个奖励算，因为观看时长是按活动计的— 这样滚动页面时就能看到代价。如果库存一直没到 —没有它就无从得知你拥有什么、看了多久— 面板会明说，而不是标记全灭地闷着。指向一个进行中的掉宝，会说出还差多少观看时间——Twitch 只给一根进度条和一个四舍五入的百分比——而且是用脚本自己的提示框说的，和它写的所有提示同一个框，每次指向都会重算这个数字。在库存里你可以查看某个掉宝的详情（进度与剩余时间）、用 ✕ 撇开条目 —「重置提醒和已隐藏项」会把它们找回来— 还可以勾选一个复选框，隐藏已结束/已完成并开启自动领取。勾选后，如果你在「所有活动」页面且有已获得但未领取的奖励，它会切换到「背包」领取，然后返回；每个掉宝只去一次，这样无法在那里领取的东西不会在每次重新加载时把你从活动页拉走。每个进行中活动上的 🔗 会复制它的名称、日期、每个奖励及其要求，以及一个在 Twitch 打开它的链接：是文字而不是图片，所以仍然可以搜索，链接也仍然可点。它会用 🔔 标出自上次查看以来有变化的活动 —面板里和卡片上都有— 还带待处理计数，以及一个 👁️ 按钮，顺便把你带到那个活动。另外，点击面板里的卡片会带你到页面上它的活动——如果在库存页等其他页面，会先切换到活动列表——到达后面板也会回到那张卡片，并用它所在分区的颜色高亮几秒，免得你找不到它。库存里的活动名称也和它的卡片一样：不再走 Twitch 那个从列表顶部打开的链接，而是直接带你到该活动面前，并高亮它的卡片。另外，你还没完成就结束的活动也会从库存中消失——当面板不再列出它时，会用它自己的 id 去询问——除非它里面还留着一个领取按钮或「关联」按钮。另外，已经获得、只等你关联游戏账号的奖励（Twitch 会在原本「领取」的位置显示「关联」）永远不会被隐藏：它还没领取，复选框也无法替你领取。 「参与中的直播频道」链接不再指向掉宝标签，而是指向活动本身，并以粗体显示，方便看出哪个改了：活动有频道列表时，点击会在框中打开它(按住 Ctrl 仍打开原来的链接)；整个分类都参与时，提示会说明。以无筛选方式链接其分类的奖励活动也一样处理。指向链接时，提示会显示列表中的频道数量；在那个窗口里，每个频道都会显示头像和是否正在直播的标记——正在直播为紫色并显示观众数，未直播本活动游戏为灰色，无法确定则显示问号——列表也会自动排序：正在直播的排在前面，按观众从多到少，其余按字母顺序；窗口打开期间每分钟重新检查一次。这些标记只在进行中的活动里显示：即将开始或已结束的活动，窗口按活动顺序显示带头像的列表，不带标记，也不会反复查询。奖励活动没有列表，提示会说明 Twitch 不公开它。点击脚本改写过的链接，会在新标签页中打开，并带上活动。页面本身提到的频道（“前往包括 … 在内的参与中的直播频道”以及库存里的频道）也会在新标签页中打开，这样掉宝列表会停在你离开时的位置。 此外，在以代码形式发放的奖励的「获取优惠」窗口中，代码和「兑换」之间会多一个「复制」按钮，把完整的代码复制到剪贴板（输入框会把代码截断）；只有窗口里确实有代码时才会出现。",
				scriptInfoAuthor: "作者：", scriptInfoLanguages: "语言：", scriptInfoGitHub: "GitHub：",
				readingApiDrops: "正在从 GQL/API 读取掉宝变更...",
				timeRemaining: "剩余时间",
				progress: "进度",
				rewards: "奖励",
				minutesShort: "分钟",
				dropDetails: "掉宝详情",
				participatingChannels: "参与的频道",
				participatingChannelsHint: "观看其中任意一个频道即可获得本次活动的奖励。",
				seeAllChannels: "查看全部 {n} 个参与频道",
				liveBadgeOffline: "离线",
				liveTipLive: "直播中 · {n} 名观众",
				liveTipOffline: "当前未直播本活动的游戏",
				liveTipUnknown: "无法确定是否在直播",
				liveTipChecking: "正在检查是否在直播…",
				whoIsLiveNow: "查看当前正在直播的频道",
				wholeCategoryChannels: "本次活动面向整个分类，而不是特定频道列表。",
				rewardCampaignNoList: "Twitch 不公开此奖励活动的频道列表：链接会带你到该分类中正在直播的频道。",
				copyCode: "复制",
				copyCodeDone: "已复制！",
				copyCodeFailed: "失败",
				earnedUnclaimed: "已达成，未领取",
				urgentUnclaimed: "未领取",
				filterPending: "还有未完成",
				filterSoon: "即将结束",
				filterUnclaimed: "未领取",
				filterQuick: "档位 ≤ 1 小时",
				filterSubs: "需订阅",
				filterBarHint: "仅筛选“活跃掉宝”标签页。多个筛选条件组合生效：一张卡片必须通过所有筛选。",
				noResultsFiltered: "没有内容符合当前筛选条件。",
				clearFilters: "清除筛选",
				negativeKeywordHint: "输入 -词 可排除",
				sortLabel: "排序:",
				sortUrgent: "即将结束优先",
				sortCheapest: "最省时优先",
				sortCheapestHint: "按最快能拿到一样奖励的顺序排列。只算观看时间：需要订阅的不算省时，只能靠订阅拿到的排在最后。卡片上的⏱是另一笔账：拿走全部所需的时间。",
				noInventoryData: "无库存数据：不清楚你已拥有什么、看了多久。",
				noApiData: "没有数据：无法从 Twitch 或公共 API 读取掉宝。这不代表没有活动；请过几分钟再刷新。",
				noNotifications: "没有提醒",
				urgentClosesIn: "距结束",
				urgentNeed: "还需",
				urgentNoTime: "时间不够",
				claimedInventoryTitle: "已领取",
				subShort: "订阅",
				subsRequirement: "通过订阅解锁，而非观看"
			},
			ar: {
				scriptInfoPrivacyText: "تبقى كلماتك المفتاحية وإعداداتك في متصفحك فقط. تذهب استعلامات الدروبس إلى gql.twitch.tv بجلستك الخاصة (ولا يُكتب الرمز على القرص أبدًا)؛ وإذا فشل ذلك تُستخدم الواجهة العامة dropsalerts.com، وهي لا تتلقى سوى طلب دون أي بيانات تخصك. ولا يُرسل أي شيء إلى مؤلف السكربت.",
				urgentMinimum: "كحد أدنى",
				remainingToFinish: "ما يتبقى لأخذ كل شيء من هنا",
				scriptInfoPrivacy: "الخصوصية:",
				addKeyword: "إضافة كلمة مفتاحية",
				deleteKeywordTooltip: "انقر للحذف", deleteKeywordQuestion: "حذف الكلمة المفتاحية \"{kw}\"؟",
				editKeywords: "تعديل الكلمات المفتاحية", resetKeywords: "استعادة الافتراضية",
				confirmReset: "استعادة الكلمات المفتاحية الافتراضية؟",
				keywordsRestored: "تم استعادة الكلمات المفتاحية. إعادة التحميل...",
				keywordsModified: "تم تعديل الكلمات المفتاحية. الحالية: ",
				reloading: "إعادة التحميل...", currentKeywords: "الكلمات المفتاحية الحالية (انقر للحذف):",
				noResults: "لم يتم العثور على نتائج.",
				dropsActive: "دروبات نشطة", dropsExpired: "دروبات مغلقة",
				editPrompt: "كلمات مفتاحية مفصولة بفواصل:",
				reload: "إعادة تحميل الدروبات",
				resetAlertsHidden: "إعادة ضبط التنبيهات والمخفيات",
				confirmResetAlertsHidden: "إعادة ضبط التنبيهات وإرجاع ما استبعدته من المخزون بالـ ✕؟ ستظهر كل حملة تطابق كلماتك المفتاحية كجديدة مرة أخرى (🔔).",
				hideExpired: "إخفاء المنتهية/المكتملة من المخزون، مطالبة تلقائية بالدروبس",
				hideActive: "إخفاء النشطة من المخزون",
				removeInventory: "انقر للإزالة من المخزون؛ ولإظهاره مرة أخرى اضغط «إعادة ضبط التنبيهات والمخفيات»",
				changes_detected: "تم رصد تغييرات", viewed: "إظهار",
				markAllAsViewed: "تعليم الكل كمقروء",
				accept: "قبول", cancel: "إلغاء", yes: "نعم", no: "لا",
				viewIcon: "👁️", changedIcon: "🔔", removeIcon: "❌",
				shareCopy: "انسخ للمشاركة",
				collapsePanel: "إخفاء اللوحة",
				expandPanel: "إظهار اللوحة",
				shareCopied: "تم النسخ",
				scriptInfoTitle: "معلومات السكربت", scriptInfoName: "الاسم:",
				scriptInfoVersion: "الإصدار:", scriptInfoDescription: "الوصف:",
				scriptInfoDescriptionText: "يُبرز في الصفحة نفسها حملات الدروبس المطابقة لكلماتك المفتاحية: البنفسجي للمفتوحة والأحمر للمغلقة. تسردها اللوحة مفصولةً إلى مفتوحة ومغلقة، مع نطاق التواريخ والكلمة المفتاحية التي وجدتها وكل مكافأة مع الساعات التي تطلبها. تتغذى من واجهة Twitch نفسها، فتعمل بالطريقة ذاتها في المخزون دون أن تنقلك إلى الحملات، وبينما يكون الجواب في الطريق تصمت بدل أن تُعلن صفرًا لا تعرفه بعد. المكافآت التي تملكها بالفعل تُعلَّم بـ ✓ ويُشطب عليها واحدة واحدة، والشارة التي لم يبقَ فيها شيء يزول عنها الوقت الذي كانت تطلبه. والصندوق الذي يُفتح عدة مرات —مرة في اليوم مثلًا— يُظهر كم مرة فُتح، «3/6»، كما تعدّها Twitch، لأن السجل لا يدوّن إلا المرة الأولى. ما كسبتَه ولم تستلمه يوضع على حدة، مع 🎁 ودون تعتيم، لأنه لا ينقصه سوى نقرة واحدة، وتحذير الإغلاق يحسبه أيضًا. ما هو على وشك الإغلاق يأتي أولًا: عندما ينفد وقت مكافأة لا تملكها بعد في أقل من 72 ساعة، تقول بطاقتها كم بقي وكم يتبقى عليك من مشاهدة —بالأحمر تحت 24 ساعة— أو أن الوقت لم يعد يكفي، ويحل الـ ⏳ نفسه على بطاقة الحملة في الصفحة. الكلمات المفتاحية قابلة للتعديل: انقر واحدة لحذفها، و+ للإضافة، وعدّلها جميعًا مرة واحدة أو أعد الافتراضية. الكلمة المفتاحية التي تبدأ بـ «-» تستبعد: «-console» تُخرج الحملة حتى لو وجدتها كلمة أخرى، وتأخذ معها الإبراز والبطاقة والتنبيه. وخمسة مرشحات عرض تقصّر قائمة المفتوحة دون المساس بأي شيء آخر —ما ينقصك بعد، وما يغلق قريبًا، وما كسبتَه ولم تستلمه، وما يُنال في ساعة أو أقل، وما يتطلب اشتراكًا—: تُطبَّق مجتمعةً، فعلى البطاقة أن تجتازها كلها؛ وتُحفظ، ويقول التبويب كم بطاقة تظهر من أصل كم. «☑ متبقٍ شيء» لا يحسب ما يتطلب اشتراكًا: الحملة التي لم يتبقَّ فيها إلا ذلك تظهر مع «⭐ باشتراك». تُرتَّب قائمة المفتوحة بحسب الأقرب إغلاقًا أو بحسب الأقل طلبًا للوقت، كما تشاء؛ وهناك لا يُحسب إلا الوقت، فما يتطلب اشتراكًا لا يُعدّ رخيصًا، وما لا يُنال إلا بالاشتراكات يذهب إلى الآخر. وكل حملة مفتوحة تحمل في بطاقتها الخاصة في الصفحة الوقت الذي ينقصك لأخذ كل ما بقي —أغلى مكافأة فيها، لأن وقت المشاهدة يُحسب لكل حملة— فتظهر التكلفة وأنت تتنقل في الصفحة. وإن لم يصل المخزون —وبدونه لا يُعرف ما تملكه ولا كم شاهدت— تقول اللوحة ذلك بدل أن تصمت وعلاماتها مطفأة. والإشارة إلى دروب قيد التقدم تقول بالضبط كم من وقت المشاهدة تبقّى —تويتش لا يعطي سوى شريط ونسبة مئوية مقرَّبة— وتقوله في صندوق السكربت نفسه، الصندوق ذاته الذي تستعمله كل تنبيهاته، مع إعادة حساب الرقم في كل مرة تشير فيها. في المخزون يمكنك رؤية تفاصيل الدروب (التقدم والوقت المتبقي)، واستبعاد المدخلات بالـ ✕ —و«إعادة ضبط التنبيهات والمخفيات» تعيدها— وتحديد مربع يخفي المغلقة/المكتملة ويشغّل المطالبة التلقائية. ومع تحديده، إذا كنت في «جميع الحملات» وهناك شيء مكتسب لم تطالب به، ينتقل إلى «المخزون» ويطالب به ثم يعود؛ مرة واحدة لكل إسقاط، كي لا يُخرجك ما لا يمكن تحصيله من هناك من الحملات مع كل إعادة تحميل. والـ 🔗 في كل حملة مفتوحة ينسخ اسمها وتواريخها وكل مكافأة مع ما تطلبه ورابطًا يفتحها على Twitch: نصٌّ لا صورة، فيبقى قابلًا للبحث ويبقى الرابط قابلًا للنقر. ويُعلّم بـ 🔔 —في اللوحة وعلى البطاقة نفسها— الحملات التي تغيّرت منذ آخر مرة، مع عدّ للمعلَّق وزر 👁️ يأخذك كذلك إلى الحملة. والنقر على بطاقة في اللوحة يأخذك إلى حملتها في الصفحة —ومن صفحة أخرى كالمخزون ينتقل أولًا إلى عرض الحملات—، وعند الوصول تعود اللوحة إلى تلك البطاقة وتُبرزها بضع ثوانٍ بلون قسمها، كي لا تغيب عن نظرك. واسم الحملة في المخزون يفعل الشيء نفسه الذي تفعله بطاقتها: بدلًا من رابط Twitch الذي يفتح القائمة من أعلاها، يأخذك مباشرة إلى الحملة ويُبرز بطاقتها. كما تختفي من المخزون الحملة التي أُغلقت قبل أن تُكملها —يُسأل عنها بمعرّفها الخاص عندما تتوقف اللوحة عن إدراجها— إلا إذا بقي بداخلها زر مطالبة أو زر «اتصال». وما ربحته بالفعل ولا ينتظر إلا أن تربط حساب اللعبة —تضع Twitch «اتصال» مكان «مطالبة»— لا يُخفى أبدًا: فهو لم يُستلم بعد، ولا تستطيع الخانة استلامه نيابةً عنك. لم يعد رابط «قناة مشاركة في وضعية البث المباشر» يشير إلى وسم الإسقاطات بل إلى الحملة نفسها، بخط عريض ليظهر أيّها تغيّر: إن كانت للحملة قائمة قنوات يفتحها النقر في صندوق —ومع Ctrl يُفتح الرابط المعتاد—، وإن كانت الفئة كلها مشاركة فالتلميح يقول ذلك. وتنال حملات المكافآت التي تربط فئتها دون مرشّح الشيء نفسه. وعند الإشارة إلى الرابط يذكر تلميح عدد القنوات في القائمة، وفي تلك النافذة تعرض كل قناة صورتها وعلامة تبيّن ما إذا كانت تبث مباشرة —بنفسجية مع عدد المشاهدين، ورمادية إن لم تكن تبث لعبة الحملة، وعلامة استفهام إن تعذّرت معرفة ذلك— وتترتب القائمة تلقائيًا: القنوات التي تبث أولًا، من الأكثر مشاهدين إلى الأقل، ثم البقية أبجديًا؛ ويُعاد التحقق كل دقيقة ما دامت النافذة مفتوحة. لا تعمل العلامات إلا في الحملات المفتوحة: في الحملة القادمة أو المغلقة تعرض النافذة القائمة بصورها، بترتيب الحملة، بلا علامات ولا استعلامات متكررة. وفي حملات المكافآت، التي لا قائمة لها، يقول التلميح إن Twitch لا تنشرها. والنقر على رابط أعاد السكربت كتابته يفتحه في علامة تبويب جديدة، مع الحملة. والقنوات التي تذكرها الصفحة نفسها —«الانتقال إلى قناة مشاركة في وضعية البث المباشر، بما في ذلك…» وتلك الموجودة في المخزون— تُفتح هي أيضًا في علامة تبويب جديدة، لتبقى قائمة الدروبس حيث تركتها. وفي نافذة «طلب العرض» لمكافأة تُسلَّم كرمز، يضع زر «نسخ» بين الرمز و«استرداد» الرمزَ كاملًا في الحافظة —فالحقل يقطعه—؛ ولا يظهر إلا إذا كانت النافذة تحمل رمزًا فعلًا.",
				scriptInfoAuthor: "المؤلف:", scriptInfoLanguages: "اللغات:", scriptInfoGitHub: "GitHub:",
				readingApiDrops: "جارٍ قراءة تغييرات الدروبس من GQL/API...",
				timeRemaining: "الوقت المتبقي",
				progress: "التقدم",
				rewards: "المكافآت",
				minutesShort: "د",
				dropDetails: "تفاصيل الدروب",
				participatingChannels: "القنوات المشاركة",
				participatingChannelsHint: "شاهد أيًا من هذه القنوات لكسب مكافآت هذه الحملة.",
				seeAllChannels: "عرض القنوات المشاركة الـ{n} كلها",
				liveBadgeOffline: "غير متصل",
				liveTipLive: "بث مباشر · {n} مشاهد",
				liveTipOffline: "لا يبث لعبة هذه الحملة الآن",
				liveTipUnknown: "تعذّر معرفة ما إذا كان يبث",
				liveTipChecking: "جارٍ التحقق مما إذا كان يبث…",
				whoIsLiveNow: "شاهد من يبث الآن",
				wholeCategoryChannels: "هذه الحملة تشمل الفئة بأكملها، وليست قائمة قنوات محددة.",
				rewardCampaignNoList: "لا تنشر Twitch قائمة قنوات حملة المكافآت هذه: يأخذك الرابط إلى من يبث مباشرة في الفئة.",
				copyCode: "نسخ",
				copyCodeDone: "تم النسخ!",
				copyCodeFailed: "فشل",
				earnedUnclaimed: "تم كسبه ولم تتم المطالبة به",
				urgentUnclaimed: "دون مطالبة",
				filterPending: "متبقٍ شيء",
				filterSoon: "ينتهي قريبًا",
				filterUnclaimed: "دون مطالبة",
				filterQuick: "مستوى ≤ ساعة",
				filterSubs: "باشتراك",
				filterBarHint: "يصفّي تبويب النشط فقط. تُطبَّق المرشحات مجتمعةً: على البطاقة أن تجتازها كلها.",
				noResultsFiltered: "لا شيء يجتاز المرشحات المفعّلة.",
				clearFilters: "إزالة المرشحات",
				negativeKeywordHint: "اكتب -كلمة للاستبعاد",
				sortLabel: "الترتيب:",
				sortUrgent: "الأقرب انتهاءً أولاً",
				sortCheapest: "الأقل وقتًا أولاً",
				sortCheapestHint: "يرتّب حسب الأقل طلبًا لوقت المشاهدة للحصول على شيء ما. لا يُحسب إلا الوقت: ما يتطلب اشتراكًا لا يُعدّ رخيصًا، وما لا يُنال إلا بالاشتراكات يذهب إلى الآخر. الرمز ⏱ على البطاقة حساب آخر: ما يكلّفه أخذ كل شيء.",
				noInventoryData: "لا يوجد مخزون: لا يُعرف ما لديك ولا كم شاهدت.",
				noApiData: "لا توجد بيانات: تعذّرت قراءة الدروبس من Twitch ومن واجهة API العامة. هذا لا يعني أنه لا توجد حملات؛ جرّب إعادة التحميل بعد بضع دقائق.",
				noNotifications: "لا توجد تنبيهات",
				urgentClosesIn: "ينتهي خلال",
				urgentNeed: "يتبقى",
				urgentNoTime: "الوقت لا يكفي",
				claimedInventoryTitle: "تم المطالبة",
				subShort: "اشتراك",
				subsRequirement: "يُفتح بالاشتراكات، لا بالمشاهدة"
			},
			// No hay hindi ni indonesio, que estuvieron hasta el 2026-12-14: Twitch no los ofrece, y
			// su app pone en <html lang> uno de los idiomas de su menu —el predeterminado si se le
			// pide otro—, que es lo que se lee antes que el navegador. Sus bloques no se veian nunca.
			// Los catorce de abajo entraron el 2026-12-13: son los que la lista de idiomas de
			// Twitch ofrecia y el script no.
			// Más en NOTAS-DEL-CODIGO.md, nota 109.
			da: {

				addKeyword: "Tilføj nøgleord",
				deleteKeywordTooltip: "Klik for at slette nøgleordet",
				deleteKeywordQuestion: "Vil du slette nøgleordet \"{kw}\"?",
				editKeywords: "Redigér nøgleord",
				resetKeywords: "Gendan standard",
				confirmReset: "Vil du gendanne standardnøgleordene?",
				keywordsRestored: "Nøgleordene er gendannet. Genindlæser...",
				keywordsModified: "Nøgleordene er blevet ændret, dette er de nuværende: ",
				reloading: "Genindlæser...",
				currentKeywords: "Nuværende nøgleord (klik på et for at slette det):",
				noResults: "Der blev ikke fundet nogen kampagner, der passer til dine nøgleord.",
				dropsActive: "Åbne drops",
				dropsExpired: "Lukkede drops",
				editPrompt: "Nøgleord adskilt med komma:",
				reload: "Genindlæs drops",
				resetAlertsHidden: "Nulstil notifikationer og skjulte",
				confirmResetAlertsHidden: "Vil du nulstille notifikationerne og bringe det tilbage, du har fjernet fra lageret med ✕? Alle kampagner, der passer til dine nøgleord, vises igen som nye (🔔).",
				hideExpired: "Skjul lukkede/fuldførte fra lageret, automatisk hentning af drops",
				hideActive: "Skjul åbne fra lageret",
				removeInventory: "Klik for at fjerne fra lageret; tryk på »Nulstil notifikationer og skjulte« for at vise det igen",
				changes_detected: "Ændringer fundet",
				viewed: "Vis",
				markAllAsViewed: "Markér alle som set",
				accept: "OK",
				cancel: "Annuller",
				yes: "Ja",
				no: "Nej",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Kopiér for at dele",
				collapsePanel: "Skjul panelet",
				expandPanel: "Vis panelet",
				shareCopied: "Kopieret",

				scriptInfoTitle: "Information om scriptet",
				scriptInfoName: "Navn:",
				scriptInfoVersion: "Version:",
				scriptInfoDescription: "Beskrivelse:",
				scriptInfoDescriptionText: "Fremhæver de drop-kampagner, der matcher dine nøgleord, direkte på siden: lilla for de åbne, rødt for de lukkede. Panelet viser dem delt op i åbne og lukkede, med datovinduet, det nøgleord, der fandt kampagnen, og hver belønning med de timer, den kræver. Det fyldes fra Twitchs eget API, så det virker på samme måde i lageret uden at sende dig over til kampagnerne, og mens svaret er på vej, tier det i stedet for at melde et nul, det endnu ikke kender. De belønninger, du allerede har, får et ✓ og streges over én for én, og et badge, der ikke mangler noget, vises uden sin tid. Og en kiste, der kan åbnes flere gange – én om dagen, for eksempel – viser, hvor mange den har givet, »3/6«, sådan som Twitch tæller dem, fordi historikken kun registrerer den første. Det, du allerede har optjent, men ikke hentet, står for sig selv med 🎁 og uden at blive nedtonet, fordi det kun mangler et klik, og advarslen om lukning tæller det også med. Det, der snart lukker, kommer først: når en belønning, du endnu ikke har, udløber om mindre end 72 h, viser dens kort, hvor lang tid der er tilbage, og hvor meget du mangler at se – rødt under 24 h – eller at tiden ikke rækker, og det samme ⏳ lander på kampagnens kort på siden. Nøgleordene kan redigeres: klik på et for at slette det, brug + for at tilføje, redigér dem samlet, eller gendan standardnøgleordene. Et nøgleord, der begynder med »-«, udelukker: »-console« holder kampagnen ude, selv om et andet nøgleord havde fundet den, og tager fremhævningen, kortet og notifikationen med sig. Og fem visningsfiltre skærer listen over åbne ned uden at røre ved andet (det, du stadig mangler, det, der snart lukker, det, du har optjent, men ikke hentet, det, der kan fås på en time eller mindre, og det, der kræver et abonnement): de kombineres, så et kort skal opfylde dem alle; de huskes, og fanen viser, hvor mange kort der vises ud af hvor mange der er. »☑ Noget mangler« tæller ikke det med, der kræver et abonnement: en kampagne, hvor kun det er tilbage, vises under »⭐ Med abonnement«. Listen over åbne sorteres efter det, der lukker først, eller efter det, der kræver mindst tid – du vælger selv; dér tæller kun tiden, så det, der kræver et abonnement, regnes ikke for billigt, og det, der kun kan fås med abonnementer, kommer sidst. Og hver åben kampagne viser på sit eget kort på siden den tid, du mangler for at tage alt det, der er tilbage – dens dyreste belønning, fordi seertiden tælles per kampagne – så omkostningen kan ses, mens du scroller. Hvis lageret ikke når frem – uden det ved man ikke, hvad du har, eller hvor meget du har set – siger panelet det i stedet for at tie med slukkede markeringer. Når du peger på et igangværende drop, står der præcis, hvor meget seertid der mangler – Twitch giver kun en bjælke og en afrundet procentdel – og det står i scriptets egen boks, den samme som alle dets beskeder bruger, med tallet regnet om, hver gang du peger. I lageret kan du se detaljerne for et drop (fremskridt og resterende tid), fjerne poster med ✕ – »Nulstil notifikationer og skjulte« bringer dem tilbage – og sætte kryds i et felt, der skjuler lukkede/fuldførte og slår automatisk hentning til. Og når feltet er markeret, og du er på »Alle kampagner«, og der er noget optjent, som ikke er hentet, skifter scriptet til »Lager«, henter det og vender tilbage; én gang per drop, så det, der ikke kan hentes derfra, ikke trækker dig væk fra kampagnerne ved hver genindlæsning. En 🔗 på hver åben kampagne kopierer dens navn, dens datoer, hver belønning med det, den kræver, og et link, der åbner den på Twitch: tekst og ikke et billede, så man stadig kan søge i den, og linket kan klikkes. Kampagner, der har ændret sig siden sidst, markeres med 🔔 i panelet og på selve kortet, sammen med en tæller over ventende og en 👁️-knap, der også fører dig hen til kampagnen. Og et klik på et kort i panelet fører dig til kampagnen på siden – fra en anden side, som lageret, skiftes der først til kampagnevisningen – og ved ankomsten vender panelet tilbage til kortet og fremhæver det i et par sekunder i sektionens farve, så du ikke mister det af syne. Og navnet på en kampagne i lageret gør det samme som dens kort: i stedet for Twitchs link, der åbner listen helt fra toppen, bringer det dig lige hen til kampagnen med dens kort fremhævet. Og en kampagne, der lukkede, uden at du nåede at fuldføre den, forsvinder også fra lageret – den slås op på sit eget id, når panelet er holdt op med at vise den – medmindre der stadig er en knap til at hente eller en »Opret forbindelse« i den. Og det, du allerede har optjent, og som kun venter på, at du forbinder spillets konto – Twitch sætter »Opret forbindelse«, hvor der ellers ville stå »Hent« – bliver aldrig skjult: det er ikke hentet, og feltet kan ikke hente det for dig. Linket »deltagende live-kanal« peger ikke længere på drops-tagget, men på selve kampagnen, med fed skrift, så man kan se, hvilket link der er ændret: hvor kampagnen har en kanalliste, åbner et klik den i en boks – med ctrl åbnes det sædvanlige link – og hvor hele kategorien deltager, siger beskeden det. Og belønningskampagner, der kun linker til deres kategori, får det samme. Når du peger på linket, viser en besked, hvor mange kanaler listen har, og i boksen har hver kanal sit billede og en markering af, om den er live – lilla med antal seere, grå, hvis den ikke streamer kampagnens spil, et spørgsmålstegn, hvis det ikke kunne afgøres – og listen sorterer sig selv: først dem, der streamer, fra flest til færrest seere, og derefter resten i alfabetisk rækkefølge; den tjekkes igen hvert minut, så længe boksen er åben. Markeringerne kører kun på åbne kampagner: på en kommende eller lukket kampagne viser boksen listen med billederne i kampagnens rækkefølge, uden markeringer og uden nye opslag. På belønningskampagner, som ikke har nogen liste, siger beskeden, at Twitch ikke offentliggør den. Og et klik på et link, som scriptet har omskrevet, åbner det i en ny fane med kampagnen inkluderet. Og de kanaler, som siden selv nævner – »Gå til en deltagende live-kanal, inklusiv…« og dem i lageret – åbnes også i en ny fane, så listen over drops bliver, hvor du forlod den. Og i vinduet »Indløs tilbud« for en belønning, der leveres som kode, lægger en »Kopiér«-knap mellem koden og »Indløs« hele koden i udklipsholderen (feltet afkorter den); den vises kun, hvis vinduet har en kode.",
				scriptInfoAuthor: "Forfatter:",
				scriptInfoLanguages: "Sprog:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Privatliv:",
				scriptInfoPrivacyText: "Dine nøgleord og indstillinger gemmes kun i din browser. Forespørgsler om drops går til gql.twitch.tv med din egen session (tokenet gemmes aldrig på disken); hvis det mislykkes, bruges det offentlige API dropsalerts.com, som kun modtager en forespørgsel uden nogen af dine data. Intet sendes til scriptets forfatter.",

				readingApiDrops: "Læser ændringer i drops fra GQL/API...",
				timeRemaining: "Resterende tid",
				progress: "Fremskridt",
				rewards: "Belønninger",
				minutesShort: "min",
				dropDetails: "Dropdetaljer",
				participatingChannels: "Deltagende kanaler",
				participatingChannelsHint: "Se en hvilken som helst af disse kanaler for at optjene belønningerne i denne kampagne.",
				seeAllChannels: "Se alle {n} deltagende kanaler",
				liveBadgeOffline: "Offline",
				liveTipLive: "Live · {n} seere",
				liveTipOffline: "Streamer ikke denne kampagnes spil",
				liveTipUnknown: "Kunne ikke afgøre, om kanalen er live",
				liveTipChecking: "Tjekker, om kanalen er live…",
				whoIsLiveNow: "Se, hvem der er live nu",
				wholeCategoryChannels: "Hele kategorien deltager i denne kampagne, ikke en liste over kanaler.",
				rewardCampaignNoList: "Twitch offentliggør ikke kanallisten for denne belønningskampagne: linket fører til dem, der er live i kategorien.",
				copyCode: "Kopiér",
				copyCodeDone: "Kopieret!",
				copyCodeFailed: "Mislykkedes",
				earnedUnclaimed: "optjent, ikke hentet",
				urgentUnclaimed: "ikke hentet",
				filterPending: "Noget mangler",
				filterSoon: "Lukker snart",
				filterUnclaimed: "Ikke hentet",
				filterQuick: "Trin ≤ 1 h",
				filterSubs: "Med abonnement",
				filterBarHint: "Filtrerer kun fanen med åbne drops. Filtrene kombineres: et kort skal opfylde dem alle.",
				noResultsFiltered: "Intet passer til de aktive filtre.",
				clearFilters: "Fjern filtre",
				negativeKeywordHint: "skriv -ord for at udelukke",
				sortLabel: "Sortering:",
				sortUrgent: "Det, der lukker først",
				sortCheapest: "Det billigste",
				sortCheapestHint: "Sorterer efter det, der kræver mindst seertid for at få noget. Kun tiden tæller: det, der kræver et abonnement, regnes ikke for billigt, og det, der kun kan fås med abonnementer, kommer sidst. Kortets ⏱ er en anden beregning: hvad det koster at få det hele med.",
				remainingToFinish: "det, du mangler for at få det hele med herfra",
				noInventoryData: "Intet lager: det vides ikke, hvad du har hentet, eller hvor meget du har set.",
				noApiData: "Ingen data: drops kunne hverken læses fra Twitch eller fra det offentlige API. Det betyder ikke, at der ikke er nogen kampagner; prøv at genindlæse om et par minutter.",
				noNotifications: "Ingen notifikationer",
				urgentClosesIn: "lukker om",
				urgentNeed: "du mangler",
				urgentMinimum: "som minimum",
				urgentNoTime: "ikke tid nok",
				claimedInventoryTitle: "Hentet",
				subShort: "sub",
				subsRequirement: "Låses op med abonnementer, ikke ved at se med"
			},
			no: {

				addKeyword: "Legg til nøkkelord",
				deleteKeywordTooltip: "Klikk for å slette nøkkelordet",
				deleteKeywordQuestion: "Vil du slette nøkkelordet \"{kw}\"?",
				editKeywords: "Rediger nøkkelord",
				resetKeywords: "Gjenopprett standard",
				confirmReset: "Vil du gjenopprette standardnøkkelordene?",
				keywordsRestored: "Nøkkelordene er gjenopprettet. Laster inn på nytt...",
				keywordsModified: "Nøkkelordene er endret, dette er de gjeldende: ",
				reloading: "Laster inn på nytt...",
				currentKeywords: "Gjeldende nøkkelord (klikk på ett for å slette det):",
				noResults: "Fant ingen kampanjer som passer med nøkkelordene dine.",
				dropsActive: "Åpne drops",
				dropsExpired: "Stengte drops",
				editPrompt: "Nøkkelord atskilt med komma:",
				reload: "Last inn drops på nytt",
				resetAlertsHidden: "Tilbakestill varsler og skjulte",
				confirmResetAlertsHidden: "Vil du tilbakestille varslene og hente tilbake det du har fjernet fra innholdslisten med ✕? Alle kampanjer som passer med nøkkelordene dine, vises som nye igjen (🔔).",
				hideExpired: "Skjul stengte/fullførte i innholdslisten, automatisk mottak av drops",
				hideActive: "Skjul åpne i innholdslisten",
				removeInventory: "Klikk for å fjerne fra innholdslisten; trykk på «Tilbakestill varsler og skjulte» for å vise det igjen",
				changes_detected: "Endringer oppdaget",
				viewed: "Vis",
				markAllAsViewed: "Merk alle som sett",
				accept: "OK",
				cancel: "Avbryt",
				yes: "Ja",
				no: "Nei",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Kopier for å dele",
				collapsePanel: "Skjul panelet",
				expandPanel: "Vis panelet",
				shareCopied: "Kopiert",

				scriptInfoTitle: "Informasjon om skriptet",
				scriptInfoName: "Navn:",
				scriptInfoVersion: "Versjon:",
				scriptInfoDescription: "Beskrivelse:",
				scriptInfoDescriptionText: "Fremhever drop-kampanjene som passer med nøkkelordene dine, direkte på siden: lilla for de åpne, rødt for de stengte. Panelet lister dem delt inn i åpne og stengte, med datovinduet, nøkkelordet som fant kampanjen, og hver belønning med timene den krever. Det fylles fra Twitchs eget API, så det fungerer likt i innholdslisten uten å sende deg over til kampanjene, og mens svaret er på vei, holder det seg stille i stedet for å melde en null det ennå ikke vet om. Belønninger du allerede har, får ✓ og strykes over én etter én, og et merke som ikke har noe igjen, vises uten tiden sin. Og en kiste som kan åpnes flere ganger – én om dagen, for eksempel – viser hvor mange den har gitt, «3/6», slik Twitch teller dem, fordi historikken bare registrerer den første. Det du allerede har tjent opp, men ikke mottatt, står for seg selv, med 🎁 og uten å bli dempet, fordi det bare mangler et klikk, og advarselen om stenging teller det også med. Det som snart stenger, kommer først: når en belønning du ennå ikke har, går ut om mindre enn 72 h, viser kortet hvor lang tid som gjenstår og hvor mye du mangler å se – rødt under 24 h – eller at tiden ikke rekker, og det samme ⏳ havner på kampanjens kort på siden. Nøkkelordene kan redigeres: klikk på ett for å slette det, + for å legge til, rediger dem samlet eller gjenopprett standardnøkkelordene. Et nøkkelord som begynner med «-», utelukker: «-console» holder kampanjen utenfor selv om et annet nøkkelord hadde funnet den, og tar med seg uthevingen, kortet og varselet. Og fem visningsfiltre kutter ned listen over åpne uten å røre noe annet (det du fortsatt mangler, det som stenger snart, det du har tjent opp, men ikke mottatt, det som kan fås på én time eller mindre, og det som krever et abonnement): de kombineres, så et kort må oppfylle dem alle; de huskes, og fanen viser hvor mange kort som vises av hvor mange som finnes. «☑ Noe gjenstår» teller ikke med det som krever abonnement: en kampanje der bare det gjenstår, vises under «⭐ Med abonnement». Listen over åpne sorteres etter det som stenger først eller etter det som krever minst tid – du velger selv; der teller bare tiden, så det som krever et abonnement, regnes ikke som billig, og det som bare kan fås med abonnementer, havner sist. Og hver åpen kampanje viser på sitt eget kort på siden tiden du mangler for å ta med deg alt som er igjen – dens dyreste belønning, fordi seertiden telles per kampanje – slik at kostnaden synes mens du scroller. Hvis innholdslisten ikke kommer frem – uten den vet man ikke hva du har eller hvor mye du har sett – sier panelet fra i stedet for å tie med slukkede markeringer. Peker du på en pågående drop, står det nøyaktig hvor mye seertid som gjenstår – Twitch gir bare en stolpe og en avrundet prosent – og det står i skriptets egen boks, den samme som alle meldingene dets bruker, med tallet regnet ut på nytt hver gang du peker. I innholdslisten kan du se detaljene for en drop (fremdrift og gjenstående tid), fjerne oppføringer med ✕ – «Tilbakestill varsler og skjulte» henter dem tilbake – og krysse av i en rute som skjuler stengte/fullførte og slår på automatisk mottak. Og når ruten er avkrysset og du er på «Alle kampanjer» og noe er opptjent, men ikke mottatt, bytter skriptet til «Innholdsliste», mottar det og går tilbake; én gang per drop, slik at det som ikke kan mottas derfra, ikke trekker deg bort fra kampanjene ved hver ny innlasting. En 🔗 på hver åpen kampanje kopierer navnet, datoene, hver belønning med hva den krever og en lenke som åpner den på Twitch: tekst og ikke bilde, så det fortsatt går an å søke i den og klikke på lenken. Kampanjer som har endret seg siden sist, merkes med 🔔 i panelet og på selve kortet, sammen med en teller for ventende og en 👁️-knapp som også tar deg til kampanjen. Og et klikk på et kort i panelet tar deg til kampanjen på siden – fra en annen side, som innholdslisten, byttes det først til kampanjevisningen – og ved ankomst går panelet tilbake til kortet og uthever det noen sekunder med fargen til seksjonen, så du ikke mister det av syne. Og navnet på en kampanje i innholdslisten gjør det samme som kortet: i stedet for Twitchs lenke, som åpner oversikten helt øverst, havner du rett foran kampanjen med kortet uthevet. Og en kampanje som stengte uten at du rakk å fullføre den, forsvinner også fra innholdslisten – den slås opp på sin egen id når panelet har sluttet å liste den – med mindre det fortsatt ligger en knapp for å motta eller en «Koble til» i den. Og det du allerede har tjent opp, og som bare venter på at du kobler til spillkontoen – Twitch setter «Koble til» der «Motta» ellers ville stått – skjules aldri: det er ikke mottatt, og ruten kan ikke motta det for deg. Lenken «deltagende kanal som er live» slutter å peke på drops-taggen og peker på selve kampanjen, i fet skrift så du ser hvilken lenke som er endret: der kampanjen har en kanalliste, åpner et klikk den i en boks – med ctrl åpnes den vanlige lenken – og der hele kategorien deltar, sier meldingen det. Og belønningskampanjer som bare lenker til kategorien sin, får det samme. Når du peker på lenken, viser en melding hvor mange kanaler listen har, og i boksen har hver kanal bildet sitt og en markering av om den er live – lilla med antall seere, grått hvis den ikke strømmer kampanjens spill, et spørsmålstegn hvis det ikke lot seg avgjøre – og listen sorterer seg selv: først de som strømmer, fra flest til færrest seere, og deretter resten i alfabetisk rekkefølge; den sjekkes på nytt hvert minutt mens boksen er åpen. Markeringene kjører bare på åpne kampanjer: på en kommende eller stengt kampanje viser boksen listen med bildene, i kampanjens rekkefølge, uten markeringer og uten nye oppslag. På belønningskampanjer, som ikke har noen liste, sier meldingen at Twitch ikke publiserer den. Og et klikk på en lenke som skriptet har skrevet om, åpner den i en ny fane, med kampanjen inkludert. Og kanalene som siden selv nevner – «Gå til en live kanal som deltar, som…» og de i innholdslisten – åpnes også i en ny fane, slik at listen over drops blir der du forlot den. Og i vinduet «Bruk tilbudet» for en belønning som leveres som kode, legger en «Kopier»-knapp mellom koden og «Løs inn» hele koden på utklippstavlen (feltet kutter den av); den vises bare hvis vinduet har en kode.",
				scriptInfoAuthor: "Forfatter:",
				scriptInfoLanguages: "Språk:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Personvern:",
				scriptInfoPrivacyText: "Nøkkelordene og innstillingene dine lagres bare i nettleseren din. Forespørsler om drops går til gql.twitch.tv med din egen økt (tokenet lagres aldri på disk); hvis det mislykkes, brukes det offentlige API-et dropsalerts.com, som bare mottar en forespørsel uten noen av dataene dine. Ingenting sendes til skriptets forfatter.",

				readingApiDrops: "Leser endringer i drops fra GQL/API...",
				timeRemaining: "Gjenstående tid",
				progress: "Fremdrift",
				rewards: "Belønninger",
				minutesShort: "min",
				dropDetails: "Dropdetaljer",
				participatingChannels: "Deltagende kanaler",
				participatingChannelsHint: "Se på hvilken som helst av disse kanalene for å tjene belønningene i denne kampanjen.",
				seeAllChannels: "Se alle {n} deltagende kanaler",
				liveBadgeOffline: "Frakoblet",
				liveTipLive: "Live · {n} seere",
				liveTipOffline: "Strømmer ikke spillet i denne kampanjen",
				liveTipUnknown: "Kunne ikke finne ut om kanalen er live",
				liveTipChecking: "Sjekker om kanalen er live…",
				whoIsLiveNow: "Se hvem som er live nå",
				wholeCategoryChannels: "Hele kategorien deltar i denne kampanjen, ikke en liste med kanaler.",
				rewardCampaignNoList: "Twitch publiserer ikke kanallisten for denne belønningskampanjen: lenken fører til dem som er live i kategorien.",
				copyCode: "Kopier",
				copyCodeDone: "Kopiert!",
				copyCodeFailed: "Mislyktes",
				earnedUnclaimed: "opptjent, ikke mottatt",
				urgentUnclaimed: "ikke mottatt",
				filterPending: "Noe gjenstår",
				filterSoon: "Stenger snart",
				filterUnclaimed: "Ikke mottatt",
				filterQuick: "Trinn ≤ 1 h",
				filterSubs: "Med abonnement",
				filterBarHint: "Filtrerer bare fanen med åpne drops. Filtrene kombineres: et kort må oppfylle dem alle.",
				noResultsFiltered: "Ingenting passer med de aktive filtrene.",
				clearFilters: "Fjern filtre",
				negativeKeywordHint: "skriv -ord for å utelukke",
				sortLabel: "Sortering:",
				sortUrgent: "Det som stenger først",
				sortCheapest: "Det billigste",
				sortCheapestHint: "Sorterer etter det som krever minst seertid for å få noe. Bare tiden teller: det som krever et abonnement, regnes ikke som billig, og det som bare kan fås med abonnementer, havner sist. Kortets ⏱ er en annen utregning: hva det koster å få med seg alt.",
				remainingToFinish: "det du mangler for å få med deg alt herfra",
				noInventoryData: "Ingen innholdsliste: det er ukjent hva du har mottatt og hvor mye du har sett.",
				noApiData: "Ingen data: drops kunne verken leses fra Twitch eller fra det offentlige API-et. Det betyr ikke at det ikke finnes kampanjer; prøv å laste inn på nytt om noen minutter.",
				noNotifications: "Ingen varsler",
				urgentClosesIn: "stenger om",
				urgentNeed: "du mangler",
				urgentMinimum: "som minimum",
				urgentNoTime: "ikke nok tid",
				claimedInventoryTitle: "Mottatt",
				subShort: "sub",
				subsRequirement: "Låses opp med abonnementer, ikke ved å se på"
			},
			sv: {

				addKeyword: "Lägg till nyckelord",
				deleteKeywordTooltip: "Klicka för att ta bort nyckelordet",
				deleteKeywordQuestion: "Vill du ta bort nyckelordet \"{kw}\"?",
				editKeywords: "Redigera nyckelord",
				resetKeywords: "Återställ standard",
				confirmReset: "Vill du återställa standardnyckelorden?",
				keywordsRestored: "Nyckelorden har återställts. Laddar om...",
				keywordsModified: "Nyckelorden har ändrats, det här är de nuvarande: ",
				reloading: "Laddar om...",
				currentKeywords: "Nuvarande nyckelord (klicka på ett för att ta bort det):",
				noResults: "Inga kampanjer som matchar dina nyckelord hittades.",
				dropsActive: "Öppna drops",
				dropsExpired: "Stängda drops",
				editPrompt: "Nyckelord åtskilda med kommatecken:",
				reload: "Ladda om drops",
				resetAlertsHidden: "Återställ aviseringar och dolda",
				confirmResetAlertsHidden: "Vill du återställa aviseringarna och ta fram det du har tagit bort ur lagret med ✕ igen? Alla kampanjer som matchar dina nyckelord visas som nya igen (🔔).",
				hideExpired: "Dölj stängda/slutförda i lagret, automatisk hämtning av drops",
				hideActive: "Dölj öppna i lagret",
				removeInventory: "Klicka för att ta bort från lagret; tryck på ”Återställ aviseringar och dolda” för att visa det igen",
				changes_detected: "Ändringar upptäckta",
				viewed: "Visa",
				markAllAsViewed: "Markera alla som sedda",
				accept: "OK",
				cancel: "Avbryt",
				yes: "Ja",
				no: "Nej",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Kopiera för att dela",
				collapsePanel: "Dölj panelen",
				expandPanel: "Visa panelen",
				shareCopied: "Kopierat",

				scriptInfoTitle: "Information om skriptet",
				scriptInfoName: "Namn:",
				scriptInfoVersion: "Version:",
				scriptInfoDescription: "Beskrivning:",
				scriptInfoDescriptionText: "Markerar de drop-kampanjer som matchar dina nyckelord direkt på sidan: lila för de öppna, rött för de stängda. Panelen listar dem uppdelade i öppna och stängda, med datumintervallet, nyckelordet som hittade kampanjen och varje belöning med de timmar den kräver. Den fylls från Twitchs eget API, så den fungerar likadant i lagret utan att skicka dig till kampanjerna, och medan svaret är på väg håller den tyst i stället för att visa en nolla som den ännu inte vet något om. Belöningar som du redan har får ✓ och stryks över en och en, och ett märke som inte har något kvar visas utan sin tid. Och en kista som kan öppnas flera gånger – en om dagen, till exempel – visar hur många den har gett, ”3/6”, så som Twitch räknar dem, eftersom historiken bara noterar den första. Det du redan har tjänat in men inte hämtat står för sig, med 🎁 och utan att tonas ned, eftersom det bara saknas ett klick, och stängningsvarningen räknar också med det. Det som snart stänger kommer först: när en belöning som du ännu inte har går ut om mindre än 72 h visar dess kort hur lång tid som återstår och hur mycket du har kvar att titta – rött under 24 h – eller att tiden inte räcker, och samma ⏳ hamnar på kampanjens kort på sidan. Nyckelorden går att redigera: klicka på ett för att ta bort det, + för att lägga till, redigera alla på en gång eller återställ standardnyckelorden. Ett nyckelord som börjar med ”-” utesluter: ”-console” håller kampanjen utanför även om ett annat nyckelord hade hittat den, och tar med sig markeringen, kortet och aviseringen. Och fem visningsfilter kortar listan över öppna utan att röra något annat (det du fortfarande har kvar, det som stänger snart, det du har tjänat in men inte hämtat, det som går att få på en timme eller mindre och det som kräver en prenumeration): de kombineras, så ett kort måste uppfylla dem alla; de sparas och fliken visar hur många kort som syns av hur många som finns. ”☑ Något kvar” räknar inte med det som kräver en prenumeration: en kampanj där bara det återstår visas under ”⭐ Med prenumeration”. Listan över öppna sorteras efter det som stänger först eller efter det som kräver minst tid – du väljer själv; där räknas bara tiden, så det som kräver en prenumeration räknas inte som billigt, och det som bara går att få med prenumerationer hamnar sist. Och varje öppen kampanj visar på sitt eget kort på sidan den tid du behöver för att ta allt som är kvar – dess dyraste belöning, eftersom tittartiden räknas per kampanj – så att kostnaden syns medan du skrollar. Om lagret inte kommer fram – utan det går det inte att veta vad du har eller hur mycket du har tittat – säger panelen det i stället för att tiga med släckta markeringar. Pekar du på en pågående drop visas exakt hur mycket tittartid som återstår – Twitch visar bara en stapel och en avrundad procentsats – och det visas i skriptets egen ruta, samma som alla dess meddelanden använder, med siffran omräknad varje gång du pekar. I lagret kan du se detaljerna för en drop (förlopp och återstående tid), ta bort poster med ✕ – ”Återställ aviseringar och dolda” tar fram dem igen – och markera en kryssruta som döljer stängda/slutförda och slår på automatisk hämtning. Och när den är ikryssad och du är på ”Alla kampanjer” och något är intjänat men inte hämtat, byter skriptet till ”Lager”, hämtar det och går tillbaka; en gång per drop, så att det som inte går att hämta därifrån inte drar bort dig från kampanjerna vid varje omladdning. En 🔗 på varje öppen kampanj kopierar dess namn, dess datum, varje belöning med vad den kräver och en länk som öppnar den på Twitch: text och inte en bild, så det går fortfarande att söka i den och klicka på länken. Kampanjer som har ändrats sedan sist markeras med 🔔 i panelen och på själva kortet, tillsammans med en räknare för väntande och en 👁️-knapp som också tar dig till kampanjen. Och ett klick på ett kort i panelen tar dig till dess kampanj på sidan – från en annan sida, som lagret, byts det först till kampanjvyn – och vid ankomsten går panelen tillbaka till kortet och markerar det några sekunder med sektionens färg, så att du inte tappar bort det. Och en kampanjs namn i lagret gör samma sak som dess kort: i stället för Twitchs länk, som öppnar listan högst upp, hamnar du direkt framför kampanjen med dess kort markerat. Och en kampanj som stängde utan att du hann slutföra den försvinner också ur lagret – den slås upp via sitt eget id när panelen har slutat lista den – om det inte fortfarande finns en knapp för att hämta eller ett ”Anslut” kvar i den. Och det du redan har tjänat in och som bara väntar på att du kopplar spelets konto – Twitch sätter ”Anslut” där ”Hämta” skulle stå – döljs aldrig: det är inte hämtat, och kryssrutan kan inte hämta det åt dig. Länken ”deltagande livekanal” pekar inte längre på drops-taggen utan på själva kampanjen, i fetstil så att det syns vilken länk som har ändrats: där kampanjen har en kanallista öppnar ett klick den i en ruta – med ctrl öppnas den vanliga länken – och där hela kategorin deltar säger meddelandet det. Och belöningskampanjer som bara länkar till sin kategori får samma sak. När du pekar på länken visar ett meddelande hur många kanaler listan har, och i rutan har varje kanal sin bild och en markering som visar om den är live – lila med antal tittare, grå om den inte streamar kampanjens spel, ett frågetecken om det inte gick att avgöra – och listan sorterar sig själv: först de som streamar, från flest till färst tittare, och sedan resten i bokstavsordning; den kontrolleras igen varje minut medan rutan är öppen. Markeringarna körs bara på öppna kampanjer: på en kommande eller stängd visar rutan listan med bilderna, i kampanjens ordning, utan markeringar och utan nya kontroller. På belöningskampanjer, som inte har någon lista, säger meddelandet att Twitch inte publicerar den. Och ett klick på en länk som skriptet har skrivit om öppnar den i en ny flik, med kampanjen inkluderad. Och kanalerna som sidan själv nämner – ”Gå till en deltagande livekanal, som…” och de i lagret – öppnas också i en ny flik, så att listan med drops stannar där du lämnade den. Och i fönstret ”Utnyttja erbjudandet” för en belöning som levereras som kod lägger en ”Kopiera”-knapp mellan koden och ”Lös in” hela koden i urklipp (fältet kortar av den); den visas bara om fönstret innehåller en kod.",
				scriptInfoAuthor: "Författare:",
				scriptInfoLanguages: "Språk:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Integritet:",
				scriptInfoPrivacyText: "Dina nyckelord och inställningar sparas bara i din webbläsare. Förfrågningar om drops går till gql.twitch.tv med din egen session (tokenen sparas aldrig på disk); om det misslyckas används dropsalerts.com, ett publikt API som bara tar emot en förfrågan utan några uppgifter om dig. Inget skickas till skriptets författare.",

				readingApiDrops: "Läser ändringar i drops från GQL/API...",
				timeRemaining: "Återstående tid",
				progress: "Förlopp",
				rewards: "Belöningar",
				minutesShort: "min",
				dropDetails: "Dropdetaljer",
				participatingChannels: "Deltagande kanaler",
				participatingChannelsHint: "Titta på någon av de här kanalerna för att tjäna in den här kampanjens belöningar.",
				seeAllChannels: "Visa alla {n} deltagande kanaler",
				liveBadgeOffline: "Offline",
				liveTipLive: "Live · {n} tittare",
				liveTipOffline: "Streamar inte den här kampanjens spel",
				liveTipUnknown: "Kunde inte avgöra om kanalen är live",
				liveTipChecking: "Kontrollerar om kanalen är live…",
				whoIsLiveNow: "Se vem som är live just nu",
				wholeCategoryChannels: "Hela kategorin deltar i den här kampanjen, inte en lista med kanaler.",
				rewardCampaignNoList: "Twitch publicerar inte kanallistan för den här belöningskampanjen: länken leder till dem som är live i kategorin.",
				copyCode: "Kopiera",
				copyCodeDone: "Kopierat!",
				copyCodeFailed: "Misslyckades",
				earnedUnclaimed: "intjänad, inte hämtad",
				urgentUnclaimed: "ej hämtade",
				filterPending: "Något kvar",
				filterSoon: "Stänger snart",
				filterUnclaimed: "Ej hämtade",
				filterQuick: "Steg ≤ 1 h",
				filterSubs: "Med prenumeration",
				filterBarHint: "Filtrerar bara fliken med öppna drops. Filtren kombineras: ett kort måste uppfylla dem alla.",
				noResultsFiltered: "Inget klarar de aktiva filtren.",
				clearFilters: "Rensa filter",
				negativeKeywordHint: "skriv -ord för att utesluta",
				sortLabel: "Sortering:",
				sortUrgent: "Det som stänger först",
				sortCheapest: "Det billigaste",
				sortCheapestHint: "Sorterar efter det som kräver minst tittartid för att få något. Bara tiden räknas: det som kräver en prenumeration räknas inte som billigt, och det som bara går att få med prenumerationer hamnar sist. Kortets ⏱ är en annan uträkning: vad det kostar att få med sig allt.",
				remainingToFinish: "det du har kvar för att få med dig allt härifrån",
				noInventoryData: "Inget lager: det går inte att veta vad du har hämtat eller hur mycket du har tittat.",
				noApiData: "Inga data: det gick inte att läsa några drops, varken från Twitch eller från det publika API:et. Det betyder inte att det saknas kampanjer; försök att ladda om om några minuter.",
				noNotifications: "Inga aviseringar",
				urgentClosesIn: "stänger om",
				urgentNeed: "du behöver",
				urgentMinimum: "som minimum",
				urgentNoTime: "tiden räcker inte",
				claimedInventoryTitle: "Hämtade",
				subShort: "sub",
				subsRequirement: "Låses upp med prenumerationer, inte genom att titta"
			},
			nl: {

				addKeyword: "Trefwoord toevoegen",
				deleteKeywordTooltip: "Klik om het trefwoord te verwijderen",
				deleteKeywordQuestion: "Trefwoord verwijderen \"{kw}\"?",
				editKeywords: "Trefwoorden bewerken",
				resetKeywords: "Standaard herstellen",
				confirmReset: "Standaardtrefwoorden herstellen?",
				keywordsRestored: "Trefwoorden hersteld. Herladen...",
				keywordsModified: "De trefwoorden zijn gewijzigd, dit zijn de huidige: ",
				reloading: "Herladen...",
				currentKeywords: "Huidige trefwoorden (klik op een trefwoord om het te verwijderen):",
				noResults: "Geen campagnes gevonden die bij je trefwoorden passen.",
				dropsActive: "Open drops",
				dropsExpired: "Gesloten drops",
				editPrompt: "Trefwoorden, gescheiden door komma's:",
				reload: "Drops herladen",
				resetAlertsHidden: "Meldingen en verborgen items resetten",
				confirmResetAlertsHidden: "Meldingen resetten en wat je met de ✕ hebt weggehaald terugzetten in de inventaris? Alle campagnes die bij je trefwoorden passen, verschijnen weer als nieuw (🔔).",
				hideExpired: "Gesloten/voltooide drops verbergen in de inventaris, automatisch claimen",
				hideActive: "Open drops verbergen in de inventaris",
				removeInventory: "Klik om uit de inventaris te verwijderen; om het weer te tonen, klik je op “Meldingen en verborgen items resetten”",
				changes_detected: "Wijzigingen gedetecteerd",
				viewed: "Tonen",
				markAllAsViewed: "Alles als bekeken markeren",
				accept: "Accepteren",
				cancel: "Annuleren",
				yes: "Ja",
				no: "Nee",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Kopiëren om te delen",
				collapsePanel: "Paneel verbergen",
				expandPanel: "Paneel tonen",
				shareCopied: "Gekopieerd",

				scriptInfoTitle: "Scriptinformatie",
				scriptInfoName: "Naam:",
				scriptInfoVersion: "Versie:",
				scriptInfoDescription: "Beschrijving:",
				scriptInfoDescriptionText: "Markeert op de pagina zelf de dropcampagnes die bij je trefwoorden passen: open in paars, gesloten in rood. Het paneel toont ze gescheiden in open en gesloten, met de looptijd, het trefwoord waarmee ze gevonden is en elke beloning met het aantal uren dat ze vraagt. Het wordt gevuld vanuit de eigen API van Twitch, dus het werkt net zo in de inventaris zonder je naar de campagnes te sturen, en zolang het antwoord onderweg is, zwijgt het in plaats van een nul te melden die het nog niet weet. Beloningen die je al hebt, krijgen een ✓ en worden doorgestreept, een voor een, en bij een badge waarvoor niets meer openstaat, verdwijnt de tijd. En een kist die meerdere keren opengaat —bijvoorbeeld één keer per dag— laat zien hoe vaak hij al is opengegaan, “3/6”, zoals Twitch het telt, omdat de geschiedenis alleen de eerste bijhoudt. Wat je al verdiend hebt maar nog niet hebt opgehaald, staat apart, met 🎁 en niet gedimd, omdat er alleen nog een klik nodig is, en de sluitingswaarschuwing telt het ook mee. Wat bijna sluit, komt eerst: als de tijd voor een beloning die je nog niet hebt binnen 72 h afloopt, zegt de kaart hoeveel tijd er nog is en hoeveel je nog moet kijken —rood onder de 24 h— of dat het niet meer lukt, en dezelfde ⏳ verschijnt op de kaart van de campagne op de pagina. Trefwoorden zijn bewerkbaar: klik op een trefwoord om het te verwijderen, + om toe te voegen, bewerk ze in één keer of herstel de standaardwaarden. Een trefwoord dat met “-” begint, sluit uit: “-console” houdt de campagne buiten, ook als een ander trefwoord haar had gevonden, en neemt de markering, de kaart en de melding mee. En vijf weergavefilters korten de lijst met open campagnes in zonder verder iets aan te raken —wat je nog mist, wat binnenkort sluit, wat je al verdiend maar niet opgehaald hebt, wat je in een uur of minder binnenhaalt, en wat een abonnement vraagt—: ze worden gecombineerd, zodat een kaart aan allemaal moet voldoen; ze worden onthouden, en het tabblad laat zien hoeveel kaarten zichtbaar zijn van hoeveel er zijn. “☑ Nog iets te halen” telt niet mee wat een abonnement vraagt: een campagne waar alleen dat nog openstaat, zie je bij “⭐ Met abonnement”. De lijst met open campagnes sorteer je naar keuze op wat het eerst sluit of op wat het minst tijd vraagt; daar telt alleen tijd, dus wat een abonnement vraagt, geldt niet als goedkoop, en wat je alleen met abonnementen binnenhaalt, komt achteraan. En elke open campagne toont op haar eigen kaart op de pagina de tijd die je nog nodig hebt om alles wat overblijft binnen te halen —haar duurste beloning, want de kijktijd geldt per campagne—, zodat je de kosten al scrollend ziet. Als de inventaris niet binnenkomt —zonder die is niet te zeggen wat je hebt of hoeveel je al gekeken hebt—, zegt het paneel dat, in plaats van te zwijgen met de markeringen uit. Als je met de muis over een lopende drop gaat, zie je precies hoeveel kijktijd er nog ontbreekt —Twitch geeft alleen een balk en een afgerond percentage—, en dat staat in het eigen kader van het script, hetzelfde dat al zijn tooltips gebruiken, met het getal elke keer dat je erover gaat opnieuw berekend. In de inventaris kun je de details van een drop zien (voortgang en resterende tijd), items wegklikken met de ✕ —“Meldingen en verborgen items resetten” zet ze terug— en een selectievakje aanvinken dat gesloten/voltooide drops verbergt en automatisch claimen inschakelt. En als dat vakje aangevinkt is en je op “Alle campagnes” zit terwijl er iets verdiend is dat nog niet geclaimd is, schakelt het over naar “Inventaris”, claimt het en keert terug; één keer per drop, zodat wat daar niet op te halen valt je niet bij elke herlaadbeurt uit de campagnes haalt. Een 🔗 bij elke open campagne kopieert de naam, de data, elke beloning met wat ze vraagt en een link die de campagne op Twitch opent: tekst en geen afbeelding, dus het blijft doorzoekbaar en de link blijft klikbaar. Het markeert met 🔔 —in het paneel en op de kaart zelf— de campagnes die sinds de vorige keer veranderd zijn, met een teller van wat nog openstaat en een 👁️-knop die je ook naar de campagne brengt. En een klik op een kaart in het paneel brengt je naar haar campagne op de pagina —vanaf een andere pagina, zoals de inventaris, eerst via de campagneweergave—, en bij aankomst gaat het paneel terug naar die kaart en markeert die een paar seconden in de kleur van haar sectie, zodat je haar niet uit het oog verliest. En de naam van een campagne in de inventaris doet hetzelfde als haar kaart: in plaats van de link van Twitch, die de lijst helemaal bovenaan opent, zet hij je recht voor de campagne neer, met haar kaart gemarkeerd. En een campagne die sloot voordat je haar kon afmaken, verdwijnt ook uit de inventaris —ze wordt opgevraagd via haar eigen id zodra het paneel haar niet meer toont—, tenzij er nog een claimknop of een “Verbinden” in zit. En wat je al verdiend hebt en alleen wacht tot je het account van de game koppelt —Twitch zet er “Verbinden” waar “Claimen” zou staan— wordt nooit verborgen: het is niet opgehaald, en het vakje kan het niet voor je ophalen. De link “deelnemend live kanaal” wijst niet meer naar de dropstag maar naar de campagne zelf, vetgedrukt zodat je ziet welke veranderd is: waar de campagne een kanalenlijst heeft, opent een klik die lijst in een pop-up —met ctrl opent de gewone link—, en waar de hele categorie meedoet, zegt de tooltip dat. En beloningscampagnes die alleen naar hun categorie linken, krijgen hetzelfde. Als je met de muis over de link gaat, zegt een tooltip hoeveel kanalen de lijst bevat, en in die pop-up heeft elk kanaal zijn foto en een markering of het live is —paars met het aantal kijkers, grijs als het de game van de campagne niet streamt, een vraagteken als het niet te achterhalen was—, en de lijst sorteert zichzelf: eerst wie streamt, van meeste naar minste kijkers, daarna de rest op alfabet; zolang de pop-up openstaat, wordt dit elke minuut opnieuw opgevraagd. De markeringen werken alleen bij open campagnes: bij een komende of gesloten campagne toont de pop-up de lijst met foto's, in de volgorde van de campagne, zonder markeringen en zonder opnieuw op te vragen. Bij beloningscampagnes, die geen lijst hebben, zegt de tooltip dat Twitch die niet publiceert. En een klik op een link die het script heeft herschreven, opent die in een nieuw tabblad, met de campagne erbij. En de kanalen die de pagina zelf noemt —“Ga naar een deelnemend live kanaal, inclusief…” en die in de inventaris— openen ook in een nieuw tabblad, zodat de dropslijst blijft waar je hem achterliet. En in het venster “Aanbieding claimen” van een beloning die als code wordt geleverd, zet een knop “Kopiëren” tussen de code en “Verzilveren” de hele code op het klembord —het veld kapt hem af—; die knop verschijnt alleen als het venster een code bevat.",
				scriptInfoAuthor: "Auteur:",
				scriptInfoLanguages: "Talen:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Privacy:",
				scriptInfoPrivacyText: "Je trefwoorden en instellingen worden alleen in je browser opgeslagen. Dropverzoeken gaan naar gql.twitch.tv met je eigen sessie (het token wordt nooit op schijf opgeslagen); als dat mislukt, wordt de openbare API dropsalerts.com gebruikt, die alleen een verzoek zonder gegevens van jou ontvangt. Er wordt niets naar de auteur van het script gestuurd.",

				readingApiDrops: "Wijzigingen in drops lezen via GQL/API...",
				timeRemaining: "Resterende tijd",
				progress: "Voortgang",
				rewards: "Beloningen",
				minutesShort: "min",
				dropDetails: "Dropdetails",
				participatingChannels: "Deelnemende kanalen",
				participatingChannelsHint: "Kijk naar een van deze kanalen om de beloningen van deze campagne te verdienen.",
				seeAllChannels: "Alle {n} deelnemende kanalen bekijken",
				liveBadgeOffline: "Offline",
				liveTipLive: "Live · {n} kijkers",
				liveTipOffline: "Streamt de game van deze campagne niet",
				liveTipUnknown: "Kon niet nagaan of het kanaal live is",
				liveTipChecking: "Controleren of het kanaal live is…",
				whoIsLiveNow: "Bekijk wie er nu live is",
				wholeCategoryChannels: "Aan deze campagne doet de hele categorie mee, geen lijst met kanalen.",
				rewardCampaignNoList: "Twitch publiceert de kanalenlijst van deze beloningscampagne niet: de link brengt je naar wie er live is in de categorie.",
				copyCode: "Kopiëren",
				copyCodeDone: "Gekopieerd!",
				copyCodeFailed: "Mislukt",
				earnedUnclaimed: "verdiend, nog niet geclaimd",
				urgentUnclaimed: "niet geclaimd",
				filterPending: "Nog iets te halen",
				filterSoon: "Sluit binnenkort",
				filterUnclaimed: "Niet geclaimd",
				filterQuick: "Stap ≤ 1 h",
				filterSubs: "Met abonnement",
				filterBarHint: "Filtert alleen het tabblad met open drops. De filters worden gecombineerd: een kaart moet aan allemaal voldoen.",
				noResultsFiltered: "Niets voldoet aan de actieve filters.",
				clearFilters: "Filters wissen",
				negativeKeywordHint: "typ -woord om uit te sluiten",
				sortLabel: "Sorteren:",
				sortUrgent: "Wat het eerst sluit",
				sortCheapest: "Wat het minst kost",
				sortCheapestHint: "Sorteert op wat het minst kijktijd van je vraagt om iets binnen te halen. Alleen tijd telt: wat een abonnement vraagt, geldt niet als goedkoop, en wat je alleen met abonnementen binnenhaalt, komt achteraan. De ⏱ op de kaart is een andere som: wat het kost om alles binnen te halen.",
				remainingToFinish: "wat je nog nodig hebt om hier alles binnen te halen",
				noInventoryData: "Geen inventaris: onbekend wat je al geclaimd hebt en hoeveel je al gekeken hebt.",
				noApiData: "Geen gegevens: de drops konden niet worden gelezen, niet van Twitch en niet van de openbare API. Dat betekent niet dat er geen campagnes zijn; probeer over een paar minuten opnieuw te laden.",
				noNotifications: "Geen meldingen",
				urgentClosesIn: "sluit over",
				urgentNeed: "je mist nog",
				urgentMinimum: "minimaal",
				urgentNoTime: "te weinig tijd",
				claimedInventoryTitle: "Geclaimd",
				subShort: "sub",
				subsRequirement: "Ontgrendeld met abonnementen, niet door te kijken"
			},
			it: {

				addKeyword: "Aggiungi parola chiave",
				deleteKeywordTooltip: "Fai clic per eliminare la parola chiave",
				deleteKeywordQuestion: "Eliminare la parola chiave \"{kw}\"?",
				editKeywords: "Modifica parole chiave",
				resetKeywords: "Ripristina predefinite",
				confirmReset: "Ripristinare le parole chiave predefinite?",
				keywordsRestored: "Parole chiave ripristinate. Ricaricamento...",
				keywordsModified: "Le parole chiave sono state modificate, ecco quelle attuali: ",
				reloading: "Ricaricamento...",
				currentKeywords: "Parole chiave attuali (fai clic su una per eliminarla):",
				noResults: "Nessuna campagna corrisponde alle tue parole chiave.",
				dropsActive: "Drop aperti",
				dropsExpired: "Drop chiusi",
				editPrompt: "Parole chiave separate da virgola:",
				reload: "Ricarica i drop",
				resetAlertsHidden: "Ripristina avvisi e nascosti",
				confirmResetAlertsHidden: "Ripristinare gli avvisi e riportare nell'inventario ciò che hai scartato con la ✕? Tutte le campagne che corrispondono alle tue parole chiave torneranno a comparire come nuove (🔔).",
				hideExpired: "Nascondi chiusi/completati dall'inventario, riscatto automatico dei drop",
				hideActive: "Nascondi aperti dall'inventario",
				removeInventory: "Fai clic per rimuovere dall'inventario; per mostrarlo di nuovo premi «Ripristina avvisi e nascosti»",
				changes_detected: "Modifiche rilevate",
				viewed: "Mostra",
				markAllAsViewed: "Segna tutte come viste",
				accept: "Accetta",
				cancel: "Annulla",
				yes: "Sì",
				no: "No",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Copia per condividere",
				collapsePanel: "Nascondi il pannello",
				expandPanel: "Mostra il pannello",
				shareCopied: "Copiato",

				scriptInfoTitle: "Informazioni sullo script",
				scriptInfoName: "Nome:",
				scriptInfoVersion: "Versione:",
				scriptInfoDescription: "Descrizione:",
				scriptInfoDescriptionText: "Evidenzia sulla pagina stessa le campagne di drop che corrispondono alle tue parole chiave: in viola quelle aperte, in rosso quelle chiuse. Il pannello le elenca separate in aperte e chiuse, con l'intervallo di date, la parola chiave che l'ha trovata e ogni ricompensa con le ore che richiede. Si riempie direttamente dall'API di Twitch, quindi funziona allo stesso modo nell'inventario senza portarti alle campagne, e mentre la risposta è in arrivo resta in silenzio invece di annunciare uno zero che ancora non conosce. Le ricompense che hai già sono segnate con ✓ e barrate, una per una, e il badge che non ha più nulla in sospeso resta senza il suo tempo. E un forziere che si apre più volte —una al giorno, per esempio— indica a quante aperture è arrivato, «3/6», secondo il conteggio di Twitch, perché la cronologia registra solo la prima. Ciò che hai già ottenuto e non hai ritirato va a parte, con 🎁 e senza attenuazione, perché gli manca solo un clic, e anche l'avviso di chiusura lo conta. Ciò che sta per chiudere va per primo: quando a una ricompensa che non hai ancora restano meno di 72 h, il suo riquadro dice quanto tempo rimane e quanto ti manca da guardare —in rosso sotto le 24 h— oppure che non c'è più tempo, e lo stesso ⏳ compare sul riquadro della campagna nella pagina. Parole chiave modificabili: fai clic su una per eliminarla, + per aggiungerne, modificale in blocco o ripristina quelle predefinite. Una parola chiave che inizia con «-» esclude: «-console» lascia fuori la campagna anche se un'altra parola chiave l'avesse trovata, e si porta via l'evidenziazione, il riquadro e l'avviso. E cinque filtri di vista sfoltiscono l'elenco delle aperte senza toccare nient'altro —ciò che ti manca ancora, ciò che chiude a breve, ciò che hai già ottenuto e non hai ritirato, ciò che si ottiene in un'ora o meno, e ciò che chiede un abbonamento—: si combinano, e un riquadro deve superarli tutti; vengono ricordati, e la scheda dice quanti riquadri si vedono su quanti ce ne sono. «☑ Resta qualcosa» non conta ciò che richiede un abbonamento: una campagna a cui resta solo quello compare con «⭐ Con abbonamento». L'elenco delle aperte si ordina per ciò che chiude prima o per ciò che ti chiede meno tempo, a tua scelta; lì conta solo il tempo, quindi ciò che chiede un abbonamento non passa per economico e ciò che si ottiene solo con gli abbonamenti finisce in fondo. E ogni campagna aperta mostra sul proprio riquadro nella pagina il tempo che ti manca per prendere tutto ciò che resta —la sua ricompensa più cara, perché il tempo di visione conta per campagna—, così il costo si vede scorrendo. Se l'inventario non arriva —senza di esso non si sa cosa hai né quanto hai già guardato—, il pannello lo dice invece di restare zitto con i segni spenti. Passare il puntatore su un drop in corso dice esattamente quanto tempo di visione manca —Twitch dà solo una barra e una percentuale arrotondata—, e lo dice nel box dello script stesso, lo stesso che usano tutti i suoi avvisi, con la cifra ricalcolata ogni volta che ci passi sopra. Nell'inventario puoi vedere il dettaglio di un drop (avanzamento e tempo rimanente), scartare voci con la ✕ —«Ripristina avvisi e nascosti» le riporta— e spuntare una casella che nasconde ciò che è chiuso/completato e attiva il riscatto automatico. E con la casella spuntata, se sei su «Tutte le campagne» e c'è qualcosa di ottenuto e non riscattato, passa a «Inventario», lo riscatta e torna indietro; una volta per drop, così ciò che non si può ritirare da lì non ti porta via dalle campagne a ogni ricarica. Un 🔗 su ogni campagna aperta copia il suo nome, le sue date, ogni ricompensa con ciò che richiede e un link che la apre su Twitch: testo e non immagine, quindi resta ricercabile e il link si può cliccare. Segna con 🔔 —nel pannello e sul riquadro stesso— le campagne cambiate dall'ultima volta, con un conteggio di quelle in sospeso e un pulsante 👁️ che in più ti porta alla campagna. E fare clic su un riquadro del pannello ti porta alla sua campagna nella pagina —da un'altra pagina, come l'inventario, passando prima alla vista delle campagne—, e all'arrivo il pannello torna a quel riquadro e lo evidenzia per qualche secondo con il colore della sua sezione, perché tu non lo perda di vista. E il nome di una campagna nell'inventario fa lo stesso del suo riquadro: invece del link di Twitch, che apre l'elenco dall'inizio, ti porta davanti alla campagna con il suo riquadro evidenziato. E la campagna che si è chiusa senza che tu riuscissi a completarla sparisce anche dall'inventario —la si interroga tramite il suo id quando il pannello ha già smesso di elencarla—, a meno che dentro le resti un pulsante per riscattare o un «Connetti». E ciò che hai già ottenuto e aspetta solo che tu colleghi l'account del gioco —Twitch ci mette «Connetti» dove andrebbe «Riscatta»— non viene mai nascosto: non è ritirato, e la casella non può ritirarlo al posto tuo. Il link «canali live partecipanti» smette di puntare al tag dei drop e punta alla campagna stessa, in grassetto perché si veda quale è cambiato: dove la campagna ha un elenco di canali, il clic lo apre in un box —con ctrl si apre il link di sempre—, e dove partecipa l'intera categoria l'avviso lo dice. E le campagne di ricompense che collegano solo alla loro categoria ricevono lo stesso trattamento. Passando sopra il link, un avviso dice quanti canali contiene l'elenco, e in quel box ogni canale ha la sua foto e un segno che indica se è in diretta —viola con i suoi spettatori, grigio se non trasmette il gioco della campagna, un punto interrogativo se non si è potuto sapere—, e l'elenco si ordina da solo: prima chi trasmette, da chi ha più spettatori a chi ne ha meno, e poi gli altri in ordine alfabetico; viene ricontrollato ogni minuto finché il box resta aperto. I segni funzionano solo nelle campagne aperte: in una in arrivo o chiusa il box mostra l'elenco con le foto, nell'ordine della campagna, senza segni e senza nuove verifiche. In quelle di ricompense, che non hanno un elenco, l'avviso dice che Twitch non lo pubblica. E il clic su un link riscritto dallo script lo apre in una nuova scheda, con la campagna inclusa. E anche i canali che nomina la pagina stessa —«Vai sui canali live partecipanti, tra cui…» e quelli dell'inventario— si aprono in una nuova scheda, così l'elenco dei drop resta dove l'hai lasciato. E nella finestra «Riscatta offerta» di una ricompensa consegnata come codice, un pulsante «Copia» tra il codice e «Riscatta» lo mette intero negli appunti —il campo lo taglia—; compare solo se la finestra contiene un codice.",
				scriptInfoAuthor: "Autore:",
				scriptInfoLanguages: "Lingue:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Privacy:",
				scriptInfoPrivacyText: "Le tue parole chiave e impostazioni restano salvate solo nel tuo browser. Le richieste sui drop vanno a gql.twitch.tv con la tua sessione (il token non viene mai salvato su disco); se non funziona, si usa l'API pubblica dropsalerts.com, che riceve solo una richiesta senza nessun tuo dato. Non viene inviato nulla all'autore dello script.",

				readingApiDrops: "Lettura delle modifiche ai drop da GQL/API...",
				timeRemaining: "Tempo rimanente",
				progress: "Avanzamento",
				rewards: "Ricompense",
				minutesShort: "min",
				dropDetails: "Dettagli del drop",
				participatingChannels: "Canali partecipanti",
				participatingChannelsHint: "Guarda uno qualsiasi di questi canali per ottenere le ricompense di questa campagna.",
				seeAllChannels: "Vedi tutti i {n} canali partecipanti",
				liveBadgeOffline: "Offline",
				liveTipLive: "In diretta · {n} spettatori",
				liveTipOffline: "Non sta trasmettendo il gioco di questa campagna",
				liveTipUnknown: "Impossibile sapere se è in diretta",
				liveTipChecking: "Verifico se è in diretta…",
				whoIsLiveNow: "Vedi chi è in diretta ora",
				wholeCategoryChannels: "A questa campagna partecipa l'intera categoria, non un elenco di canali.",
				rewardCampaignNoList: "Twitch non pubblica l'elenco dei canali di questa campagna di ricompense: il link porta a chi è in diretta nella categoria.",
				copyCode: "Copia",
				copyCodeDone: "Copiato!",
				copyCodeFailed: "Non riuscito",
				earnedUnclaimed: "ottenuto, da riscattare",
				urgentUnclaimed: "da riscattare",
				filterPending: "Resta qualcosa",
				filterSoon: "Chiude a breve",
				filterUnclaimed: "Da riscattare",
				filterQuick: "Tappa ≤ 1 h",
				filterSubs: "Con abbonamento",
				filterBarHint: "Filtra solo la scheda dei drop aperti. I filtri si combinano: un riquadro deve superarli tutti.",
				noResultsFiltered: "Nulla supera i filtri attivi.",
				clearFilters: "Rimuovi filtri",
				negativeKeywordHint: "scrivi -parola per escludere",
				sortLabel: "Ordina:",
				sortUrgent: "Chiude prima",
				sortCheapest: "Costa meno",
				sortCheapestHint: "Ordina per ciò che ti chiede meno tempo di visione per ottenere qualcosa. Conta solo il tempo: ciò che chiede un abbonamento non passa per economico, e ciò che si ottiene solo con gli abbonamenti finisce in fondo. Il ⏱ del riquadro è un altro conto: quanto costa prendere tutto.",
				remainingToFinish: "quello che ti manca per prendere tutto da qui",
				noInventoryData: "Senza inventario: non si sa cosa hai riscattato né quanto hai già guardato.",
				noApiData: "Nessun dato: non è stato possibile leggere i drop né da Twitch né dall'API pubblica. Non vuol dire che non ci siano campagne; prova a ricaricare tra qualche minuto.",
				noNotifications: "Nessun avviso",
				urgentClosesIn: "chiude tra",
				urgentNeed: "ti mancano",
				urgentMinimum: "come minimo",
				urgentNoTime: "non c'è tempo",
				claimedInventoryTitle: "Riscattati",
				subShort: "sub",
				subsRequirement: "Si sblocca con gli abbonamenti, non guardando"
			},
			ro: {

				addKeyword: "Adaugă cuvânt cheie",
				deleteKeywordTooltip: "Dă clic pentru a șterge cuvântul cheie",
				deleteKeywordQuestion: "Ștergi cuvântul cheie \"{kw}\"?",
				editKeywords: "Editează cuvintele cheie",
				resetKeywords: "Restabilește valorile implicite",
				confirmReset: "Restabilești cuvintele cheie implicite?",
				keywordsRestored: "Cuvinte cheie restabilite. Se reîncarcă...",
				keywordsModified: "Cuvintele cheie au fost modificate, acestea sunt cele actuale: ",
				reloading: "Se reîncarcă...",
				currentKeywords: "Cuvinte cheie actuale (dă clic pe unul ca să-l ștergi):",
				noResults: "Nu s-au găsit campanii legate de cuvintele tale cheie.",
				dropsActive: "Drop-uri deschise",
				dropsExpired: "Drop-uri închise",
				editPrompt: "Cuvinte cheie separate prin virgulă:",
				reload: "Reîncarcă drop-urile",
				resetAlertsHidden: "Resetează alertele și elementele ascunse",
				confirmResetAlertsHidden: "Resetezi alertele și readuci în inventar ce ai eliminat cu ✕? Toate campaniile care se potrivesc cu cuvintele tale cheie vor apărea din nou ca noi (🔔).",
				hideExpired: "Ascunde din inventar cele închise/finalizate, solicitare automată a drop-urilor",
				hideActive: "Ascunde din inventar cele deschise",
				removeInventory: "Dă clic pentru a elimina din inventar; ca să-l afișezi din nou, apasă „Resetează alertele și elementele ascunse”",
				changes_detected: "Modificări detectate",
				viewed: "Arată",
				markAllAsViewed: "Marchează toate ca văzute",
				accept: "Acceptă",
				cancel: "Anulează",
				yes: "Da",
				no: "Nu",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Copiază pentru a distribui",
				collapsePanel: "Ascunde panoul",
				expandPanel: "Arată panoul",
				shareCopied: "Copiat",

				scriptInfoTitle: "Informații despre script",
				scriptInfoName: "Nume:",
				scriptInfoVersion: "Versiune:",
				scriptInfoDescription: "Descriere:",
				scriptInfoDescriptionText: "Evidențiază chiar pe pagină campaniile de drop-uri care se potrivesc cu cuvintele tale cheie: cu mov cele deschise, cu roșu cele închise. Panoul le listează separat, deschise și închise, cu intervalul de date, cuvântul cheie care a găsit-o și fiecare recompensă cu orele pe care le cere. Se alimentează direct din API-ul Twitch, așa că funcționează la fel și în inventar fără să te trimită la campanii, iar cât timp răspunsul e pe drum tace în loc să anunțe un zero pe care încă nu-l știe. Recompensele pe care le ai deja apar cu ✓ și tăiate, una câte una, iar insigna care nu mai are nimic de câștigat rămâne fără timpul ei. Și un cufăr care se deschide de mai multe ori —o dată pe zi, de exemplu— arată de câte ori s-a deschis până acum, „3/6”, așa cum le numără Twitch, pentru că istoricul o notează doar pe prima. Ce ai câștigat deja și n-ai ridicat încă apare separat, cu 🎁 și fără estompare, pentru că îi mai lipsește doar un clic, iar avertismentul de închidere le numără și pe acestea. Ce e pe cale să se închidă vine primul: când unei recompense pe care încă n-o ai i se termină timpul în mai puțin de 72 h, cardul ei spune cât mai rămâne și cât mai ai de urmărit —cu roșu sub 24 h— sau că nu mai e timp, iar același ⏳ apare pe cardul campaniei din pagină. Cuvinte cheie editabile: clic pe unul ca să-l ștergi, + ca să adaugi, editează-le pe toate odată sau restabilește-le pe cele implicite. Un cuvânt cheie care începe cu „-” exclude: „-console” scoate campania chiar dacă alt cuvânt cheie a găsit-o, și ia cu ea evidențierea, cardul și avertismentul. Iar cinci filtre de vizualizare restrâng lista celor deschise fără să atingă nimic altceva —ce îți mai lipsește, ce se închide curând, ce ai câștigat și n-ai ridicat, ce se obține într-o oră sau mai puțin, și ce cere un abonament—: se combină, așa că un card trebuie să le treacă pe toate; sunt ținute minte, iar fila arată câte carduri se văd din câte sunt. „☑ Mai e ceva” nu numără ce cere un abonament: o campanie căreia nu-i mai rămâne decât asta apare la „⭐ Cu abonament”. Lista celor deschise se ordonează după ce se închide primul sau după ce îți cere cel mai puțin timp, la alegere; acolo contează doar timpul, așa că ce cere un abonament nu trece drept ieftin, iar ce se obține doar cu abonamente ajunge la final. Iar fiecare campanie deschisă poartă pe propriul card din pagină timpul care îți mai trebuie ca să iei tot ce a rămas —recompensa ei cea mai scumpă, pentru că timpul urmărit se socotește pe campanie—, așa că vezi costul pe măsură ce derulezi. Dacă inventarul nu ajunge —fără el nu se știe ce ai și nici cât ai urmărit—, panoul spune asta în loc să tacă, cu marcajele stinse. Dacă ții cursorul pe un drop în curs, afli exact cât timp de vizionare mai lipsește —Twitch dă doar o bară și un procent rotunjit—, iar asta apare în caseta proprie a scriptului, aceeași pe care o folosesc toate mesajele lui, cu cifra recalculată de fiecare dată când treci peste el. În inventar poți vedea detaliile unui drop (progres și timp rămas), poți elimina intrări cu ✕ —„Resetează alertele și elementele ascunse” le readuce— și poți bifa o căsuță care ascunde ce e închis/finalizat și activează solicitarea automată. Și cu ea bifată, dacă ești pe „Toate campaniile” și există ceva câștigat și nesolicitat, trece la „Inventar”, îl solicită și se întoarce; o dată pe drop, ca ce nu se poate ridica de acolo să nu te scoată din campanii la fiecare reîncărcare. Un 🔗 la fiecare campanie deschisă îi copiază numele, datele, fiecare recompensă cu ce cere și un link care o deschide pe Twitch: text, nu imagine, așa că rămâne căutabil și linkul se poate apăsa. Marchează cu 🔔 —în panou și pe cardul propriu-zis— campaniile care s-au schimbat de la ultima ta vizită, cu un număr al celor în așteptare și un buton 👁️ care, în plus, te duce la campanie. Iar un clic pe un card din panou te duce la campania lui din pagină —dintr-o altă pagină, cum ar fi inventarul, trecând întâi prin vizualizarea campaniilor—, iar la sosire panoul revine la acel card și îl evidențiază câteva secunde cu culoarea secțiunii lui, ca să nu-l pierzi din vedere. Iar numele unei campanii din inventar face la fel ca cardul ei: în locul linkului Twitch, care deschide lista de la început, te lasă în fața campaniei, cu cardul ei evidențiat. Iar campania care s-a închis fără să apuci s-o termini dispare și ea din inventar —e interogată după propriul id când panoul a încetat deja s-o listeze—, afară de cazul în care îi mai rămâne înăuntru un buton de solicitare sau un „Conectare”. Și ce ai câștigat deja și așteaptă doar să-ți asociezi contul jocului —Twitch îi pune „Conectare” unde ar fi „Solicită”— nu se ascunde niciodată: nu e ridicat, iar căsuța nu-l poate ridica în locul tău. Linkul „canal live participant” nu mai duce la eticheta de drop-uri, ci la campania însăși, îngroșat ca să se vadă care s-a schimbat: unde campania are listă de canale, clicul o deschide într-o casetă —cu ctrl se deschide linkul obișnuit—, iar unde participă toată categoria, mesajul o spune. Iar campaniile de recompense care trimit doar la categoria lor primesc același lucru. Când ții cursorul pe link, un mesaj spune câte canale are lista, iar în acea casetă fiecare canal are poza lui și un marcaj care arată dacă e live —mov cu spectatorii lui, gri dacă nu transmite jocul campaniei, un semn de întrebare dacă nu s-a putut afla—, iar lista se ordonează singură: întâi cei care transmit, de la cei mai mulți la cei mai puțini spectatori, apoi ceilalți în ordine alfabetică; se verifică din nou în fiecare minut cât timp caseta rămâne deschisă. Marcajele merg doar în campaniile deschise: într-una viitoare sau închisă, caseta arată lista cu pozele, în ordinea campaniei, fără marcaje și fără verificări repetate. La cele de recompense, care nu au listă, mesajul spune că Twitch nu o publică. Iar clicul pe un link rescris de script îl deschide într-o filă nouă, cu tot cu campanie. Iar canalele pe care le numește chiar pagina —„Du-te pe un canal live participant, inclusiv pe…” și cele din inventar— se deschid și ele într-o filă nouă, ca lista de drop-uri să rămână unde ai lăsat-o. Și în fereastra „Solicită oferta” a unei recompense livrate sub formă de cod, un buton „Copiază” între cod și „Revendicare” îl pune întreg în clipboard —câmpul îl taie—; apare doar dacă fereastra conține un cod.",
				scriptInfoAuthor: "Autor:",
				scriptInfoLanguages: "Limbi:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Confidențialitate:",
				scriptInfoPrivacyText: "Cuvintele tale cheie și setările se salvează doar în browserul tău. Interogările despre drop-uri merg la gql.twitch.tv cu propria ta sesiune (tokenul nu se salvează niciodată pe disc); dacă asta eșuează, se folosește API-ul public dropsalerts.com, care primește doar o cerere fără date despre tine. Nu se trimite nimic autorului scriptului.",

				readingApiDrops: "Se citesc modificările drop-urilor din GQL/API...",
				timeRemaining: "Timp rămas",
				progress: "Progres",
				rewards: "Recompense",
				minutesShort: "min",
				dropDetails: "Detaliile drop-ului",
				participatingChannels: "Canale participante",
				participatingChannelsHint: "Urmărește oricare dintre aceste canale ca să câștigi recompensele acestei campanii.",
				seeAllChannels: "Vezi toate cele {n} canale participante",
				liveBadgeOffline: "Offline",
				liveTipLive: "Live · {n} spectatori",
				liveTipOffline: "Nu transmite jocul acestei campanii",
				liveTipUnknown: "Nu s-a putut afla dacă e live",
				liveTipChecking: "Se verifică dacă e live…",
				whoIsLiveNow: "Vezi cine e live acum",
				wholeCategoryChannels: "La această campanie participă toată categoria, nu o listă de canale.",
				rewardCampaignNoList: "Twitch nu publică lista de canale a acestei campanii de recompense: linkul te duce la cei care sunt live în categorie.",
				copyCode: "Copiază",
				copyCodeDone: "Copiat!",
				copyCodeFailed: "Eșuat",
				earnedUnclaimed: "câștigat, mai trebuie solicitat",
				urgentUnclaimed: "nesolicitate",
				filterPending: "Mai e ceva",
				filterSoon: "Se închide curând",
				filterUnclaimed: "Nesolicitate",
				filterQuick: "Treaptă ≤ 1 h",
				filterSubs: "Cu abonament",
				filterBarHint: "Filtrează doar fila celor deschise. Filtrele se combină: un card trebuie să le treacă pe toate.",
				noResultsFiltered: "Nimic nu trece de filtrele active.",
				clearFilters: "Șterge filtrele",
				negativeKeywordHint: "scrie -cuvânt ca să excluzi",
				sortLabel: "Ordine:",
				sortUrgent: "Ce se închide primul",
				sortCheapest: "Ce costă mai puțin",
				sortCheapestHint: "Ordonează după ce îți cere cel mai puțin timp de vizionare ca să obții ceva. Contează doar timpul: ce cere un abonament nu trece drept ieftin, iar ce se obține doar cu abonamente ajunge la final. ⏱ de pe card e alt calcul: cât costă să iei tot.",
				remainingToFinish: "cât îți mai trebuie ca să iei tot de aici",
				noInventoryData: "Fără inventar: nu se știe ce ai solicitat și nici cât ai urmărit deja.",
				noApiData: "Fără date: drop-urile nu au putut fi citite nici de la Twitch, nici din API-ul public. Nu înseamnă că nu există campanii; încearcă să reîncarci peste câteva minute.",
				noNotifications: "Nicio alertă",
				urgentClosesIn: "se închide în",
				urgentNeed: "îți mai trebuie",
				urgentMinimum: "cel puțin",
				urgentNoTime: "nu mai e timp",
				claimedInventoryTitle: "Solicitate",
				subShort: "sub",
				subsRequirement: "Se deblochează cu abonamente, nu urmărind"
			},
			hu: {

				addKeyword: "Kulcsszó hozzáadása",
				deleteKeywordTooltip: "Kattints a kulcsszó törléséhez",
				deleteKeywordQuestion: "Törlöd ezt a kulcsszót: \"{kw}\"?",
				editKeywords: "Kulcsszavak szerkesztése",
				resetKeywords: "Alapértelmezések visszaállítása",
				confirmReset: "Visszaállítod az alapértelmezett kulcsszavakat?",
				keywordsRestored: "Kulcsszavak visszaállítva. Újratöltés...",
				keywordsModified: "A kulcsszavak megváltoztak, a jelenlegiek: ",
				reloading: "Újratöltés...",
				currentKeywords: "Jelenlegi kulcsszavak (kattints egyre a törléséhez):",
				noResults: "Nincs a kulcsszavaidhoz kapcsolódó kampány.",
				dropsActive: "Nyitott dropok",
				dropsExpired: "Lezárt dropok",
				editPrompt: "Kulcsszavak vesszővel elválasztva:",
				reload: "Dropok újratöltése",
				resetAlertsHidden: "Értesítések és rejtettek visszaállítása",
				confirmResetAlertsHidden: "Visszaállítod az értesítéseket, és visszahozod a raktárba, amit a ✕ gombbal elvetettél? Minden kampány, amely illeszkedik a kulcsszavaidhoz, ismét újként jelenik meg (🔔).",
				hideExpired: "Lezárt/teljesített elemek elrejtése a raktárban, dropok automatikus megszerzése",
				hideActive: "Nyitott elemek elrejtése a raktárban",
				removeInventory: "Kattints az eltávolításhoz a raktárból; az újbóli megjelenítéshez nyomd meg az „Értesítések és rejtettek visszaállítása” gombot",
				changes_detected: "Változások észlelve",
				viewed: "Megjelenítés",
				markAllAsViewed: "Összes megjelölése megtekintettként",
				accept: "OK",
				cancel: "Mégse",
				yes: "Igen",
				no: "Nem",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Másolás megosztáshoz",
				collapsePanel: "Panel elrejtése",
				expandPanel: "Panel megjelenítése",
				shareCopied: "Másolva",

				scriptInfoTitle: "A szkript adatai",
				scriptInfoName: "Név:",
				scriptInfoVersion: "Verzió:",
				scriptInfoDescription: "Leírás:",
				scriptInfoDescriptionText: "Magán az oldalon kiemeli a kulcsszavaidnak megfelelő drop-kampányokat: a nyitottakat lilával, a lezártakat pirossal. A panel nyitottakra és lezártakra bontva listázza őket, a dátumtartománnyal, a kampányt megtaláló kulcsszóval és minden jutalommal, a hozzá szükséges órákkal együtt. A Twitch saját API-jából töltődik fel, így a raktárban is ugyanúgy működik anélkül, hogy átvinne a kampányokhoz, és amíg a válasz úton van, inkább hallgat, mint hogy bemondjon egy nullát, amelyet még nem tudhat. A már meglévő jutalmak egyenként ✓ jelet kapnak és áthúzva jelennek meg, a jelvény pedig, amelynél már semmi sincs hátra, nem mutat időt. Egy láda pedig, amely többször is kinyílik – például naponta egyszer –, megmutatja, hányszor nyílt már ki, „3/6”, ahogy a Twitch számolja, mert az előzmények csak az elsőt rögzítik. Amit már kiérdemeltél, de még nem szereztél meg, külön szerepel, 🎁 jellel és halványítás nélkül, mert csak egy kattintás hiányzik hozzá, és a zárási figyelmeztetés ezeket is beszámítja. Ami hamarosan zárul, az kerül előre: ha egy jutalomnál, amely még nincs meg, kevesebb mint 72 h van hátra, a kártyája megmutatja, mennyi idő maradt és mennyit kell még nézned – 24 h alatt pirossal –, vagy azt, hogy már nem fér bele, és ugyanez a ⏳ a kampány kártyáján is megjelenik az oldalon. A kulcsszavak szerkeszthetők: kattints egyre a törléséhez, + az újhoz, szerkeszd őket egyben, vagy állítsd vissza az alapértelmezetteket. A „-” jellel kezdődő kulcsszó kizár: a „-console” akkor is kiveszi a kampányt, ha egy másik kulcsszó megtalálta, és viszi vele a kiemelést, a kártyát és az értesítést is. Öt nézetszűrő pedig leszűkíti a nyitottak listáját anélkül, hogy bármi máshoz hozzányúlna (ami még hiányzik, ami hamarosan zárul, amit már kiérdemeltél, de nem szereztél meg, ami legfeljebb egy óra alatt kiérdemelhető, és ami feliratkozást kér): együtt érvényesek, így egy kártyának mindegyiknek meg kell felelnie; megmaradnak, és a fül megmutatja, hány kártya látszik az összesből. A „☑ Van még hátra” nem számolja azt, ami feliratkozást kér: az a kampány, amelyben csak ez maradt, a „⭐ Feliratkozással” szűrővel látszik. A nyitottak listája aszerint rendezhető, mi zárul előbb, vagy mi kér a legkevesebb időt, ahogy választod; ott csak az idő számít, így ami feliratkozást kér, nem számít olcsónak, ami pedig csak feliratkozással szerezhető meg, a végére kerül. Minden nyitott kampány pedig a saját kártyáján, az oldalon mutatja, mennyi idő kell még, hogy mindent megkapj, ami hátravan – a legdrágább jutalmát, mert a nézési idő kampányonként számít –, így a költség görgetés közben is látszik. Ha a raktár nem érkezik meg – nélküle nem tudni, mi van már meg, és mennyit néztél –, a panel ezt jelzi, ahelyett hogy kikapcsolt jelölésekkel hallgatna. Ha egy folyamatban lévő dropra mutatsz, pontosan megmondja, mennyi nézési idő van hátra – a Twitch csak egy sávot és egy kerekített százalékot mutat –, és ezt a szkript saját dobozában mondja, ugyanabban, amelyet minden buboréksúgója használ, a számot pedig minden rámutatáskor újraszámolja. A raktárban megnézheted egy drop részleteit (haladás és hátralévő idő), elvetheted a bejegyzéseket a ✕ gombbal – az „Értesítések és rejtettek visszaállítása” visszahozza őket –, és bejelölhetsz egy jelölőnégyzetet, amely elrejti a lezártakat/teljesítetteket, és bekapcsolja az automatikus megszerzést. Ha pedig be van jelölve, a „Minden kampány” fülön vagy, és van valami kiérdemelt, de még meg nem szerzett, átvált a „Raktár” fülre, megszerzi, majd visszatér; droponként egyszer, hogy ami onnan nem szerezhető meg, ne vigyen el a kampányoktól minden újratöltéskor. Minden nyitott kampánynál egy 🔗 gomb kimásolja a nevét, a dátumait, minden jutalmat azzal, amit kér, és egy hivatkozást, amely megnyitja a Twitchen: szöveg, nem kép, így továbbra is kereshető, és a hivatkozás kattintható. A legutóbbi alkalom óta megváltozott kampányokat 🔔 jellel jelöli – a panelen és magán a kártyán is –, a függőben lévők számával és egy 👁️ gombbal, amely ráadásul el is visz a kampányhoz. Ha pedig a panel egyik kártyájára kattintasz, az oldalon a kampányához visz – egy másik oldalról, például a raktárból, előbb a kampánynézetre váltva –, megérkezéskor pedig a panel visszatér arra a kártyára, és néhány másodpercig kiemeli a szakasza színével, hogy ne veszítsd szem elől. Egy kampány neve a raktárban ugyanazt teszi, mint a kártyája: a Twitch hivatkozása helyett, amely a lista legtetején nyílik meg, egyenesen a kampányhoz visz, kiemelt kártyával. Az a kampány pedig, amely úgy zárult le, hogy nem sikerült befejezned, szintén eltűnik a raktárból – a saját azonosítója alapján kérdez rá, amikor a panel már nem listázza –, kivéve, ha még maradt benne egy megszerzési gomb vagy egy „Csatlakozás”. Amit pedig már kiérdemeltél, és csak arra vár, hogy összekapcsold a játék fiókját – a Twitch a „Megszerzés” helyére „Csatlakozás” gombot tesz –, az sosem rejtődik el: nincs megszerezve, és a jelölőnégyzet nem tudja helyetted megszerezni. A „résztvevő élő csatornához” szövegű hivatkozás többé nem a dropok címkéjére mutat, hanem magára a kampányra, félkövéren, hogy látsszon, melyik változott: ahol a kampánynak van csatornalistája, a kattintás egy dobozban nyitja meg – Ctrl-lal kattintva a szokásos hivatkozás nyílik meg –, ahol pedig az egész kategória részt vesz, ezt a buboréksúgó jelzi. A jutalomkampányok pedig, amelyek csak a kategóriájukra hivatkoznak, ugyanezt kapják. Ha a hivatkozásra mutatsz, egy buboréksúgó megmondja, hány csatorna van a listán, abban a dobozban pedig minden csatornánál ott a képe és egy jelölés arról, hogy élőben van-e – lila a nézőszámmal, szürke, ha nem a kampány játékát közvetíti, kérdőjel, ha nem sikerült kideríteni –, a lista pedig magától rendeződik: elöl a közvetítők, a legtöbb nézőtől a legkevesebbig, utánuk a többiek ábécérendben; amíg a doboz nyitva van, percenként újra lekérdezi őket. A jelölések csak nyitott kampányoknál működnek: egy közelgő vagy lezárt kampánynál a doboz a listát a képekkel, a kampány sorrendjében mutatja, jelölések és újabb lekérdezések nélkül. A listával nem rendelkező jutalomkampányoknál a buboréksúgó jelzi, hogy a Twitch nem teszi közzé a listát. Ha pedig olyan hivatkozásra kattintasz, amelyet a szkript átírt, az új lapon nyílik meg, a kampánnyal együtt. Az oldal által megnevezett csatornák is – „Látogass el valamelyik részt vevő élő csatornára, mint a(z)…” és a raktárbeliek – új lapon nyílnak meg, hogy a dropok listája ott maradjon, ahol hagytad. Az „Ajánlat elfogadása” ablakban pedig, ha a jutalmat kódként adják, a kód és a „Beváltás” között egy „Másolás” gomb a teljes kódot a vágólapra teszi (a mező levágja); csak akkor jelenik meg, ha az ablakban tényleg van kód.",
				scriptInfoAuthor: "Szerző:",
				scriptInfoLanguages: "Nyelvek:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Adatvédelem:",
				scriptInfoPrivacyText: "A kulcsszavaid és a beállításaid csak a böngésződben maradnak. A dropokra vonatkozó lekérdezések a saját munkameneteddel mennek a gql.twitch.tv címre (a token sosem kerül lemezre); ha ez nem sikerül, a nyilvános dropsalerts.com API-t használja, amely csak egy kérést kap, rólad semmilyen adat nélkül. A szkript szerzőjének semmit sem küld.",

				readingApiDrops: "Drop-változások beolvasása a GQL/API-ból...",
				timeRemaining: "Hátralévő idő",
				progress: "Haladás",
				rewards: "Jutalmak",
				minutesShort: "perc",
				dropDetails: "Drop részletei",
				participatingChannels: "Résztvevő csatornák",
				participatingChannelsHint: "Nézd bármelyik csatornát ezek közül, hogy kiérdemeld a kampány jutalmait.",
				seeAllChannels: "Az összes résztvevő csatorna megtekintése ({n})",
				liveBadgeOffline: "Nem közvetít",
				liveTipLive: "Élő · {n} néző",
				liveTipOffline: "Nem ennek a kampánynak a játékát közvetíti",
				liveTipUnknown: "Nem sikerült megállapítani, hogy élőben van-e",
				liveTipChecking: "Élő állapot ellenőrzése…",
				whoIsLiveNow: "Nézd meg, ki van most élőben",
				wholeCategoryChannels: "Ebben a kampányban az egész kategória részt vesz, nem egy csatornalista.",
				rewardCampaignNoList: "A Twitch nem teszi közzé ennek a jutalomkampánynak a csatornalistáját: a hivatkozás azokhoz visz, akik épp élőben közvetítenek a kategóriában.",
				copyCode: "Másolás",
				copyCodeDone: "Másolva!",
				copyCodeFailed: "Nem sikerült",
				earnedUnclaimed: "kiérdemelve, megszerzésre vár",
				urgentUnclaimed: "megszerzésre vár",
				filterPending: "Van még hátra",
				filterSoon: "Hamarosan zárul",
				filterUnclaimed: "Megszerzésre vár",
				filterQuick: "Szakasz ≤ 1 h",
				filterSubs: "Feliratkozással",
				filterBarHint: "Csak a nyitottak fülét szűri. A szűrők együtt érvényesek: egy kártyának mindegyiknek meg kell felelnie.",
				noResultsFiltered: "Semmi sem felel meg az aktív szűrőknek.",
				clearFilters: "Szűrők törlése",
				negativeKeywordHint: "a kizáráshoz írd be: -szó",
				sortLabel: "Rendezés:",
				sortUrgent: "Ami előbb zárul",
				sortCheapest: "A legolcsóbb",
				sortCheapestHint: "Aszerint rendez, mi kér a legkevesebb nézési időt ahhoz, hogy hozzájuss valamihez. Csak az idő számít: ami feliratkozást kér, nem számít olcsónak, ami pedig csak feliratkozással szerezhető meg, a végére kerül. A kártyán lévő ⏱ más érték: mennyibe kerül mindent megkapni.",
				remainingToFinish: "ennyi hiányzik, hogy innen mindent megkapj",
				noInventoryData: "Nincsenek raktáradatok: nem tudni, mit szereztél már meg, és mennyit néztél.",
				noApiData: "Nincsenek adatok: a dropokat sem a Twitchről, sem a nyilvános API-ból nem sikerült beolvasni. Ez nem jelenti, hogy nincsenek kampányok; próbáld újratölteni pár perc múlva.",
				noNotifications: "Nincsenek értesítések",
				urgentClosesIn: "zárásig",
				urgentNeed: "még kell",
				urgentMinimum: "a minimum",
				urgentNoTime: "nincs rá elég idő",
				claimedInventoryTitle: "Megszerezve",
				subShort: "sub",
				subsRequirement: "Feliratkozással oldható fel, nem nézéssel"
			},
			cs: {

				addKeyword: "Přidat klíčové slovo",
				deleteKeywordTooltip: "Kliknutím klíčové slovo smažete",
				deleteKeywordQuestion: "Smazat klíčové slovo \"{kw}\"?",
				editKeywords: "Upravit klíčová slova",
				resetKeywords: "Obnovit výchozí",
				confirmReset: "Obnovit výchozí klíčová slova?",
				keywordsRestored: "Klíčová slova obnovena. Znovu načítám...",
				keywordsModified: "Klíčová slova byla změněna, aktuální jsou tato: ",
				reloading: "Znovu načítám...",
				currentKeywords: "Aktuální klíčová slova (kliknutím na některé ho smažete):",
				noResults: "Nenašly se žádné kampaně související s vašimi klíčovými slovy.",
				dropsActive: "Otevřené dropy",
				dropsExpired: "Uzavřené dropy",
				editPrompt: "Klíčová slova oddělená čárkou:",
				reload: "Znovu načíst dropy",
				resetAlertsHidden: "Obnovit upozornění a skryté",
				confirmResetAlertsHidden: "Obnovit upozornění a vrátit do inventáře, co jste odebrali pomocí ✕? Všechny kampaně odpovídající vašim klíčovým slovům se znovu zobrazí jako nové (🔔).",
				hideExpired: "Skrýt v inventáři uzavřené/dokončené, automatické vyzvedávání dropů",
				hideActive: "Skrýt v inventáři otevřené",
				removeInventory: "Kliknutím odstraníte z inventáře; znovu ho zobrazíte tlačítkem „Obnovit upozornění a skryté“",
				changes_detected: "Zjištěny změny",
				viewed: "Zobrazit",
				markAllAsViewed: "Označit všechny jako zobrazené",
				accept: "OK",
				cancel: "Zrušit",
				yes: "Ano",
				no: "Ne",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Kopírovat ke sdílení",
				collapsePanel: "Skrýt panel",
				expandPanel: "Zobrazit panel",
				shareCopied: "Zkopírováno",

				scriptInfoTitle: "Informace o skriptu",
				scriptInfoName: "Název:",
				scriptInfoVersion: "Verze:",
				scriptInfoDescription: "Popis:",
				scriptInfoDescriptionText: "Zvýrazní přímo na stránce kampaně dropů, které odpovídají vašim klíčovým slovům: otevřené fialově, uzavřené červeně. Panel je vypisuje rozdělené na otevřené a uzavřené, s rozmezím dat, klíčovým slovem, které kampaň našlo, a každou odměnou s počtem hodin, který vyžaduje. Plní se z vlastního API Twitche, takže v inventáři funguje stejně, aniž by vás přesouval do kampaní, a dokud je odpověď na cestě, mlčí, místo aby hlásil nulu, kterou ještě nezná. Odměny, které už máte, jsou jedna po druhé označené ✓ a přeškrtnuté, a odznak, u kterého už nic nezbývá, přijde o svůj čas. A truhla, která se otevírá několikrát – například jednou denně –, ukazuje, kolikrát už se otevřela, „3/6“, podle toho, jak to počítá Twitch, protože historie zaznamenává jen první otevření. Co už jste získali a ještě nevyzvedli, stojí zvlášť, s 🎁 a bez ztlumení, protože chybí už jen kliknutí, a upozornění na konec to také započítává. Co se brzy uzavře, jde první: když odměně, kterou ještě nemáte, zbývá méně než 72 h, její karta ukáže, kolik času zbývá a kolik ještě musíte sledovat – pod 24 h červeně –, nebo že už se to nestihne, a stejné ⏳ se objeví i na kartě kampaně na stránce. Klíčová slova lze upravovat: kliknutím na některé ho smažete, + přidá nové a můžete je upravit hromadně nebo obnovit výchozí. Klíčové slovo začínající na „-“ vylučuje: „-console“ vyřadí kampaň, i kdyby ji našlo jiné klíčové slovo, a vezme s sebou zvýraznění, kartu i upozornění. A pět filtrů zobrazení zkracují seznam otevřených, aniž by měnily cokoli jiného (co vám ještě chybí, co brzy končí, co jste získali a nevyzvedli, co se dá získat za hodinu nebo méně, a co vyžaduje odběr): kombinují se, takže karta musí projít všemi; ukládají se a záložka ukazuje, kolik karet je vidět z celkového počtu. „☑ Něco zbývá“ nepočítá to, co vyžaduje odběr: kampaň, ve které zbývá jen to, najdete pod „⭐ S odběrem“. Seznam otevřených se řadí podle toho, co končí nejdřív, nebo co vyžaduje nejméně času, jak si zvolíte; tam se počítá jen čas, takže co vyžaduje odběr, se nebere jako levné, a co lze získat jen odběry, jde na konec. A každá otevřená kampaň nese na své vlastní kartě na stránce čas, který vám chybí k získání všeho, co zbývá – její nejdražší odměnu, protože sledovaný čas se počítá na kampaň –, takže náklady jsou vidět už při posouvání. Pokud inventář nedorazí – bez něj se neví, co máte ani kolik jste už sledovali –, panel to řekne, místo aby mlčel s vypnutými značkami. Najetí myší na probíhající drop řekne přesně, kolik času sledování zbývá – Twitch dává jen lištu a zaokrouhlené procento –, a řekne to ve vlastním okénku skriptu, stejném, jaké používají všechny jeho nápovědy, s číslem přepočítaným pokaždé, když na drop najedete. V inventáři můžete vidět podrobnosti dropu (průběh a zbývající čas), odebírat položky pomocí ✕ – „Obnovit upozornění a skryté“ je vrátí – a zaškrtnout políčko, které skryje uzavřené/dokončené a zapne automatické vyzvedávání. A když je zaškrtnuté, jste na záložce „Všechny kampaně“ a je tu něco získaného, ale nevyzvednutého, přepne na „Inventář“, vyzvedne to a vrátí se; jednou na drop, aby vás to, co se odtud vyzvednout nedá, nevytahovalo z kampaní při každém načtení. Tlačítko 🔗 u každé otevřené kampaně zkopíruje její název, data, každou odměnu s tím, co vyžaduje, a odkaz, který ji otevře na Twitchi: text, ne obrázek, takže v něm jde dál vyhledávat a na odkaz se dá kliknout. Kampaně, které se od minula změnily, označí 🔔 – v panelu i na samotné kartě –, spolu s počtem nevyřízených a tlačítkem 👁️, které vás navíc přenese ke kampani. A kliknutí na kartu v panelu vás přenese k její kampani na stránce – z jiné stránky, například z inventáře, nejdřív přes zobrazení kampaní –, a po příchodu se panel vrátí na tu kartu a na několik sekund ji zvýrazní barvou její sekce, abyste ji neztratili z očí. A název kampaně v inventáři dělá totéž co její karta: místo odkazu Twitche, který otevře seznam úplně nahoře, vás dovede přímo ke kampani a zvýrazní její kartu. A kampaň, která skončila, aniž byste ji dokončili, z inventáře také zmizí – zjišťuje se podle jejího vlastního id, když ji panel už nevypisuje –, pokud v ní nezůstalo tlačítko pro vyzvednutí nebo „Propojit“. A to, co už jste získali a co jen čeká, až propojíte herní účet – Twitch tam místo „Vyzvednout“ dává „Propojit“ –, se nikdy neskryje: není to vyzvednuté a políčko to za vás vyzvednout nemůže. Odkaz „účastnící se živý kanál“ už nemíří na štítek dropů, ale na samotnou kampaň, a je tučně, aby bylo vidět, který se změnil: kde má kampaň seznam kanálů, kliknutí ho otevře v okénku – s Ctrl se otevře obvyklý odkaz –, a kde se účastní celá kategorie, řekne to nápověda. A kampaně odměn, které odkazují jen na svou kategorii, dostanou totéž. Po najetí na odkaz nápověda řekne, kolik kanálů seznam obsahuje, a v tom okénku má každý kanál svou fotku a značku, zda vysílá živě – fialovou s počtem diváků, šedou, pokud nevysílá hru kampaně, otazník, pokud se to nepodařilo zjistit –, a seznam se řadí sám: nejdřív ti, kdo vysílají, od nejvíce po nejméně diváků, a pak ostatní abecedně; dokud je okénko otevřené, každou minutu se znovu ověřuje. Značky běží jen u otevřených kampaní: u nadcházející nebo uzavřené okénko ukáže seznam s fotkami v pořadí kampaně, bez značek a bez opakovaných dotazů. U kampaní odměn, které seznam nemají, nápověda řekne, že ho Twitch nezveřejňuje. A kliknutí na odkaz, který skript přepsal, ho otevře v nové záložce i s kampaní. A kanály, které jmenuje samotná stránka – „Přejděte na účastnící se živý kanál, mezi které patří…“ a ty v inventáři –, se také otevírají v nové záložce, aby seznam dropů zůstal tam, kde jste ho nechali. A v okně „Využít nabídku“ u odměny, která se doručuje jako kód, zkopíruje tlačítko „Kopírovat“ mezi kódem a „Vyzvednout“ celý kód do schránky (pole ho zkracuje); objeví se jen tehdy, když okno kód opravdu obsahuje.",
				scriptInfoAuthor: "Autor:",
				scriptInfoLanguages: "Jazyky:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Soukromí:",
				scriptInfoPrivacyText: "Vaše klíčová slova a nastavení se ukládají jen ve vašem prohlížeči. Dotazy na dropy jdou na gql.twitch.tv s vaší vlastní relací (token se nikdy neukládá na disk); pokud to selže, použije se veřejné API dropsalerts.com, které dostane jen požadavek bez jakýchkoli vašich údajů. Autorovi skriptu se nic neodesílá.",

				readingApiDrops: "Načítám změny dropů z GQL/API...",
				timeRemaining: "Zbývající čas",
				progress: "Průběh",
				rewards: "Odměny",
				minutesShort: "min",
				dropDetails: "Podrobnosti dropu",
				participatingChannels: "Zúčastněné kanály",
				participatingChannelsHint: "Sledujte kterýkoli z těchto kanálů a získejte odměny této kampaně.",
				seeAllChannels: "Zobrazit všechny zúčastněné kanály ({n})",
				liveBadgeOffline: "Nevysílá",
				liveTipLive: "Živě · diváci: {n}",
				liveTipOffline: "Nevysílá hru této kampaně",
				liveTipUnknown: "Nepodařilo se zjistit, zda vysílá živě",
				liveTipChecking: "Zjišťuji, zda vysílá živě…",
				whoIsLiveNow: "Zobrazit, kdo právě vysílá živě",
				wholeCategoryChannels: "Této kampaně se účastní celá kategorie, ne seznam kanálů.",
				rewardCampaignNoList: "Twitch u této kampaně odměn nezveřejňuje seznam kanálů: odkaz vede na ty, kdo v kategorii právě vysílají živě.",
				copyCode: "Kopírovat",
				copyCodeDone: "Zkopírováno!",
				copyCodeFailed: "Nezdařilo se",
				earnedUnclaimed: "získáno, zbývá vyzvednout",
				urgentUnclaimed: "k vyzvednutí",
				filterPending: "Něco zbývá",
				filterSoon: "Brzy končí",
				filterUnclaimed: "Nevyzvednuté",
				filterQuick: "Stupeň ≤ 1 h",
				filterSubs: "S odběrem",
				filterBarHint: "Filtruje jen záložku otevřených. Filtry se kombinují: karta musí projít všemi.",
				noResultsFiltered: "Aktivním filtrům nic neodpovídá.",
				clearFilters: "Zrušit filtry",
				negativeKeywordHint: "pro vyloučení napište -slovo",
				sortLabel: "Řazení:",
				sortUrgent: "Co dřív končí",
				sortCheapest: "Nejlevnější",
				sortCheapestHint: "Řadí podle toho, co vyžaduje nejméně času sledování, abyste něco získali. Počítá se jen čas: co vyžaduje odběr, se nebere jako levné, a co lze získat jen odběry, jde na konec. ⏱ na kartě je jiný údaj: kolik stojí získat všechno.",
				remainingToFinish: "kolik vám chybí, abyste odtud získali všechno",
				noInventoryData: "Bez inventáře: není známo, co máte vyzvednuté ani kolik jste už sledovali.",
				noApiData: "Žádná data: dropy se nepodařilo načíst z Twitche ani z veřejného API. Neznamená to, že nejsou žádné kampaně; zkuste stránku znovu načíst za pár minut.",
				noNotifications: "Žádná upozornění",
				urgentClosesIn: "končí za",
				urgentNeed: "chybí vám",
				urgentMinimum: "minimálně",
				urgentNoTime: "čas nestačí",
				claimedInventoryTitle: "Vyzvednuté",
				subShort: "sub",
				subsRequirement: "Odemyká se odběry, ne sledováním"
			},
			sk: {

				addKeyword: "Pridať kľúčové slovo",
				deleteKeywordTooltip: "Kliknutím kľúčové slovo odstrániš",
				deleteKeywordQuestion: "Odstrániť kľúčové slovo \"{kw}\"?",
				editKeywords: "Upraviť kľúčové slová",
				resetKeywords: "Obnoviť predvolené",
				confirmReset: "Obnoviť predvolené kľúčové slová?",
				keywordsRestored: "Kľúčové slová obnovené. Znova sa načítava...",
				keywordsModified: "Kľúčové slová boli zmenené, aktuálne sú tieto: ",
				reloading: "Znova sa načítava...",
				currentKeywords: "Aktuálne kľúčové slová (kliknutím na niektoré ho odstrániš):",
				noResults: "Nenašli sa žiadne kampane súvisiace s tvojimi kľúčovými slovami.",
				dropsActive: "Otvorené dropy",
				dropsExpired: "Uzavreté dropy",
				editPrompt: "Kľúčové slová oddelené čiarkou:",
				reload: "Znova načítať dropy",
				resetAlertsHidden: "Obnoviť upozornenia a skryté",
				confirmResetAlertsHidden: "Obnoviť upozornenia a vrátiť do inventára, čo bolo odstránené pomocou ✕? Všetky kampane, ktoré zodpovedajú tvojim kľúčovým slovám, sa znova zobrazia ako nové (🔔).",
				hideExpired: "Skryť v inventári uzavreté/dokončené, automatické vyzdvihovanie dropov",
				hideActive: "Skryť v inventári otvorené",
				removeInventory: "Kliknutím odstrániš z inventára; ak to chceš znova zobraziť, stlač „Obnoviť upozornenia a skryté“",
				changes_detected: "Zistené zmeny",
				viewed: "Zobraziť",
				markAllAsViewed: "Označiť všetky ako zobrazené",
				accept: "OK",
				cancel: "Zrušiť",
				yes: "Áno",
				no: "Nie",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Kopírovať na zdieľanie",
				collapsePanel: "Skryť panel",
				expandPanel: "Zobraziť panel",
				shareCopied: "Skopírované",

				scriptInfoTitle: "Informácie o skripte",
				scriptInfoName: "Názov:",
				scriptInfoVersion: "Verzia:",
				scriptInfoDescription: "Popis:",
				scriptInfoDescriptionText: "Zvýrazní priamo na stránke kampane dropov, ktoré zodpovedajú tvojim kľúčovým slovám: otvorené fialovou, uzavreté červenou. Panel ich vypisuje rozdelené na otvorené a uzavreté, s rozpätím dátumov, kľúčovým slovom, ktoré kampaň našlo, a každou odmenou s počtom hodín, ktorý vyžaduje. Napĺňa sa z vlastného API Twitchu, takže v inventári funguje rovnako bez toho, aby ťa presúval do kampaní, a kým je odpoveď na ceste, mlčí namiesto toho, aby hlásil nulu, ktorú ešte nepozná. Odmeny, ktoré už máš, sú jedna po druhej označené ✓ a prečiarknuté, a odznak, pri ktorom už nič nezostáva, príde o svoj čas. A truhlica, ktorá sa otvára viackrát – napríklad raz denne –, ukazuje, koľkokrát sa už otvorila, „3/6“, podľa toho, ako to počíta Twitch, pretože história zaznamenáva len prvé otvorenie. Čo už máš získané a ešte nevyzdvihnuté, stojí bokom, s 🎁 a bez stlmenia, pretože chýba už len kliknutie, a upozornenie na koniec to tiež započítava. Čo sa čoskoro uzavrie, ide prvé: keď odmene, ktorú ešte nemáš, zostáva menej ako 72 h, jej karta ukáže, koľko času zostáva a koľko ešte musíš sledovať – pod 24 h červenou –, alebo že sa to už nestihne, a rovnaké ⏳ sa objaví aj na karte kampane na stránke. Kľúčové slová sa dajú upravovať: kliknutím na niektoré ho odstrániš, + pridá nové a môžeš ich upraviť hromadne alebo obnoviť predvolené. Kľúčové slovo, ktoré začína na „-“, vylučuje: „-console“ vyradí kampaň, aj keby ju našlo iné kľúčové slovo, a vezme so sebou zvýraznenie, kartu aj upozornenie. A päť filtrov zobrazenia skracujú zoznam otvorených bez toho, aby menili čokoľvek iné (čo ti ešte chýba, čo čoskoro končí, čo máš získané a nevyzdvihnuté, čo sa dá získať za hodinu alebo menej, a čo si vyžaduje odber): kombinujú sa, takže karta musí prejsť všetkými; ukladajú sa a záložka ukazuje, koľko kariet je vidieť z celkového počtu. „☑ Niečo zostáva“ nepočíta to, čo vyžaduje odber: kampaň, v ktorej zostáva len to, nájdeš pod „⭐ S odberom“. Zoznam otvorených sa zoraďuje podľa toho, čo končí najskôr, alebo čo si vyžaduje najmenej času, podľa tvojej voľby; tam sa počíta len čas, takže čo si vyžaduje odber, sa neberie ako lacné, a čo možno získať len odbermi, ide na koniec. A každá otvorená kampaň nesie na svojej vlastnej karte na stránke čas, ktorý ti chýba na získanie všetkého, čo zostáva – jej najdrahšiu odmenu, pretože sledovaný čas sa počíta na kampaň –, takže náklady vidno už pri posúvaní. Ak inventár nepríde – bez neho sa nevie, čo máš, ani koľko času sledovania máš za sebou –, panel to povie namiesto toho, aby mlčal s vypnutými značkami. Ukázanie myšou na prebiehajúci drop prezradí presne, koľko času sledovania zostáva – Twitch dáva len lištu a zaokrúhlené percento –, a povie to vo vlastnom okienku skriptu, v tom istom, ktoré používajú všetky jeho nápovedy, s číslom prepočítaným zakaždým, keď naň ukážeš. V inventári môžeš vidieť podrobnosti dropu (priebeh a zostávajúci čas), odstraňovať položky pomocou ✕ – „Obnoviť upozornenia a skryté“ ich vráti – a zaškrtnúť políčko, ktoré skryje uzavreté/dokončené a zapne automatické vyzdvihovanie. A keď je zaškrtnuté, si na záložke „Všetky kampane“ a je tu niečo získané, ale nevyzdvihnuté, prepne na „Inventár“, vyzdvihne to a vráti sa; raz na drop, aby ťa to, čo sa odtiaľ vyzdvihnúť nedá, nevyťahovalo z kampaní pri každom načítaní. Tlačidlo 🔗 pri každej otvorenej kampani skopíruje jej názov, dátumy, každú odmenu s tým, čo vyžaduje, a odkaz, ktorý ju otvorí na Twitchi: text, nie obrázok, takže sa v ňom dá ďalej vyhľadávať a na odkaz sa dá kliknúť. Kampane, ktoré sa od minula zmenili, označí 🔔 – v paneli aj na samotnej karte –, spolu s počtom čakajúcich a tlačidlom 👁️, ktoré ťa navyše prenesie ku kampani. A kliknutie na kartu v paneli ťa prenesie k jej kampani na stránke – z inej stránky, napríklad z inventára, najprv cez zobrazenie kampaní –, a po príchode sa panel vráti na tú kartu a na niekoľko sekúnd ju zvýrazní farbou jej sekcie, aby ti nezmizla z očí. A názov kampane v inventári robí to isté čo jej karta: namiesto odkazu Twitchu, ktorý otvorí zoznam úplne hore, ťa dovedie priamo ku kampani a zvýrazní jej kartu. A kampaň, ktorá sa skončila skôr, než sa ti ju podarilo dokončiť, tiež zmizne z inventára – zisťuje sa podľa jej vlastného id, keď ju panel už nevypisuje –, pokiaľ v nej nezostalo tlačidlo na vyzdvihnutie alebo „Prepojiť“. A to, čo už máš získané a len čaká, kým prepojíš herný účet – Twitch tam namiesto „Vyzdvihnúť“ dáva „Prepojiť“ –, sa nikdy neskryje: nie je to vyzdvihnuté a políčko to za teba vyzdvihnúť nemôže. Odkaz „zúčastnený kanál naživo“ už nemieri na štítok dropov, ale na samotnú kampaň, a je tučne, aby bolo vidno, ktorý sa zmenil: kde má kampaň zoznam kanálov, kliknutie ho otvorí v okienku – s Ctrl sa otvorí obvyklý odkaz –, a kde sa zúčastňuje celá kategória, povie to nápoveda. A kampane odmien, ktoré odkazujú len na svoju kategóriu, dostanú to isté. Po ukázaní na odkaz nápoveda povie, koľko kanálov zoznam obsahuje, a v tom okienku má každý kanál svoju fotku a značku, či vysiela naživo – fialovú s počtom divákov, sivú, ak nevysiela hru kampane, otáznik, ak sa to nepodarilo zistiť –, a zoznam sa zoraďuje sám: najprv tí, čo vysielajú, od najviac po najmenej divákov, a potom ostatní abecedne; kým je okienko otvorené, každú minútu sa znova overuje. Značky bežia len pri otvorených kampaniach: pri nadchádzajúcej alebo uzavretej okienko ukáže zoznam s fotkami v poradí kampane, bez značiek a bez opakovaných dopytov. Pri kampaniach odmien, ktoré zoznam nemajú, nápoveda povie, že ho Twitch nezverejňuje. A kliknutie na odkaz, ktorý skript prepísal, ho otvorí v novej záložke aj s kampaňou. A kanály, ktoré menuje samotná stránka – „Prejdi na zúčastnený sa živý kanál , medzi ktoré patrí…“ a tie v inventári –, sa tiež otvárajú v novej záložke, aby zoznam dropov zostal tam, kde bol. A v okne „Využiť ponuku“ pri odmene, ktorá sa doručuje ako kód, skopíruje tlačidlo „Kopírovať“ medzi kódom a „Využiť“ celý kód do schránky (pole ho skracuje); zobrazí sa len vtedy, keď okno kód naozaj obsahuje.",
				scriptInfoAuthor: "Autor:",
				scriptInfoLanguages: "Jazyky:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Súkromie:",
				scriptInfoPrivacyText: "Tvoje kľúčové slová a nastavenia sa ukladajú len v tvojom prehliadači. Dopyty na dropy idú na gql.twitch.tv s tvojou vlastnou reláciou (token sa nikdy neukladá na disk); ak to zlyhá, použije sa verejné API dropsalerts.com, ktoré dostane len požiadavku bez akýchkoľvek tvojich údajov. Autorovi skriptu sa nič neposiela.",

				readingApiDrops: "Načítavajú sa zmeny dropov z GQL/API...",
				timeRemaining: "Zostávajúci čas",
				progress: "Priebeh",
				rewards: "Odmeny",
				minutesShort: "min",
				dropDetails: "Podrobnosti dropu",
				participatingChannels: "Zúčastnené kanály",
				participatingChannelsHint: "Sleduj ktorýkoľvek z týchto kanálov a získaj odmeny tejto kampane.",
				seeAllChannels: "Zobraziť všetky zúčastnené kanály ({n})",
				liveBadgeOffline: "Nevysiela",
				liveTipLive: "Naživo · diváci: {n}",
				liveTipOffline: "Nevysiela hru tejto kampane",
				liveTipUnknown: "Nepodarilo sa zistiť, či vysiela naživo",
				liveTipChecking: "Zisťuje sa, či vysiela naživo…",
				whoIsLiveNow: "Pozrieť, kto práve vysiela naživo",
				wholeCategoryChannels: "Na tejto kampani sa zúčastňuje celá kategória, nie zoznam kanálov.",
				rewardCampaignNoList: "Twitch pri tejto kampani odmien nezverejňuje zoznam kanálov: odkaz vedie na tých, čo v kategórii práve vysielajú naživo.",
				copyCode: "Kopírovať",
				copyCodeDone: "Skopírované!",
				copyCodeFailed: "Nepodarilo sa",
				earnedUnclaimed: "získané, treba vyzdvihnúť",
				urgentUnclaimed: "na vyzdvihnutie",
				filterPending: "Niečo zostáva",
				filterSoon: "Čoskoro končí",
				filterUnclaimed: "Nevyzdvihnuté",
				filterQuick: "Stupeň ≤ 1 h",
				filterSubs: "S odberom",
				filterBarHint: "Filtruje len záložku otvorených. Filtre sa kombinujú: karta musí prejsť všetkými.",
				noResultsFiltered: "Aktívnym filtrom nič nevyhovuje.",
				clearFilters: "Zrušiť filtre",
				negativeKeywordHint: "na vylúčenie napíš -slovo",
				sortLabel: "Poradie:",
				sortUrgent: "Čo skôr končí",
				sortCheapest: "Najlacnejšie",
				sortCheapestHint: "Zoraďuje podľa toho, čo si vyžaduje najmenej času sledovania na získanie niečoho. Počíta sa len čas: čo si vyžaduje odber, sa neberie ako lacné, a čo možno získať len odbermi, ide na koniec. ⏱ na karte je iný údaj: koľko stojí získať všetko.",
				remainingToFinish: "koľko ti chýba na získanie všetkého odtiaľto",
				noInventoryData: "Bez inventára: nevie sa, čo máš vyzdvihnuté, ani koľko času sledovania máš za sebou.",
				noApiData: "Žiadne údaje: dropy sa nepodarilo načítať z Twitchu ani z verejného API. Neznamená to, že nie sú žiadne kampane; skús stránku znova načítať o pár minút.",
				noNotifications: "Žiadne upozornenia",
				urgentClosesIn: "končí o",
				urgentNeed: "chýba ti",
				urgentMinimum: "minimálne",
				urgentNoTime: "čas nestačí",
				claimedInventoryTitle: "Vyzdvihnuté",
				subShort: "sub",
				subsRequirement: "Odomyká sa odbermi, nie sledovaním"
			},
			el: {

				addKeyword: "Προσθήκη λέξης-κλειδιού",
				deleteKeywordTooltip: "Κάνε κλικ για να διαγράψεις τη λέξη-κλειδί",
				deleteKeywordQuestion: "Να διαγραφεί η λέξη-κλειδί \"{kw}\";",
				editKeywords: "Επεξεργασία λέξεων-κλειδιών",
				resetKeywords: "Επαναφορά προεπιλογών",
				confirmReset: "Να γίνει επαναφορά των προεπιλεγμένων λέξεων-κλειδιών;",
				keywordsRestored: "Οι λέξεις-κλειδιά επανήλθαν. Επαναφόρτωση...",
				keywordsModified: "Οι λέξεις-κλειδιά τροποποιήθηκαν. Οι τρέχουσες είναι: ",
				reloading: "Επαναφόρτωση...",
				currentKeywords: "Τρέχουσες λέξεις-κλειδιά (κάνε κλικ σε μία για να τη διαγράψεις):",
				noResults: "Δεν βρέθηκαν καμπάνιες που να ταιριάζουν με τις λέξεις-κλειδιά σου.",
				dropsActive: "Ανοιχτά drops",
				dropsExpired: "Κλειστά drops",
				editPrompt: "Λέξεις-κλειδιά χωρισμένες με κόμμα:",
				reload: "Επαναφόρτωση drops",
				resetAlertsHidden: "Επαναφορά ειδοποιήσεων και κρυμμένων",
				confirmResetAlertsHidden: "Να γίνει επαναφορά των ειδοποιήσεων και να επιστρέψουν στη Συλλογή όσα απέρριψες με το ✕; Όλες οι καμπάνιες που ταιριάζουν με τις λέξεις-κλειδιά σου θα εμφανιστούν ξανά ως νέες (🔔).",
				hideExpired: "Απόκρυψη κλειστών/ολοκληρωμένων από τη Συλλογή, αυτόματη διεκδίκηση drops",
				hideActive: "Απόκρυψη ανοιχτών από τη Συλλογή",
				removeInventory: "Κάνε κλικ για αφαίρεση από τη Συλλογή· για να εμφανιστεί ξανά, πάτησε «Επαναφορά ειδοποιήσεων και κρυμμένων»",
				changes_detected: "Εντοπίστηκαν αλλαγές",
				viewed: "Εμφάνιση",
				markAllAsViewed: "Σήμανση όλων ως ειδωμένων",
				accept: "Αποδοχή",
				cancel: "Ακύρωση",
				yes: "Ναι",
				no: "Όχι",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Αντιγραφή για κοινοποίηση",
				collapsePanel: "Απόκρυψη του πάνελ",
				expandPanel: "Εμφάνιση του πάνελ",
				shareCopied: "Αντιγράφηκε",

				scriptInfoTitle: "Πληροφορίες για το script",
				scriptInfoName: "Όνομα:",
				scriptInfoVersion: "Έκδοση:",
				scriptInfoDescription: "Περιγραφή:",
				scriptInfoDescriptionText: "Επισημαίνει πάνω στην ίδια τη σελίδα τις καμπάνιες drops που ταιριάζουν με τις λέξεις-κλειδιά σου: με μωβ τις ανοιχτές, με κόκκινο τις κλειστές. Το πάνελ τις παραθέτει χωρισμένες σε ανοιχτές και κλειστές, με το διάστημα ημερομηνιών, τη λέξη-κλειδί που βρήκε την καθεμιά και κάθε ανταμοιβή με τις ώρες που ζητά. Τροφοδοτείται από το ίδιο το API του Twitch, οπότε λειτουργεί το ίδιο και στη Συλλογή χωρίς να σε στέλνει στις καμπάνιες, και όσο η απάντηση είναι ακόμη στον δρόμο σωπαίνει, αντί να ανακοινώνει ένα μηδέν που δεν το ξέρει ακόμη. Οι ανταμοιβές που έχεις ήδη παίρνουν ✓ και μια γραμμή από πάνω, μία μία, και ένα σήμα χωρίς τίποτα σε εκκρεμότητα δεν δείχνει πια τον χρόνο του. Και ένα σεντούκι που ανοίγει πολλές φορές —ένα τη μέρα, για παράδειγμα— λέει πόσα έχει δώσει, «3/6», όπως τα μετρά το Twitch, γιατί το ιστορικό καταγράφει μόνο το πρώτο. Ό,τι έχεις ήδη κερδίσει και δεν έχεις παραλάβει μπαίνει χωριστά, με 🎁 και χωρίς να θαμπώνει, γιατί του λείπει μόνο ένα κλικ, και η ειδοποίηση κλεισίματος το μετρά κι αυτό. Ό,τι πρόκειται να κλείσει μπαίνει πρώτο: όταν σε μια ανταμοιβή που δεν έχεις ακόμη τελειώνει ο χρόνος σε λιγότερο από 72 ώρες, η κάρτα της λέει πόσος χρόνος μένει και πόσο σου λείπει να δεις —με κόκκινο κάτω από 24 ώρες— ή ότι δεν φτάνει πια ο χρόνος, και το ίδιο ⏳ εμφανίζεται στην κάρτα της καμπάνιας στη σελίδα. Επεξεργάσιμες λέξεις-κλειδιά: κλικ σε μία για να τη διαγράψεις, + για να προσθέσεις, μαζική επεξεργασία ή επαναφορά των προεπιλεγμένων. Μια λέξη-κλειδί που αρχίζει με «-» αποκλείει: η «-console» αφήνει έξω την καμπάνια ακόμη κι αν την είχε βρει άλλη λέξη-κλειδί, και παίρνει μαζί της την επισήμανση, την κάρτα και την ειδοποίηση. Και πέντε φίλτρα προβολής περιορίζουν τη λίστα των ανοιχτών χωρίς να αγγίζουν τίποτε άλλο —ό,τι σου λείπει ακόμη, ό,τι κλείνει σύντομα, ό,τι έχεις κερδίσει και δεν έχεις παραλάβει, ό,τι αποκτάται σε μία ώρα ή λιγότερο, και ό,τι ζητά συνδρομή—: συνδυάζονται, οπότε μια κάρτα πρέπει να τα περνά όλα· μένουν αποθηκευμένα, και η καρτέλα λέει πόσες κάρτες φαίνονται από πόσες υπάρχουν. Το «☑ Κάτι εκκρεμεί» δεν μετρά ό,τι ζητά συνδρομή: μια καμπάνια που της έχει μείνει μόνο αυτό εμφανίζεται με το «⭐ Με συνδρομή». Η λίστα των ανοιχτών ταξινομείται κατά ό,τι κλείνει νωρίτερα ή κατά ό,τι σου ζητά τον λιγότερο χρόνο, όπως προτιμάς· εκεί μετράει μόνο ο χρόνος, οπότε ό,τι ζητά συνδρομή δεν περνά για φθηνό, και ό,τι αποκτάται μόνο με συνδρομές πηγαίνει στο τέλος. Και κάθε ανοιχτή καμπάνια έχει στη δική της κάρτα στη σελίδα τον χρόνο που σου λείπει για να πάρεις ό,τι απομένει —την πιο ακριβή της ανταμοιβή, γιατί ο χρόνος παρακολούθησης μετρά ανά καμπάνια—, ώστε το κόστος να φαίνεται καθώς κάνεις κύλιση. Αν τα δεδομένα της Συλλογής δεν φτάσουν —χωρίς αυτά δεν φαίνεται τι έχεις ούτε πόσο έχεις δει—, το πάνελ το λέει αντί να μένει σιωπηλό με σβηστές τις ενδείξεις. Αν περάσεις τον δείκτη πάνω από ένα drop σε εξέλιξη, σου λέει ακριβώς πόσος χρόνος παρακολούθησης λείπει —το Twitch δίνει μόνο μια μπάρα και ένα στρογγυλεμένο ποσοστό—, και το λέει στο πλαίσιο του ίδιου του script, αυτό που χρησιμοποιούν όλες οι υποδείξεις του, με τον αριθμό να υπολογίζεται ξανά κάθε φορά που περνάς τον δείκτη από πάνω. Στη Συλλογή μπορείς να δεις τις λεπτομέρειες ενός drop (πρόοδο και χρόνο που απομένει), να απορρίψεις καταχωρίσεις με το ✕ —η «Επαναφορά ειδοποιήσεων και κρυμμένων» τις φέρνει πίσω— και να τσεκάρεις ένα κουτάκι που κρύβει τα κλειστά/ολοκληρωμένα και ενεργοποιεί την αυτόματη διεκδίκηση. Και με το κουτάκι τσεκαρισμένο, αν είσαι στην καρτέλα «Όλες οι καμπάνιες» και υπάρχει κάτι κερδισμένο χωρίς διεκδίκηση, περνά στην καρτέλα «Συλλογή», το διεκδικεί και επιστρέφει· μία φορά ανά drop, ώστε ό,τι δεν μπορεί να παραληφθεί από εκεί να μη σε βγάζει από τις καμπάνιες σε κάθε επαναφόρτωση. Ένα 🔗 σε κάθε ανοιχτή καμπάνια αντιγράφει το όνομά της, τις ημερομηνίες της, κάθε ανταμοιβή με ό,τι ζητά και έναν σύνδεσμο που την ανοίγει στο Twitch: κείμενο και όχι εικόνα, οπότε μένει αναζητήσιμο και ο σύνδεσμος ανοίγει με κλικ. Σημαδεύει με 🔔 —στο πάνελ και στην ίδια την κάρτα— τις καμπάνιες που άλλαξαν από την τελευταία φορά, με μετρητή εκκρεμοτήτων και ένα κουμπί 👁️ που επιπλέον σε πηγαίνει στην καμπάνια. Και αν πατήσεις μια κάρτα του πάνελ, σε πηγαίνει στην καμπάνια της στη σελίδα —από άλλη σελίδα, όπως η Συλλογή, περνώντας πρώτα στην προβολή καμπανιών—, και μόλις φτάσεις το πάνελ επιστρέφει σε εκείνη την κάρτα και την τονίζει για λίγα δευτερόλεπτα με το χρώμα της ενότητάς της, για να μην τη χάσεις από τα μάτια σου. Και το όνομα μιας καμπάνιας στη Συλλογή κάνει ό,τι και η κάρτα της: αντί για τον σύνδεσμο του Twitch, που ανοίγει τη λίστα από την κορυφή, σε αφήνει μπροστά στην καμπάνια με την κάρτα της τονισμένη. Και η καμπάνια που έκλεισε χωρίς να προλάβεις να την ολοκληρώσεις εξαφανίζεται κι αυτή από τη Συλλογή —ελέγχεται με το δικό της id όταν το πάνελ έχει πάψει πια να την εμφανίζει—, εκτός αν έχει ακόμη μέσα κουμπί διεκδίκησης ή «Σύνδεση». Και ό,τι έχεις ήδη κερδίσει και περιμένει μόνο να συνδέσεις τον λογαριασμό του παιχνιδιού —το Twitch βάζει «Σύνδεση» εκεί που θα ήταν η «Διεκδίκηση»— δεν κρύβεται ποτέ: δεν έχει παραληφθεί, και το κουτάκι δεν μπορεί να το παραλάβει για σένα. Ο σύνδεσμος «κανάλι σε ζωντανή μετάδοση που συμμετέχει» δεν δείχνει πια στην ετικέτα των drops αλλά στην ίδια την καμπάνια, με έντονα γράμματα για να φαίνεται ποιος άλλαξε: όπου η καμπάνια έχει λίστα καναλιών, το κλικ την ανοίγει σε ένα πλαίσιο —με ctrl ανοίγει ο συνηθισμένος σύνδεσμος—, και όπου συμμετέχει όλη η κατηγορία το λέει η υπόδειξη. Και οι καμπάνιες ανταμοιβών που παραπέμπουν σκέτα στην κατηγορία τους παίρνουν το ίδιο. Όταν περνάς τον δείκτη πάνω από τον σύνδεσμο, μια υπόδειξη λέει πόσα κανάλια έχει η λίστα, και σε εκείνο το πλαίσιο κάθε κανάλι έχει τη φωτογραφία του και μια ένδειξη για το αν μεταδίδει ζωντανά —μωβ με τους θεατές του, γκρι αν δεν μεταδίδει το παιχνίδι της καμπάνιας, ένα ερωτηματικό αν δεν ήταν δυνατό να διαπιστωθεί—, και η λίστα ταξινομείται μόνη της: πρώτα όσα μεταδίδουν, από τους περισσότερους προς τους λιγότερους θεατές, και μετά τα υπόλοιπα αλφαβητικά· ελέγχεται ξανά κάθε λεπτό όσο το πλαίσιο μένει ανοιχτό. Οι ενδείξεις λειτουργούν μόνο σε ανοιχτές καμπάνιες: σε μια επερχόμενη ή κλειστή, το πλαίσιο δείχνει τη λίστα με τις φωτογραφίες, με τη σειρά της καμπάνιας, χωρίς ενδείξεις και χωρίς νέους ελέγχους. Στις καμπάνιες ανταμοιβών, που δεν έχουν λίστα, η υπόδειξη λέει ότι το Twitch δεν τη δημοσιεύει. Και το κλικ σε σύνδεσμο που ξανάγραψε το script τον ανοίγει σε νέα καρτέλα, μαζί με την καμπάνια. Και τα κανάλια που αναφέρει η ίδια η σελίδα —«Πήγαινε σε ένα κανάλι σε ζωντανή μετάδοση που συμμετέχει, όπως το…» και εκείνα της Συλλογής— ανοίγουν κι αυτά σε νέα καρτέλα, ώστε η λίστα των drops να μένει εκεί που την άφησες. Και στο παράθυρο «Απόκτηση προσφοράς» μιας ανταμοιβής που δίνεται ως κωδικός, ένα κουμπί «Αντιγραφή» ανάμεσα στον κωδικό και στην «Εξαργύρωση» τον αντιγράφει ολόκληρο στο πρόχειρο —το πεδίο τον κόβει—· εμφανίζεται μόνο αν το παράθυρο έχει κωδικό.",
				scriptInfoAuthor: "Δημιουργός:",
				scriptInfoLanguages: "Γλώσσες:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Απόρρητο:",
				scriptInfoPrivacyText: "Οι λέξεις-κλειδιά και οι ρυθμίσεις σου αποθηκεύονται μόνο στο πρόγραμμα περιήγησής σου. Τα ερωτήματα για τα drops πηγαίνουν στο gql.twitch.tv με τη δική σου συνεδρία (το token δεν αποθηκεύεται ποτέ στον δίσκο)· αν αυτό αποτύχει, χρησιμοποιείται το δημόσιο API dropsalerts.com, που λαμβάνει μόνο ένα αίτημα χωρίς δικά σου δεδομένα. Δεν αποστέλλεται τίποτα στον δημιουργό του script.",

				readingApiDrops: "Ανάγνωση αλλαγών στα drops από GQL/API...",
				timeRemaining: "Χρόνος που απομένει",
				progress: "Πρόοδος",
				rewards: "Ανταμοιβές",
				minutesShort: "λεπ.",
				dropDetails: "Λεπτομέρειες του drop",
				participatingChannels: "Κανάλια που συμμετέχουν",
				participatingChannelsHint: "Παρακολούθησε οποιοδήποτε από αυτά τα κανάλια για να κερδίσεις τις ανταμοιβές αυτής της καμπάνιας.",
				seeAllChannels: "Δες και τα {n} κανάλια που συμμετέχουν",
				liveBadgeOffline: "Εκτός σύνδεσης",
				liveTipLive: "Ζωντανά · {n} θεατές",
				liveTipOffline: "Δεν μεταδίδει το παιχνίδι αυτής της καμπάνιας",
				liveTipUnknown: "Δεν ήταν δυνατό να διαπιστωθεί αν μεταδίδει ζωντανά",
				liveTipChecking: "Έλεγχος αν μεταδίδει ζωντανά…",
				whoIsLiveNow: "Δες ποιος μεταδίδει ζωντανά τώρα",
				wholeCategoryChannels: "Σε αυτή την καμπάνια συμμετέχει όλη η κατηγορία, όχι μια λίστα καναλιών.",
				rewardCampaignNoList: "Το Twitch δεν δημοσιεύει τη λίστα καναλιών αυτής της καμπάνιας ανταμοιβών: ο σύνδεσμος οδηγεί σε όσους μεταδίδουν ζωντανά στην κατηγορία.",
				copyCode: "Αντιγραφή",
				copyCodeDone: "Αντιγράφηκε!",
				copyCodeFailed: "Απέτυχε",
				earnedUnclaimed: "κερδισμένο, μένει η διεκδίκηση",
				urgentUnclaimed: "αδιεκδίκητα",
				filterPending: "Κάτι εκκρεμεί",
				filterSoon: "Κλείνει σύντομα",
				filterUnclaimed: "Αδιεκδίκητα",
				filterQuick: "Στάδιο ≤ 1 ώρα",
				filterSubs: "Με συνδρομή",
				filterBarHint: "Φιλτράρει μόνο την καρτέλα των ανοιχτών. Τα φίλτρα συνδυάζονται: μια κάρτα πρέπει να τα περνά όλα.",
				noResultsFiltered: "Τίποτα δεν περνά τα ενεργά φίλτρα.",
				clearFilters: "Καθαρισμός φίλτρων",
				negativeKeywordHint: "γράψε -λέξη για να την εξαιρέσεις",
				sortLabel: "Ταξινόμηση:",
				sortUrgent: "Ό,τι κλείνει νωρίτερα",
				sortCheapest: "Το πιο φθηνό",
				sortCheapestHint: "Ταξινομεί με βάση ό,τι ζητά τον λιγότερο χρόνο παρακολούθησης για να πάρεις κάτι. Μετράει μόνο ο χρόνος: ό,τι ζητά συνδρομή δεν περνά για φθηνό, και ό,τι αποκτάται μόνο με συνδρομές πηγαίνει στο τέλος. Το ⏱ της κάρτας είναι άλλος υπολογισμός: πόσο κοστίζει να τα πάρεις όλα.",
				remainingToFinish: "όσο σου λείπει για να τα πάρεις όλα από εδώ",
				noInventoryData: "Χωρίς δεδομένα Συλλογής: δεν είναι γνωστό τι έχεις διεκδικήσει ούτε πόσο έχεις παρακολουθήσει.",
				noApiData: "Χωρίς δεδομένα: δεν ήταν δυνατή η ανάγνωση των drops ούτε από το Twitch ούτε από το δημόσιο API. Δεν σημαίνει ότι δεν υπάρχουν καμπάνιες· δοκίμασε να επαναφορτώσεις σε λίγα λεπτά.",
				noNotifications: "Καμία ειδοποίηση",
				urgentClosesIn: "κλείνει σε",
				urgentNeed: "σου λείπουν",
				urgentMinimum: "το ελάχιστο",
				urgentNoTime: "δεν φτάνει ο χρόνος",
				claimedInventoryTitle: "Διεκδικημένα",
				subShort: "sub",
				subsRequirement: "Ξεκλειδώνεται με συνδρομές, όχι με παρακολούθηση"
			},
			bg: {

				addKeyword: "Добавяне на ключова дума",
				deleteKeywordTooltip: "Щракнете, за да изтриете ключовата дума",
				deleteKeywordQuestion: "Да се изтрие ли ключовата дума \"{kw}\"?",
				editKeywords: "Редактиране на ключовите думи",
				resetKeywords: "Възстановяване на стандартните",
				confirmReset: "Да се възстановят ли стандартните ключови думи?",
				keywordsRestored: "Ключовите думи са възстановени. Презареждане...",
				keywordsModified: "Ключовите думи са променени. Ето текущите: ",
				reloading: "Презареждане...",
				currentKeywords: "Текущи ключови думи (щракнете върху някоя, за да я изтриете):",
				noResults: "Не са намерени кампании, свързани с ключовите ви думи.",
				dropsActive: "Отворени дропове",
				dropsExpired: "Затворени дропове",
				editPrompt: "Ключови думи, разделени със запетая:",
				reload: "Презареждане на дроповете",
				resetAlertsHidden: "Нулиране на известията и скритите",
				confirmResetAlertsHidden: "Да се нулират ли известията и да се върне в инвентара отхвърленото с ✕? Всички кампании, които съвпадат с ключовите ви думи, ще се появят отново като нови (🔔).",
				hideExpired: "Скриване на затворените/завършените от инвентара, автоматично заявяване на дроповете",
				hideActive: "Скриване на отворените от инвентара",
				removeInventory: "Щракнете, за да премахнете от инвентара; за да се покаже отново, натиснете „Нулиране на известията и скритите“",
				changes_detected: "Открити са промени",
				viewed: "Показване",
				markAllAsViewed: "Маркиране на всички като видени",
				accept: "Приемане",
				cancel: "Отказ",
				yes: "Да",
				no: "Не",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Копиране за споделяне",
				collapsePanel: "Скриване на панела",
				expandPanel: "Показване на панела",
				shareCopied: "Копирано",

				scriptInfoTitle: "Информация за скрипта",
				scriptInfoName: "Име:",
				scriptInfoVersion: "Версия:",
				scriptInfoDescription: "Описание:",
				scriptInfoDescriptionText: "Откроява на самата страница кампаниите с дропове, които съвпадат с ключовите ви думи: в лилаво отворените, в червено затворените. Панелът ги изброява, разделени на отворени и затворени, с периода от дати, ключовата дума, която е намерила всяка от тях, и всяка награда с часовете, които изисква. Попълва се от собствения API на Twitch, така че работи по същия начин и в инвентара, без да ви изпраща към кампаниите, а докато отговорът е на път, мълчи, вместо да обявява нула, която още не знае. Наградите, които вече имате, са с ✓ и задраскани, една по една, а значката, при която няма нищо оставащо, остава без своето време. А сандък, който се отваря няколко пъти —например по веднъж на ден—, показва колко пъти е отворен досега, „3/6“, както ги брои Twitch, защото историята записва само първия път. Това, което вече сте спечелили, но не сте прибрали, стои отделно, с 🎁 и без затъмняване, защото му остава само едно щракване, а предупреждението за затваряне също го брои. Това, което скоро затваря, излиза първо: когато на награда, която още нямате, времето ѝ изтича след по-малко от 72 часа, картата ѝ показва колко остава и колко още трябва да гледате —в червено под 24 часа— или че времето вече не стига, и същият ⏳ се появява върху картата на кампанията на страницата. Ключовите думи се редактират: щракване върху някоя я изтрива, + добавя, можете да ги редактирате наведнъж или да възстановите стандартните. Ключова дума, която започва с „-“, изключва: „-console“ оставя кампанията настрана, дори ако друга ключова дума я е намерила, и отнася със себе си открояването, картата и предупреждението. А пет филтъра за изглед стесняват списъка с отворените, без да пипат нищо друго —какво още ви остава, какво затваря скоро, какво сте спечелили и не сте прибрали, какво се взема за час или по-малко, и какво изисква абонамент—: комбинират се, така че една карта трябва да отговаря на всички; запомнят се, а разделът показва колко карти се виждат от колко общо. „☑ Нещо остава“ не брои това, което изисква абонамент: кампания, на която е останало само то, се вижда с „⭐ С абонамент“. Списъкът с отворените се подрежда по това, което затваря първо, или по това, което изисква най-малко време, по ваш избор; там се брои само времето, така че това, което изисква абонамент, не минава за евтино, а това, което се взема само с абонаменти, отива накрая. И всяка отворена кампания показва на собствената си карта на страницата времето, което ви остава, за да вземете всичко останало —най-скъпата ѝ награда, защото изгледаното време се брои за кампанията—, така че цената се вижда, докато превъртате. Ако инвентарът не пристигне —без него не се знае какво имате, нито колко сте изгледали—, панелът го казва, вместо да мълчи с изгасени маркировки. Задържането на мишката върху дроп в ход показва точно колко време за гледане остава —Twitch дава само лента и закръглен процент—, и го показва в собственото прозорче на скрипта, същото, което използват всичките му подсказки, като числото се преизчислява всеки път, когато посочите дропа. В инвентара можете да видите подробностите за даден дроп (напредък и оставащо време), да премахвате записи с ✕ —„Нулиране на известията и скритите“ ги връща— и да отметнете квадратче, което скрива затвореното/завършеното и включва автоматичното заявяване. А когато то е отметнато, ако сте в раздела „Всички кампании“ и има нещо спечелено, но незаявено, скриптът преминава към раздела „Инвентар“, заявява го и се връща; веднъж на дроп, за да не ви изважда от кампаниите при всяко презареждане това, което не може да се прибере оттам. Бутонът 🔗 на всяка отворена кампания копира името ѝ, датите ѝ, всяка награда с това, което изисква, и връзка, която я отваря в Twitch: текст, а не изображение, така че по него още може да се търси, а връзката се натиска. Отбелязва с 🔔 —в панела и на самата карта— кампаниите, които са се променили от последния път, с брояч на непрегледаните и бутон 👁️, който освен това ви отвежда до кампанията. А щракването върху карта от панела ви отвежда до нейната кампания на страницата —от друга страница, например от инвентара, като първо преминава към изгледа на кампаниите—, а при пристигането панелът се връща към тази карта и я откроява за няколко секунди с цвета на нейния раздел, за да не я изгубите от поглед. А името на кампания в инвентара прави същото като картата ѝ: вместо връзката на Twitch, която отваря списъка най-отгоре, ви оставя точно пред кампанията с откроена карта. А кампанията, която е затворила, без да сте успели да я завършите, също изчезва от инвентара —за нея се пита по собствения ѝ id, когато панелът вече е спрял да я показва—, освен ако вътре не ѝ е останал бутон за заявяване или „Свързване“. А това, което вече сте спечелили и чака само да свържете акаунта си в играта —Twitch слага „Свързване“ там, където би стояло „Заявяване“—, никога не се скрива: не е прибрано и квадратчето не може да го прибере вместо вас. Връзката „участващ канал на живо“ вече не сочи към етикета за дропове, а към самата кампания, с удебелен шрифт, за да се вижда коя се е променила: където кампанията има списък с канали, щракването го отваря в прозорче —с ctrl се отваря обичайната връзка—, а където участва цялата категория, подсказката го казва. Същото получават и кампаниите за награди, които водят просто към категорията си. При посочване на връзката подсказка казва колко канала има в списъка, а в това прозорче всеки канал е със снимката си и знак дали е на живо —лилав с броя на зрителите, сив, ако не излъчва играта на кампанията, въпросителен знак, ако не е могло да се разбере—, и списъкът се подрежда сам: първо тези, които излъчват, от най-много към най-малко зрители, а след това останалите по азбучен ред; проверява се отново всяка минута, докато прозорчето е отворено. Знаците работят само при отворени кампании: при предстояща или затворена прозорчето показва списъка със снимките, в реда на кампанията, без знаци и без повторни проверки. При кампаниите за награди, които нямат списък, подсказката казва, че Twitch не го публикува. А щракването върху връзка, която скриптът е пренаписал, я отваря в нов раздел, заедно с кампанията. А каналите, които самата страница назовава —„Посетете участващ канал на живо, включително…“ и тези от инвентара—, също се отварят в нов раздел, за да остане списъкът с дропове там, където сте го оставили. А в прозореца „Поискайте оферта“ на награда, която се дава като код, бутонът „Копиране“ между кода и „Получаване“ го копира целия в клипборда —полето го съкращава—; появява се само ако прозорецът съдържа код.",
				scriptInfoAuthor: "Автор:",
				scriptInfoLanguages: "Езици:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Поверителност:",
				scriptInfoPrivacyText: "Ключовите ви думи и настройките се пазят само във вашия браузър. Заявките за дропове отиват към gql.twitch.tv с вашата собствена сесия (токенът никога не се записва на диска); ако това не успее, се използва публичният API dropsalerts.com, който получава само една заявка без ваши данни. Нищо не се изпраща на автора на скрипта.",

				readingApiDrops: "Четене на промените в дроповете от GQL/API...",
				timeRemaining: "Оставащо време",
				progress: "Напредък",
				rewards: "Награди",
				minutesShort: "мин",
				dropDetails: "Подробности за дропа",
				participatingChannels: "Участващи канали",
				participatingChannelsHint: "Гледайте който и да е от тези канали, за да получите наградите от тази кампания.",
				seeAllChannels: "Вижте всички {n} участващи канала",
				liveBadgeOffline: "Офлайн",
				liveTipLive: "На живо · {n} зрители",
				liveTipOffline: "Не излъчва играта на тази кампания",
				liveTipUnknown: "Не можа да се разбере дали е на живо",
				liveTipChecking: "Проверява се дали е на живо…",
				whoIsLiveNow: "Вижте кой е на живо сега",
				wholeCategoryChannels: "В тази кампания участва цялата категория, а не списък с канали.",
				rewardCampaignNoList: "Twitch не публикува списъка с канали на тази кампания за награди: връзката води към тези, които са на живо в категорията.",
				copyCode: "Копиране",
				copyCodeDone: "Копирано!",
				copyCodeFailed: "Неуспешно",
				earnedUnclaimed: "спечелено, още не е заявено",
				urgentUnclaimed: "незаявени",
				filterPending: "Нещо остава",
				filterSoon: "Затваря скоро",
				filterUnclaimed: "Незаявени",
				filterQuick: "Етап ≤ 1 ч",
				filterSubs: "С абонамент",
				filterBarHint: "Филтрира само раздела с отворените. Филтрите се комбинират: една карта трябва да отговаря на всички.",
				noResultsFiltered: "Нищо не минава през активните филтри.",
				clearFilters: "Изчистване на филтрите",
				negativeKeywordHint: "напишете -дума, за да изключите",
				sortLabel: "Подреждане:",
				sortUrgent: "Което затваря първо",
				sortCheapest: "Най-евтиното",
				sortCheapestHint: "Подрежда според това, което изисква най-малко време за гледане, за да получите нещо. Брои се само времето: това, което изисква абонамент, не минава за евтино, а това, което се взема само с абонаменти, отива накрая. ⏱ на картата е друга сметка: колко струва да вземете всичко.",
				remainingToFinish: "колкото ви остава, за да вземете всичко оттук",
				noInventoryData: "Няма инвентар: не се знае какво сте заявили, нито колко сте гледали.",
				noApiData: "Няма данни: дроповете не можаха да бъдат прочетени нито от Twitch, нито от публичния API. Това не значи, че няма кампании; опитайте да презаредите след няколко минути.",
				noNotifications: "Няма известия",
				urgentClosesIn: "затваря след",
				urgentNeed: "остават ви",
				urgentMinimum: "минимум",
				urgentNoTime: "не стига времето",
				claimedInventoryTitle: "Заявени",
				subShort: "абонамент",
				subsRequirement: "Отключва се с абонаменти, не с гледане"
			},
			uk: {

				addKeyword: "Додати ключове слово",
				deleteKeywordTooltip: "Натисни, щоб видалити ключове слово",
				deleteKeywordQuestion: "Видалити ключове слово \"{kw}\"?",
				editKeywords: "Редагувати ключові слова",
				resetKeywords: "Відновити типові",
				confirmReset: "Відновити типові ключові слова?",
				keywordsRestored: "Ключові слова відновлено. Перезавантаження...",
				keywordsModified: "Ключові слова змінено. Ось поточні: ",
				reloading: "Перезавантаження...",
				currentKeywords: "Поточні ключові слова (натисни на одне, щоб видалити):",
				noResults: "Не знайдено кампаній, пов’язаних із твоїми ключовими словами.",
				dropsActive: "Відкриті дропи",
				dropsExpired: "Закриті дропи",
				editPrompt: "Ключові слова через кому:",
				reload: "Перезавантажити дропи",
				resetAlertsHidden: "Скинути сповіщення й приховане",
				confirmResetAlertsHidden: "Скинути сповіщення й повернути в інвентар те, що прибрано через ✕? Усі кампанії, що збігаються з твоїми ключовими словами, знову з’являться як нові (🔔).",
				hideExpired: "Приховувати закриті/завершені в інвентарі, автоматично забирати дропи",
				hideActive: "Приховувати відкриті в інвентарі",
				removeInventory: "Натисни, щоб прибрати з інвентаря; щоб показати знову, натисни «Скинути сповіщення й приховане»",
				changes_detected: "Виявлено зміни",
				viewed: "Показати",
				markAllAsViewed: "Позначити всі як переглянуті",
				accept: "Прийняти",
				cancel: "Скасувати",
				yes: "Так",
				no: "Ні",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "Скопіювати, щоб поділитися",
				collapsePanel: "Сховати панель",
				expandPanel: "Показати панель",
				shareCopied: "Скопійовано",

				scriptInfoTitle: "Інформація про скрипт",
				scriptInfoName: "Назва:",
				scriptInfoVersion: "Версія:",
				scriptInfoDescription: "Опис:",
				scriptInfoDescriptionText: "Підсвічує прямо на сторінці кампанії дропів, що збігаються з твоїми ключовими словами: фіолетовим — відкриті, червоним — закриті. Панель показує їх окремо, відкриті й закриті, з проміжком дат, ключовим словом, яке знайшло кожну з них, і кожною нагородою з годинами, яких вона вимагає. Дані беруться з власного API Twitch, тож в інвентарі все працює так само, не перекидаючи тебе на кампанії, а поки відповідь у дорозі, панель мовчить, замість того щоб показувати нуль, якого ще не знає. Нагороди, які в тебе вже є, позначені ✓ і закреслені, кожна окремо, а значок, у якому нічого не лишилося, залишається без свого часу. А скриня, що відкривається кілька разів —наприклад, раз на день—, показує, скільки разів уже відкрилася, «3/6», за підрахунком Twitch, бо історія записує лише перший раз. Те, що вже зароблено, але не забрано, стоїть окремо, з 🎁 і без затемнення, бо бракує лише одного кліку, і попередження про закриття теж це враховує. Те, що скоро закриється, йде першим: коли в нагороди, якої в тебе ще немає, час спливає менш ніж за 72 години, її картка показує, скільки лишилося і скільки тобі ще дивитися —червоним, якщо менше 24 годин— або що вже не встигнути, і той самий ⏳ з’являється на картці кампанії на сторінці. Ключові слова можна редагувати: клік по одному видаляє його, + додає, можна редагувати їх усі разом або відновити типові. Ключове слово, що починається з «-», виключає: «-console» відкидає кампанію, навіть якщо її знайшло інше ключове слово, і забирає з собою підсвічування, картку й попередження. А п’ять фільтрів вигляду скорочують список відкритих, нічого більше не чіпаючи —що тобі ще лишилося, що скоро закриється, що вже зароблено й не забрано, що береться за годину чи менше, і що вимагає підписки—: вони поєднуються, тож картка має пройти їх усі; запам’ятовуються, а вкладка показує, скільки карток видно з усіх наявних. «☑ Є незавершене» не враховує те, що потребує підписки: кампанія, у якій лишилося тільки це, видна з «⭐ З підпискою». Список відкритих сортується за тим, що закриється раніше, або за тим, що вимагає найменше часу, на твій вибір; там рахується лише час, тож те, що вимагає підписки, не вважається дешевим, а те, що береться лише підписками, іде в кінець. І кожна відкрита кампанія показує на власній картці на сторінці час, якого тобі бракує, щоб забрати все, що лишилося —її найдорожчу нагороду, бо переглянутий час рахується на кампанію—, тож ціну видно просто під час прокручування. Якщо інвентар не надходить —без нього невідомо, що в тебе є і скільки переглянуто—, панель про це каже, а не мовчить із погашеними позначками. Наведення на дроп, що триває, точно показує, скільки часу перегляду лишилося —Twitch дає лише смужку й округлений відсоток—, і показує це у власному віконці скрипта, тому самому, яким користуються всі його підказки, а число перераховується щоразу, як наводиш курсор. В інвентарі можна переглянути деталі дропу (прогрес і час, що лишився), прибирати записи через ✕ —«Скинути сповіщення й приховане» їх повертає— і поставити прапорець, який приховує закрите/завершене та вмикає автоматичне забирання. А з увімкненим прапорцем, якщо ти на вкладці «Усі кампанії» і є щось зароблене, але не забране, скрипт переходить на вкладку «Інвентар», забирає це й повертається; один раз на дроп, щоб те, чого звідти не забрати, не виводило тебе з кампаній при кожному перезавантаженні. Кнопка 🔗 на кожній відкритій кампанії копіює її назву, дати, кожну нагороду з її вимогою і посилання, що відкриває її на Twitch: це текст, а не зображення, тож за ним можна шукати, а посилання натискається. Кампанії, що змінилися з минулого разу, позначаються 🔔 —на панелі й на самій картці—, з лічильником непереглянутих і кнопкою 👁️, яка ще й переносить тебе до кампанії. А натискання на картку панелі переносить тебе до її кампанії на сторінці —з іншої сторінки, наприклад з інвентаря, спершу через перехід до списку кампаній—, і після переходу панель повертається до цієї картки й на кілька секунд підсвічує її кольором її розділу, щоб не загубити її з поля зору. А назва кампанії в інвентарі робить те саме, що і її картка: замість посилання Twitch, яке відкриває список із самого початку, вона ставить тебе просто перед кампанією з підсвіченою карткою. І кампанія, що закрилася незавершеною, теж зникає з інвентаря —про неї питають за її власним id, коли панель уже перестала її показувати—, хіба що в ній ще лишилася кнопка забирання або «Підключитися». А те, що вже зароблено і чекає лише, поки ти прив’яжеш ігровий акаунт —Twitch ставить «Підключитися» там, де було б «Забрати»—, ніколи не ховається: воно не забране, і прапорець не може забрати його за тебе. Посилання до «каналу-учасника в прямому ефірі» більше веде не на тег дропів, а на саму кампанію і виділене жирним, щоб було видно, яке змінилося: якщо в кампанії є список каналів, клік відкриває його у віконці —з ctrl відкривається звичайне посилання—, а якщо бере участь уся категорія, про це каже підказка. І кампанії нагород, що посилаються просто на свою категорію, отримують те саме. Під час наведення на посилання підказка каже, скільки каналів у списку, а в тому віконці кожен канал має своє фото й позначку, чи він в ефірі —фіолетову з кількістю глядачів, сіру, якщо він не транслює гру кампанії, знак питання, якщо дізнатися не вдалося—, і список сортується сам: спершу ті, хто транслює, від більшої кількості глядачів до меншої, а потім решта за абеткою; дані оновлюються щохвилини, поки віконце відкрите. Позначки працюють лише у відкритих кампаніях: у майбутній чи закритій віконце показує список із фото, у порядку кампанії, без позначок і без повторних запитів. У кампаніях нагород, де списку немає, підказка каже, що Twitch його не публікує. А клік по посиланню, яке переписав скрипт, відкриває його в новій вкладці, разом із кампанією. А канали, які називає сама сторінка —«Перейти до каналу-учасника в ефірі, в тому числі…» і ті, що в інвентарі—, теж відкриваються в новій вкладці, щоб список дропів залишався там, де був. А у вікні «Отримати пропозицію» нагороди, що видається як код, кнопка «Копіювати» між кодом і «Отримати» копіює код повністю в буфер обміну —поле його обрізає—; вона з’являється, лише якщо у вікні є код.",
				scriptInfoAuthor: "Автор:",
				scriptInfoLanguages: "Мови:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "Конфіденційність:",
				scriptInfoPrivacyText: "Твої ключові слова й налаштування зберігаються лише у твоєму браузері. Запити щодо дропів ідуть на gql.twitch.tv з твоєю власною сесією (токен ніколи не записується на диск); якщо це не вдається, використовується публічний API dropsalerts.com, який отримує лише запит без жодних твоїх даних. Авторові скрипта нічого не надсилається.",

				readingApiDrops: "Читання змін у дропах із GQL/API...",
				timeRemaining: "Залишилося часу",
				progress: "Прогрес",
				rewards: "Нагороди",
				minutesShort: "хв",
				dropDetails: "Деталі дропу",
				participatingChannels: "Канали-учасники",
				participatingChannelsHint: "Дивись будь-який із цих каналів, щоб отримати нагороди цієї кампанії.",
				seeAllChannels: "Усі канали-учасники: {n}",
				liveBadgeOffline: "Офлайн",
				liveTipLive: "В ефірі · глядачів: {n}",
				liveTipOffline: "Не транслює гру цієї кампанії",
				liveTipUnknown: "Не вдалося дізнатися, чи йде ефір",
				liveTipChecking: "Перевіряємо, чи йде ефір…",
				whoIsLiveNow: "Подивитися, хто зараз в ефірі",
				wholeCategoryChannels: "У цій кампанії бере участь уся категорія, а не список каналів.",
				rewardCampaignNoList: "Twitch не публікує список каналів цієї кампанії нагород: посилання веде до тих, хто зараз в ефірі в категорії.",
				copyCode: "Копіювати",
				copyCodeDone: "Скопійовано!",
				copyCodeFailed: "Помилка",
				earnedUnclaimed: "зароблено, лишилося забрати",
				urgentUnclaimed: "не забрано",
				filterPending: "Є незавершене",
				filterSoon: "Скоро закриється",
				filterUnclaimed: "Не забрано",
				filterQuick: "Етап ≤ 1 год",
				filterSubs: "З підпискою",
				filterBarHint: "Фільтрує лише вкладку відкритих. Фільтри поєднуються: картка має пройти їх усі.",
				noResultsFiltered: "Ніщо не проходить активні фільтри.",
				clearFilters: "Прибрати фільтри",
				negativeKeywordHint: "напиши -слово, щоб виключити",
				sortLabel: "Сортування:",
				sortUrgent: "Що раніше закриється",
				sortCheapest: "Найдешевше",
				sortCheapestHint: "Сортує за тим, що вимагає найменше часу перегляду, щоб отримати хоч щось. Рахується лише час: те, що вимагає підписки, не вважається дешевим, а те, що береться лише підписками, іде в кінець. ⏱ на картці — це інший підрахунок: скільки коштує забрати все.",
				remainingToFinish: "скільки тобі лишилося, щоб забрати звідси все",
				noInventoryData: "Немає інвентаря: невідомо, що вже забрано і скільки переглянуто.",
				noApiData: "Немає даних: не вдалося прочитати дропи ні з Twitch, ні з публічного API. Це не означає, що кампаній немає; спробуй перезавантажити за кілька хвилин.",
				noNotifications: "Немає сповіщень",
				urgentClosesIn: "закриється через",
				urgentNeed: "тобі бракує",
				urgentMinimum: "мінімум",
				urgentNoTime: "часу не вистачить",
				claimedInventoryTitle: "Забрані",
				subShort: "підписка",
				subsRequirement: "Відкривається підписками, а не переглядом"
			},
			th: {

				addKeyword: "เพิ่มคีย์เวิร์ด",
				deleteKeywordTooltip: "คลิกเพื่อลบคีย์เวิร์ด",
				deleteKeywordQuestion: "ลบคีย์เวิร์ด \"{kw}\"?",
				editKeywords: "แก้ไขคีย์เวิร์ด",
				resetKeywords: "คืนค่าเริ่มต้น",
				confirmReset: "คืนค่าคีย์เวิร์ดเป็นค่าเริ่มต้นหรือไม่?",
				keywordsRestored: "คืนค่าคีย์เวิร์ดแล้ว กำลังโหลดใหม่...",
				keywordsModified: "คีย์เวิร์ดถูกแก้ไขแล้ว คีย์เวิร์ดปัจจุบันคือ: ",
				reloading: "กำลังโหลดใหม่...",
				currentKeywords: "คีย์เวิร์ดปัจจุบัน (คลิกที่คีย์เวิร์ดเพื่อลบ):",
				noResults: "ไม่พบแคมเปญที่ตรงกับคีย์เวิร์ดของคุณ",
				dropsActive: "ดรอปที่เปิดอยู่",
				dropsExpired: "ดรอปที่ปิดแล้ว",
				editPrompt: "คีย์เวิร์ดคั่นด้วยเครื่องหมายจุลภาค:",
				reload: "โหลดดรอปใหม่",
				resetAlertsHidden: "รีเซ็ตการแจ้งเตือนและรายการที่ซ่อน",
				confirmResetAlertsHidden: "รีเซ็ตการแจ้งเตือนและนำรายการที่คุณปัดทิ้งด้วย ✕ กลับมาในคลังหรือไม่? ทุกแคมเปญที่ตรงกับคีย์เวิร์ดของคุณจะแสดงเป็นรายการใหม่อีกครั้ง (🔔)",
				hideExpired: "ซ่อนรายการที่ปิด/เสร็จสิ้นแล้วในคลัง และเคลมดรอปอัตโนมัติ",
				hideActive: "ซ่อนรายการที่เปิดอยู่ในคลัง",
				removeInventory: "คลิกเพื่อนำออกจากคลัง หากต้องการให้แสดงอีกครั้ง ให้กด “รีเซ็ตการแจ้งเตือนและรายการที่ซ่อน”",
				changes_detected: "ตรวจพบการเปลี่ยนแปลง",
				viewed: "แสดง",
				markAllAsViewed: "ทำเครื่องหมายว่าดูแล้วทั้งหมด",
				accept: "ตกลง",
				cancel: "ยกเลิก",
				yes: "ใช่",
				no: "ไม่",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "คัดลอกเพื่อแชร์",
				collapsePanel: "ซ่อนแผง",
				expandPanel: "แสดงแผง",
				shareCopied: "คัดลอกแล้ว",

				scriptInfoTitle: "ข้อมูลสคริปต์",
				scriptInfoName: "ชื่อ:",
				scriptInfoVersion: "เวอร์ชัน:",
				scriptInfoDescription: "คำอธิบาย:",
				scriptInfoDescriptionText: "ไฮไลต์แคมเปญดรอปที่ตรงกับคีย์เวิร์ดของคุณบนหน้าเว็บโดยตรง โดยแคมเปญที่เปิดอยู่เป็นสีม่วง และแคมเปญที่ปิดแล้วเป็นสีแดง\nแผงจะแสดงรายการแยกเป็นที่เปิดอยู่และที่ปิดแล้ว พร้อมช่วงวันที่ คีย์เวิร์ดที่ค้นเจอ และรางวัลแต่ละรายการพร้อมจำนวนชั่วโมงที่ต้องดู\nข้อมูลมาจาก API ของ Twitch เอง จึงใช้งานได้เหมือนกันในหน้าคลังโดยไม่ต้องพาคุณไปหน้าแคมเปญ และระหว่างที่คำตอบยังมาไม่ถึง สคริปต์จะเงียบไว้แทนที่จะแสดงเลขศูนย์ที่ยังไม่รู้จริง\nรางวัลที่คุณมีอยู่แล้วจะมีเครื่องหมาย ✓ และถูกขีดฆ่าทีละรายการ ส่วนตราสัญลักษณ์ที่ไม่มีอะไรค้างแล้วจะไม่แสดงเวลาของมันอีก\nหีบที่เปิดได้หลายครั้ง (เช่น วันละครั้ง) จะบอกว่าได้ไปแล้วกี่ครั้ง เช่น “3/6” ตามที่ Twitch นับ เพราะประวัติบันทึกไว้แค่ครั้งแรก\nสิ่งที่คุณได้รับแล้วแต่ยังไม่ได้เคลมจะแยกไว้ต่างหาก พร้อม 🎁 และไม่ถูกทำให้จางลง เพราะเหลือแค่คลิกเดียว และการแจ้งเตือนว่าใกล้ปิดก็นับรวมรายการเหล่านี้ด้วย\nสิ่งที่ใกล้ปิดจะขึ้นก่อน เมื่อรางวัลที่คุณยังไม่มีเหลือเวลาไม่ถึง 72 ชั่วโมง การ์ดของรางวัลนั้นจะบอกว่าเหลือเวลาอีกเท่าไรและคุณยังต้องดูอีกนานเท่าไร (เป็นสีแดงเมื่อเหลือไม่ถึง 24 ชั่วโมง) หรือบอกว่าไม่ทันแล้ว และ ⏳ เดียวกันจะไปปรากฏบนการ์ดของแคมเปญในหน้าเว็บด้วย\nแก้ไขคีย์เวิร์ดได้ คลิกที่คีย์เวิร์ดเพื่อลบ กด + เพื่อเพิ่ม แก้ไขทั้งหมดในครั้งเดียว หรือคืนค่าเริ่มต้น\nคีย์เวิร์ดที่ขึ้นต้นด้วย “-” ใช้ตัดออก เช่น “-console” จะตัดแคมเปญนั้นทิ้งแม้คีย์เวิร์ดอื่นจะค้นเจอแล้วก็ตาม และเอาไฮไลต์ การ์ด และการแจ้งเตือนของแคมเปญนั้นออกไปด้วย\nนอกจากนี้ยังมีตัวกรองมุมมองห้าแบบที่ช่วยย่อรายการที่เปิดอยู่โดยไม่แตะต้องส่วนอื่น (สิ่งที่คุณยังขาด สิ่งที่ใกล้ปิด สิ่งที่ได้รับแล้วแต่ยังไม่ได้เคลม สิ่งที่ได้ภายใน 1 ชั่วโมงหรือน้อยกว่า และสิ่งที่ต้องสมัครสมาชิก) ตัวกรองจะทำงานร่วมกัน โดยการ์ดต้องผ่านครบทุกตัว ระบบจะจำค่าไว้ และแท็บจะบอกว่ากำลังแสดงการ์ดกี่ใบจากทั้งหมดกี่ใบ\n“☑ ยังมีที่ค้างอยู่” ไม่นับรางวัลที่ต้องซับ แคมเปญที่เหลือแค่รางวัลแบบนั้นจะแสดงในตัวกรอง “⭐ ต้องซับ” แทน\nรายการที่เปิดอยู่เรียงได้ตามสิ่งที่ปิดก่อน หรือตามสิ่งที่ใช้เวลาน้อยที่สุด แล้วแต่คุณเลือก แบบหลังนับเฉพาะเวลา สิ่งที่ต้องสมัครสมาชิกจึงไม่ถือว่าถูก และสิ่งที่ได้ด้วยการสมัครสมาชิกเท่านั้นจะอยู่ท้ายสุด\nแคมเปญที่เปิดอยู่แต่ละแคมเปญจะแสดงบนการ์ดของตัวเองในหน้าเว็บว่าคุณยังต้องใช้เวลาอีกเท่าไรจึงจะได้ทุกอย่างที่เหลือ (คิดจากรางวัลที่ใช้เวลามากที่สุด เพราะเวลาที่ดูนับแยกตามแคมเปญ) คุณจึงเห็นต้นทุนเวลาได้ขณะเลื่อนหน้าจอ\nหากข้อมูลคลังไม่มาถึง (ถ้าไม่มีข้อมูลนี้ก็ไม่รู้ว่าคุณมีอะไรบ้างและดูไปแล้วเท่าไร) แผงจะบอกให้รู้ แทนที่จะเงียบไปพร้อมกับเครื่องหมายที่ดับหมด\nเมื่อชี้ไปที่ดรอปที่กำลังดำเนินอยู่ จะบอกเวลาการดูที่ยังขาดอย่างแม่นยำ (Twitch ให้แค่แถบความคืบหน้ากับเปอร์เซ็นต์ที่ปัดเศษแล้ว) โดยแสดงในกล่องของสคริปต์เอง ซึ่งเป็นกล่องเดียวกับที่ใช้แสดงคำแนะนำทั้งหมด และคำนวณตัวเลขใหม่ทุกครั้งที่คุณชี้\nในคลัง คุณดูรายละเอียดของดรอปได้ (ความคืบหน้าและเวลาที่เหลือ) ปัดรายการทิ้งด้วย ✕ (“รีเซ็ตการแจ้งเตือนและรายการที่ซ่อน” จะนำกลับมา) และติ๊กช่องที่ซ่อนรายการที่ปิด/เสร็จสิ้นแล้วพร้อมเปิดการเคลมอัตโนมัติ\nเมื่อติ๊กช่องนี้ไว้ หากคุณอยู่ที่ “แคมเปญทั้งหมด” และมีสิ่งที่ได้รับแล้วแต่ยังไม่ได้เคลม สคริปต์จะสลับไปที่ “คลัง” เคลมให้ แล้วกลับมา โดยทำเพียงครั้งเดียวต่อดรอป เพื่อไม่ให้สิ่งที่เคลมจากตรงนั้นไม่ได้พาคุณออกจากหน้าแคมเปญทุกครั้งที่โหลดใหม่\n🔗 บนแคมเปญที่เปิดอยู่แต่ละแคมเปญจะคัดลอกชื่อ วันที่ รางวัลแต่ละรายการพร้อมเงื่อนไข และลิงก์ที่เปิดแคมเปญนั้นบน Twitch ในรูปแบบข้อความ ไม่ใช่รูปภาพ จึงยังค้นหาได้และคลิกลิงก์ได้\nแคมเปญที่เปลี่ยนแปลงไปตั้งแต่ครั้งล่าสุดจะมี 🔔 (ทั้งในแผงและบนการ์ดในหน้าเว็บ) พร้อมจำนวนรายการที่ยังไม่ได้ดู และปุ่ม 👁️ ที่พาคุณไปยังแคมเปญนั้นได้ด้วย\nการคลิกการ์ดในแผงจะพาคุณไปยังแคมเปญนั้นในหน้าเว็บ (หากอยู่หน้าอื่น เช่น คลัง จะสลับไปที่มุมมองแคมเปญก่อน) และเมื่อไปถึง แผงจะเลื่อนกลับไปที่การ์ดนั้นแล้วไฮไลต์ไว้สองสามวินาทีด้วยสีของหมวด เพื่อไม่ให้คุณคลาดสายตา\nชื่อแคมเปญในคลังก็ทำงานเหมือนการ์ดของมัน แทนที่จะเป็นลิงก์ของ Twitch ที่เปิดรายการจากด้านบนสุด จะพาคุณไปอยู่ตรงหน้าแคมเปญนั้นพร้อมไฮไลต์การ์ดของมัน\nแคมเปญที่ปิดไปโดยที่คุณยังทำไม่สำเร็จก็จะหายไปจากคลังด้วย (สคริปต์จะสอบถามด้วย id ของแคมเปญนั้นเองเมื่อแผงเลิกแสดงแคมเปญนั้นแล้ว) เว้นแต่ยังมีปุ่มเคลมหรือปุ่ม “เชื่อมต่อ” เหลืออยู่ข้างใน\nส่วนสิ่งที่คุณได้รับแล้วและรอเพียงให้คุณเชื่อมโยงบัญชีเกม (Twitch ใส่ “เชื่อมต่อ” ไว้ตรงที่ควรเป็น “เคลม”) จะไม่ถูกซ่อนเลย เพราะยังไม่ได้เคลม และช่องติ๊กก็เคลมแทนคุณไม่ได้\nลิงก์ “ให้ไปยังช่องถ่ายทอดสดที่เข้าร่วม” จะเลิกชี้ไปที่แท็กดรอปและชี้ไปที่ตัวแคมเปญเองแทน โดยแสดงเป็นตัวหนาให้เห็นว่าลิงก์ไหนถูกเปลี่ยน ในแคมเปญที่มีรายชื่อช่อง การคลิกจะเปิดรายชื่อในกล่อง (กด Ctrl ค้างไว้ขณะคลิกเพื่อเปิดลิงก์แบบเดิม) และในแคมเปญที่ทั้งหมวดหมู่เข้าร่วม คำแนะนำจะบอกไว้\nแคมเปญรางวัลที่ลิงก์ไปยังหมวดหมู่ของตัวเองเฉยๆ ก็ได้รับการปรับแบบเดียวกัน\nเมื่อชี้ที่ลิงก์ คำแนะนำจะบอกว่ารายชื่อมีกี่ช่อง และในกล่องนั้น แต่ละช่องจะมีรูปโปรไฟล์และเครื่องหมายบอกว่ากำลังถ่ายทอดสดอยู่หรือไม่ (สีม่วงพร้อมจำนวนผู้ชม สีเทาหากไม่ได้สตรีมเกมของแคมเปญ และเครื่องหมายคำถามหากตรวจสอบไม่ได้) รายชื่อจะเรียงเอง โดยช่องที่กำลังสตรีมขึ้นก่อน เรียงจากผู้ชมมากไปน้อย แล้วตามด้วยช่องอื่นๆ ตามลำดับตัวอักษร และจะตรวจสอบใหม่ทุกนาทีขณะที่กล่องยังเปิดอยู่\nเครื่องหมายเหล่านี้ทำงานเฉพาะในแคมเปญที่เปิดอยู่ ในแคมเปญที่กำลังจะมาถึงหรือที่ปิดแล้ว กล่องจะแสดงรายชื่อพร้อมรูปตามลำดับของแคมเปญ โดยไม่มีเครื่องหมายและไม่ตรวจสอบซ้ำ\nในแคมเปญรางวัลซึ่งไม่มีรายชื่อ คำแนะนำจะบอกว่า Twitch ไม่ได้เผยแพร่รายชื่อนี้\nการคลิกลิงก์ที่สคริปต์เขียนใหม่จะเปิดลิงก์นั้นในแท็บใหม่ โดยพาไปที่แคมเปญด้วย\nช่องที่หน้าเว็บกล่าวถึงเอง (“ไปที่ช่องถ่ายทอดสดที่เข้าร่วม ได้แก่…” และช่องในคลัง) ก็จะเปิดในแท็บใหม่เช่นกัน เพื่อให้รายการดรอปยังอยู่ตรงที่คุณค้างไว้\nและในหน้าต่าง “รับสิทธิ์ข้อเสนอ” ของรางวัลที่มอบให้เป็นโค้ด ปุ่ม “คัดลอก” ที่อยู่ระหว่างโค้ดกับ “แลกรับ” จะคัดลอกโค้ดทั้งหมดไปยังคลิปบอร์ด (ช่องข้อความจะตัดโค้ดให้สั้นลง) โดยปุ่มนี้จะแสดงก็ต่อเมื่อหน้าต่างนั้นมีโค้ดเท่านั้น",
				scriptInfoAuthor: "ผู้เขียน:",
				scriptInfoLanguages: "ภาษา:",
				scriptInfoGitHub: "GitHub:",
				scriptInfoPrivacy: "ความเป็นส่วนตัว:",
				scriptInfoPrivacyText: "คีย์เวิร์ดและการตั้งค่าของคุณจะถูกเก็บไว้ในเบราว์เซอร์ของคุณเท่านั้น\nการค้นหาข้อมูลดรอปจะส่งไปยัง gql.twitch.tv โดยใช้เซสชันของคุณเอง (โทเค็นจะไม่ถูกบันทึกลงดิสก์เลย) หากล้มเหลว จะใช้ API สาธารณะ dropsalerts.com แทน ซึ่งได้รับเพียงคำขอที่ไม่มีข้อมูลใดๆ ของคุณ\nไม่มีการส่งข้อมูลใดๆ ไปยังผู้เขียนสคริปต์",

				readingApiDrops: "กำลังอ่านการเปลี่ยนแปลงของดรอปจาก GQL/API...",
				timeRemaining: "เวลาที่เหลือ",
				progress: "ความคืบหน้า",
				rewards: "รางวัล",
				minutesShort: "นาที",
				dropDetails: "รายละเอียดดรอป",
				participatingChannels: "ช่องที่เข้าร่วม",
				participatingChannelsHint: "ดูช่องใดก็ได้ในรายการนี้เพื่อรับรางวัลของแคมเปญนี้",
				seeAllChannels: "ดูช่องที่เข้าร่วมทั้งหมด {n} ช่อง",
				liveBadgeOffline: "ออฟไลน์",
				liveTipLive: "ถ่ายทอดสดอยู่ · ผู้ชม {n} คน",
				liveTipOffline: "ไม่ได้สตรีมเกมของแคมเปญนี้",
				liveTipUnknown: "ไม่ทราบว่ากำลังถ่ายทอดสดอยู่หรือไม่",
				liveTipChecking: "กำลังตรวจสอบว่าถ่ายทอดสดอยู่หรือไม่…",
				whoIsLiveNow: "ดูว่าใครกำลังถ่ายทอดสดอยู่ตอนนี้",
				wholeCategoryChannels: "แคมเปญนี้เปิดให้ทั้งหมวดหมู่เข้าร่วม ไม่ได้จำกัดเฉพาะรายชื่อช่อง",
				rewardCampaignNoList: "Twitch ไม่ได้เผยแพร่รายชื่อช่องของแคมเปญรางวัลนี้ ลิงก์จะพาคุณไปดูช่องที่กำลังถ่ายทอดสดในหมวดหมู่นี้",
				copyCode: "คัดลอก",
				copyCodeDone: "คัดลอกแล้ว!",
				copyCodeFailed: "ล้มเหลว",
				earnedUnclaimed: "ได้รับแล้ว ยังไม่ได้เคลม",
				urgentUnclaimed: "รายการยังไม่ได้เคลม",
				filterPending: "ยังมีที่ค้างอยู่",
				filterSoon: "ใกล้ปิด",
				filterUnclaimed: "ยังไม่ได้เคลม",
				filterQuick: "ขั้น ≤ 1 ชม.",
				filterSubs: "ต้องซับ",
				filterBarHint: "กรองเฉพาะแท็บ “ดรอปที่เปิดอยู่” เท่านั้น ตัวกรองจะทำงานร่วมกัน โดยการ์ดต้องผ่านครบทุกตัว",
				noResultsFiltered: "ไม่มีรายการที่ผ่านตัวกรองที่ใช้อยู่",
				clearFilters: "ล้างตัวกรอง",
				negativeKeywordHint: "พิมพ์ -คำ เพื่อตัดออก",
				sortLabel: "เรียงตาม:",
				sortUrgent: "ปิดก่อน",
				sortCheapest: "ใช้เวลาน้อยสุด",
				sortCheapestHint: "เรียงตามสิ่งที่ใช้เวลาดูน้อยที่สุดเพื่อให้ได้รางวัลสักอย่าง นับเฉพาะเวลาเท่านั้น สิ่งที่ต้องสมัครสมาชิกจะไม่ถือว่าถูก และสิ่งที่ได้ด้วยการสมัครสมาชิกเท่านั้นจะอยู่ท้ายสุด ส่วน ⏱ บนการ์ดเป็นอีกตัวเลขหนึ่ง คือเวลาที่ต้องใช้เพื่อเอาทุกอย่าง",
				remainingToFinish: "เวลาที่คุณยังต้องใช้เพื่อเอาทุกอย่างจากที่นี่",
				noInventoryData: "ไม่มีข้อมูลคลัง ไม่รู้ว่าคุณเคลมอะไรไปแล้วและดูไปแล้วเท่าไร",
				noApiData: "ไม่มีข้อมูล อ่านข้อมูลดรอปจาก Twitch และ API สาธารณะไม่ได้ ไม่ได้หมายความว่าไม่มีแคมเปญ ลองโหลดใหม่ในอีกไม่กี่นาที",
				noNotifications: "ไม่มีการแจ้งเตือน",
				urgentClosesIn: "ปิดในอีก",
				urgentNeed: "ยังต้องดูอีก",
				urgentMinimum: "ขั้นต่ำ",
				urgentNoTime: "ไม่ทันแล้ว",
				claimedInventoryTitle: "เคลมแล้ว",
				subShort: "ซับ",
				subsRequirement: "ปลดล็อกด้วยการสมัครสมาชิก ไม่ใช่การดู"
			},
			"zh-TW": {

				addKeyword: "新增關鍵字",
				deleteKeywordTooltip: "按一下即可刪除關鍵字",
				deleteKeywordQuestion: "要刪除關鍵字 \"{kw}\"？",
				editKeywords: "編輯關鍵字",
				resetKeywords: "還原為預設值",
				confirmReset: "要將關鍵字還原為預設值嗎？",
				keywordsRestored: "關鍵字已還原。正在重新載入...",
				keywordsModified: "關鍵字已修改，目前的關鍵字為：",
				reloading: "正在重新載入...",
				currentKeywords: "目前的關鍵字（按一下即可刪除）：",
				noResults: "找不到與你的關鍵字相關的活動。",
				dropsActive: "進行中的掉寶",
				dropsExpired: "已結束的掉寶",
				editPrompt: "以逗號分隔的關鍵字：",
				reload: "重新載入掉寶",
				resetAlertsHidden: "重設提醒與隱藏項目",
				confirmResetAlertsHidden: "要重設提醒，並把用 ✕ 捨棄的項目放回庫存嗎？所有符合你關鍵字的活動都會再次顯示為新活動（🔔）。",
				hideExpired: "在庫存中隱藏已結束/已完成，並自動領取掉寶",
				hideActive: "在庫存中隱藏進行中",
				removeInventory: "按一下即可從庫存中移除；若要重新顯示，請按「重設提醒與隱藏項目」",
				changes_detected: "偵測到變更",
				viewed: "顯示",
				markAllAsViewed: "全部標示為已檢視",
				accept: "確定",
				cancel: "取消",
				yes: "是",
				no: "否",
				viewIcon: "👁️",
				changedIcon: "🔔",
				removeIcon: "❌",
				shareCopy: "複製以分享",
				collapsePanel: "隱藏面板",
				expandPanel: "顯示面板",
				shareCopied: "已複製",

				scriptInfoTitle: "腳本資訊",
				scriptInfoName: "名稱：",
				scriptInfoVersion: "版本：",
				scriptInfoDescription: "說明：",
				scriptInfoDescriptionText: "直接在頁面上醒目標示符合你關鍵字的掉寶活動：進行中的標為紫色，已結束的標為紅色。面板會把它們分成進行中與已結束兩組列出，附上起訖日期、找到該活動的關鍵字，以及每項獎勵需要的時數。資料直接取自 Twitch 自己的 API，所以在庫存頁面也一樣能用，不必把你帶到活動頁面；回應還在路上時，它會保持安靜，而不是報出一個自己還不知道的零。你已擁有的獎勵會逐一標上 ✓ 並加上刪除線，已經沒有待取項目的徽章也不再顯示它要求的時間。可以多次開啟的寶箱（例如每天一次）會依 Twitch 的計數顯示已開了幾次，像是「3/6」，因為歷史紀錄只會記下第一次。已經獲得但還沒領取的獎勵會另外列出，標上 🎁 且不會變淡，因為只差按一下，結束提醒也會把它們算進去。快要結束的排在最前面：當你還沒拿到的獎勵在 72 小時內就會到期，它的卡片會顯示還剩多久、你還需要看多久（不到 24 小時就變紅），或是已經來不及了，同樣的 ⏳ 也會出現在頁面上該活動的卡片上。關鍵字可以編輯：按一下即可刪除，按 + 新增，也可以批次編輯或還原為預設值。以「-」開頭的關鍵字代表排除：「-console」會把該活動排除在外，即使其他關鍵字已經找到它，連同醒目標示、卡片和提醒也會一併拿掉。另有五個檢視篩選器，可以在不影響其他任何東西的情況下精簡進行中清單（還沒拿完的、快要結束的、已獲得但還沒領取的、一小時內就能拿到的，以及需要訂閱的）：篩選器會同時套用，卡片必須每一個都通過；篩選器會被記住，頁籤上也會顯示目前顯示幾張卡片、總共有幾張。「☑ 尚有未完成」不會把需要訂閱的部分算進去：只剩這類內容的活動，請用「⭐ 需訂閱」找。進行中清單可以依最快結束排序，也可以依所需時間最少排序，由你選擇；後者只計算時間，所以需要訂閱的不算省時，只能靠訂閱拿到的排在最後。每個進行中的活動，也會在頁面上自己的卡片裡標出你還需要多少時間才能拿走剩下的全部獎勵（以最花時間的那項獎勵為準，因為觀看時間是按活動計算的），這樣捲動頁面時就能看出要花多少時間。如果庫存資料一直沒有送達（少了它，就無從得知你擁有什麼、已經看了多久），面板會直接告訴你，而不是關掉標記、一聲不吭。游標指向進行中的掉寶時，會顯示確切還差多少觀看時間（Twitch 只給一條進度條和一個四捨五入的百分比），而且顯示在腳本自己的提示框裡，也就是它所有提示共用的那個框，每次指向都會重新計算這個數字。在庫存中，你可以查看掉寶的詳細資訊（進度與剩餘時間）、用 ✕ 捨棄項目（「重設提醒與隱藏項目」可以把它們找回來），還可以勾選一個核取方塊，隱藏已結束/已完成的項目並開啟自動領取。勾選之後，如果你在「所有活動」頁面，而且有已獲得但未領取的獎勵，它會切換到「庫存」領取後再回來；每個掉寶只會這樣做一次，以免無法在那裡領取的獎勵每次重新載入都把你拉離活動頁面。每個進行中活動上的 🔗 會複製活動名稱、日期、每項獎勵及其條件，以及一個在 Twitch 開啟該活動的連結：複製的是文字而不是圖片，所以仍然可以搜尋，連結也可以直接點開。自上次查看以來有變動的活動會標上 🔔（面板裡和卡片上都有），並附上待查看的數量，以及一個 👁️ 按鈕，按下後還會帶你前往該活動。按一下面板中的卡片，就會帶你前往頁面上對應的活動（若你在庫存等其他頁面，會先切換到活動檢視），抵達後面板也會捲回那張卡片，並以所屬區塊的顏色醒目標示幾秒鐘，讓你不會跟丟。庫存中的活動名稱也和它的卡片一樣：不再使用 Twitch 原本那個從清單最上方開啟的連結，而是直接帶你到該活動面前，並醒目標示它的卡片。你沒能完成就已結束的活動也會從庫存中消失（面板不再列出它時，會用它自己的 id 去查詢），除非裡面還留有領取按鈕或「連結」按鈕。已經獲得、只等你綁定遊戲帳號的獎勵（Twitch 會在原本「領取」的位置放上「連結」）永遠不會被隱藏：它還沒領取，核取方塊也無法替你領取。「參與活動的 Live 頻道」連結不再指向掉寶標籤，而是指向活動本身，並以粗體顯示，方便看出哪一個被改過：活動有頻道清單時，按一下會在視窗中開啟清單（按住 Ctrl 則照舊開啟原本的連結）；整個分類都參與時，提示會說明這一點。只連結到分類本身的獎勵活動也會比照處理。游標指向連結時，提示會顯示清單裡有幾個頻道；在那個視窗中，每個頻道都會顯示頭像和是否正在直播的標記（直播中為紫色並附上觀眾人數，沒有在直播本活動的遊戲時為灰色，無法確定時則顯示問號），清單也會自動排序：正在直播的排在前面，依觀眾人數由多到少，其餘的依字母順序排列；視窗開著時每分鐘都會重新查詢一次。這些標記只會出現在進行中的活動：即將開始或已結束的活動，視窗會依活動原本的順序顯示附頭像的清單，不加標記，也不會重新查詢。獎勵活動沒有頻道清單，提示會說明 Twitch 並未公開這份清單。按一下腳本改寫過的連結，會在新分頁中開啟，並帶上該活動。頁面本身列出的頻道（「前往參與的 Live 頻道，包含…」以及庫存裡的頻道）也會在新分頁中開啟，讓掉寶清單停在你離開時的位置。此外，在以序號形式發放的獎勵的「取得特惠」視窗中，序號和「兌換」之間會多出一個「複製」按鈕，把完整的序號複製到剪貼簿（輸入欄位會把它截斷）；只有視窗裡確實有序號時才會出現。",
				scriptInfoAuthor: "作者：",
				scriptInfoLanguages: "語言：",
				scriptInfoGitHub: "GitHub：",
				scriptInfoPrivacy: "隱私權：",
				scriptInfoPrivacyText: "你的關鍵字與設定只會儲存在你的瀏覽器中。掉寶查詢會透過你自己的登入工作階段送往 gql.twitch.tv（權杖絕不會寫入磁碟）；如果失敗，就改用公開 API dropsalerts.com，它只會收到一個不含你任何資料的請求。不會傳送任何內容給腳本作者。",

				readingApiDrops: "正在從 GQL/API 讀取掉寶變更...",
				timeRemaining: "剩餘時間",
				progress: "進度",
				rewards: "獎勵",
				minutesShort: "分鐘",
				dropDetails: "掉寶詳細資訊",
				participatingChannels: "參與的頻道",
				participatingChannelsHint: "觀看其中任一頻道，即可獲得本活動的獎勵。",
				seeAllChannels: "查看全部 {n} 個參與頻道",
				liveBadgeOffline: "離線",
				liveTipLive: "直播中 · {n} 位觀眾",
				liveTipOffline: "目前沒有直播本活動的遊戲",
				liveTipUnknown: "無法確定是否正在直播",
				liveTipChecking: "正在確認是否正在直播…",
				whoIsLiveNow: "查看現在有誰在直播",
				wholeCategoryChannels: "本活動開放整個分類參與，而不是限定特定的頻道清單。",
				rewardCampaignNoList: "Twitch 未公開此獎勵活動的頻道清單：連結會帶你查看該分類中正在直播的頻道。",
				copyCode: "複製",
				copyCodeDone: "已複製！",
				copyCodeFailed: "失敗",
				earnedUnclaimed: "已獲得，尚未領取",
				urgentUnclaimed: "未領取",
				filterPending: "尚有未完成",
				filterSoon: "即將結束",
				filterUnclaimed: "未領取",
				filterQuick: "階段 ≤ 1 小時",
				filterSubs: "需訂閱",
				filterBarHint: "只會篩選進行中的頁籤。篩選條件會同時套用：卡片必須每一個都通過。",
				noResultsFiltered: "沒有任何項目符合目前的篩選條件。",
				clearFilters: "清除篩選",
				negativeKeywordHint: "輸入 -字詞 即可排除",
				sortLabel: "排序：",
				sortUrgent: "最快結束",
				sortCheapest: "最省時間",
				sortCheapestHint: "依拿到一項獎勵所需的最少時間排序。只計算觀看時間：需要訂閱的不算省時，只能靠訂閱拿到的排在最後。卡片上的 ⏱ 是另一筆帳：拿走全部所需的時間。",
				remainingToFinish: "拿走這裡全部獎勵還需要的時間",
				noInventoryData: "沒有庫存資料：無法得知你已領取哪些獎勵、已經看了多久。",
				noApiData: "沒有資料：無法從 Twitch 或公開 API 讀取掉寶。這不代表沒有活動；請過幾分鐘再重新載入。",
				noNotifications: "沒有提醒",
				urgentClosesIn: "距離結束還有",
				urgentNeed: "還需要",
				urgentMinimum: "為最低需求",
				urgentNoTime: "時間不夠",
				claimedInventoryTitle: "已領取",
				subShort: "訂閱",
				subsRequirement: "需透過訂閱解鎖，而非觀看"
			}
		};
		const t = i18n[lang] || i18n["en"];

		// =============================================
		// CONSTANTES Y CONFIGURACION
		// =============================================

		const DEFAULT_KEYWORDS = [
			"halo", "doom", "quake", "wolfenstein", "rage", "fortnite",
			"rocket league", "among us", "minecraft", "roblox", "star wars", "marvel"
		];

		const STORAGE_KEY = "twitch_drop_keywords";
		const SHOW_HIDE_INVENTORY_EXPIRED = "twitch_show_hide_inventory_expired";
		const SHOW_HIDE_INVENTORY_ACTIVE = "twitch_show_hide_inventory_active";
		const COLLAPSE_KEY = "twitch_drops_collapse_preview";
		const INVENTORY_DELETED_KEYS = "twitch_inventory_deleted_drops";
		const STORAGE_NOTIFS = "twitch_drop_notifications";
		const VIEW_FILTERS_KEY = "twitch_drops_view_filters";
		const SORT_MODE_KEY = "twitch_drops_sort_mode";
		const FOCUS_TARGET_KEY = "twitch_drops_focus_target";

		// Filtros de vista. El orden es el de la barra: de lo mas general a lo mas
		// concreto.
		const VIEW_FILTER_IDS = ['pending', 'soon', 'unclaimed', 'quick', 'subs'];

		// "Un rato corto": el tramo que se saca en una sesion sin planificarla.
		const QUICK_MAX_MINUTES = 60;

		// Orden de la pestaña de abiertos. 'urgent' es el de siempre y sigue siendo
		// el de por defecto: la fecha de cierre es la unica que se pierde sola.
		const SORT_MODES = ['urgent', 'cheapest'];

		// Antes de avisar de que falta el inventario se esperan unos segundos: al
		// arrancar el dato aun no ha llegado y eso no es un fallo, es una carrera.
		const INVENTORY_WARN_DELAY_MS = 8000;

		const ORIGINAL_TITLE = document.title || (document.querySelector('title') ? document.querySelector('title').textContent : '');

		const NOTIFICATION_BEEP_INTERVAL_MS = 5000;
		const NOTIFICATION_VOLUME = 0.75;

		const NOTIFICATION_SVG_PATH = 'M5 3h14l3 6v12H2V9l3-6Zm-.264 5 1.5-3h11.528l1.5 3H15v3a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V8H4.736ZM4 10v9h16v-9h-3v1a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3v-1H4Z';

		const CLOSED_HEADER_TEXTS = [
			"Campañas con drops cerradas",
			"Campañas de drops cerradas",
			"Closed Drop Campaigns",
			"Lukkede rovkampagner",
			"Beendete Drop-Kampagnen",
			"Campagnes de drops fermées",
			"Campagne Drop chiuse",
			"Lezárt dropkampányok",
			"Gesloten dropcampagnes",
			"Lukkede droppkampanjer",
			"Zamknięte kampanie z dropami",
			"Campanhas de drops encerradas",
			"Campanii de dropuri închise",
			"Zatvorené kampane s dropmi",
			"Suljetut droppikampanjat",
			"Stängda dropkampanjer",
			"Các chiến dịch quà tặng đã đóng",
			"Kapalı drop kampanyaları",
			"Zavřené kampaně s Drops",
			"Κλειστές καμπάνιες Drop",
			"Затворени кампании за Drop",
			"Закрытые кампании Drop",
			"แคมเปญ Drops ที่ปิดแล้ว",
			"حملات Drop المغلقة",
			"已关闭的掉宝活动",
			"已結束的掉寶活動",
			"Dropsキャンペーンを閉じる",
			"종료된 드롭 캠페인"
		];

		const CLOSED_DROP_TEXTS = [
			"Esta campaña está cerrada.",
			"Esta campaña se ha cerrado.",
			"This campaign has closed.",
			"Denne kampagne er lukket.",
			"Diese Kampagne wurde beendet.",
			"Cette campagne est fermée.",
			"La campagna è chiusa.",
			"A kampány lezárult.",
			"Deze campagne is gesloten.",
			"Denne kampanjen er avsluttet.",
			"Ta kampania została zamknięta.",
			"Esta campanha está encerrada.",
			"Esta campanha foi encerrada.",
			"Această campanie s-a terminat.",
			"Táto kampaň je uzavretá.",
			"Tämä kampanja on suljettu.",
			"Den här kampanjen har stängts.",
			"Chiến dịch này đã đóng.",
			"Bu kampanya kapanmış.",
			"Tato kampaň je uzavřená.",
			"Η καμπάνια έχει κλείσει.",
			"Тази кампания приключи.",
			"Эта кампания закрыта.",
			"แคมเปญนี้ปิดลงแล้ว",
			"تم إغلاق هذه الحملة.",
			"此活动已关闭。",
			"活動已結束。",
			"このキャンペーンは終了しています。",
			"종료된 캠페인입니다."
		];

		const ACTIVE_STYLE = `border: 4px solid #772ce8 !important; box-shadow: 0 0 30px #9147ff !important; border-radius: 16px !important; scroll-margin-top: 100px;`;
		const EXPIRED_STYLE = `border: 4px solid #971311 !important; box-shadow: 0 0 30px #ff8280 !important; border-radius: 16px !important; scroll-margin-top: 100px;`;

		// Detect Twitch light/dark theme
		function isDarkTheme() {
			const body = document.body || document.documentElement;
			const bg = getComputedStyle(body).getPropertyValue('--color-background-body').trim();
			if (bg) {
				// Twitch dark bg is typically #0e0e10 or similar dark color
				const hex = bg.replace('#', '');
				if (hex.length === 6) {
					const r = parseInt(hex.substring(0, 2), 16);
					const g = parseInt(hex.substring(2, 4), 16);
					const b = parseInt(hex.substring(4, 6), 16);
					return (r + g + b) / 3 < 128;
				}
			}
			// Fallback: check if body has dark class or dark data attribute
			const classList = (body.className || '').toLowerCase();
			const html = document.documentElement;
			const theme = html.getAttribute('data-color-theme') || html.getAttribute('data-theme') || '';
			if (theme.includes('light')) return false;
			if (theme.includes('dark')) return true;
			if (classList.includes('dark')) return true;
			// Default to dark (most Twitch users use dark mode)
			return true;
		}

		let _isDark = isDarkTheme();

		// Twitch purple colors — adapt to light/dark theme
		let colors = _isDark ? {
			purple: "#9147ff",
			purpleLight: "#bf94ff",
			purpleDark: "#772ce8",
			green: "#00c274",
			red: "#ff4d4d",
			gray: "#adadb8",
			orange: "#ff9900",
			bg: "#0e0e10",
			text: "#efeff1",
			surface: "#18181b",
			border: "#2f2f35"
		} : {
			purple: "#9147ff",
			purpleLight: "#6441a5",
			purpleDark: "#772ce8",
			green: "#00a67e",
			red: "#d92f2f",
			gray: "#53535f",
			orange: "#cc7a00",
			bg: "#ffffff",
			text: "#0e0e10",
			surface: "#f7f7f8",
			border: "#dad8de"
		};

		// =============================================
		// FUNCIONES DE ALMACENAMIENTO / PERSISTENCIA
		// =============================================

		function getStoredKeywords() {
			const stored = GM_getValue(STORAGE_KEY, null);
			if (stored) {
				try { return JSON.parse(stored); } catch (e) { return DEFAULT_KEYWORDS.slice(); }
			}
			return DEFAULT_KEYWORDS.slice();
		}

		function setStoredKeywords(keywords) {
			GM_setValue(STORAGE_KEY, JSON.stringify(keywords));
		}

		function resetKeywords() {
			GM_setValue(STORAGE_KEY, JSON.stringify(DEFAULT_KEYWORDS.slice()));
		}

		// ---------------------------------------------
		// Keywords positivas y negativas
		// ---------------------------------------------
		// Las negativas viven en la MISMA lista, con un `-` delante, para que se
		// editen, se borren y se guarden por los caminos que ya existen: chips,
		// edicion en bloque, reinicio.
		// Más en NOTAS-DEL-CODIGO.md, nota 110.
		function _splitKeywords(list) {
			const positive = [];
			const negative = [];
			for (const raw of (list || [])) {
				const k = String(raw || '').trim().toLowerCase();
				if (!k) continue;
				if (k.startsWith('-')) {
					const body = k.slice(1).trim();
					if (body) negative.push(body);
				} else {
					positive.push(k);
				}
			}
			return { positive, negative };
		}

		// ---------------------------------------------
		// Comparacion sin acentos
		// ---------------------------------------------
		// Más en NOTAS-DEL-CODIGO.md, nota 2.
		function _fold(s) {
			return String(s == null ? '' : s).normalize('NFD').replace(/([aeiouAEIOU])[\u0300-\u036f]+/g, '$1').normalize('NFC');
		}

		// Casa si toca al menos una positiva Y ninguna negativa. La negativa manda
		// sobre la positiva a proposito: "minecraft" pero no "minecraft dungeons"
		// solo tiene sentido si lo segundo gana.
		function _matchesKeywords(searchText) {
			const { positive, negative } = _splitKeywords(keywords);
			const text = _fold(searchText);
			if (negative.some(k => text.includes(_fold(k)))) return false;
			return positive.some(k => text.includes(_fold(k)));
		}

		// La mitad negativa de _matchesKeywords, suelta.
		// Más en NOTAS-DEL-CODIGO.md, nota 111.
		function _hasNegativeKeyword(searchText) {
			const text = _fold(searchText);
			return _splitKeywords(keywords).negative.some(k => text.includes(_fold(k)));
		}

		// Las que se enseñan en la tarjeta: solo positivas, porque son las que
		// explican POR QUE aparece la campaña.
		function _matchedPositiveKeywords(searchText) {
			const text = _fold(searchText);
			return _splitKeywords(keywords).positive.filter(k => text.includes(_fold(k)));
		}

		// ---------------------------------------------
		// Filtros de vista
		// ---------------------------------------------
		// Se validan contra la lista conocida al leer: un id que ya no exista —o
		// basura en el almacenamiento— se descarta, en vez de esconder tarjetas
		// por una regla que ya nadie implementa.
		function getViewFilters() {
			const stored = GM_getValue(VIEW_FILTERS_KEY, null);
			if (!stored) return [];
			try {
				const list = JSON.parse(stored);
				if (!Array.isArray(list)) return [];
				return list.filter(id => VIEW_FILTER_IDS.includes(id));
			} catch (e) {
				return [];
			}
		}

		function setViewFilters(list) {
			const clean = (list || []).filter(id => VIEW_FILTER_IDS.includes(id));
			GM_setValue(VIEW_FILTERS_KEY, JSON.stringify(clean));
		}

		// Mismo criterio que los filtros: un valor desconocido cae al de por
		// defecto en vez de dejar la lista en un orden que nadie implementa.
		function getSortMode() {
			const v = GM_getValue(SORT_MODE_KEY, null);
			return SORT_MODES.includes(v) ? v : 'urgent';
		}

		function setSortMode(mode) {
			GM_setValue(SORT_MODE_KEY, SORT_MODES.includes(mode) ? mode : 'urgent');
		}

		// ---------------------------------------------
		// Poda del almacenamiento local
		// ---------------------------------------------
		// Más en NOTAS-DEL-CODIGO.md, nota 3.
		const NOTIF_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
		const NOTIF_MAX_ENTRIES = 200;
		const DELETED_KEYS_MAX = 500;

		function _notifTs(n) {
			return Number(n && (n.updatedAt || n.createdAt)) || 0;
		}

		// UNA CAMPAÑA QUE SIGUE VIVA NO CADUCA POR EDAD.
		// Más en NOTAS-DEL-CODIGO.md, nota 112.
		function _avisoDeCampañaViva(n) {
			if (!_apiDataReady || _apiSinDatos) return true;
			const entry = n && n.title ? _findEntryForTitle(n.title) : null;
			return !!(entry && entry.drops && entry.drops.length);
		}

		function pruneNotifications(notifs) {
			if (!Array.isArray(notifs)) return [];
			const now = Date.now();
			let out = notifs.filter(n => {
				const ts = _notifTs(n);
				// Sin marca de tiempo utilizable no se puede juzgar la edad: se
				// conserva, y del volumen ya se encarga el tope por cantidad.
				return ts === 0 || now - ts < NOTIF_MAX_AGE_MS || _avisoDeCampañaViva(n);
			});
			if (out.length > NOTIF_MAX_ENTRIES) {
				// Conservar las mas recientes SIN reordenar la lista: la pestaña de
				// notificaciones la pinta en el orden en que esta guardada.
				const keep = new Set(
					out.slice().sort((a, b) => _notifTs(b) - _notifTs(a)).slice(0, NOTIF_MAX_ENTRIES)
				);
				out = out.filter(n => keep.has(n));
			}
			return out;
		}

		// Las claves se añaden con push, asi que las mas recientes quedan al final
		// y el recorte va por la cabeza. Se deduplica ademas de acotar, porque la
		// ruta de descarte del inventario no comprueba si la clave ya estaba.
		function pruneDeletedKeys(keys) {
			if (!Array.isArray(keys)) return [];
			const unique = [...new Set(keys)];
			return unique.length > DELETED_KEYS_MAX ? unique.slice(-DELETED_KEYS_MAX) : unique;
		}

		function getInventoryDeletedKeys() {
			const stored = GM_getValue(INVENTORY_DELETED_KEYS, null);
			if (stored) {
				try { return pruneDeletedKeys(JSON.parse(stored)); } catch (e) { return []; }
			}
			return [];
		}

		function setInventoryDeletedKeys(keys) {
			GM_setValue(INVENTORY_DELETED_KEYS, JSON.stringify(pruneDeletedKeys(keys)));
		}

		function resetInventoryDeletedKeys() {
			GM_setValue(INVENTORY_DELETED_KEYS, JSON.stringify([]));
		}

		function getNotifications() {
			const stored = GM_getValue(STORAGE_NOTIFS, null);
			if (stored) {
				try { return pruneNotifications(JSON.parse(stored)); } catch (e) { return []; }
			}
			return [];
		}

		function saveNotifications(notifs) {
			GM_setValue(STORAGE_NOTIFS, JSON.stringify(pruneNotifications(notifs)));
		}

		function resetNotifications() {
			GM_setValue(STORAGE_NOTIFS, JSON.stringify([]));
		}

		// =============================================
		// GQL CLIENT + DROPS FETCHING
		// =============================================

		// In-memory map: gameName -> [{name, rewards, minutes}]
		const _apiDropNames = {};
		// Las campañas YA CERRADAS, en su propio mapa y sin sus tramos.
		// Más en NOTAS-DEL-CODIGO.md, nota 4.
		const _apiClosedCampaigns = {};
		// Que valores de `status` devolvio Twitch y cuantas veces.
		// Más en NOTAS-DEL-CODIGO.md, nota 5.
		const _apiCampaignIds = {};
		function _claveDeCampaña(nombre) {
			return String(nombre || '').replace(/\s+/g, ' ').trim().toLowerCase();
		}

		// EL MISMO INDICE, PERO DENTRO DE SU JUEGO.
		// Más en NOTAS-DEL-CODIGO.md, nota 6.
		const _apiCampaignIdsPorJuego = {};
		function _claveDeCampañaEnJuego(gameId, clave) {
			return (gameId && clave) ? gameId + '|' + clave : '';
		}

		// Y EL MISMO INDICE OTRA VEZ, CON SOLO LAS QUE ESTAN CORRIENDO AHORA.
		// Más en NOTAS-DEL-CODIGO.md, nota 7.
		const _apiCampaignIdsVivos = {};
		const _apiCampaignIdsVivosPorJuego = {};

		// Y CUANDO NI EL RELOJ DESEMPATA: dos campañas VIVAS del mismo juego con el mismo
		// nombre.
		// Más en NOTAS-DEL-CODIGO.md, nota 8.
		const _apiHomonimosVivosPorJuego = {};
		// LO QUE REPARTE CADA CAMPAÑA DE DROPS, por su id: los nombres de sus tramos y de
		// sus recompensas, con la misma clave que los nombres de campaña.
		// Más en NOTAS-DEL-CODIGO.md, nota 113.
		const _apiRecompensasPorCampaña = {};

		// NOMBRE DE CAMPAÑA DE RECOMPENSAS -> SU ID, aparte de los de drops y por dos…
		// Más en NOTAS-DEL-CODIGO.md, nota 9.
		const _apiRewardCampaignIdsPorJuego = {};
		const _apiRewardCampaignIdsSinJuego = {};

		// Y LAS HOMONIMAS DE RECOMPENSAS QUE LA PAGINA NO JUNTA (2026-12-01).
		// Más en NOTAS-DEL-CODIGO.md, nota 10.
		const _apiRewardCampaignHomonimas = {};
		const _apiRecompensasPorRewardCampaign = {};

		// EL ESTADO DE CADA CAMPAÑA, POR SU ID.
		// Más en NOTAS-DEL-CODIGO.md, nota 11.
		const _apiCampaignStatusById = {};

		// EL TITULO DE SU TARJETA DEL PANEL Y SU ESTADO, POR ID DE CAMPAÑA (2026-12-12):
		// { title, status, marca }.
		// Más en NOTAS-DEL-CODIGO.md, nota 114.
		const _apiDestinoPorId = {};

		// Guardar o anular, que es la regla de los cuatro mapas y no de uno: un nombre
		// que ya apunta a OTRA campaña deja de identificar nada y se queda en `null`.
		function _apuntaCampaña(mapa, clave, id) {
			if (!clave || !id) return;
			mapa[clave] = (clave in mapa && mapa[clave] !== id) ? null : id;
		}
		const _apiStatusSeen = {};
		let _apiDataReady = false;
		// GQL fallo Y el respaldo publico tampoco dio nada. Entonces el cero no es un dato:
		// el panel lo dice (ver createApiWarning) en vez de «no se encontraron campañas».
		let _apiSinDatos = false;

		// Wait for GQL state (captured in memory by the fetch interceptor)
		function _waitForGqlState(timeout = 20000) {
			const start = Date.now();
			return new Promise((resolve, reject) => {
				const interval = setInterval(() => {
					if (_gqlState.token && _gqlState.integrity) {
						clearInterval(interval);
						resolve({ ..._gqlState });
						return;
					}
					if (Date.now() - start > timeout) {
						clearInterval(interval);
						// Que pieza falto, y no un «timeout» a secas: es lo unico que
						// distingue un interceptor que no ve pasar nada (faltan las dos)
						// de una pagina que no pide integrity (falta solo esa).
						// Más en NOTAS-DEL-CODIGO.md, nota 115.
						reject('GQL state timeout — token: ' + (_gqlState.token ? 'si' : 'NO')
							+ ', client-integrity: ' + (_gqlState.integrity ? 'si' : 'NO')
							+ ', peticiones GQL vistas: ' + _gqlVistas);
					}
				}, 500);
			});
		}

		// GQL request helper
		// UNA RESPUESTA CON ERRORES Y SIN DATOS ES UN FALLO, NO UNA LISTA VACIA.
		// Más en NOTAS-DEL-CODIGO.md, nota 116.
		const GQL_TIMEOUT_MS = 15000;
		const _avisosGql = new Set();
		function _avisarErrorGql(op, que) {
			if (_avisosGql.has(op)) return;
			_avisosGql.add(op);
			console.warn('[Twitch Drops] GQL', op, 'fallo:', que);
		}
		async function _gqlRequest(body) {
			const s = await _waitForGqlState();
			const op = (Array.isArray(body) ? body[0] && body[0].operationName : body && body.operationName) || '?';
			// Con tope: una peticion colgada dejaba el panel en «Leyendo…» para siempre.
			const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
			const tope = ctrl ? setTimeout(() => ctrl.abort(), GQL_TIMEOUT_MS) : null;
			try {
				const res = await fetch("https://gql.twitch.tv/gql", {
					method: "POST",
					headers: {
						"accept": "*/*",
						"authorization": `OAuth ${s.token}`,
						"client-id": "kimne78kx3ncx6brgo4mv6wki5h1ko",
						"client-integrity": s.integrity,
						"client-session-id": s.sessionId,
						"client-version": s.clientVersion,
						"content-type": "text/plain;charset=UTF-8",
						"x-device-id": s.deviceId
					},
					body: JSON.stringify(body),
					signal: ctrl ? ctrl.signal : undefined
				});
				if (!res.ok) {
					_avisarErrorGql(op, 'HTTP ' + res.status);
					throw new Error('GQL ' + op + ': HTTP ' + res.status);
				}
				const json = await res.json();
				const primera = Array.isArray(json) ? json[0] : json;
				const errores = primera && primera.errors;
				if (Array.isArray(errores) && errores.length) {
					_avisarErrorGql(op, JSON.stringify(errores).slice(0, 300));
					if (!primera.data) throw new Error('GQL ' + op + ': ' + (errores[0] && errores[0].message || 'errors'));
				}
				return json;
			} finally {
				if (tope) clearTimeout(tope);
			}
		}

		// Get all drop campaigns + reward campaigns…
		// Más en NOTAS-DEL-CODIGO.md, nota 12.
		async function _gqlGetCampaigns() {
			const body = [{
				operationName: "ViewerDropsDashboard",
				variables: { fetchRewardCampaigns: true },
				extensions: { persistedQuery: { version: 1, sha256Hash: "69750554e0a81492f2d343558f84bdf3e324767650a2dbb6e79a3c629b4548cf" } }
			}];
			const res = await _gqlRequest(body);
			const data = res?.[0]?.data;
			// Con errores y sin la lista de campañas tampoco hay nada que pintar: es lo que
			// hace `IntegrityCheckFailed`, que anula `currentUser.dropCampaigns` y deja las
			// de recompensas al lado. Se lanza para caer al respaldo (ver fetchDropsFromAPI)
			// en vez de pintar media respuesta como si fuera entera.
			if (res?.[0]?.errors?.length && !Array.isArray(data?.currentUser?.dropCampaigns)) {
				throw new Error('ViewerDropsDashboard sin dropCampaigns: ' + (res[0].errors[0]?.message || 'errors'));
			}
			// El id del usuario, si viene: es lo que pide ahora `DropCampaignDetails`
			// (ver _idDeUsuario). Sale gratis de esta respuesta.
			if (data?.currentUser?.id) _miIdDeUsuario = String(data.currentUser.id);
			return {
				dropCampaigns: data?.currentUser?.dropCampaigns ?? [],
				rewardCampaigns: data?.rewardCampaignsAvailableToUser ?? []
			};
		}

		// EL `channelLogin` DE `DropCampaignDetails` ES AHORA EL ID DEL USUARIO, no un login.
		// Más en NOTAS-DEL-CODIGO.md, nota 13.
		let _miIdDeUsuario = null;
		let _idDeUsuarioEnVuelo = null;
		function _idDeUsuario() {
			if (_miIdDeUsuario) return Promise.resolve(_miIdDeUsuario);
			if (!_idDeUsuarioEnVuelo) {
				const consulta = _gqlRequest([{
					operationName: 'DropsHighlighterCurrentUser',
					query: 'query DropsHighlighterCurrentUser { currentUser { id } }'
				}]).then(r => {
					const id = r?.[0]?.data?.currentUser?.id;
					if (id) _miIdDeUsuario = String(id);
					return _miIdDeUsuario;
				}, () => null);
				const tope = new Promise(res => setTimeout(() => res(null), 4000));
				_idDeUsuarioEnVuelo = Promise.race([consulta, tope]);
			}
			return _idDeUsuarioEnVuelo;
		}

		// Get campaign details (timeBasedDrops)
		async function _gqlGetCampaignDetails(dropID, channelLogin) {
			// Con el id ya guardado no se espera ni un tick: la consulta sale igual que antes.
			const quien = _miIdDeUsuario || (await _idDeUsuario()) || channelLogin;
			const body = [{
				operationName: "DropCampaignDetails",
				variables: { dropID, channelLogin: quien },
				extensions: { persistedQuery: { version: 1, sha256Hash: "1f4903ecfff5d0ba12820e28288d3c524606b28916084214a8c0bb9a2043727a" } }
			}];
			const res = await _gqlRequest(body);
			const data = res?.[0]?.data ?? null;
			// El fallo de arriba fue mudo, asi que el siguiente se canta: un `user` nulo
			// es que el parametro ya no identifica a nadie. Una vez por carga.
			if (data && data.user === null && !_avisoDetalleSinUsuario) {
				_avisoDetalleSinUsuario = true;
				console.warn('[Twitch Drops] DropCampaignDetails devolvio user: null con channelLogin =',
					quien === _miIdDeUsuario ? '(tu id)' : quien, '-> las campañas saldran sin tramos.');
			}
			return data;
		}
		let _avisoDetalleSinUsuario = false;

		// EL ESTADO DE LOS GRUPOS DE LAS REWARD CAMPAIGNS (ver _estadoDeGrupos), en UNA
		// peticion para todas las del panel, con un alias por campaña.
		// Más en NOTAS-DEL-CODIGO.md, nota 117.
		const GRUPOS_SEL = 'id rewardGroups { id progressCriteria { repeatableConfig { repeatableTimes } } '
			+ 'self { status grantCount } rewards { name pool { rewards { name } } } }';
		let _avisoGruposSinRespuesta = false;

		async function _gqlGetEstadoDeGrupos(ids) {
			const validos = ids.filter(id => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 20);
			if (!validos.length) return {};
			const cuerpo = validos.map((id, i) => `c${i}: dropsCampaign(id: "${id}") { ${GRUPOS_SEL} }`).join(' ');
			const res = await _gqlRequest([{
				operationName: 'DropsHighlighterRewardGroups',
				query: `query DropsHighlighterRewardGroups { ${cuerpo} }`
			}]);
			const data = res?.[0]?.data;
			if (!data && !_avisoGruposSinRespuesta) {
				_avisoGruposSinRespuesta = true;
				console.warn('[Twitch Drops] dropsCampaign no contesto (' + JSON.stringify(res?.[0]?.errors || null).slice(0, 200)
					+ '): las campañas de recompensas se marcan contando, como antes.');
			}
			const out = {};
			validos.forEach((id, i) => { if (data && data['c' + i]) out[id] = data['c' + i]; });
			return out;
		}

		async function _pedirEstadoDeGrupos(ids) {
			let porCampaña = {};
			try { porCampaña = await _gqlGetEstadoDeGrupos([...new Set(ids)]); } catch (e) { return; }
			let grupos = 0, hechos = 0;
			for (const [cid, dc] of Object.entries(porCampaña)) {
				const gids = [];
				for (const g of (dc.rewardGroups || [])) {
					if (!g || !g.id || !g.self) continue;
					const contenido = new Set();
					for (const r of (g.rewards || [])) {
						if (r && r.name) contenido.add(_fold(String(r.name).toLowerCase()));
						for (const p of ((r && r.pool && r.pool.rewards) || [])) {
							if (p && p.name) contenido.add(_fold(String(p.name).toLowerCase()));
						}
					}
					_estadoDeGrupos[g.id] = {
						status: String(g.self.status || ''),
						grantCount: Number(g.self.grantCount) || 0,
						repeticiones: Number(g.progressCriteria?.repeatableConfig?.repeatableTimes) || 1,
						contenido
					};
					gids.push(g.id);
					grupos++;
					if (_estadoDeGrupos[g.id].status === 'CLAIMED') hechos++;
				}
				_gruposPorCampaña[cid] = gids;
			}
			console.log('[Twitch Drops] estado de los grupos de recompensas:', Object.keys(porCampaña).length,
				'campañas,', grupos, 'grupos,', hechos, 'completos');
			if (grupos) _refreshPanelAfterLateData();
		}

		// Get user inventory (drops in progress with currentMinutesWatched)…
		// Más en NOTAS-DEL-CODIGO.md, nota 14.
		const INVENTORY_HASHES = [
			"e7197a7e03be13e423118005966d097a2f44045b3642bfdb70820e01c8129fd6",
			"d86775d0ef16a63a33ad52e80eaff963b2d5b72fada7c991504a57496e1d8e4b"
		];

		async function _gqlGetInventory() {
			for (const hash of INVENTORY_HASHES) {
				const body = [{
					operationName: "Inventory",
					variables: { fetchRewardCampaigns: true },
					extensions: { persistedQuery: { version: 1, sha256Hash: hash } }
				}];
				let res = null;
				try { res = await _gqlRequest(body); } catch (e) { continue; }
				const inv = res?.[0]?.data?.currentUser?.inventory;
				if (inv) {
					if (hash !== INVENTORY_HASHES[0]) {
						console.warn('[Inventory] el hash nuevo no respondio; se uso el de respaldo.'
							+ ' Sin earnedDropRewards no se marcan emotes ni emblemas.');
					}
					return inv;
				}
			}
			return null;
		}

		// La consulta vieja devolvia `gameEventDrops` como lista suelta y la nueva lo
		// envuelve en una connection. Se leen las dos formas para que cambiar de hash
		// —o caer al respaldo— no deje el indice de reclamados a medias.
		function _gameEventDropsOf(inv) {
			if (Array.isArray(inv?.gameEventDrops)) return inv.gameEventDrops;
			return (inv?.gameEventDropsConnection?.edges || []).map(e => e?.node).filter(Boolean);
		}

		// dropID -> { current, required, dropName, rewards: [], imageUrl }
		const _inventoryProgress = {};
		let _inventoryProgressReady = false;
		// Los tramos que trajo la ULTIMA respuesta. `_inventoryProgress` no se vacia nunca,
		// asi que guarda tambien los de campañas que ya salieron de «en curso»; quien
		// pregunte por lo pendiente AHORA (_quedaGanadoSinReclamar) pregunta por estos.
		let _dropIdsDeLaUltimaLectura = new Set();

		// Ids de lo ya reclamado.
		// Más en NOTAS-DEL-CODIGO.md, nota 118.
		let _claimedDropIds = new Set();
		let _claimedBenefitIds = new Set();
		// El mismo historial, pero con la campaña pegada: "campaignId|benefitId".
		// Más en NOTAS-DEL-CODIGO.md, nota 119.
		let _claimedBenefitsByCampaign = new Set();
		// LO CONCEDIDO, POR CAMPAÑA: campaignId -> [{ id, name }].
		// Más en NOTAS-DEL-CODIGO.md, nota 15.
		let _earnedRewardsByCampaign = {};
		// EL ESTADO DE CADA GRUPO DE UNA REWARD CAMPAIGN, DICHO POR TWITCH:
		// Más en NOTAS-DEL-CODIGO.md, nota 16.
		let _estadoDeGrupos = {};
		let _gruposPorCampaña = {};
		// LAS RECOMPENSAS QUE SE CANJEAN CON UN CODIGO: `{ nombre, asset }` por cada una.
		// Más en NOTAS-DEL-CODIGO.md, nota 17.
		let _codeRewards = [];
		// Que los ids de campaña de earnedDropRewards son los MISMOS que los de las campañas
		// quedo comprobado el 2026-08-12 en la consola de este usuario (1 en curso, 65 en el
		// historial, casaron).
		// Más en NOTAS-DEL-CODIGO.md, nota 18.
		let _campaignScopeUsable = true;
		let _claimedIndexReady = false;
		// Turno de la ultima peticion. Con la relectura tras reclamar, ya puede haber
		// dos en vuelo —la del arranque y la del reclamo, o dos reclamos seguidos— y la
		// que contesta ULTIMA no tiene por que ser la que se pidio ultima: sin esto, una
		// respuesta vieja que llegara tarde volveria a poner el 🎁 sobre lo ya cobrado.
		let _inventorySeq = 0;

		async function fetchInventoryProgress() {
			const turno = ++_inventorySeq;
			try {
				const inv = await _gqlGetInventory();
				if (turno !== _inventorySeq) return;
				// NO SE PUDO LEER NO ES «NO TIENES NADA».
				// Más en NOTAS-DEL-CODIGO.md, nota 120.
				if (!inv) {
					console.warn('[Inventory] no se pudo leer: se conserva la lectura anterior'
						+ (_inventoryProgressReady ? '.' : ' (no habia ninguna).'));
					return;
				}
				const campaigns = inv?.dropCampaignsInProgress || [];
				const claimedDrops = new Set();
				const claimedBenefits = new Set();
				const claimedByCampaign = new Set();
				const campaignIdsInProgress = new Set();
				// Los tramos que Twitch MISMO da por reclamados, con su campaña.
				// Más en NOTAS-DEL-CODIGO.md, nota 121.
				const reclamadosEnCurso = [];
				const dropIdsLeidos = new Set();
				let conEstadoPropio = 0;
				for (const c of campaigns) {
					if (c?.id) campaignIdsInProgress.add(c.id);
					// EL ESTADO, SI ESTA CONSULTA LO TRAE, y sale gratis: esta respuesta
					// ya esta pagada.
					// Más en NOTAS-DEL-CODIGO.md, nota 122.
					if (c?.id && (c.status || c.endAt)) {
						_apiCampaignStatusById[c.id] = _campaignStatus(c);
						conEstadoPropio++;
					}
					for (const drop of (c.timeBasedDrops || [])) {
						if (!drop?.id) continue;
						dropIdsLeidos.add(drop.id);
						const rewardEdges = drop.benefitEdges || [];
						_inventoryProgress[drop.id] = {
							current: drop.self?.currentMinutesWatched || 0,
							required: drop.requiredMinutesWatched || 0,
							dropName: drop.name || '',
							rewards: rewardEdges.map(b => b.benefit?.name).filter(Boolean),
							imageUrl: rewardEdges[0]?.benefit?.imageAssetURL || '',
							// Emote o emblema: Twitch lo concede solo y su `isClaimed` se
							// queda en false para siempre (ver AUTO_GRANTED_TYPES). Sin esto
							// contaria como «ganado sin reclamar» y el viaje al inventario
							// iria a por un boton que no existe.
							autoGranted: _autoGrantedFrom(rewardEdges)
						};
						if (drop.self?.isClaimed) {
							claimedDrops.add(drop.id);
							const ids = rewardEdges.map(b => b?.benefit?.id).filter(Boolean);
							if (c?.id && ids.length) reclamadosEnCurso.push({ cid: c.id, benefitIds: ids });
						}
					}
				}
				for (const g of _gameEventDropsOf(inv)) {
					if (g?.id) claimedBenefits.add(g.id);
				}
				// La fuente que faltaba.
				// Más en NOTAS-DEL-CODIGO.md, nota 19.
				const campaignIdsEarned = new Set();
				const earnedByCampaign = {};
				const codigos = [];
				const codigosVistos = new Set();
				for (const edge of (inv?.earnedDropRewards?.edges || [])) {
					const n = edge?.node;
					if (!n || n.status !== 'CLAIMED') continue;
					const cid = n.campaign?.id || '';
					if (cid) campaignIdsEarned.add(cid);
					// El nombre de lo concedido, guardado aparte y por campaña. Se
					// deduplica por id porque un mismo premio puede llegar por las dos
					// vias (`n.id` y `n.item.id` son el mismo valor en los volcados).
					const nombre = n.item?.name || '';
					const rid = n.item?.id || n.id || '';
					if (n.item?.distributionType === 'CODE' && !codigosVistos.has(rid)) {
						codigosVistos.add(rid);
						const asset = (String(n.item?.thumbnailURL || '')
							.match(/REWARD\/([0-9a-fA-F-]{8,})\./) || [])[1] || '';
						codigos.push({ nombre: _fold(nombre.toLowerCase()), asset });
					}
					if (cid && nombre) {
						if (!earnedByCampaign[cid]) earnedByCampaign[cid] = [];
						if (!earnedByCampaign[cid].some(x => x.id === rid && x.name === nombre)) {
							earnedByCampaign[cid].push({ id: rid, name: nombre });
						}
					}
					if (n.id) {
						claimedBenefits.add(n.id);
						if (cid) claimedByCampaign.add(cid + '|' + n.id);
					}
					if (n.item?.id) {
						claimedBenefits.add(n.item.id);
						if (cid) claimedByCampaign.add(cid + '|' + n.item.id);
					}
				}
				// Las dos formas en que acotar dejaria de valer, y solo esas dos.
				// Más en NOTAS-DEL-CODIGO.md, nota 20.
				let scopeUsable = true;
				let motivo = '';
				let casan = 0;
				let noCasan = 0;
				for (const r of reclamadosEnCurso) {
					for (const bid of r.benefitIds) {
						if (claimedByCampaign.has(r.cid + '|' + bid)) casan++;
						// Solo cuenta en contra lo que SI esta en el historial: un tramo
						// recien reclamado que aun no ha llegado alli no dice nada, y
						// tomarlo por desajuste apagaria el acotado por pura latencia.
						else if (claimedBenefits.has(bid)) noCasan++;
					}
				}
				if (claimedBenefits.size > 0 && claimedByCampaign.size === 0) {
					// El historial llego sin campaña por nodo: la consulta persistida
					// habra cambiado de forma otra vez. Acotar dejaria todo sin marcar.
					scopeUsable = false;
					motivo = 'earnedDropRewards no trae campaign.id';
				} else if (casan === 0 && noCasan > 0) {
					scopeUsable = false;
					motivo = noCasan + ' tramos ya reclamados constan en el historial, pero bajo otra campaña';
				}
				// Se dice SIEMPRE en que modo quedo y por que, porque desde fuera los dos
				// modos se ven igual hasta que uno marca de mas o de menos. Y se dice con
				// que se decidio: sin los dos contadores del control positivo, un plano
				// por latencia y uno por desajuste de verdad se leen igual.
				console.log('[Twitch Drops] indice de reclamados:',
					scopeUsable ? 'acotado por campaña' : 'plano (benefit a secas) <- ' + motivo,
					'| campañas en curso', campaignIdsInProgress.size,
					'| campañas en el historial', campaignIdsEarned.size,
					'| benefits', claimedBenefits.size,
					'| pares campaña+benefit', claimedByCampaign.size,
					'| tramos reclamados en curso: casan', casan, 'y no casan', noCasan,
					'| campañas en curso que traen su propio estado', conEstadoPropio + '/' + campaigns.length);
				_claimedDropIds = claimedDrops;
				_dropIdsDeLaUltimaLectura = dropIdsLeidos;
				_claimedBenefitIds = claimedBenefits;
				_claimedBenefitsByCampaign = claimedByCampaign;
				_earnedRewardsByCampaign = earnedByCampaign;
				_codeRewards = codigos;
				// Solo cuando hay alguna: es la lista que decide que avisos NO se borran,
				// asi que poder contrastarla con lo que se ve en el centro de
				// notificaciones es lo unico que hace comprobable esa regla.
				if (codigos.length) {
					console.log('[Twitch Drops] recompensas de CODIGO en tu historial (su aviso no se borra):',
						codigos.length, codigos.map(c => c.nombre));
				}
				_campaignScopeUsable = scopeUsable;
				_claimedIndexReady = true;
				_inventoryProgressReady = true;
				// Los badges ya estan pintados (los nombres salen de otra consulta,
				// mas rapida); este es el pase que les añade las marcas de obtenido.
				// Más en NOTAS-DEL-CODIGO.md, nota 123.
				_refreshPanelAfterLateData();
				// El aviso de "sin inventario" se apaga aqui y no cuando vence el
				// temporizador: este es el momento en que la afirmacion deja de ser
				// cierta.
				_updateInventoryWarning();
				// Y si estas en campañas con algo ganado sin cobrar, al inventario a
				// cobrarlo (ver _quizaViajarAReclamar).
				_quizaViajarAReclamar();
			} catch (e) {
				console.warn('[Inventory] fetch failed:', e);
			}
		}

		// =============================================
		// LOS TRAMOS QUE NO SE RECLAMAN
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 21.
		const AUTO_GRANTED_TYPES = ['EMOTE', 'BADGE'];

		// Marcador que Twitch mete en el enlace del aviso de «te concedimos esto».
		// Más en NOTAS-DEL-CODIGO.md, nota 22.
		const EARNED_REWARD_NOTIF_MARK = 'quests_viewer_reward_campaign_earned';

		function _autoGrantedFrom(benefitEdges) {
			const tipos = (benefitEdges || []).map(b => b.benefit?.distributionType);
			return tipos.length > 0 && tipos.every(t => AUTO_GRANTED_TYPES.includes(t));
		}

		// Devuelve null —no false— mientras no haya llegado el inventario. Sin datos
		// no se marca nada, en vez de pintar todo como no obtenido, que seria mentir
		// en la direccion contraria y encima con aspecto de dato.
		function _isDropClaimed(drop) {
			if (!_claimedIndexReady || !drop) return null;
			if (drop.id && _claimedDropIds.has(drop.id)) return true;
			// El tramo que se concede solo esta obtenido en cuanto el tiempo esta hecho.
			// Se mira contra el inventario y no contra un contador propio: si la campaña
			// no esta ahi no se sabe cuanto llevas, y entonces esto no opina.
			if (drop.autoGranted && drop.id) {
				const p = _inventoryProgress[drop.id];
				const required = p ? (Number(p.required) || 0) : 0;
				if (p && required > 0 && (Number(p.current) || 0) >= required) return true;
			}
			// CONTENEDORES: una reward campaign no reparte premios, reparte cajas —«Poké Ball»,
			// «Great Ball»— que se abren solas al cumplir el tiempo y sueltan un emblema.
			// Más en NOTAS-DEL-CODIGO.md, nota 23.
			if (drop.rewardCampaign) {
				// LO PRIMERO, LO QUE DICE TWITCH DEL GRUPO (2026-11-26, ver
				// _estadoDeGrupos).
				// Más en NOTAS-DEL-CODIGO.md, nota 124.
				const grupo = drop.groupId ? _estadoDeGrupos[drop.groupId] : null;
				if (grupo) {
					if (grupo.status === 'CLAIMED') return true;
					if (grupo.repeticiones > 1) return false;
				}
				// POR NOMBRE, ANTES QUE POR CUENTA.
				// Más en NOTAS-DEL-CODIGO.md, nota 24.
				if (drop.campaignId && drop.name) {
					const nombre = _fold(String(drop.name).toLowerCase());
					const conEseNombre = (_earnedRewardsByCampaign[drop.campaignId] || [])
						.filter(r => r && _fold(String(r.name || '').toLowerCase()) === nombre).length;
					if (conEseNombre > 0 && conEseNombre >= (Number(drop.homonimosEnCampaña) || 1)) return true;
				}
				// LA CUENTA SOLO VALE SI TODAS LAS CAJAS SON LA MISMA (ver cajasIguales,
				// donde se construyen estas filas).
				// Más en NOTAS-DEL-CODIGO.md, nota 125.
				const gruposPrometidos = Number(drop.campaignGroups) || 0;
				if (grupo || !drop.campaignId || gruposPrometidos <= 0 || !drop.cajasIguales) return false;
				const concedidos = (_earnedRewardsByCampaign[drop.campaignId] || []).length;
				return concedidos >= gruposPrometidos;
			}

			// El cruce por benefit es un RECURSO, no la fuente buena, y solo vale…
			// Más en NOTAS-DEL-CODIGO.md, nota 25.
			// «Esta en el inventario» es la ULTIMA lectura, no `_inventoryProgress`: ese no se
			// vacia nunca, y al reclamar el ultimo tramo Twitch saca la campaña de «en curso».
			// Su entrada vieja (cumplido, sin reclamar) cerraba este cruce y dejaba el 🎁 hasta
			// recargar con todo ya en el historial. Visto el 2026-12-13 con Overwatch S6.
			if (!(drop.id && _dropIdsDeLaUltimaLectura.has(drop.id))) {
				// Hacen falta TODOS: un tramo entrega varias recompensas de golpe, asi
				// que con una sola concedida no se puede dar el tramo por reclamado.
				const benefitIds = drop.benefitIds || [];
				if (benefitIds.length === 0) return false;
				// Sin campaña —el respaldo publico no la trae— o sin poder fiarse de que
				// los ids casen, se sigue mirando el conjunto plano: es menos preciso,
				// pero es lo que habia y marca de mas, no de menos.
				const scoped = _campaignScopeUsable && drop.campaignId;
				const has = scoped
					? (id => _claimedBenefitsByCampaign.has(drop.campaignId + '|' + id))
					: (id => _claimedBenefitIds.has(id));
				if (benefitIds.every(has)) return true;
			}
			return false;
		}

		// Ganado y sin reclamar: el tiempo ya esta hecho y solo falta pulsar.
		// Más en NOTAS-DEL-CODIGO.md, nota 126.
		function _isDropEarned(drop) {
			if (!_inventoryProgressReady || !drop) return null;
			if (_isDropClaimed(drop) === true) return false;
			// Lo mismo que en _isDropClaimed: «en el inventario» es la ultima lectura. Un tramo
			// de una campaña que ya salio de «en curso» no se puede pulsar desde ningun sitio,
			// asi que su 🎁 seria un aviso sin boton, por muy cumplido que lo guarde la entrada vieja.
			if (!drop.id || !_dropIdsDeLaUltimaLectura.has(drop.id)) return false;
			const p = _inventoryProgress[drop.id];
			if (!p) return false;
			const required = Number(p.required) || 0;
			return required > 0 && (Number(p.current) || 0) >= required;
		}

		// =============================================
		// TOOLTIP + MODAL: TIEMPO RESTANTE EN DROPS EN PROGRESO
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 26.
		function formatHoursMinutes(totalMinutes) {
			const m = Math.max(0, Math.round(totalMinutes));
			const d = Math.floor(m / 1440);
			const h = Math.floor((m % 1440) / 60);
			const mm = m % 60;
			const partes = [];
			if (d > 0) partes.push(`${d}d`);
			if (h > 0) partes.push(`${h}h`);
			if (mm > 0 || partes.length === 0) partes.push(`${mm}m`);
			return partes.join(' ');
		}

		// Parse "45% de 1 hora 30 minutos" / "45% of 1 hour 30 minutes" / "45% / 5 h" from
		// a per-tier card. Combines hours+minutes when both appear (the previous version
		// broke after the first match and read "1 hora 30 minutos" as 60 instead of 90).
		function _parseProgressFromCard(card) {
			// FORMATO DIRECTO: «6/20m (Day 1)».
			// Más en NOTAS-DEL-CODIGO.md, nota 27.
			for (const p of card.querySelectorAll('p')) {
				const m = (p.textContent || '').match(/(\d+)\s*\/\s*(\d+)\s*(min|m|h)\b\s*(?:\(([^)]+)\))?/i);
				if (!m) continue;
				const factor = m[3].toLowerCase() === 'h' ? 60 : 1;
				const required = parseInt(m[2], 10) * factor;
				if (!required) continue;
				const first = card.querySelector('p');
				return {
					current: parseInt(m[1], 10) * factor,
					required,
					// LA ETIQUETA DEL DIA, tal cual la escribe Twitch: «Day 1».
					// Más en NOTAS-DEL-CODIGO.md, nota 127.
					dayLabel: (m[4] || '').trim(),
					dropName: (first && first !== p) ? first.textContent.trim() : ''
				};
			}

			const bar = card.querySelector('[role="progressbar"]');
			const pct = bar ? parseInt(bar.getAttribute('aria-valuenow') || '', 10) : NaN;
			if (!Number.isFinite(pct)) return null;
			const pNodes = card.querySelectorAll('p');
			let totalMinutes = 0;
			for (const p of pNodes) {
				const txt = (p.textContent || '').toLowerCase();
				let h = 0, m = 0;
				const mHours = txt.match(/(\d+(?:[.]\d+)?)\s*(?:hours?|horas?|stunden?|heures?|ore|godzin|h\b)/);
				if (mHours) h = parseFloat(mHours[1].replace(',', '.'));
				const mMin = txt.match(/(\d+)\s*(?:minutes?|minutos?|min\b)/);
				if (mMin) m = parseInt(mMin[1], 10);
				if (h > 0 || m > 0) {
					totalMinutes = Math.round(h * 60) + m;
					break;
				}
			}
			if (!totalMinutes) return null;
			const current = Math.round(totalMinutes * (pct / 100));
			const name = card.querySelectorAll('p')?.[0]?.textContent?.trim() || '';
			return { current, required: totalMinutes, dropName: name || '' };
		}

		// =============================================
		// LOS AVISOS SON DEL SCRIPT, NO DEL SITIO
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 28.
		const TIP_ID = 'twitch-drops-tip';
		const TIP_STASH_ATTR = 'data-twitch-tip';
		// Al raton se le da un cuarto de segundo: sin retardo, cruzar el panel
		// enciende y apaga ocho cajas seguidas. Por teclado sale al instante, porque
		// llegar tabulando ya es intencion.
		const TIP_DELAY_MS = 250;
		const TIP_GAP = 10;      // hueco entre la caja y aquello a lo que se ancla
		const TIP_MARGIN = 8;    // margen que se respeta al borde de la ventana
		// Donde vive un aviso nuestro.
		// Más en NOTAS-DEL-CODIGO.md, nota 128.
		const TIP_SCOPE = '#twitch-drops-panel, .twitch-drop-page-mark, ' +
			'[data-drop-tooltip-attached], [data-drop-own-tip], [data-drop-dir-filtered], .twitch-live-badge';
		// Un control con aviso es el que tiene `title`... o el que lo tiene guardado,
		// porque mientras la caja esta arriba el atributo no esta.
		const TIP_SELECTOR = `[title], [${TIP_STASH_ATTR}]`;

		let _tipEl = null;
		let _tipAnchor = null;
		let _tipPending = null;
		let _tipTimer = null;
		let _tipBound = false;

		function _ensureTipNode() {
			if (_tipEl && document.body.contains(_tipEl)) return _tipEl;
			const el = document.createElement('div');
			el.id = TIP_ID;
			// Es un aviso, y decirlo cuesta un atributo: asi un lector de pantalla
			// no lo lee como un parrafo suelto que aparece de la nada.
			el.setAttribute('role', 'tooltip');
			Object.assign(el.style, {
				position: 'fixed', top: '0', left: '0', zIndex: '999999',
				background: colors.surface, color: colors.text,
				border: `1px solid ${colors.purple}`, borderRadius: '6px',
				padding: '8px 10px', fontSize: '12px', lineHeight: '1.35',
				fontFamily: 'Inter, system-ui, sans-serif',
				boxShadow: '0 4px 16px rgba(0,0,0,0.55)',
				// Varios avisos son frases de dos oraciones (el de los filtros, el de
				// "lo mas barato"): con el `nowrap` de antes saldrian en una linea
				// infinita fuera de la pantalla.
				maxWidth: '300px', whiteSpace: 'normal',
				// La caja no puede robarle el hover al control ni taparle el clic.
				pointerEvents: 'none', opacity: '0',
				transition: 'opacity 120ms ease'
			});
			document.body.appendChild(el);
			_tipEl = el;
			return el;
		}

		// El peso 600 se reserva para los avisos que son UN VALOR —"Tiempo restante:
		// 16m", el "30 min" de un badge—, no para la prosa. Es la unica diferencia
		// entre los dos tipos de aviso, y vive en el texto y no en la caja: dos cajas
		// distintas en el mismo panel se leerian como dos cosas distintas.
		function _tipIsValue(text) {
			return /\d/.test(text) && text.length <= 40;
		}

		// Coloca la caja.
		// Más en NOTAS-DEL-CODIGO.md, nota 129.
		function _positionTip(anchor) {
			const el = _ensureTipNode();
			const panel = anchor.closest('#twitch-drops-panel');
			const box = el.getBoundingClientRect();
			const a = anchor.getBoundingClientRect();
			const vw = document.documentElement.clientWidth;
			const vh = document.documentElement.clientHeight;
			let left, top;
			if (panel) {
				const p = panel.getBoundingClientRect();
				left = p.left - box.width - TIP_GAP;
				if (left < TIP_MARGIN) left = p.right + TIP_GAP;
				top = a.top + a.height / 2 - box.height / 2;
			} else {
				left = a.left + a.width / 2 - box.width / 2;
				top = a.top - box.height - TIP_GAP;
				if (top < TIP_MARGIN) top = Math.min(a.bottom + TIP_GAP, vh - box.height - TIP_MARGIN);
			}
			left = Math.max(TIP_MARGIN, Math.min(left, vw - box.width - TIP_MARGIN));
			top = Math.max(TIP_MARGIN, Math.min(top, vh - box.height - TIP_MARGIN));
			el.style.left = `${left}px`;
			el.style.top = `${top}px`;
		}

		// El texto de una fila de progreso se calcula al apuntarla, porque los
		// minutos que faltan cambian mientras ves el stream.
		// Más en NOTAS-DEL-CODIGO.md, nota 130.
		function _tipDynamicText(anchor) {
			if (!anchor || anchor.dataset.dropTooltipAttached !== 'true') return '';
			const progress = _resolveDropProgress(anchor.dataset.dropId || null, anchor);
			if (!progress) return '';
			const remaining = Math.max(0, progress.required - progress.current);
			return `${t.timeRemaining}: ${formatHoursMinutes(remaining)}`;
		}

		function _showTip(anchor) {
			// El panel se repinta entero con innerHTML en cada filtro, cada orden y
			// cada dato que llega, asi que el control apuntado puede haber dejado de
			// existir durante el cuarto de segundo de espera.
			if (!anchor || !anchor.isConnected) return;
			const text = _tipDynamicText(anchor) ||
				anchor.getAttribute('title') || anchor.getAttribute(TIP_STASH_ATTR) || '';
			if (!text) return;
			const el = _ensureTipNode();
			el.textContent = text;
			el.style.fontWeight = _tipIsValue(text) ? '600' : '400';
			// El `title` se GUARDA, no se borra: es el respaldo si esto falla y el
			// nombre accesible del control. Y se esconde mientras la caja esta
			// arriba para no tener los dos avisos a la vez.
			anchor.setAttribute(TIP_STASH_ATTR, text);
			anchor.removeAttribute('title');
			_tipAnchor = anchor;
			el.style.opacity = '1';
			_positionTip(anchor);
		}

		function _hideTip() {
			if (_tipTimer) { clearTimeout(_tipTimer); _tipTimer = null; }
			_tipPending = null;
			if (_tipAnchor) {
				const stashed = _tipAnchor.getAttribute(TIP_STASH_ATTR);
				if (stashed) {
					_tipAnchor.title = stashed;
					_tipAnchor.removeAttribute(TIP_STASH_ATTR);
				}
				_tipAnchor = null;
			}
			if (_tipEl) _tipEl.style.opacity = '0';
		}

		function _tipTargetFrom(node) {
			if (!node || !node.closest) return null;
			const el = node.closest(TIP_SELECTOR);
			return el && el.closest(TIP_SCOPE) ? el : null;
		}

		function _tipEnter(target) {
			if (!target) { if (_tipAnchor || _tipPending) _hideTip(); return; }
			if (target === _tipAnchor || target === _tipPending) return;
			_hideTip();
			_tipPending = target;
			_tipTimer = setTimeout(() => { _tipPending = null; _showTip(target); }, TIP_DELAY_MS);
		}

		// Una sola vez y por delegacion: no hay nada que reenganchar cuando el panel
		// se repinta, y un control nuevo hereda el aviso gratis por tener `title`.
		function _initOwnTooltips() {
			if (_tipBound) return;
			_tipBound = true;
			// `mouseover` salta en CADA elemento al que se entra, tambien en los que
			// no llevan aviso: por eso cierra la caja el simple hecho de salir del
			// control, sin necesidad de un mouseout aparte.
			document.addEventListener('mouseover', (e) => _tipEnter(_tipTargetFrom(e.target)));
			// Con el puntero fuera del documento ya no hay mouseover que la cierre.
			document.addEventListener('mouseleave', _hideTip);
			// focusin/focusout y NUNCA focus/blur: los de arriba burbujean.
			document.addEventListener('focusin', (e) => {
				const target = _tipTargetFrom(e.target);
				_hideTip();
				if (target) _showTip(target);
			});
			document.addEventListener('focusout', _hideTip);
			// Con la pagina en movimiento la caja se queda flotando fuera de sitio, y
			// tras un clic estorba (el control ya hizo lo suyo).
			window.addEventListener('scroll', _hideTip, { passive: true, capture: true });
			window.addEventListener('resize', _hideTip, { passive: true });
			document.addEventListener('click', _hideTip, true);
		}

		function _resolveDropProgress(dropID, card) {
			// The DOM is authoritative for current/required: aria-valuenow and the
			// "X% de N horas" text are always for THIS card and stay accurate while
			// the user watches.
			// Más en NOTAS-DEL-CODIGO.md, nota 131.
			const fromDom = _parseProgressFromCard(card);
			const fromApi = dropID ? _inventoryProgress[dropID] : null;
			console.debug(`[Progress] dropID=${dropID} fromDom=`, fromDom, 'fromApi=', fromApi);
			if (fromDom) {
				return {
					current: fromDom.current,
					required: fromDom.required,
					dayLabel: fromDom.dayLabel || '',
					dropName: fromDom.dropName || (fromApi && fromApi.dropName) || '',
					rewards: (fromApi && fromApi.rewards) || [],
					imageUrl: (fromApi && fromApi.imageUrl) || ''
				};
			}
			if (fromApi && fromApi.required > 0) return fromApi;
			return null;
		}

		function _openDropModal(dropID, card) {
			const progress = _resolveDropProgress(dropID, card);
			if (!progress) return;
			const remaining = Math.max(0, progress.required - progress.current);
			const pct = progress.required > 0
				? Math.round((progress.current / progress.required) * 100)
				: 0;

			const { overlay, box } = createModalContainer();
			box.style.minWidth = 'min(320px, 100%)';
			box.style.padding = '24px 28px';

			// Header con imagen + nombre
			const header = document.createElement('div');
			Object.assign(header.style, { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' });
			const cardImg = card.querySelector('img.inventory-drop-image, img.inventory-opacity-2');
			const imgSrc = progress.imageUrl || (cardImg ? cardImg.src : '');
			if (imgSrc) {
				const img = document.createElement('img');
				img.src = imgSrc;
				Object.assign(img.style, {
					width: '56px', height: '56px', borderRadius: '8px', objectFit: 'cover',
					border: `1px solid ${colors.border}`
				});
				header.appendChild(img);
			}
			const titleWrap = document.createElement('div');
			const title = document.createElement('div');
			title.textContent = progress.dropName || t.dropDetails;
			Object.assign(title.style, { fontSize: '16px', fontWeight: '700', color: colors.text });
			titleWrap.appendChild(title);
			const subtitle = document.createElement('div');
			subtitle.textContent = t.dropDetails;
			Object.assign(subtitle.style, { fontSize: '11px', color: colors.gray, marginTop: '2px' });
			titleWrap.appendChild(subtitle);
			header.appendChild(titleWrap);
			box.appendChild(header);

			const lineProgress = document.createElement('div');
			lineProgress.style.marginBottom = '6px';
			// El dia se pega al porcentaje y no en una linea aparte, porque es lo que lo
			// acota: «100% · Day 1» ya no se lee como «se acabo». Va sin traducir y sin
			// clave i18n nueva —es la cadena de Twitch— y cuando la tarjeta no trae dia
			// (el formato de siempre, «10 % de 1 hora») no se escribe nada.
			const dia = progress.dayLabel ? ` · ${progress.dayLabel}` : '';
			lineProgress.innerHTML = `<span style="color:${colors.gray}">${t.progress}:</span> <span style="font-weight:600">${progress.current} / ${progress.required} ${t.minutesShort} · ${pct}%${dia}</span>`;
			box.appendChild(lineProgress);

			const lineRemaining = document.createElement('div');
			lineRemaining.style.marginBottom = '12px';
			lineRemaining.innerHTML = `<span style="color:${colors.gray}">${t.timeRemaining}:</span> <span style="font-weight:700;color:${colors.purple}">${formatHoursMinutes(remaining)}</span>`;
			box.appendChild(lineRemaining);

			if (progress.rewards && progress.rewards.length > 0) {
				const rewardsTitle = document.createElement('div');
				rewardsTitle.textContent = `${t.rewards}:`;
				Object.assign(rewardsTitle.style, { color: colors.gray, fontSize: '12px', marginBottom: '4px' });
				box.appendChild(rewardsTitle);
				const ul = document.createElement('ul');
				Object.assign(ul.style, { margin: '0 0 12px 0', paddingLeft: '18px' });
				for (const r of progress.rewards) {
					const li = document.createElement('li');
					li.textContent = r;
					li.style.fontSize = '13px';
					ul.appendChild(li);
				}
				box.appendChild(ul);
			}

			const actions = document.createElement('div');
			Object.assign(actions.style, { display: 'flex', justifyContent: 'flex-end', gap: '8px' });
			const closeBtn = document.createElement('button');
			closeBtn.textContent = t.accept || 'OK';
			Object.assign(closeBtn.style, {
				padding: '6px 12px', backgroundColor: colors.surface,
				color: colors.purple, border: `1px solid ${colors.purple}`,
				borderRadius: '6px', cursor: 'pointer', fontWeight: '600'
			});
			const detach = attachDismissHandlers(overlay, () => { closeOverlayAnimated(overlay); });
			closeBtn.onclick = () => { detach(); closeOverlayAnimated(overlay); };
			actions.appendChild(closeBtn);
			box.appendChild(actions);

			document.body.appendChild(overlay);
			try { setInertOnBodyChildrenExcept(overlay, true); } catch (e) { /* noop */ }
			requestAnimationFrame(() => {
				overlay.style.opacity = '1';
				box.style.transform = 'translateY(0) scale(1)';
				box.style.opacity = '1';
			});
			setTimeout(() => { closeBtn.focus(); }, 100);
		}

		// Walks up from a per-tier image (img.inventory-opacity-2) and returns the smallest
		// ancestor that contains exactly ONE [role="progressbar"].
		// Más en NOTAS-DEL-CODIGO.md, nota 29.
		function _algoEnCurso(el) {
			if (!el) return false;
			for (const barra of el.querySelectorAll('[role="progressbar"]')) {
				const v = Number(barra.getAttribute('aria-valuenow'));
				if (!Number.isFinite(v) || v < 100) return true;
			}
			return false;
		}

		// Lo que no tiene barra propia —una baldosa de «Reclamada»— sube hasta la primera
		// que encuentre, y con UNA sola campaña en curso esa era la de la pagina entera:
		// el tooltip del tramo y el cursor de mano acababan en `inventory-page`.
		// Más en NOTAS-DEL-CODIGO.md, nota 132.
		function _findPerCardWrapper(img) {
			let el = img.parentElement;
			while (el && el !== document.body) {
				if (_abarcaVariasRejillas(el)) return null;
				const bars = el.querySelectorAll('[role="progressbar"]');
				if (bars.length >= 2) return null;
				if (bars.length === 1) return el;
				el = el.parentElement;
			}
			return null;
		}

		// Best-effort: match a per-tier card to its API entry by tier name.
		// Más en NOTAS-DEL-CODIGO.md, nota 133.
		function _findDropIDByCardName(cardWrapper) {
			const nameEl = cardWrapper.querySelector('p');
			const name = nameEl ? nameEl.textContent.trim() : '';
			if (!name) return null;
			for (const [id, info] of Object.entries(_inventoryProgress)) {
				const apiName = (info && info.dropName) || '';
				if (!apiName) continue;
				if (apiName === name || apiName.includes(name) || name.includes(apiName)) {
					return id;
				}
			}
			return null;
		}

		function attachDropTooltipAndModal(card, dropID) {
			if (!card || card.dataset.dropTooltipAttached === 'true') return;
			card.dataset.dropTooltipAttached = 'true';
			card.style.cursor = 'pointer';

			// El aviso ya no se engancha aqui: lo pinta el motor por delegacion
			// leyendo el `title`, igual que los del panel (ver _initOwnTooltips).
			// Más en NOTAS-DEL-CODIGO.md, nota 134.
			if (dropID) card.dataset.dropId = dropID;
			const progress = _resolveDropProgress(dropID, card);
			if (progress) {
				const remaining = Math.max(0, progress.required - progress.current);
				card.title = `${t.timeRemaining}: ${formatHoursMinutes(remaining)}`;
			}
			card.addEventListener('click', (e) => {
				if (e.target.closest('a, button, input')) return;
				e.preventDefault();
				e.stopPropagation();
				_hideTip();
				_openDropModal(dropID, card);
			});
		}

		// Main: fetch drops via GQL, fallback to public API
		async function fetchDropsFromAPI() {
			try {
				await _fetchDropsViaGQL();
			} catch (e) {
				console.warn('[GQL] Failed, falling back to public API:', e);
				_apiSinDatos = !(await _fetchDropsViaPublicAPI());
			}
			_apiDataReady = true;
			const _apiLoadingEl = document.getElementById("twitch-drops-api-loading");
			if (_apiLoadingEl) _apiLoadingEl.style.display = "none";
			_updateApiWarning();
			// Process snapshots from API data regardless of current page
			_processSnapshotsFromAPI();
			// Antes del reparto por paginas a proposito: en `/drops/campaigns` el indice
			// de campañas es lo UNICO que sabe de que campaña es cada enlace, y esa rama
			// no pasa por `_refreshPanelAfterLateData`. Ponerlo solo alli dejaba los
			// enlaces de campañas con el de Twitch para siempre.
			_refrescarEnlacesTrasLaApi();
			if (location.pathname.includes('/campaigns')) {
				// Re-escanea la pagina y repinta entero: ahora si hay fechas y tramos
				// con los que ordenar y filtrar.
				highlightAndLinkDrops();
			} else {
				// El indice de estados acaba de existir, y el barrido del inventario ya
				// termino: sin esto, una campaña cerrada no se esconderia hasta recargar.
				_esconderCampañasCaducadas();
				_refreshPanelAfterLateData();
			}
		}

		// En que solapa cae una campaña.
		// Más en NOTAS-DEL-CODIGO.md, nota 135.
		function _campaignStatus(campaign) {
			const raw = String((campaign && campaign.status) || '');
			const now = Date.now();
			const end = Date.parse((campaign && campaign.endAt) || '');
			const start = Date.parse((campaign && campaign.startAt) || '');
			if (raw === 'EXPIRED' || (Number.isFinite(end) && end <= now)) return 'expired';
			if (Number.isFinite(start) && start > now) return 'upcoming';
			return raw === 'ACTIVE' ? 'active' : 'upcoming';
		}

		// Twitch sirve las imagenes con plantilla —el box art lleva {width}x{height}— y el
		// <img> de la tarjeta pide la URL tal cual, asi que una con llaves no carga.
		// Más en NOTAS-DEL-CODIGO.md, nota 30.
		function _imageUrlOf(raw) {
			if (!raw) return '';
			if (typeof raw === 'string') return raw;
			if (typeof raw !== 'object') return '';
			for (const v of Object.values(raw)) {
				if (typeof v === 'string' && /^https?:\/\//.test(v)) return v;
			}
			return '';
		}

		// La CARATULA manda, y las imagenes propias de la campaña quedan de respaldo.
		// Más en NOTAS-DEL-CODIGO.md, nota 31.
		function _boxArtUrlOf(c) {
			const raw = _imageUrlOf(c && c.game && c.game.boxArtURL);
			if (!raw) return '';
			return String(raw).replace('{width}', '144').replace('{height}', '192');
		}

		function _apiImage(c) {
			const raw = _imageUrlOf(c && c.game && c.game.boxArtURL)
				|| _imageUrlOf(c && c.imageURL)
				|| _imageUrlOf(c && c.image)
				|| _imageUrlOf(c && c.owner && c.owner.profileImageURL);
			if (!raw) return '';
			return String(raw).replace('{width}', '144').replace('{height}', '192');
		}

		// El NOMBRE del juego lo traduce Twitch en la pagina y no en la API: el DOM dice
		// "Eventos especiales" donde la API dice "Special Events", y "DJ" donde dice "DJs".
		// Más en NOTAS-DEL-CODIGO.md, nota 32.
		function _gameIdFromBoxArt(url) {
			const m = String(url || '').match(/ttv-boxart\/(\d+)/);
			return m ? m[1] : '';
		}
		function _gameIdOf(c) {
			const id = c && c.game && c.game.id;
			if (id && /^\d+$/.test(String(id))) return String(id);
			return _gameIdFromBoxArt(c && c.game && c.game.boxArtURL);
		}

		// Titulo con el que la PAGINA llama a cada juego, indexado por id.
		// Más en NOTAS-DEL-CODIGO.md, nota 136.
		const _domTitleByGameId = {};
		function _domAliasFor(entry) {
			// Las entradas indexadas POR CAMPAÑA quedan fuera: varias comparten juego,
			// asi que un alias por id las deduplicaria todas de golpe (ver donde se
			// construyen las reward campaigns). Llevan gameId solo para la caratula.
			if (!entry || entry.perCampaign) return '';
			const id = entry.gameId;
			return id ? (_domTitleByGameId[id] || '') : '';
		}

		// La caratula a partir del id del juego.
		// Más en NOTAS-DEL-CODIGO.md, nota 33.
		function _boxArtCandidates(gameId) {
			if (!gameId) return [];
			const base = 'https://static-cdn.jtvnw.net/ttv-boxart/' + gameId;
			return [base + '-144x192.jpg', base + '_IGDB-144x192.jpg'];
		}

		// El MISMO texto contra el que se acaba de filtrar, guardado en la entrada.
		// Más en NOTAS-DEL-CODIGO.md, nota 34.
		function _mergeSearchText(entry, searchText) {
			if (!entry.searchText) { entry.searchText = searchText; return; }
			if (entry.searchText.indexOf(searchText) === -1) entry.searchText += ' ' + searchText;
		}

		// LAS FECHAS DE UNA ENTRADA SON LAS DE TODAS SUS CAMPAÑAS: el inicio mas temprano y el
		// cierre mas tardio.
		// Más en NOTAS-DEL-CODIGO.md, nota 35.
		function _ampliarRango(entry, startAt, endAt) {
			const s = Date.parse(startAt || '');
			const e = Date.parse(endAt || '');
			// `!(x <= s)` y no `x > s`: con la fecha de la entrada vacia, Date.parse da NaN
			// y la comparacion es false, asi que la fecha nueva entra.
			if (Number.isFinite(s) && !(Date.parse(entry.startAt || '') <= s)) entry.startAt = startAt;
			if (Number.isFinite(e) && !(Date.parse(entry.endAt || '') >= e)) entry.endAt = endAt;
		}

		async function _fetchDropsViaGQL() {
			const { dropCampaigns, rewardCampaigns } = await _gqlGetCampaigns();

			// Se reconstruye desde cero: los tramos entran con push, asi que una
			// segunda pasada duplicaria los badges de cada tarjeta.
			for (const k of Object.keys(_apiDropNames)) delete _apiDropNames[k];
			for (const k of Object.keys(_apiClosedCampaigns)) delete _apiClosedCampaigns[k];
			for (const k of Object.keys(_apiStatusSeen)) delete _apiStatusSeen[k];

			// LOS JUEGOS QUE YA TE INTERESAN, antes de recorrer nada.
			// Más en NOTAS-DEL-CODIGO.md, nota 36.
			const _juegosDeInteres = new Map();
			for (const c of dropCampaigns) {
				if (_campaignStatus(c) !== 'active') continue;
				const juego = c.game?.displayName || '';
				if (!juego) continue;
				const txt = (juego + ' ' + (c.name || '') + ' ' + (c.owner?.name || '')).toLowerCase();
				if (!_matchesKeywords(txt)) continue;
				const previo = _juegosDeInteres.get(juego);
				_juegosDeInteres.set(juego, previo && previo.indexOf(txt) !== -1 ? previo
					: (previo ? previo + ' ' + txt : txt));
			}
			// El texto con el que se calculan los chips de una campaña: el suyo, y si entro
			// prestada, ademas el de las campañas que metieron a su juego.
			const _textoDeEtiquetas = (searchText, gameName, hermana) =>
				hermana ? searchText + ' ' + (_juegosDeInteres.get(gameName) || '') : searchText;

			// LAS QUE LLEGAN SIN ESCALONES, para cantarlas al final.
			// Más en NOTAS-DEL-CODIGO.md, nota 137.
			const _sinEscalones = [];
			// Las reward campaigns que llegan al panel, para pedir de una vez el estado de
			// sus grupos (ver _pedirEstadoDeGrupos).
			const _rcEnPanel = [];

			// QUE CLASE DE RECOMPENSAS ESTA REPARTIENDO TWITCH HOY, y cuales se CANJEAN.
			// Más en NOTAS-DEL-CODIGO.md, nota 37.
			const _censoTipos = {};
			const _canjeables = [];

			// Process reward campaigns first (specific keys like "Turtle Tunes - Minecraft")
			for (const rc of rewardCampaigns) {
				// NO se filtra por `status`, y ahora se sabe por que: una reward
				// campaign viva llega con `status: "UNKNOWN"` —visto el 2026-08-08 en
				// «FF14 Support a Streamer», abierta y en la pagina—.
				// Más en NOTAS-DEL-CODIGO.md, nota 138.
				const campaignName = rc.name || '';
				const gameName = rc.game?.displayName || '';
				// LA MARCA, que es la palabra por la que la gente busca esto.
				// Más en NOTAS-DEL-CODIGO.md, nota 139.
				const brand = rc.brand || '';
				const searchText = (campaignName + ' ' + gameName + ' ' + brand).toLowerCase();
				// Key by "campaignName - gameName" for precise matching against card titles.
				// Más en NOTAS-DEL-CODIGO.md, nota 140.
				const tituloRc = gameName ? `${campaignName} - ${gameName}`
					: brand ? `${campaignName} - ${brand}` : campaignName;
				// LA MITAD DEL TITULO QUE TWITCH NO TRADUCE: el juego o la marca.
				// Más en NOTAS-DEL-CODIGO.md, nota 141.
				const marcaRc = gameName || brand;
				// El destino del enlace del inventario: el titulo de SU tarjeta, el de
				// arriba. Abierta solo si ya empezo y no ha acabado; si no, sin estado,
				// que busca la fila en los dos lados de la pagina en vez de suponer uno.
				if (rc.id && tituloRc) {
					const ini = Date.parse(rc.startsAt || ''), fin = Date.parse(rc.endsAt || '');
					const viva = !(Number.isFinite(fin) && fin <= Date.now())
						&& !(Number.isFinite(ini) && ini > Date.now());
					_apiDestinoPorId[rc.id] = { title: tituloRc, status: viva ? 'active' : '', marca: marcaRc };
				}
				// ANTES del filtro, como los de drops: el enlace de categoria se arregla en
				// toda la pagina, no solo en las campañas que te interesan.
				const claveRc = _claveDeCampaña(campaignName);
				if (claveRc && rc.id) {
					const gid = _gameIdOf(rc);
					const mapa = gid ? _apiRewardCampaignIdsPorJuego : _apiRewardCampaignIdsSinJuego;
					const k = gid ? _claveDeCampañaEnJuego(gid, claveRc) : claveRc;
					if (!(k in mapa)) mapa[k] = rc.id;
					// Las homonimas y lo que reparte cada una (ver
					// `_apiRewardCampaignHomonimas`). De los grupos si los hay, que es donde
					// estan todos los escalones; si no, de `rewards`.
					const lista = _apiRewardCampaignHomonimas[k] || (_apiRewardCampaignHomonimas[k] = []);
					if (!lista.includes(rc.id)) lista.push(rc.id);
					const premios = new Set();
					const gruposRc = (rc.rewardGroups && rc.rewardGroups.length)
						? rc.rewardGroups : [{ rewards: rc.rewards || [] }];
					for (const g of gruposRc) {
						for (const r of (g && g.rewards) || []) {
							const kr = _claveDeCampaña(r && r.name);
							if (kr) premios.add(kr);
						}
					}
					_apiRecompensasPorRewardCampaign[rc.id] = premios;
				}
				// LA MISMA REGLA DE HERMANAS QUE LAS CAMPAÑAS DE DROPS, y por el mismo motivo:
				// el filtro es por campaña y la tarjeta es por juego.
				// Más en NOTAS-DEL-CODIGO.md, nota 38.
				const casaSola = _matchesKeywords(searchText);
				const hermanaDeInteres = !casaSola && !!gameName &&
					_juegosDeInteres.has(gameName) && !_hasNegativeKeyword(searchText);
				if (!casaSola && !hermanaDeInteres) continue;
				const textoEtiquetas = _textoDeEtiquetas(searchText, gameName, hermanaDeInteres);

				// LOS ESCALONES ESTAN EN `rewardGroups`, y `rewards` es solo el primero.
				// Más en NOTAS-DEL-CODIGO.md, nota 39.
				const tieneEscalones = !!(rc.rewardGroups && rc.rewardGroups.length);
				if (!tieneEscalones) _sinEscalones.push(campaignName || rc.id || '(sin nombre)');
				const grupos = tieneEscalones
					? rc.rewardGroups
					: [{ unlockRequirements: rc.unlockRequirements, rewards: rc.rewards || [] }];
				const rewards = [];
				for (const g of grupos) {
					// Un tramo de 0 minutos no se filtra: hay campañas enteras que se
					// desbloquean SOLO con subs (la de Audible son 1 y 2 subs), y
					// quitarlas las borraria del panel.
					// Más en NOTAS-DEL-CODIGO.md, nota 142.
					const minutes = g.unlockRequirements?.minuteWatchedGoal || 0;
					// LO QUE PIDE EL TRAMO CUANDO NO PIDE TIEMPO.
					// Más en NOTAS-DEL-CODIGO.md, nota 40.
					const subs = g.unlockRequirements?.subsGoal || 0;
					for (const r of (g.rewards || [])) {
						if (!r || !r.name) continue;
						const _url = String(r.redemptionURL || '');
						const _inst = String(r.redemptionInstructions || '');
						if (_inst || (_url && !/^https:\/\/www\.twitch\.tv\/?$/.test(_url))) {
							_canjeables.push(`${r.name} <- ${campaignName} | url=${_url} | inst=${_inst.slice(0, 60)}`);
						}
						rewards.push({
							name: r.name,
							rewards: [r.name],
							minutes,
							subs,
							id: r.id || '',
							benefitIds: [],
							// La campaña SI se guarda.
							// Más en NOTAS-DEL-CODIGO.md, nota 143.
							campaignId: rc.id || '',
							// Su grupo, que es por donde Twitch dice si esta hecho y
							// cuantas veces se ha abierto (ver _estadoDeGrupos). Vacio en la
							// caida a `rewards`, que no es un grupo de verdad.
							groupId: (tieneEscalones && g.id) ? g.id : '',
							// CUANTAS cajas promete esta campaña, que es lo que decide si se
							// tacha (ver _isDropClaimed).
							// Más en NOTAS-DEL-CODIGO.md, nota 41.
							campaignGroups: grupos.length,
							// Y que esto es una reward campaign, dicho a las claras. Las
							// campañas de drops tambien llevan `campaignId`, asi que sin esta
							// marca lo de abajo les añadiria un premio ya concedido que ellas
							// ya saben marcar tramo a tramo (self.isClaimed), y saldria dos veces.
							rewardCampaign: true,
							// Su cierre, igual que en los tramos de drops (ver _computeUrgency).
							endAt: rc.endsAt || '',
							// Las reward campaigns son otro sistema y no traen benefits, asi que
							// aqui no hay tipo que mirar. Se pone para que las tres formas del
							// tramo sean una sola y nadie tenga que acordarse de cual es cual.
							autoGranted: false
						});
					}
				}

				// CUANTOS TRAMOS DE ESTA CAMPAÑA SE LLAMAN IGUAL, para el cruce por nombre de
				// _isDropClaimed: con tres «Great Ball» en la misma campaña, una concesion
				// llamada asi no dice cual de las tres fue.
				const _porNombre = {};
				for (const d of rewards) {
					const k = _fold(String(d.name || '').toLowerCase());
					_porNombre[k] = (_porNombre[k] || 0) + 1;
				}
				for (const d of rewards) d.homonimosEnCampaña = _porNombre[_fold(String(d.name || '').toLowerCase())] || 1;

				// SI TODOS LOS GRUPOS REPARTEN LA MISMA CAJA, que es cuando la cuenta de
				// _isDropClaimed («concesiones >= grupos») puede tachar.
				// Más en NOTAS-DEL-CODIGO.md, nota 42.
				const cajasIguales = Object.keys(_porNombre).length === 1;
				for (const d of rewards) d.cajasIguales = cajasIguales;

				if (rewards.length > 0) {
					if (rc.id) _rcEnPanel.push(rc.id);
					// La clave es el titulo de la tarjeta, compuesto arriba (`tituloRc`).
					const key = tituloRc;
					// Aqui el titulo YA lleva las dos mitades del texto filtrado, asi que
					// searchText es coherente por si solo.
					// Más en NOTAS-DEL-CODIGO.md, nota 43.
					if (!_apiDropNames[key]) {
						_apiDropNames[key] = { drops: [], startAt: rc.startsAt || '', endAt: rc.endsAt || '', displayTitle: key, imgSrc: _apiImage(rc), boxArt: _boxArtUrlOf(rc), searchText: textoEtiquetas, gameId: _gameIdOf(rc), brand, marca: marcaRc, perCampaign: true, campaignId: rc.id || '' };
					} else {
						_mergeSearchText(_apiDropNames[key], textoEtiquetas);
						_ampliarRango(_apiDropNames[key], rc.startsAt, rc.endsAt);
					}
					_apiDropNames[key].drops.push(...rewards);
					if (!_apiDropNames[key].imgSrc) _apiDropNames[key].imgSrc = _apiImage(rc);
					if (!_apiDropNames[key].boxArt) _apiDropNames[key].boxArt = _boxArtUrlOf(rc);
				}
			}

			// Una campaña de recompensas puede tener un solo escalon de verdad, asi que
			// esto no afirma que falte nada: dice DONDE mirar si una tarjeta enseña menos
			// de lo que enseña la pagina. Si salen todas, el hash de `ViewerDropsDashboard`
			// es el primer sospechoso (ver _gqlGetCampaigns).
			if (_sinEscalones.length) {
				console.log('[Twitch Drops] campañas de recompensas sin rewardGroups (caen a su recompensa suelta):',
					_sinEscalones.length, '->', _sinEscalones.join(', '));
			}
			// Sin esperar: el panel se pinta ya con lo de siempre y se repinta cuando
			// llegue el estado de los grupos.
			if (_rcEnPanel.length) _pedirEstadoDeGrupos(_rcEnPanel);

			// LOS INDICES DE NOMBRE -> ID, EN UNA PASADA PROPIA Y SIN ESPERAS.
			// Más en NOTAS-DEL-CODIGO.md, nota 44.
			for (const campaign of dropCampaigns) {
				const status = _campaignStatus(campaign);
				// ANTES del filtro: ver arriba, los enlaces de la pagina son de todas las
				// campañas y no solo de las tuyas.
				if (campaign.id) _apiCampaignStatusById[campaign.id] = status;
				// El mismo titulo que compone la tarjeta del panel, mas abajo: juego (o
				// nombre de la campaña si no hay juego) y dueño.
				if (campaign.id) {
					const delante = campaign.game?.displayName || campaign.name || '';
					const dueño = campaign.owner?.name || '';
					if (delante) {
						_apiDestinoPorId[campaign.id] = {
							title: dueño ? `${delante} - ${dueño}` : delante,
							// Lo que no es ni abierta ni cerrada no se busca en ningun
							// lado de la pagina (ver _findPageHeaderByTitle): vale la
							// primera cabecera con ese titulo.
							status: (status === 'active' || status === 'expired') ? status : ''
						};
					}
				}

				const claveCamp = _claveDeCampaña(campaign.name || '');
				if (claveCamp && campaign.id) {
					_apuntaCampaña(_apiCampaignIds, claveCamp, campaign.id);
					// Y otra vez acotado a su juego, que es lo que salva a los nombres
					// que se repiten entre juegos (ver `_apiCampaignIdsPorJuego`).
					const claveEnJuego = _claveDeCampañaEnJuego(_gameIdOf(campaign), claveCamp);
					_apuntaCampaña(_apiCampaignIdsPorJuego, claveEnJuego, campaign.id);
					// Y las dos claves otra vez en el indice de las que estan corriendo,
					// que es lo unico que separa a las campañas de un torneo diario
					// (ver `_apiCampaignIdsVivos`). Lo vencido y lo que aun no ha
					// empezado no entra aqui: es precisamente lo que estorbaba.
					if (status === 'active') {
						_apuntaCampaña(_apiCampaignIdsVivos, claveCamp, campaign.id);
						_apuntaCampaña(_apiCampaignIdsVivosPorJuego, claveEnJuego, campaign.id);
						// Sin anular: la lista entera de las vivas con esa clave, para el
						// desempate por recompensas (ver `_apiHomonimosVivosPorJuego`). Al
						// rehacer el indice no se duplica, y la que deje de estar viva se
						// descarta al consultar, por `_apiCampaignStatusById`.
						if (claveEnJuego) {
							const lista = _apiHomonimosVivosPorJuego[claveEnJuego] ||
								(_apiHomonimosVivosPorJuego[claveEnJuego] = []);
							if (lista.indexOf(campaign.id) === -1) lista.push(campaign.id);
						}
					}
				}
			}

			// Process drop campaigns
			for (const campaign of dropCampaigns) {
				// Ya NO se descarta lo que no esta ACTIVE: la solapa de Cerrados tiene
				// que poder llenarse sin pasar por la pagina de campañas. Lo que se
				// hace ahora es clasificar.
				const status = _campaignStatus(campaign);
				const raw = String(campaign.status || '(sin status)');
				_apiStatusSeen[raw] = (_apiStatusSeen[raw] || 0) + 1;

				const gameName = campaign.game?.displayName || '';
				const campaignName = campaign.name || '';
				const ownerName = campaign.owner?.name || '';
				const searchText = (gameName + ' ' + campaignName + ' ' + ownerName).toLowerCase();

				// `casaSola` es la campaña que pasa el filtro por si misma; la hermana
				// entra prestada, por el juego (ver `_juegosDeInteres`).
				const casaSola = _matchesKeywords(searchText);
				const hermanaDeInteres = !casaSola && status === 'active' && !!gameName &&
					_juegosDeInteres.has(gameName) && !_hasNegativeKeyword(searchText);
				if (!casaSola && !hermanaDeInteres) continue;
				const textoEtiquetas = _textoDeEtiquetas(searchText, gameName, hermanaDeInteres);

				const apiKey = gameName || campaignName;
				// Full display title matching DOM format: "Game - Owner"
				const displayTitle = ownerName ? `${apiKey} - ${ownerName}` : apiKey;

				if (status === 'expired') {
					if (!_apiClosedCampaigns[apiKey]) {
						_apiClosedCampaigns[apiKey] = {
							displayTitle, startAt: campaign.startAt || '',
							endAt: campaign.endAt || '', imgSrc: _apiImage(campaign),
							boxArt: _boxArtUrlOf(campaign),
							campaignId: campaign.id || '', searchText,
							gameId: _gameIdOf(campaign)
						};
					} else {
						// Un juego agrupa varias campañas y la primera puede no traer
						// imagen: se toma la primera que la tenga.
						if (!_apiClosedCampaigns[apiKey].imgSrc) {
							_apiClosedCampaigns[apiKey].imgSrc = _apiImage(campaign);
						}
						if (!_apiClosedCampaigns[apiKey].boxArt) {
							_apiClosedCampaigns[apiKey].boxArt = _boxArtUrlOf(campaign);
						}
						if (!_apiClosedCampaigns[apiKey].gameId) {
							_apiClosedCampaigns[apiKey].gameId = _gameIdOf(campaign);
						}
						// Fuera del if de la imagen a proposito: el texto se acumula
						// aunque la entrada ya tuviera imagen, que no tienen nada que ver.
						_mergeSearchText(_apiClosedCampaigns[apiKey], searchText);
						_ampliarRango(_apiClosedCampaigns[apiKey], campaign.startAt, campaign.endAt);
					}
					continue;
				}
				if (status !== 'active') continue;

				// Get details for this campaign
				try {
					const details = await _gqlGetCampaignDetails(campaign.id, campaign.owner?.login || 'twitch');
					const timeBasedDrops = details?.user?.dropCampaign?.timeBasedDrops || [];
					// Sale gratis: esta respuesta ya esta pagada. Lo que se guarda aqui es
					// lo que evita que el modal tenga que volver a pedirla, y sobre todo lo
					// que deja saber SIN pedir nada que una campaña no tiene lista y que su
					// enlace no debe abrir modal ninguno.
					const _canales = _normalizaCanales(details?.user?.dropCampaign?.allow);
					if (_canales) _apiCampaignChannels[campaign.id] = _canales;
					// Y el juego, para el modal: en directo con otro juego es «Desconectado».
					const _juego = _gameIdOf(details?.user?.dropCampaign) || _gameIdOf(campaign);
					if (_juego) _apiCampaignGame[campaign.id] = String(_juego);

					const drops = [];
					for (const drop of timeBasedDrops) {
						for (const be of (drop.benefitEdges || [])) {
							const _t = be.benefit?.distributionType || '(sin campo)';
							_censoTipos[_t] = (_censoTipos[_t] || 0) + 1;
						}
						const rewardNames = (drop.benefitEdges || [])
							.map(b => b.benefit?.name).filter(Boolean);
						drops.push({
							name: drop.name,
							rewards: rewardNames,
							minutes: drop.requiredMinutesWatched || 0,
							// UNA CAMPAÑA DE DROPS TAMBIEN PUEDE PEDIR SUSCRIPCION, y lo dice
							// en su propio campo: `requiredSubs`.
							// Más en NOTAS-DEL-CODIGO.md, nota 45.
							subs: drop.requiredSubs || 0,
							// Identidad del drop, para cruzarlo con el inventario y
							// saber si ya esta reclamado.
							// Más en NOTAS-DEL-CODIGO.md, nota 144.
							id: drop.id || '',
							benefitIds: (drop.benefitEdges || [])
								.map(b => b.benefit?.id).filter(Boolean),
							// Por tramo y no en la entrada del mapa, que va indexada por
							// JUEGO y funde varias campañas en una: ahi solo cabe un id
							// —el de la primera— y acotar el reclamado con el de otra
							// campaña seria peor que no acotarlo.
							campaignId: campaign.id || '',
							// Y su cierre, por lo mismo: la entrada solo guarda el de la
							// primera campaña del juego, y el aviso de cierre tiene que
							// medir cada tramo contra el SUYO (ver _computeUrgency).
							endAt: campaign.endAt || '',
							autoGranted: _autoGrantedFrom(drop.benefitEdges)
						});
					}
					// Lo que reparte, para desempatar homonimas (ver
					// `_apiHomonimosVivosPorJuego`). El nombre del tramo Y el de cada
					// recompensa: la baldosa de la pagina escribe uno de los dos y no se
					// ha comprobado cual en todos los casos (en OSRS coinciden).
					if (campaign.id) {
						_apiRecompensasPorCampaña[campaign.id] = new Set(drops
							.reduce((acc, d) => acc.concat([d.name], d.rewards || []), [])
							.map(_claveDeCampaña).filter(Boolean));
					}
					if (drops.length > 0) {
						if (!_apiDropNames[apiKey]) {
							// campaignId es lo que hace compartible la tarjeta (ver
							// _shareUrlFor).
							// Más en NOTAS-DEL-CODIGO.md, nota 46.
							_apiDropNames[apiKey] = { drops: [], startAt: campaign.startAt || '', endAt: campaign.endAt || '', displayTitle, imgSrc: _apiImage(campaign), boxArt: _boxArtUrlOf(campaign), campaignId: campaign.id || '', searchText: textoEtiquetas, gameId: _gameIdOf(campaign), soloHermana: !casaSola };
						} else {
							_mergeSearchText(_apiDropNames[apiKey], textoEtiquetas);
							_ampliarRango(_apiDropNames[apiKey], campaign.startAt, campaign.endAt);
							if (casaSola && _apiDropNames[apiKey].soloHermana) {
								_apiDropNames[apiKey].displayTitle = displayTitle;
								_apiDropNames[apiKey].campaignId = campaign.id || _apiDropNames[apiKey].campaignId;
								_apiDropNames[apiKey].soloHermana = false;
							}
						}
						_apiDropNames[apiKey].drops.push(...drops);
						if (!_apiDropNames[apiKey].imgSrc) {
							_apiDropNames[apiKey].imgSrc = _apiImage(campaign);
						}
						if (!_apiDropNames[apiKey].boxArt) {
							_apiDropNames[apiKey].boxArt = _boxArtUrlOf(campaign);
						}
						if (!_apiDropNames[apiKey].gameId) {
							_apiDropNames[apiKey].gameId = _gameIdOf(campaign);
						}
					}
				} catch (e) { /* skip this campaign */ }
			}

			// De aqui salen LAS DOS SOLAPAS cuando entras por el inventario, asi que
			// queda dicho que estados devolvio Twitch y cuantas campañas quedaron en
			// cada una.
			// Más en NOTAS-DEL-CODIGO.md, nota 145.
			const entradas = Object.values(_apiDropNames).concat(Object.values(_apiClosedCampaigns));
			const conImagen = entradas.filter(e => e.imgSrc).length;
			console.log('[Twitch Drops] API:', JSON.stringify(_apiStatusSeen),
				'-> tus keywords: activos', Object.keys(_apiDropNames).length,
				'| cerrados', Object.keys(_apiClosedCampaigns).length,
				'| con imagen:', conImagen + '/' + entradas.length);

			// Cuantas entradas casan por algo que NO esta en su titulo. Son exactamente
			// las que antes salian sin etiqueta, asi que este numero dice si el arreglo
			// tiene hoy algo que hacer con TUS keywords —y con cual comprobarlo—. Si
			// sale 0 no es que este roto: es que ninguna campaña de hoy es de ese tipo.
			const soloFuera = [];
			for (const e of entradas) {
				if (!e.searchText) continue;
				const enTitulo = _matchedPositiveKeywords(String(e.displayTitle || '').toLowerCase());
				const enFiltro = _matchedPositiveKeywords(e.searchText);
				const extra = enFiltro.filter(k => !enTitulo.includes(k));
				if (extra.length) soloFuera.push(`${e.displayTitle} <- ${extra.join(', ')}`);
			}
			console.log('[Twitch Drops] casan por algo que no esta en el titulo:',
				soloFuera.length, soloFuera.length ? soloFuera : '');

			// Una linea corta y siempre: lo que interesa es ver aparecer una clave nueva.
			console.log('[Twitch Drops] tipos de recompensa:', JSON.stringify(_censoTipos));
			// Y esta solo cuando hay algo que decir, como la de los escalones que faltan.
			if (_canjeables.length) {
				console.log('[Twitch Drops] recompensas que se CANJEAN (candidatas a no borrar su aviso):',
					_canjeables.length, _canjeables);
			}
		}

		// Public API fallback: la API publica de SunkwiBOT (github.com/SunkwiBOT/twitch-drops-api).
		// Más en NOTAS-DEL-CODIGO.md, nota 146.
		const PUBLIC_API_URL = 'https://dropsalerts.com/api/twitch/drops';
		const PUBLIC_API_CACHE_KEY = 'twitch_drops_api_publica';
		const PUBLIC_API_CACHE_MS = 5 * 60 * 1000;
		const PUBLIC_API_TIMEOUT_MS = 15000;

		function _recortarApiPublica(games) {
			return games.map(g => ({
				gameDisplayName: g && g.gameDisplayName,
				gameBoxArtURL: g && g.gameBoxArtURL,
				rewards: ((g && g.rewards) || []).map(r => ({
					status: r && r.status, startAt: r && r.startAt, endAt: r && r.endAt,
					timeBasedDrops: ((r && r.timeBasedDrops) || []).map(d => ({
						id: d && d.id, name: d && d.name,
						requiredMinutesWatched: d && d.requiredMinutesWatched,
						requiredSubs: d && d.requiredSubs,
						benefitEdges: ((d && d.benefitEdges) || []).map(b => ({
							benefit: {
								id: b && b.benefit && b.benefit.id,
								name: b && b.benefit && b.benefit.name,
								distributionType: b && b.benefit && b.benefit.distributionType
							}
						}))
					}))
				}))
			}));
		}

		// La lista de juegos, de la cache si es reciente o de la red. null = no se pudo.
		async function _leerApiPublica() {
			try {
				const c = JSON.parse(GM_getValue(PUBLIC_API_CACHE_KEY, 'null'));
				if (c && Array.isArray(c.games) && Number.isFinite(c.t) && Date.now() - c.t < PUBLIC_API_CACHE_MS) {
					console.log('[Public API] respuesta de hace', Math.round((Date.now() - c.t) / 1000), 's, de la cache');
					return c.games;
				}
			} catch (e) { /* cache ilegible: se pide */ }
			// Con tope, como GQL: sin el, una peticion colgada dejaba el panel en «Leyendo…».
			const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
			const tope = ctrl ? setTimeout(() => ctrl.abort(), PUBLIC_API_TIMEOUT_MS) : null;
			try {
				const resp = await fetch(PUBLIC_API_URL, ctrl ? { signal: ctrl.signal } : undefined);
				if (!resp.ok) { console.warn('[Public API] HTTP', resp.status); return null; }
				const body = await resp.json();
				if (!body || !Array.isArray(body.games)) { console.warn('[Public API] respuesta sin `games`'); return null; }
				const games = _recortarApiPublica(body.games);
				try { GM_setValue(PUBLIC_API_CACHE_KEY, JSON.stringify({ t: Date.now(), games })); } catch (e) { /* sin cache */ }
				return games;
			} finally {
				if (tope) clearTimeout(tope);
			}
		}

		// Devuelve si hubo datos: false es que ni la red ni la cache dieron nada, y entonces
		// el panel no puede decir «no hay campañas» (ver _apiSinDatos).
		async function _fetchDropsViaPublicAPI() {
			try {
				const allDrops = await _leerApiPublica();
				if (!Array.isArray(allDrops)) return false;

				for (const game of allDrops) {
					const gameName = game.gameDisplayName || '';
					const searchText = gameName.toLowerCase();
					if (!_matchesKeywords(searchText)) continue;

					const drops = [];
					for (const reward of (game.rewards || [])) {
						// Lo que aun no ha empezado no entra, igual que en la rama de GQL
						// (ver _campaignStatus): la pagina tampoco lo lista, y sus tramos
						// se sumarian a los de la campaña en curso del mismo juego.
						if (_campaignStatus(reward) !== 'active') continue;
						for (const drop of (reward.timeBasedDrops || [])) {
							const rewardNames = (drop.benefitEdges || [])
								.map(b => b.benefit?.name).filter(Boolean);
							drops.push({
								name: drop.name,
								rewards: rewardNames,
								minutes: drop.requiredMinutesWatched || 0,
								subs: drop.requiredSubs || 0,
								id: drop.id || '',
								benefitIds: (drop.benefitEdges || [])
									.map(b => b.benefit?.id).filter(Boolean),
								// La API publica SI trae el id de la campaña (`reward.id`),
								// Más en NOTAS-DEL-CODIGO.md, nota 147.
								campaignId: '',
								autoGranted: _autoGrantedFrom(drop.benefitEdges)
							});
						}
					}
					if (drops.length > 0) {
						// Coherente por casualidad —filtra por gameName y el titulo ES
						// gameName—, pero se guarda igual: la forma de la entrada tiene
						// que ser una sola, no una por rama.
						_apiDropNames[gameName] = { drops, startAt: '', endAt: '', displayTitle: gameName, searchText,
							// El espejo publico la llama `gameBoxArtURL` y la da entera:
							// es una URL de verdad, asi que se prefiere igual que la de GQL.
							boxArt: String(game.gameBoxArtURL || '').replace('{width}', '144').replace('{height}', '192'),
							gameId: _gameIdFromBoxArt(game.gameBoxArtURL) };
					}
				}
				return true;
			} catch (e) { console.warn('[Public API] Fetch error:', e); return false; }
		}

		// Find full API entry for a card title (best match wins) — returns {drops, startAt, endAt}…
		// Más en NOTAS-DEL-CODIGO.md, nota 148.
		function _titleScore(ct, k, compararMitades = true) {
			if (!k) return 0;
			// Las dos mitades del cruce, sin tildes de vocales (ver _fold). Se dobla
			// aqui dentro y no en quien llama para que ninguna via de puntuacion se
			// quede fuera de la regla.
			ct = _fold(ct);
			k = _fold(k);
			if (ct === k) return 1000;              // exact match
			if (ct.includes(k)) return k.length;    // longer key = more specific
			if (k.includes(ct)) return ct.length;
			// Try matching just the game name part (before " - ")
			if (!compararMitades) return 0;
			const cardGame = ct.split(' - ')[0].trim();
			const keyGame = k.split(' - ')[0].trim();
			if (cardGame && keyGame && (cardGame.includes(keyGame) || keyGame.includes(cardGame))) {
				return Math.min(cardGame.length, keyGame.length);
			}
			return 0;
		}

		// La MARCA de una reward campaign, contra el titulo de la fila.
		// Más en NOTAS-DEL-CODIGO.md, nota 149.
		function _brandScore(ct, brand) {
			if (!brand) return 0;
			const b = _fold(String(brand).toLowerCase().trim());
			if (!b) return 0;
			return _fold(ct).split(' - ').some(part => part.trim() === b) ? b.length : 0;
		}

		// LAS ENTRADAS INDEXADAS POR CAMPAÑA SE PUNTUAN APARTE, y no con _titleScore.
		// Más en NOTAS-DEL-CODIGO.md, nota 47.
		function _campaignKeyScore(ct, key) {
			const k = String(key || '').toLowerCase().trim();
			if (!k) return 0;
			// El nombre de la campaña ENTERO, que es lo que la pagina escribe en la
			// cabecera de esas filas (un solo <p>). Va por delante de todo lo demas
			// porque es la identidad exacta de la entrada, no un parecido.
			const campaña = k.split(' - ')[0].trim();
			if (campaña && _fold(ct) === _fold(campaña)) return 900;
			// Y el resto de la puntuacion de siempre menos la rama de las mitades: una
			// fila puede llevar pegado el estudio que imprime la pagina («Pokémon -
			// Pokemon» contra la campaña «Pokémon») y tiene que seguir encontrandose.
			return _titleScore(ct, k, false);
		}

		function _findEntryForTitle(cardTitle) {
			if (!cardTitle) return null;
			const ct = cardTitle.toLowerCase();
			let bestMatch = null;
			let bestScore = 0;

			for (const [key, entry] of Object.entries(_apiDropNames)) {
				if (key === '__all') continue;
				// Se puntua contra la clave de la API Y contra el nombre que la pagina
				// le da al mismo juego: si no, una tarjeta que dice "Eventos especiales"
				// no encuentra nunca la entrada "Special Events" y se queda sin chips.
				// Más en NOTAS-DEL-CODIGO.md, nota 150.
				const score = entry.perCampaign
					? Math.max(_campaignKeyScore(ct, key), _brandScore(ct, entry.brand))
					: Math.max(
						_titleScore(ct, key.toLowerCase()),
						_titleScore(ct, _domAliasFor(entry)),
						_brandScore(ct, entry.brand)
					);

				if (score > bestScore) {
					bestScore = score;
					bestMatch = entry;
				}
			}
			return bestMatch;
		}

		// Lo que la fila de la pagina NO puede saber por si sola.
		// Más en NOTAS-DEL-CODIGO.md, nota 48.
		function _apiEntryForCard(titleText, domGameId, cerrada = false) {
			const t = _fold(String(titleText || '').trim().toLowerCase());
			if (!t && !domGameId) return null;
			const src = cerrada ? _apiClosedCampaigns : _apiDropNames;
			for (const [key, entry] of Object.entries(src)) {
				// perCampaign fuera por lo mismo que en _domAliasFor: varias campañas
				// comparten juego, asi que el id las casaria todas de golpe.
				if (key === '__all' || !entry || entry.perCampaign) continue;
				if (domGameId && entry.gameId && entry.gameId === domGameId) return entry;
				if (t && _fold(key.toLowerCase()) === t) return entry;
			}
			return null;
		}

		// Find drop names array for a card title (convenience wrapper)
		function _findDropNamesForTitle(cardTitle) {
			const entry = _findEntryForTitle(cardTitle);
			return entry ? entry.drops : null;
		}

		// Process snapshots from API data regardless of current page (inventory or campaigns)
		function _processSnapshotsFromAPI() {
			if (!_apiDataReady) return;
			const notifs = getNotifications();
			let hasChanges = false;

			// 1. Update snapshots for existing notifications using fresh API data
			for (const notif of notifs) {
				if (!notif.title) continue;
				// Si la campaña/juego ya no tiene drops en la API (expiró), no notificar
				const entry = _findEntryForTitle(notif.title);
				if (!entry || !entry.drops || entry.drops.length === 0) continue;
				const dataSnapshot = buildDataSnapshot(notif.title);
				if (dataSnapshot && notif.dataSnapshot !== dataSnapshot) {
					notif.changed = true;
					notif.seen = false;
					notif.dataSnapshot = dataSnapshot;
					notif.updatedAt = Date.now();
					hasChanges = true;
				}
			}

			// 2. Check for new campaigns using full display title (e.g. "Rust - Facepunch Studios")
			for (const [key, entry] of Object.entries(_apiDropNames)) {
				if (key === '__all' || !entry || !entry.drops || entry.drops.length === 0) continue;
				const title = entry.displayTitle || key;
				const titleLower = title.toLowerCase();
				// Mismo criterio que el escaneo de la pagina, negativas incluidas:
				// una campaña descartada no puede colarse por la puerta de atras
				// de la API y hacer sonar la alarma.
				if (!_matchesKeywords(titleLower)) continue;
				const exists = notifs.find(n => n.title === title || (n.title && _fold(n.title.toLowerCase()) === _fold(titleLower)));
				if (!exists) {
					const dataSnapshot = buildDataSnapshot(title);
					notifs.push({
						id: `api-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
						title: title,
						key: title + '|api',
						dataSnapshot: dataSnapshot,
						seen: false, changed: true,
						createdAt: Date.now(), updatedAt: Date.now()
					});
					hasChanges = true;
				}
			}

			if (hasChanges) {
				saveNotifications(notifs);
				_updateNotifTabCount();
				renderNotificationsTab();
			}
		}

		// Inject drop name chips into already-rendered cards (active only)
		function _updateAllCardsWithDropNames() {
			const panes = ["twitch-drops-active-pane"];
			for (const paneId of panes) {
				const pane = document.getElementById(paneId);
				if (!pane) continue;
				pane.querySelectorAll("[data-notif-title]").forEach(card => {
					const ct = card.getAttribute("data-notif-title");
					const drops = _findDropNamesForTitle(ct);
					if (!drops || drops.length === 0) return;
					// Se repinta en vez de saltarse los badges ya puestos: el estado de
					// reclamado llega del inventario, despues que los nombres, asi que
					// el primer pintado se hace sin marcas y este segundo pase es el
					// que las añade.
					const previous = card.querySelector(".drop-api-names");
					if (previous) previous.remove();
					// La linea de urgencia entra en el mismo repintado: el "te
					// faltan" necesita los minutos vistos, que llegan con este pase.
					const previousUrgency = card.querySelector(".drop-urgency");
					if (previousUrgency) previousUrgency.remove();
					_appendUrgencyTo(card, _findEntryForTitle(ct));
					_appendDropNamesTo(card, drops);
				});
			}
			// Los chips cambian el alto de las tarjetas: el desplazamiento hasta la
			// tarjeta enfocada se rehace despues de ponerlos, no antes.
			_aplicarFocoPanel();
		}

		// LO QUE PIDE UN TRAMO QUE NO PIDE TIEMPO.
		// Más en NOTAS-DEL-CODIGO.md, nota 49.
		function _subsCost(subs) {
			return (Number(subs) || 0) > 0 ? (t.subShort || i18n.en.subShort) : '';
		}

		function _appendDropNamesTo(card, drops) {
			const container = document.createElement("div");
			container.className = "drop-api-names";
			Object.assign(container.style, {
				display: "flex", flexWrap: "wrap", gap: "3px", marginTop: "4px"
			});
			// Group by minutes: un chip por tramo de visualizacion.
			// Más en NOTAS-DEL-CODIGO.md, nota 50.
			const grouped = new Map();
			drops.forEach(d => {
				const minutes = Number(d.minutes) || 0;
				const subs = (Number(d.subs) || 0) > 0 ? 1 : 0;
				const key = minutes + '|' + subs;
				// Un grupo que se REPITE lleva cuantas veces se ha abierto de cuantas
				// («GTA DVD Chest 3/6»): es lo unico que dice como va, porque el historial
				// solo apunta la primera (ver _estadoDeGrupos). Cifras y barra, sin texto
				// que traducir.
				const grupoRep = (d.rewardCampaign && d.groupId) ? _estadoDeGrupos[d.groupId] : null;
				const veces = (grupoRep && grupoRep.repeticiones > 1)
					? ` ${Math.min(grupoRep.grantCount, grupoRep.repeticiones)}/${grupoRep.repeticiones}` : '';
				const base = (d.rewards && d.rewards.length > 0) ? d.rewards.join(", ") : d.name;
				const name = base ? base + veces : base;
				// El grupo se crea DESPUES de saber que hay nombre que meter dentro: al
				// reves, un tramo sin nombres dejaba un grupo vacio, y eso se pinta como
				// una etiqueta con el coste y nada delante.
				if (!name) return;
				let g = grouped.get(key);
				if (!g) { g = { minutes, subs, items: [] }; grouped.set(key, g); }
				const claimed = _isDropClaimed(d);
				// Ganado solo cuenta mientras no este reclamado: son estados
				// sucesivos del mismo tramo, no dos marcas que se acumulen.
				const earned = claimed === true ? false : _isDropEarned(d);
				// Deduplicado por (nombre + estado) y no solo por nombre: dos drops
				// homonimos en el mismo tramo se siguen viendo como uno mientras
				// compartan estado, y se separan en cuanto uno esta reclamado y el
				// otro no — que es justo lo que este badge viene a decir.
				if (g.items.some(x => x.name === name && x.claimed === claimed && x.earned === earned)) return;
				g.items.push({ name, claimed, earned });
			});
			// Un chip, sus recompensas dentro. Se saco del bucle porque hay un chip que
			// NO sale de `grouped`: el de lo concedido (ver abajo), que no tiene tramo de
			// visualizacion al que pertenecer y aun asi se pinta igual que los demas.
			const pintarChip = (items, minutes, subs) => {
				const hours = minutes / 60;
				// Con el tramo entero reclamado, el tiempo que pedia ya no le sirve a
				// nadie: desaparece de la etiqueta, y quien lo dice es el tooltip, que
				// es donde vivia ese dato.
				const allClaimed = items.length > 0 && items.every(x => x.claimed === true);
				const chip = document.createElement("span");
				// El tooltip escribe los minutos en minutos y la etiqueta los pasa a
				// horas: son dos formatos a proposito y vienen de antes. Lo que si
				// comparten es la parte de las subs, que se escribe en un solo sitio.
				const subsTexto = _subsCost(subs);
				// El tooltip NO repite la palabra: `subsRequirement` ya es una frase que…
				// Más en NOTAS-DEL-CODIGO.md, nota 151.
				const minutosTexto = minutes ? `${minutes} min` : '';
				chip.title = allClaimed
					? (t.claimedInventoryTitle || 'Claimed')
					// Sin minutos y sin subs el tooltip se queda vacio, como hasta ahora:
					// no hay nada cierto que decir de ese tramo.
					: (subsTexto
						? [minutosTexto, t.subsRequirement || i18n.en.subsRequirement]
							.filter(Boolean).join(' · ')
						: minutosTexto);
				Object.assign(chip.style, {
					padding: "1px 6px",
					backgroundColor: colors.text + "18",
					color: colors.text,
					border: `1px solid ${colors.text}40`,
					borderRadius: "8px", fontSize: "10px"
				});
				items.forEach((item, i) => {
					if (i > 0) chip.appendChild(document.createTextNode(", "));
					if (item.claimed) {
						// El ✓ va en su propio span y SIN tachar: es la marca positiva
						// de que lo tienes, y tachado se leeria como lo contrario. El
						// tachado es solo para el nombre, y la opacidad hunde el
						// conjunto para que lo que resalte sea lo que aun falta.
						const tick = document.createElement("span");
						tick.textContent = "✓ ";
						tick.style.opacity = "0.6";
						chip.appendChild(tick);
					} else if (item.earned) {
						// El regalo tira en la direccion contraria al ✓: no atenua ni
						// tacha, porque esto no esta cerrado — es lo unico del badge
						// que pide una accion tuya ahora mismo.
						const gift = document.createElement("span");
						gift.textContent = "🎁 ";
						chip.appendChild(gift);
					}
					const nameEl = document.createElement("span");
					nameEl.textContent = item.name;
					if (item.claimed) {
						nameEl.style.textDecoration = "line-through";
						nameEl.style.opacity = "0.6";
					} else if (item.earned) {
						nameEl.style.color = colors.orange;
						nameEl.style.fontWeight = "700";
						nameEl.title = t.earnedUnclaimed || 'Earned, not claimed';
					}
					chip.appendChild(nameEl);
				});
				if (!allClaimed) {
					const tiempo = hours >= 1 ? `${hours} h` : minutes > 0 ? `${minutes} min` : '';
					const coste = [tiempo, subsTexto].filter(Boolean).join(' + ');
					if (coste) chip.appendChild(document.createTextNode(` (${coste})`));
				}
				container.appendChild(chip);
			};

			// Por lo que menos pide primero, igual que antes: hasta ahora el orden lo
			// daba de gratis Object.entries con claves numericas, y con la clave
			// compuesta ("20|0") ya no, asi que se ordena a mano para que no cambie.
			Array.from(grouped.values())
				.sort((a, b) => (a.minutes - b.minutes) || (a.subs - b.subs))
				.forEach(g => pintarChip(g.items, g.minutes, g.subs));

			// LO QUE LA CAMPAÑA YA TE DIO, cuando lo que ofrece es un CONTENEDOR.
			// Más en NOTAS-DEL-CODIGO.md, nota 51.
			const concedidos = [];
			const campañasVistas = new Set();
			for (const d of drops) {
				if (!d || !d.rewardCampaign || !d.campaignId) continue;
				if (campañasVistas.has(d.campaignId)) continue;
				campañasVistas.add(d.campaignId);
				for (const r of (_earnedRewardsByCampaign[d.campaignId] || [])) {
					if (!r || !r.name) continue;
					if (concedidos.some(x => x.name === r.name)) continue;
					// Si es la recompensa de un tramo y ese tramo ya sale tachado, ya esta
					// dicho: pintarlo aqui otra vez era el «✓ Sierra Suit» duplicado de
					// CONTROL. Si el tramo NO se pudo tachar (homonimos), se deja: es lo
					// unico que dice que ya te llevaste una.
					const rn = _fold(r.name.toLowerCase());
					if (drops.some(x => x && x.rewardCampaign && x.campaignId === d.campaignId &&
						_fold(String(x.name || '').toLowerCase()) === rn && _isDropClaimed(x) === true)) continue;
					// Y si sale de un grupo que se REPITE, tampoco: el historial apunta solo
					// su primera concesion, asi que pintarla sola dice «esto y nada mas»
					// cuando pueden ser seis.
					// Más en NOTAS-DEL-CODIGO.md, nota 152.
					if ((_gruposPorCampaña[d.campaignId] || []).some(gid => {
						const g = _estadoDeGrupos[gid];
						return g && g.repeticiones > 1 && g.contenido.has(rn);
					})) continue;
					concedidos.push({ name: r.name, claimed: true, earned: false });
				}
			}
			if (concedidos.length > 0) pintarChip(concedidos, 0, 0);

			card.appendChild(container);
		}

		// =============================================
		// URGENCIA: CIERRA PRONTO Y AUN TE FALTA TIEMPO
		// =============================================

		// Dos umbrales y no uno: "cierra hoy" y "cierra este fin de semana" se
		// deciden distinto, y un solo color los iguala. Van fijos a proposito —como
		// ajuste serian 16 traducciones, validacion y persistencia para un numero
		// que casi nadie tocaria.
		const URGENT_SOON_HOURS = 24;
		const URGENT_WARN_HOURS = 72;

		// Cuenta atras gruesa: para un cierre no importan los minutos salvo en la
		// ultima hora.
		// Más en NOTAS-DEL-CODIGO.md, nota 153.
		function _formatCountdown(totalMinutes) {
			const m = Math.max(0, Math.round(totalMinutes));
			if (m < 60) return `${m} min`;
			const h = Math.floor(m / 60);
			if (h < 24) return `${h} h`;
			const d = Math.floor(h / 24);
			return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
		}

		// Minutos ya vistos.
		// Más en NOTAS-DEL-CODIGO.md, nota 52.
		function _watchedMinutesFor(drop) {
			if (!_inventoryProgressReady) return null;
			const p = drop && drop.id ? _inventoryProgress[drop.id] : null;
			return p ? (Number(p.current) || 0) : 0;
		}

		// Recibe la entrada del API ({drops, endAt}) y no solo los drops, por el `endAt` de la
		// entrada, que es el respaldo de los tramos que no traen el suyo.
		// Más en NOTAS-DEL-CODIGO.md, nota 53.
		function _computeUrgency(entry) {
			if (!entry) return null;
			const now = Date.now();
			// El fallback publico no trae fechas ni por tramo ni por entrada: NaN, y
			// ese tramo no entra (no se puede decir que cierre pronto).
			const finDe = d => Date.parse((d && d.endAt) || entry.endAt || '');

			// Solo cuenta lo que aun no es tuyo: una campaña cuyos tramos ya tienes
			// no tiene ninguna prisa, por mucho que cierre mañana. Se descarta solo
			// lo que CONSTA reclamado (true); mientras el indice no ha llegado,
			// _isDropClaimed devuelve null y el tramo sigue contando.
			const pending = (entry.drops || []).filter(d => {
				if (_isDropClaimed(d) === true) return false;
				const end = finDe(d);
				return Number.isFinite(end) && end > now;
			});
			if (pending.length === 0) return null;

			const deadline = Math.min(...pending.map(finDe));
			const minutesLeft = (deadline - now) / 60000;
			if (minutesLeft > URGENT_WARN_HOURS * 60) return null;

			// De los tramos que quedan se sacan DOS numeros, porque responden a preguntas
			// distintas y confundirlos es lo que hacia enganosa la linea:
			// Más en NOTAS-DEL-CODIGO.md, nota 54.
			let needed = null;
			let minNeeded = null;
			let unclaimed = 0;
			for (const d of pending) {
				// Lo que cierra mas tarde no corre esta prisa: ni su tiempo ni su 🎁 se
				// pierden en este plazo, y sumarlos aqui es el mismo error de arriba.
				if (finDe(d) !== deadline) continue;
				if (_isDropEarned(d) === true) unclaimed++;
				const watched = _watchedMinutesFor(d);
				if (watched === null) continue;
				const rest = Math.max(0, (Number(d.minutes) || 0) - watched);
				if (rest <= 0) continue;
				if (needed === null || rest > needed) needed = rest;
				if (minNeeded === null || rest < minNeeded) minNeeded = rest;
			}
			return {
				level: minutesLeft <= URGENT_SOON_HOURS * 60 ? 'soon' : 'warn',
				minutesLeft,
				needed,                                 // null = sin dato de progreso
				minNeeded,
				feasible: minNeeded === null ? null : minNeeded <= minutesLeft,
				// Lo que ya te ganaste y se pierde igual si no lo pulsas antes del
				// cierre. Es la unica parte del aviso que no depende de que te de
				// tiempo a nada: ese trabajo ya esta hecho.
				unclaimed
			};
		}

		function _urgencyColor(u) {
			return u.level === 'soon' ? colors.red : colors.orange;
		}

		function _urgencyText(u) {
			let txt = `⏳ ${t.urgentClosesIn || 'closes in'} ${_formatCountdown(u.minutesLeft)}`;
			if (u.needed !== null) {
				txt += ` · ${t.urgentNeed || 'you still need'} ${formatHoursMinutes(u.needed)}`;
				// El minimo solo cuando aporta, que es un caso concreto: llevarselo todo
				// ya no entra en el plazo, pero el tramo mas barato si.
				// Más en NOTAS-DEL-CODIGO.md, nota 154.
				if (u.minNeeded !== null && u.minNeeded < u.needed &&
					u.needed > u.minutesLeft && u.minNeeded <= u.minutesLeft) {
					// Hoy la definen todos los idiomas, pero nacio solo en es/en y el
					// respaldo se queda: en este script `t` es i18n[lang] || i18n.en y no
					// un merge, asi que una clave ausente quedaria undefined, no la hereda.
					txt += ` (${formatHoursMinutes(u.minNeeded)} ${t.urgentMinimum || i18n.en.urgentMinimum})`;
				}
			}
			if (u.feasible === false) txt += ` · ${t.urgentNoTime || 'not enough time'}`;
			if (u.unclaimed > 0) txt += ` · 🎁 ${u.unclaimed} ${t.urgentUnclaimed || 'unclaimed'}`;
			return txt;
		}

		// Clave de orden: cuanto antes cierre, mas arriba. Lo que no corre prisa se
		// va al final con Infinity y conserva el orden de la pagina, porque sort()
		// es estable.
		function _urgencySortKey(item) {
			const u = _computeUrgency(_findEntryForTitle(item && item.title));
			return u ? u.minutesLeft : Infinity;
		}

		// La linea va justo debajo de la cabecera —encima de las keywords y de los
		// badges— porque es lo que decide si la tarjeta te importa hoy.
		function _appendUrgencyTo(card, entry) {
			const u = _computeUrgency(entry);
			if (!u) return;
			const line = document.createElement("div");
			line.className = "drop-urgency";
			line.textContent = _urgencyText(u);
			Object.assign(line.style, {
				fontSize: "11px", fontWeight: "700", marginBottom: "4px",
				color: _urgencyColor(u),
				opacity: u.feasible === false ? "0.75" : "1"
			});
			card.insertBefore(line, card.children[1] || null);
		}

		// Un tramo que pide suscripcion, pida o no ademas tiempo. Lo comparten el
		// filtro ⭐ y el orden por lo mas barato, que lo deja fuera.
		function _pideSubs(d) {
			return (Number(d && d.subs) || 0) > 0;
		}

		// =============================================
		// FILTROS DE VISTA: QUE TARJETAS SE ENSEÑAN
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 55.
		function _passesViewFilter(id, entry) {
			const drops = (entry && entry.drops) || [];
			if (drops.length === 0) return true;
			switch (id) {
				case 'soon':
					// Este se decide sin inventario, con la fecha de la campaña.
					// Ojo: en el fallback publico no hay endAt y _computeUrgency
					// devuelve null por falta de dato, no por falta de prisa; por
					// eso el sin-fecha se deja pasar en vez de esconderse.
					if (!entry || !entry.endAt) return true;
					return _computeUrgency(entry) !== null;
				case 'unclaimed':
					if (!_inventoryProgressReady) return true;
					return drops.some(d => _isDropEarned(d) === true);
				case 'pending':
					// Sin lo que pide suscripcion, que es de ⭐ (pedido el 2026-12-19).
					// Más en NOTAS-DEL-CODIGO.md, nota 212.
					if (!_inventoryProgressReady) return true;
					return drops.some(d => _isDropClaimed(d) !== true && !_pideSubs(d));
				case 'quick': {
					// Lo barato que TE QUEDA: un tramo de 30 min ya reclamado no
					// convierte la campaña en un rato corto.
					const rest = drops.filter(d => _isDropClaimed(d) !== true);
					return rest.some(d => {
						const m = Number(d.minutes) || 0;
						return m > 0 && m <= QUICK_MAX_MINUTES;
					});
				}
				case 'subs':
					// Lo que te QUEDA y pide suscripcion, como el ⚡: un tramo de sub
					// ya reclamado no deja la campaña pidiendote nada.
					// Más en NOTAS-DEL-CODIGO.md, nota 210.
					return drops.some(d => _isDropClaimed(d) !== true && _pideSubs(d));
				default:
					return true;
			}
		}

		function _applyViewFilters(items) {
			const on = getViewFilters();
			if (on.length === 0) return items || [];
			return (items || []).filter(item => {
				const entry = _findEntryForTitle(item && item.title);
				return on.every(id => _passesViewFilter(id, entry));
			});
		}

		// =============================================
		// LO QUE TE QUEDA Y EN QUE ORDEN
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 56.
		function _remainingMinutes(drops, mode) {
			if (!drops || drops.length === 0) return null;
			let best = null;
			for (const d of drops) {
				if (_isDropClaimed(d) === true) continue;
				const watched = _watchedMinutesFor(d);
				// Sin minutos vistos no hay resta posible, y aqui no se inventa un
				// 0: decirle "te faltan 10 h" a quien lleva 9 vistas es peor que
				// no decir nada.
				if (watched === null) return null;
				const rest = Math.max(0, (Number(d.minutes) || 0) - watched);
				if (best === null) best = rest;
				else best = mode === 'max' ? Math.max(best, rest) : Math.min(best, rest);
			}
			return best;
		}

		// Lo mas barato primero, y barato es el tramo pendiente MINIMO: responde a
		// "¿que saco con el rato que tengo?", no a "¿que me cuesta terminarla?" —eso
		// lo dice la ⏱ de la tarjeta—.
		// Más en NOTAS-DEL-CODIGO.md, nota 155.
		function _cheapestSortKey(item) {
			const entry = _findEntryForTitle(item && item.title);
			// Solo tiempo: lo que pide suscripcion no cuenta como barato.
			// Más en NOTAS-DEL-CODIGO.md, nota 211.
			const deTiempo = ((entry && entry.drops) || []).filter(d => !_pideSubs(d));
			const rest = _remainingMinutes(deTiempo, 'min');
			return rest === null ? Infinity : rest;
		}

		// Devuelve una COPIA ordenada: el array original lo mantiene el escaneo de
		// la pagina y reordenarlo romperia la correspondencia con los nodos.
		function _sortActive(items) {
			const key = getSortMode() === 'cheapest' ? _cheapestSortKey : _urgencySortKey;
			return [...(items || [])].sort((a, b) => key(a) - key(b));
		}

		// Aqui vivia checkAndHandleScriptVersion, que al cambiar la @version borraba
		// TODAS las notificaciones.
		// Más en NOTAS-DEL-CODIGO.md, nota 156.
		const LEGACY_VERSION_KEY = 'twitch_drop_script_version';

		function setInventoryExpiredFlag(value) {
			GM_setValue(SHOW_HIDE_INVENTORY_EXPIRED, value);
		}

		function setInventoryActiveFlag(value) {
			GM_setValue(SHOW_HIDE_INVENTORY_ACTIVE, value);
		}

		function getCollapseFlag() {
			const stored = GM_getValue(COLLAPSE_KEY, false);
			if (stored === undefined) return false;
			return stored;
		}

		function setCollapseFlag(value) {
			GM_setValue(COLLAPSE_KEY, value);
		}

		// Initialize flags if not existing
		if (GM_getValue(SHOW_HIDE_INVENTORY_EXPIRED) === undefined) setInventoryExpiredFlag(false);
		if (GM_getValue(SHOW_HIDE_INVENTORY_ACTIVE) === undefined) setInventoryActiveFlag(false);
		if (GM_getValue(COLLAPSE_KEY) === undefined) setCollapseFlag(false);

		// =============================================
		// ESTADO LOCAL DE LA APLICACION
		// =============================================

		let keywords = getStoredKeywords();
		let deletedInventoryDrops = getInventoryDeletedKeys();
		let cleanExpiredInventoryFlag = GM_getValue(SHOW_HIDE_INVENTORY_EXPIRED, false);
		let cleanActiveInventoryFlag = GM_getValue(SHOW_HIDE_INVENTORY_ACTIVE, false);
		let _notificationSoundInterval = null;

		// La clave que llevaba la cuenta de la version ya no la lee nadie: se borra
		// una vez para no dejarla ahi para siempre en quien viene de una version
		// anterior. Mismo gesto que con LEGACY_GQL_STORAGE_KEY.
		try { GM_deleteValue(LEGACY_VERSION_KEY); } catch (e) { /* noop */ }

		// Fetch drops from public API on load
		fetchDropsFromAPI();
		// El id de la cuenta, pedido ya y en paralelo: asi el primer detalle —el del modal
		// de canales, por ejemplo— no tiene que esperar dos consultas seguidas (ver
		// _idDeUsuario). Si `ViewerDropsDashboard` lo trae antes, esta no hace falta pero
		// tampoco estorba: es una consulta de una sola cifra.
		_idDeUsuario();
		// Fetch inventory progress (currentMinutesWatched / requiredMinutesWatched) for tooltips
		fetchInventoryProgress();

		// RELEER EL INVENTARIO TRAS RECLAMAR (ver _esReclamoDeDrop, arriba del todo).
		// Más en NOTAS-DEL-CODIGO.md, nota 57.
		const RELEER_TRAS_MUTACION_MS = 1000;
		const RELEER_TRAS_CLIC_MS = 4000;
		const RELEER_REINTENTOS_MS = [6000, 20000];
		let _releerInventarioTimer = null;
		function _programarReleerInventario(ms, intento = 0) {
			if (_releerInventarioTimer) clearTimeout(_releerInventarioTimer);
			_releerInventarioTimer = setTimeout(async () => {
				_releerInventarioTimer = null;
				await fetchInventoryProgress();
				// Si se vino de campañas a reclamar, este es el momento de volver: el
				// inventario ya da por cobrado lo que habia (ver _viajeTrasRelectura).
				_viajeTrasRelectura();
				// Si entretanto llego otro aviso, ese ya lleva su propia cadena.
				if (_releerInventarioTimer || intento >= RELEER_REINTENTOS_MS.length) return;
				if (!_quedaGanadoSinReclamar()) return;
				console.log('[Twitch Drops] tras reclamar, el inventario aun trae un tramo cumplido'
					+ ' sin reclamar: se relee otra vez en', RELEER_REINTENTOS_MS[intento] / 1000, 's');
				_programarReleerInventario(RELEER_REINTENTOS_MS[intento], intento + 1);
			}, ms);
		}
		// ¿Hay algun tramo al 100 % que el inventario no de por reclamado?
		// Más en NOTAS-DEL-CODIGO.md, nota 157.
		function _idsGanadosSinReclamar() {
			const out = [];
			for (const id of _dropIdsDeLaUltimaLectura) {
				const p = _inventoryProgress[id];
				if (!p || p.autoGranted) continue;
				const required = Number(p.required) || 0;
				if (required > 0 && (Number(p.current) || 0) >= required && !_claimedDropIds.has(id)) out.push(id);
			}
			return out;
		}
		function _quedaGanadoSinReclamar() {
			return _idsGanadosSinReclamar().length > 0;
		}
		_onDropClaimed = (via) => {
			console.log('[Twitch Drops] reclamo visto por la', via, '-> relectura del inventario en',
				RELEER_TRAS_MUTACION_MS / 1000, 's');
			_viajeReclamoVisto();
			_programarReleerInventario(RELEER_TRAS_MUTACION_MS);
		};
		// En captura y por delegacion: cubre el clic a mano y el `btn.click()` de la
		// casilla, que tambien despacha un evento click.
		// Más en NOTAS-DEL-CODIGO.md, nota 158.
		document.addEventListener('click', (e) => {
			// Fuera de drops un «Reclamar» no es el de un drop: no hay inventario que releer.
			if (!_enDrops()) return;
			const btn = e.target && e.target.closest ? e.target.closest('button') : null;
			if (!btn || btn.closest('#twitch-drops-panel')) return;
			if (!_esBotonDeReclamar(btn)) return;
			console.log('[Twitch Drops] reclamo visto por el clic -> relectura del inventario en',
				RELEER_TRAS_CLIC_MS / 1000, 's');
			_viajeReclamoVisto();
			_programarReleerInventario(RELEER_TRAS_CLIC_MS);
		}, true);

		// =============================================
		// DE CAMPAÑAS AL INVENTARIO A RECLAMAR, Y DE VUELTA (2026-12-01)
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 58.
		const VIAJE_KEY = 'twitch_drops_viaje_reclamo';
		const VIAJES_HECHOS_KEY = 'twitch_drops_viajes_reclamo_hechos';
		// Un segundo barrido por si el inventario tardo en pintarse: cleanInventory mira
		// durante 5 s, y una navegacion de SPA puede tardar mas en traer las campañas.
		const VIAJE_REBARRIDO_MS = 6000;
		// Sin un solo reclamo a estas alturas no hay nada que pulsar desde ahi.
		const VIAJE_SIN_RECLAMO_MS = 14000;
		// Y el tope, reclame o no: con un tramo que no se deja cobrar, las relecturas no
		// dejarian de verlo pendiente.
		const VIAJE_MAX_MS = 30000;
		// Un respiro antes de volver, para que el aviso de Twitch del reclamo llegue a verse.
		const VIAJE_VUELTA_MS = 1500;
		const VIAJES_HECHOS_CADUCAN_MS = 7 * 24 * 60 * 60 * 1000;
		const VIAJE_REINTENTOS = 20;
		const VIAJE_REINTENTO_MS = 3000;
		let _viaje = null;
		let _viajeTimers = [];

		function _leerViaje() {
			try {
				const v = JSON.parse(window.sessionStorage.getItem(VIAJE_KEY) || 'null');
				return (v && Number.isFinite(v.inicio)) ? v : null;
			} catch (e) { return null; }
		}
		function _guardarViaje(v) {
			try {
				if (v) window.sessionStorage.setItem(VIAJE_KEY, JSON.stringify(v));
				else window.sessionStorage.removeItem(VIAJE_KEY);
			} catch (e) { /* sin sessionStorage el viaje solo vive en memoria */ }
		}
		function _viajesHechos() {
			let v = {};
			try { v = JSON.parse(GM_getValue(VIAJES_HECHOS_KEY, '{}')) || {}; } catch (e) { v = {}; }
			const ahora = Date.now();
			for (const k of Object.keys(v)) if (!(ahora - Number(v[k]) < VIAJES_HECHOS_CADUCAN_MS)) delete v[k];
			return v;
		}
		function _apuntarViajes(ids) {
			const v = _viajesHechos();
			const ahora = Date.now();
			for (const id of ids) v[id] = ahora;
			try { GM_setValue(VIAJES_HECHOS_KEY, JSON.stringify(v)); } catch (e) { /* se vuelve a intentar */ }
		}
		function _pestañaDrops(ruta) {
			return document.querySelector(`[role="tablist"] a[href="${ruta}"]`) ||
				document.querySelector(`a[role="tab"][href="${ruta}"]`) || null;
		}
		function _limpiarTimersViaje() {
			_viajeTimers.forEach(clearTimeout);
			_viajeTimers = [];
		}
		function _terminarViaje() {
			_viaje = null;
			_guardarViaje(null);
			_limpiarTimersViaje();
		}

		function _quizaViajarAReclamar(intento = 0) {
			if (!cleanExpiredInventoryFlag || !_inventoryProgressReady || _viaje) return;
			if (!location.pathname.startsWith('/drops/campaigns')) return;
			const pendientes = _idsGanadosSinReclamar();
			if (!pendientes.length) return;
			const hechos = _viajesHechos();
			const nuevos = pendientes.filter(id => !hechos[id]);
			if (!nuevos.length) return;
			const pestaña = _pestañaDrops('/drops/inventory');
			const ocupado = !!document.querySelector('[role="dialog"], .twitch-drops-modal');
			if (!pestaña || ocupado) {
				// La pestaña aun sin pintar, o un dialogo delante: se vuelve a mirar.
				if (intento < VIAJE_REINTENTOS) setTimeout(() => _quizaViajarAReclamar(intento + 1), VIAJE_REINTENTO_MS);
				return;
			}
			_apuntarViajes(pendientes);
			_viaje = { inicio: Date.now(), reclamo: false };
			_guardarViaje(_viaje);
			console.log('[Twitch Drops] ganado sin reclamar (' + nuevos.length +
				'): al inventario a reclamarlo, y de vuelta a campañas');
			pestaña.click();
			_vigilarViaje();
		}

		function _vigilarViaje() {
			_limpiarTimersViaje();
			if (!_viaje) return;
			const pasado = Date.now() - _viaje.inicio;
			const en = (ms, fn) => _viajeTimers.push(setTimeout(fn, Math.max(0, ms - pasado)));
			en(VIAJE_REBARRIDO_MS, () => {
				if (_viaje && !_viaje.reclamo && location.pathname.startsWith('/drops/inventory')) {
					cleanInventory('expired');
				}
			});
			en(VIAJE_SIN_RECLAMO_MS, () => { if (_viaje && !_viaje.reclamo) _volverDelViaje('nada que reclamar desde ahi'); });
			en(VIAJE_MAX_MS, () => { if (_viaje) _volverDelViaje('tiempo agotado'); });
		}

		function _viajeReclamoVisto() {
			if (!_viaje || !location.pathname.startsWith('/drops/inventory')) return;
			_viaje.reclamo = true;
			_guardarViaje(_viaje);
		}

		// Tras cada relectura del inventario: si ya no queda nada ganado sin reclamar, a
		// casa. Si queda —un tramo que pide vincular la cuenta—, decide el tope.
		function _viajeTrasRelectura() {
			if (!_viaje || !_viaje.reclamo || _quedaGanadoSinReclamar()) return;
			_viajeTimers.push(setTimeout(() => _volverDelViaje('reclamado'), VIAJE_VUELTA_MS));
		}

		function _volverDelViaje(porque) {
			if (!_viaje) return;
			const enInventario = location.pathname.startsWith('/drops/inventory');
			_terminarViaje();
			if (!enInventario) return;
			console.log('[Twitch Drops] viaje de reclamo: de vuelta a campañas (' + porque + ')');
			const pestaña = _pestañaDrops('/drops/campaigns');
			if (pestaña) pestaña.click();
			else location.assign('/drops/campaigns');
		}

		// Un viaje que la pagina corto con una recarga entera: si se aterrizo en el
		// inventario a tiempo, se sigue vigilando; si no, se olvida.
		function _reanudarViaje() {
			const v = _leerViaje();
			if (!v) return;
			if (Date.now() - v.inicio < VIAJE_MAX_MS && location.pathname.startsWith('/drops/inventory')) {
				_viaje = v;
				_vigilarViaje();
			} else {
				_guardarViaje(null);
			}
		}

		// =============================================
		// FUNCIONES DE AUDIO / NOTIFICACION SONORA
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 59.

		function playBeep() {
			try {
				const audio = new Audio('data:audio/wav;base64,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3RPrMZfk5nDh/zhdOlw/LAMEyzlgNW9E4o3MC6ilutSmtbmBVZSv/////jkf/PFs///5eJQv5eIcHuzp4AkAstsCAJiDYsrTeCDIw3MGDGqhwBpqwTOQwCWChjUMGOWMgzVjIP8I//uSZEyM03xVyotZokBZaplyaoeECsFTNEy0VMGmKiQBrbT4AgOhzvgZeCGFfOK6o54sWUKRqNcsU9Tsypp80gNzqq6//lv///////////KeUCQsgeCSUsHAwcLNoHkJb4ipZEAYEAeM/iz5mHQ5R/g5dbAAFgSnYS0C5n92liCJwOR2Wp26N/9aOiG47tWPbo6Lu1KtojazFV//////qf/83//44+DBAQ7lEo8vsaacJ1zMmTQlDNJjF006MoODayuYQbJkExMTPHVCsRUZKxw84AKwDxGaFbW2Vd3/5gICbssmbganDkwZBvjrHQRgdY6SKRBhfIxGIw6YjcdPy2VoqT7vt//////////////AVhHqDCgFDDnmDHAVUm6VigBYbAGwgh1TkREwOncIA2qmGFB42s5cGBwwyn4RxyUDxmt1orsrdupFV3UGq0uoWb7nyf75VmabV0/////1Cf/V///wHwMd/h0CYACIJxCIjI0QUZMMMK8QmnNibEJ1q4gAneANWVIIwwNUtKf1AgVrf///xDsh6ZpeUl65epbkUv/7kmRHDPKeVEwLMBRUUeqJUGgN5gx1UyoNZgkBSZElAammSOfdp/u3Pp6ahpKb7v0tJ////////jMFk/whRH2MmY1ApsIERYBmbJmYFnAaiWAmaFgBYJ0g1ILjhqCnZ9LKeU+OglZVLcx/FyAjQ6MdpePz53njv584XD506gsNQoIWFJP6P/7dlJVs/Zf///+p9yi3/olv//+f4s0hh2NFgqAi5p0wRULAIFTwQzBJM4YI3ag7joyyorBjKALsxYAgqFw53VCn/gwa3fBnE0A73BFA4dLpz0g+m5yFznfov3u6FP96T/+m6bBzfJHlpqANwAAAB4AhtRY6Wx2hCxdwgBMQBMcx7C+oOrS8U5ZyAoHKLIrSACMHeomha/n8fgF8CfC+Xjp+fqN636KVBnrOFATabqWo4OStqU1bo6LT+1KN///////xv//8YN40AXjIQwsQZKodKmacAQU2DhDiLCShy1YKJeKiTZmmTv4Ogx8oyVqkGIRcniVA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xF0yw9M0pdNMPatKXTTNWsSl0sTVrEpVq0oeAKFTYdQeADHjgqIlKiUtKoNWqSmSkhyWlQrKiqCAUHiMkNu3Lv//Yyu6nDYyVSSuH8VlSxZeE6iiKjRYupOlSIQjQ0XUXpMsVGhougbduXVX////6oi2MIiQRCgoJiAOGlMdqAUAWhLhXyWHGoFOfBsmyiFeYfSpYZOlEbA6tZPzVgoIE6H7BQQJwy7oBkKiweiwuI3fWKNxYV/ircWF2frFOLCusUbiotiwuz+KcWFVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//uSRPyOw0JVP4NgbzKcSqgxbYioSOlKyCSAvoEzC9tE9I1QVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVRBR3d3dy52b2ljeS5uZXR3b3JrAAAAAAAAAAAAAAAAAHd3dy52b2ljeS5uZXR3b3JrAAAAAAAAAAAAAAAAAHd3dy52b2ljeS5uZXR3b3JrAAAAAAAAAAAAAAAAADIwMjIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/');
				audio.volume = NOTIFICATION_VOLUME;
				audio.play().catch(() => { });
			} catch (ee) { /* noop */ }
		}

		function startNotificationSound() {
			if (_notificationSoundInterval) return;
			playBeep();
			_notificationSoundInterval = setInterval(() => playBeep(), NOTIFICATION_BEEP_INTERVAL_MS);
		}

		function stopNotificationSound() {
			if (_notificationSoundInterval) {
				clearInterval(_notificationSoundInterval);
				_notificationSoundInterval = null;
			}
		}

		function updateNotificationTitleAndSound() {
			// Fuera de drops ni pitido ni «(N)» en el titulo: la API puede llegar despues de
			// que te hayas ido a un canal, y el titulo ya es el de esa pagina.
			if (!_enDrops()) { stopNotificationSound(); return; }
			try {
				const notifs = getNotifications();
				const pending = notifs.filter(n => !n.seen && n.changed).length;

				// Update tab badge
				const tabNotifs = document.getElementById("twitch-drops-tab-notifs");
				if (tabNotifs) {
					tabNotifs.textContent = `${t.changedIcon || "🔔"} (${pending})`;
					tabNotifs.style.color = pending > 0 ? colors.orange : colors.gray;
				}

				if (pending > 0) {
					startNotificationSound();
					setTimeout(() => {
						if (_enDrops()) document.title = `(${pending}) ${ORIGINAL_TITLE}`;
					}, 100);
				} else {
					stopNotificationSound();
					setTimeout(() => {
						if (document.title.startsWith('(')) document.title = ORIGINAL_TITLE;
					}, 1000);
				}
			} catch (e) {
				console.warn('Error actualizando titulo/sonido:', e);
			}
		}

		// =============================================
		// GESTION DE DATOS DE NOTIFICACIONES
		// =============================================

		function markNotificationSeen(identifier) {
			const notifs = getNotifications();
			let changed = false;
			// Extraer titulo del key (formato: "titulo|id") para fallback por titulo
			const titleFromKey = (identifier && identifier.includes('|')) ? identifier.split('|').slice(0, -1).join('|') : identifier;
			for (const n of notifs) {
				if (n.seen) continue;
				// Match por key exacto, por titulo del key, o por titulo directo
				if (n.key === identifier || n.title === titleFromKey || n.title === identifier) {
					n.seen = true;
					n.updatedAt = Date.now();
					changed = true;
				}
			}
			if (changed) saveNotifications(notifs);
			updateNotificationTitleAndSound();
		}

		function markAllNotificationsSeen() {
			const notifs = getNotifications();
			let changed = false;
			for (const n of notifs) {
				if (!n.seen && n.changed) {
					n.seen = true;
					n.updatedAt = Date.now();
					changed = true;
				}
			}
			if (changed) saveNotifications(notifs);
			updateNotificationTitleAndSound();
		}

		// Deja solo las notificaciones que siguen casando con la lista dada.
		// Más en NOTAS-DEL-CODIGO.md, nota 159.
		function removeNotificationsNotInKeywords(list) {
			const { positive, negative } = _splitKeywords(list);
			const notifs = getNotifications();
			const filtered = [];
			for (const n of notifs) {
				const title = _fold((n.title || '').toLowerCase());
				if (negative.some(kw => title.includes(_fold(kw)))) continue;
				if (positive.some(kw => title.includes(_fold(kw)))) filtered.push(n);
			}
			saveNotifications(filtered);
			updateNotificationTitleAndSound();
		}

		// =============================================
		// HELPERS GENERICOS DE UI (MODALES, BOTONES)
		// =============================================

		function createButton(label, color, onClick, inline = false) {
			const btn = document.createElement("button");
			btn.textContent = label;
			Object.assign(btn.style, {
				padding: "6px 10px",
				backgroundColor: colors.surface,
				color: color,
				border: `1px solid ${color}`,
				borderRadius: "6px",
				cursor: "pointer",
				fontSize: "12px",
				marginTop: inline ? "10px" : "0"
			});
			btn.onmouseenter = () => { btn.style.opacity = "0.8"; };
			btn.onmouseleave = () => { btn.style.opacity = "1"; };
			btn.onclick = onClick;
			return btn;
		}

		function setInertOnBodyChildrenExcept(overlay, inert) {
			if (inert) {
				// El foco se suelta ANTES de ocultar: si se queda en un boton del panel…
				// Más en NOTAS-DEL-CODIGO.md, nota 160.
				const foco = document.activeElement;
				if (foco && foco !== document.body && !overlay.contains(foco) && typeof foco.blur === 'function') {
					foco.blur();
				}
				const saved = [];
				Array.from(document.body.children).forEach((el) => {
					if (el === overlay) return;
					saved.push({ el, ariaHidden: el.getAttribute('aria-hidden'), tabIndex: el.hasAttribute('tabindex') ? el.tabIndex : null });
					try {
						el.setAttribute('aria-hidden', 'true');
						el.inert = true;
					} catch (e) { /* noop */ }
				});
				overlay._savedInert = saved;
			} else {
				const saved = overlay._savedInert || [];
				saved.forEach((s) => {
					try {
						if (s.ariaHidden === null) s.el.removeAttribute('aria-hidden');
						else s.el.setAttribute('aria-hidden', s.ariaHidden);
					} catch (e) { /* noop */ }
					try {
						if (s.tabIndex === null) s.el.removeAttribute('tabindex');
						else s.el.tabIndex = s.tabIndex;
						s.el.inert = false;
					} catch (e) { /* noop */ }
				});
				overlay._savedInert = null;
			}
		}

		function closeOverlayAnimated(overlay) {
			return new Promise((resolve) => {
				try {
					overlay.style.opacity = '0';
					const box = overlay.firstChild;
					if (box) {
						box.style.transform = 'translateY(-8px) scale(0.98)';
						box.style.opacity = '0';
					}
				} catch (e) { /* noop */ }
				setTimeout(() => {
					try {
						if (overlay.parentElement) overlay.parentElement.removeChild(overlay);
					} catch (e) { /* noop */ }
					try { setInertOnBodyChildrenExcept(overlay, false); } catch (e) { /* noop */ }
					resolve();
				}, 220);
			});
		}

		/**
		 * attachDismissHandlers(overlay, close)
		 *
		 * Cierre por Escape y por clic fuera. Solo para los modales INFORMATIVOS —el
		 * detalle del drop y el ℹ️—: los de decision (input, confirmar, aviso) no lo
		 * llevan a proposito, porque ahi un clic fuera perderia lo escrito o dejaria la
		 * pregunta contestada a medias. Esos cierran con Escape sobre sus propios
		 * elementos, que es suficiente porque enfocan algo al abrir.
		 *
		 * Devuelve detach(), y hay que llamarlo TAMBIEN desde el boton de cerrar. El
		 * listener de Escape vive en document —no queda mas remedio: el modal de
		 * informacion no enfoca nada y el resto de la pagina esta inert, asi que no hay
		 * ningun elemento suyo que pueda recibir la tecla—, y un listener en document que
		 * no se quita sobrevive al modal y se acumula uno por cada apertura.
		 */
		function attachDismissHandlers(overlay, close) {
			const detach = () => {
				document.removeEventListener('keydown', onKey);
				overlay.removeEventListener('click', onClick);
			};
			const onKey = (ev) => {
				if (ev.key !== 'Escape') return;
				detach();
				close();
			};
			const onClick = (ev) => {
				// Solo el fondo: un clic dentro de la caja no debe cerrar.
				if (ev.target !== overlay) return;
				detach();
				close();
			};
			document.addEventListener('keydown', onKey);
			overlay.addEventListener('click', onClick);
			return detach;
		}

		// EL ANCHO DEL MODAL EN PANTALLAS ESTRECHAS…
		// Más en NOTAS-DEL-CODIGO.md, nota 60.
		const MODAL_CLASS = 'twitch-drops-modal';
		function _ensureModalStyle() {
			if (document.getElementById('twitch-drops-modal-css')) return;
			const st = document.createElement('style');
			st.id = 'twitch-drops-modal-css';
			st.textContent = '@media (max-width: 1024px) { .' + MODAL_CLASS +
				' { width: min(96vw, 520px); } }';
			(document.head || document.documentElement).appendChild(st);
		}

		function createModalContainer() {
			const overlay = document.createElement('div');
			Object.assign(overlay.style, {
				position: 'fixed', left: '0', top: '0', width: '100%', height: '100%',
				display: 'flex', alignItems: 'center', justifyContent: 'center',
				// El padding reserva el hueco contra el que se acota el modal (maxHeight/
				// maxWidth al 100%), y de paso evita que quede pegado a los bordes.
				padding: '24px', boxSizing: 'border-box',
				backgroundColor: 'rgba(0,0,0,0.6)', zIndex: '99999',
				transition: 'opacity 180ms ease', opacity: '0'
			});
			const box = document.createElement('div');
			Object.assign(box.style, {
				backgroundColor: colors.surface, color: colors.text, borderRadius: '14px',
				// minWidth fijo desbordaba por el eje horizontal en ventanas estrechas; con
				// min() se mantiene en 340px mientras quepa y se encoge cuando no.
				padding: '28px 32px', minWidth: 'min(340px, 100%)', maxWidth: '520px',
				// Sin tope de altura, un modal con mucho contenido (el de informacion lo es:
				// el aviso de privacidad ocupa un parrafo largo) crece por encima de la
				// ventana.
				// Más en NOTAS-DEL-CODIGO.md, nota 161.
				maxHeight: '100%', overflowY: 'auto', boxSizing: 'border-box',
				boxShadow: '0 8px 32px rgba(0,0,0,0.5)', border: `1px solid ${colors.purple}`,
				fontFamily: 'Inter, system-ui, sans-serif', fontSize: '14px',
				transition: 'transform 180ms ease, opacity 180ms ease',
				transform: 'translateY(8px) scale(0.98)', opacity: '0'
			});
			box.className = MODAL_CLASS;
			_ensureModalStyle();
			overlay.appendChild(box);
			return { overlay, box };
		}

		function showInputModal(message, defaultValue = '') {
			return new Promise((resolve) => {
				const { overlay, box } = createModalContainer();
				const msg = document.createElement('div');
				msg.textContent = message;
				msg.style.marginBottom = '8px';
				box.appendChild(msg);

				const input = document.createElement('input');
				input.type = 'text';
				input.value = defaultValue || '';
				Object.assign(input.style, {
					width: '100%', padding: '8px', marginBottom: '10px',
					boxSizing: 'border-box', borderRadius: '4px',
					border: `1px solid ${colors.purple}`,
					background: colors.bg, color: colors.text
				});
				box.appendChild(input);

				const actions = document.createElement('div');
				actions.style.display = 'flex';
				actions.style.justifyContent = 'center';
				actions.style.gap = '8px';

				const cancelBtn = document.createElement('button');
				cancelBtn.textContent = t.cancel || 'Cancel';
				Object.assign(cancelBtn.style, {
					padding: '6px 10px', backgroundColor: colors.surface,
					color: colors.red, border: `1px solid ${colors.red}`, borderRadius: '6px', cursor: 'pointer'
				});
				cancelBtn.onclick = () => { closeOverlayAnimated(overlay).then(() => resolve(null)); };

				const okBtn = document.createElement('button');
				okBtn.textContent = t.accept || 'Accept';
				Object.assign(okBtn.style, {
					padding: '6px 10px', backgroundColor: colors.surface,
					color: colors.purple, border: `1px solid ${colors.purple}`, borderRadius: '6px', cursor: 'pointer'
				});
				okBtn.onclick = () => {
					const v = input.value;
					closeOverlayAnimated(overlay).then(() => resolve(v));
				};

				actions.appendChild(cancelBtn);
				actions.appendChild(okBtn);
				box.appendChild(actions);

				// focus trap
				const focusable = [input, cancelBtn, okBtn];
				let fi = 0;
				focusable.forEach((el, idx) => el.tabIndex = idx + 1);
				input.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); }
					if (e.key === 'Escape') { e.preventDefault(); cancelBtn.click(); }
					if (e.key === 'Tab') {
						e.preventDefault();
						if (e.shiftKey) fi = (fi - 1 + focusable.length) % focusable.length;
						else fi = (fi + 1) % focusable.length;
						focusable[fi].focus();
					}
				});
				[cancelBtn, okBtn].forEach((el) => el.addEventListener('keydown', (e) => {
					if (e.key === 'Tab') {
						e.preventDefault();
						if (e.shiftKey) fi = (fi - 1 + focusable.length) % focusable.length;
						else fi = (fi + 1) % focusable.length;
						focusable[fi].focus();
					}
					if (e.key === 'Escape') { e.preventDefault(); cancelBtn.click(); }
				}));

				document.body.appendChild(overlay);
				try { setInertOnBodyChildrenExcept(overlay, true); } catch (e) { /* noop */ }
				setTimeout(() => {
					overlay.style.opacity = '1';
					try { box.style.transform = 'translateY(0) scale(1)'; box.style.opacity = '1'; } catch (e) { }
				}, 10);
				setTimeout(() => input.focus(), 120);
			});
		}

		function showConfirmModal(message) {
			return new Promise((resolve) => {
				const { overlay, box } = createModalContainer();
				const msg = document.createElement('div');
				msg.textContent = message;
				msg.style.marginBottom = '12px';
				box.appendChild(msg);

				const actions = document.createElement('div');
				actions.style.display = 'flex';
				actions.style.justifyContent = 'center';
				actions.style.gap = '8px';

				const noBtn = document.createElement('button');
				Object.assign(noBtn.style, {
					padding: '6px 10px', backgroundColor: colors.surface,
					color: colors.red, border: `1px solid ${colors.red}`, borderRadius: '6px', cursor: 'pointer'
				});
				noBtn.textContent = t.no || 'No';
				noBtn.onclick = () => { closeOverlayAnimated(overlay).then(() => resolve(false)); };

				const yesBtn = document.createElement('button');
				Object.assign(yesBtn.style, {
					padding: '6px 10px', backgroundColor: colors.surface,
					color: colors.purple, border: `1px solid ${colors.purple}`, borderRadius: '6px', cursor: 'pointer'
				});
				yesBtn.textContent = t.yes || 'Yes';
				yesBtn.onclick = () => { closeOverlayAnimated(overlay).then(() => resolve(true)); };

				actions.appendChild(noBtn);
				actions.appendChild(yesBtn);
				box.appendChild(actions);

				// focus trap
				const focusable = [noBtn, yesBtn];
				let fi = 0;
				focusable.forEach((el, idx) => el.tabIndex = idx + 1);
				focusable.forEach((el) => el.addEventListener('keydown', (e) => {
					if (e.key === 'Tab') {
						e.preventDefault();
						if (e.shiftKey) fi = (fi - 1 + focusable.length) % focusable.length;
						else fi = (fi + 1) % focusable.length;
						focusable[fi].focus();
					}
					if (e.key === 'Escape') { e.preventDefault(); noBtn.click(); }
				}));

				document.body.appendChild(overlay);
				try { setInertOnBodyChildrenExcept(overlay, true); } catch (e) { /* noop */ }
				setTimeout(() => {
					overlay.style.opacity = '1';
					try { box.style.transform = 'translateY(0) scale(1)'; box.style.opacity = '1'; } catch (e) { }
				}, 10);
				setTimeout(() => yesBtn.focus(), 120);
			});
		}

		// Siempre textContent: el flag html que tenia esta funcion no lo usaba
		// nadie y solo dejaba un sink de inyeccion esperando al primer llamador
		// que le pasara texto venido de la pagina.
		function showAlertModal(message) {
			return new Promise((resolve) => {
				const { overlay, box } = createModalContainer();
				const msg = document.createElement('div');
				msg.textContent = message;
				msg.style.marginBottom = '12px';
				box.appendChild(msg);

				const actions = document.createElement('div');
				actions.style.display = 'flex';
				actions.style.justifyContent = 'center';

				const okBtn = document.createElement('button');
				Object.assign(okBtn.style, {
					padding: '6px 10px', backgroundColor: colors.surface,
					color: colors.purple, border: `1px solid ${colors.purple}`, borderRadius: '6px', cursor: 'pointer'
				});
				okBtn.textContent = t.accept || 'Accept';
				okBtn.onclick = () => { closeOverlayAnimated(overlay).then(() => resolve()); };
				okBtn.addEventListener('keydown', (e) => {
					if (e.key === 'Escape') { e.preventDefault(); okBtn.click(); }
				});

				actions.appendChild(okBtn);
				box.appendChild(actions);
				okBtn.tabIndex = 1;

				document.body.appendChild(overlay);
				try { setInertOnBodyChildrenExcept(overlay, true); } catch (e) { /* noop */ }
				setTimeout(() => {
					overlay.style.opacity = '1';
					try { box.style.transform = 'translateY(0) scale(1)'; box.style.opacity = '1'; } catch (e) { }
				}, 10);
				setTimeout(() => okBtn.focus(), 120);
			});
		}

		// =============================================
		// COMPONENTES DE UI ESPECIFICOS
		// =============================================

		function createEditKeywordsButton(inline = false) {
			return createButton(t.editKeywords, colors.purple, () => {
				(async () => {
					const current = getStoredKeywords().join(", ");
					const input = await showInputModal(t.editPrompt + " — " + (t.negativeKeywordHint || ''), current);
					if (input !== null) {
						const newKeywords = input.split(",").map((k) => k.trim().toLowerCase()).filter((k) => k.length > 0);
						setStoredKeywords(newKeywords);
						removeNotificationsNotInKeywords(newKeywords);
						showAlertModal(t.keywordsModified + newKeywords.join(", ") + "\n" + t.reloading);
						setCollapseFlag(false);
						setTimeout(() => location.reload(), 1500);
					}
				})();
			}, inline);
		}

		function createResetKeywordsButton(inline = false) {
			return createButton(t.resetKeywords, colors.orange, () => {
				(async () => {
					const ok = await showConfirmModal(t.confirmReset);
					if (ok) {
						resetKeywords();
						resetInventoryDeletedKeys();
						resetNotifications();
						showAlertModal(t.keywordsRestored);
						setCollapseFlag(false);
						setTimeout(() => location.reload(), 1500);
					}
				})();
			}, inline);
		}

		// «Recargar drops» recarga y NADA MAS.
		// Más en NOTAS-DEL-CODIGO.md, nota 162.
		function createReloadButton(inline = false) {
			return createButton(t.reload, colors.gray, () => {
				setCollapseFlag(false);
				if (!location.pathname.includes("/campaigns")) {
					location.href = "https://www.twitch.tv/drops/campaigns";
				} else {
					location.reload();
				}
			}, inline);
		}

		// Vaciar los avisos re-alerta TODO lo que casa (ver arriba) y devolver los
		// descartados deshace a mano lo que el usuario quito a mano: las dos cosas
		// pierden algo que no se recupera, asi que se pregunta antes.
		function createResetAlertsButton(inline = false) {
			return createButton(t.resetAlertsHidden || i18n.en.resetAlertsHidden, colors.orange, () => {
				(async () => {
					const ok = await showConfirmModal(t.confirmResetAlertsHidden || i18n.en.confirmResetAlertsHidden);
					if (!ok) return;
					resetInventoryDeletedKeys();
					resetNotifications();
					setCollapseFlag(false);
					location.reload();
				})();
			}, inline);
		}

		// ---------------------------------------------
		// Barra de filtros de vista
		// ---------------------------------------------
		// Va pegada a las pestañas y no a las keywords: filtra lo que las keywords
		// ya encontraron, no cambia que se busca. Encender un chip no recarga la
		// pagina —solo repinta el panel—, que es justo lo que separa un filtro de
		// vista de una keyword.

		function _paintFilterChip(chip, on) {
			chip.style.backgroundColor = on ? colors.purple : colors.bg;
			chip.style.color = on ? "#ffffff" : colors.gray;
			chip.style.borderColor = on ? colors.purple : colors.border;
			chip.style.fontWeight = on ? "700" : "400";
		}

		// Repinta el panel con los arrays del ultimo escaneo. Los nombres de drop y
		// la linea de urgencia se re-inyectan aparte porque renderResults crea
		// tarjetas nuevas y esas dos cosas se cuelgan de ellas despues.
		function _rerenderPanes() {
			const results = document.getElementById("twitch-drops-results");
			if (!results) return;
			renderResults(results, active, expired);
			_updateAllCardsWithDropNames();
		}

		// Los datos llegan tarde y por DOS vias independientes —las campañas por GQL y
		// el inventario por su propia consulta—, asi que el primer pintado del panel se
		// hace casi siempre a ciegas.
		// Más en NOTAS-DEL-CODIGO.md, nota 163.
		function _refreshPanelAfterLateData() {
			// Sin escaneo todavia no hay tarjetas que reordenar, y renderResults pintaria
			// un "no hay resultados" de un instante.
			// Más en NOTAS-DEL-CODIGO.md, nota 164.
			if (active.length === 0 && expired.length === 0 && !_apiDataReady) {
				_updateAllCardsWithDropNames();
				_refrescarEnlacesTrasLaApi();
				return;
			}
			_refrescarEnlacesTrasLaApi();
			_rerenderPanes();
		}

		// Los enlaces de `/drops/campaigns` dependen del indice de la API, que llega
		// despues del primer escaneo: sin esto se quedarian con el enlace de Twitch hasta
		// que alguien desplegara otro acordeon.
		function _refrescarEnlacesTrasLaApi() {
			if (typeof _filtrarEnlacesDeCanales === 'function') _filtrarEnlacesDeCanales();
		}

		function clearViewFilters() {
			setViewFilters([]);
			document.querySelectorAll(".twitch-view-filter").forEach(c => _paintFilterChip(c, false));
			_rerenderPanes();
		}

		function createViewFilterBar() {
			const row = document.createElement("div");
			Object.assign(row.style, {
				display: "flex", flexWrap: "wrap", gap: "4px", marginBottom: "10px"
			});
			const defs = [
				{ id: 'pending', label: "☑ " + (t.filterPending || "Something left") },
				{ id: 'soon', label: "⏳ " + (t.filterSoon || "Closing soon") },
				{ id: 'unclaimed', label: "🎁 " + (t.filterUnclaimed || "Unclaimed") },
				{ id: 'quick', label: "⚡ " + (t.filterQuick || "1 h or less") },
				{ id: 'subs', label: "⭐ " + (t.filterSubs || i18n.en.filterSubs) }
			];
			const on = getViewFilters();
			defs.forEach(def => {
				const chip = document.createElement("span");
				chip.className = "twitch-view-filter";
				chip.setAttribute("data-filter-id", def.id);
				chip.textContent = def.label;
				chip.title = t.filterBarHint || '';
				Object.assign(chip.style, {
					padding: "2px 8px", borderRadius: "12px", fontSize: "11px",
					cursor: "pointer", transition: "all 0.15s", userSelect: "none",
					border: `1px solid ${colors.border}`
				});
				_paintFilterChip(chip, on.includes(def.id));
				chip.onclick = () => {
					const current = getViewFilters();
					const next = current.includes(def.id)
						? current.filter(x => x !== def.id)
						: current.concat(def.id);
					setViewFilters(next);
					_paintFilterChip(chip, next.includes(def.id));
					_rerenderPanes();
				};
				row.appendChild(chip);
			});
			return row;
		}

		// ---------------------------------------------
		// Barra de orden
		// ---------------------------------------------
		// Dos chips excluyentes, no un desplegable: son dos y se ve de un vistazo
		// cual manda. Comparten pintado con los filtros para que se lean como la
		// misma familia, pero se comportan como una radio.
		function createSortBar() {
			const row = document.createElement("div");
			Object.assign(row.style, {
				display: "flex", flexWrap: "wrap", gap: "4px",
				alignItems: "center", marginBottom: "10px"
			});
			const label = document.createElement("span");
			label.textContent = t.sortLabel || "Sort:";
			Object.assign(label.style, { fontSize: "11px", color: colors.gray, marginRight: "2px" });
			row.appendChild(label);

			// El tooltip va solo en "lo mas barato" porque es la unica de las dos…
			// Más en NOTAS-DEL-CODIGO.md, nota 165.
			const defs = [
				{ id: 'urgent', label: "⏳ " + (t.sortUrgent || "Closing first") },
				{ id: 'cheapest', label: "⏱ " + (t.sortCheapest || "Cheapest first"),
				  hint: t.sortCheapestHint || i18n.en.sortCheapestHint }
			];
			const current = getSortMode();
			defs.forEach(def => {
				const chip = document.createElement("span");
				chip.className = "twitch-sort-mode";
				chip.setAttribute("data-sort-id", def.id);
				chip.textContent = def.label;
				if (def.hint) chip.title = def.hint;
				Object.assign(chip.style, {
					padding: "2px 8px", borderRadius: "12px", fontSize: "11px",
					cursor: "pointer", transition: "all 0.15s", userSelect: "none",
					border: `1px solid ${colors.border}`
				});
				_paintFilterChip(chip, current === def.id);
				chip.onclick = () => {
					if (getSortMode() === def.id) return;
					setSortMode(def.id);
					document.querySelectorAll(".twitch-sort-mode").forEach(c => {
						_paintFilterChip(c, c.getAttribute("data-sort-id") === def.id);
					});
					_rerenderPanes();
				};
				row.appendChild(chip);
			});
			return row;
		}

		// ---------------------------------------------
		// Aviso de que falta el inventario
		// ---------------------------------------------
		// Sin el inventario desaparecen en silencio los ✓, los 🎁, el "te faltan"
		// y los filtros de estado dejan pasar todo. Callarselo hace que el panel
		// parezca simplemente un dia sin novedades, que es lo contrario de lo que
		// pasa: es un panel que no sabe nada de ti.
		function _updateInventoryWarning() {
			const el = document.getElementById("twitch-drops-inventory-warning");
			if (!el) return;
			el.style.display = _inventoryProgressReady ? "none" : "flex";
		}

		function _scheduleInventoryWarning() {
			setTimeout(_updateInventoryWarning, INVENTORY_WARN_DELAY_MS);
		}

		function createInventoryWarning() {
			const el = document.createElement("div");
			el.id = "twitch-drops-inventory-warning";
			Object.assign(el.style, {
				// Arranca escondido siempre: lo enciende el temporizador, no el
				// estado del momento, para no parpadear durante el arranque.
				display: "none",
				alignItems: "center", gap: "6px",
				padding: "6px 8px", marginBottom: "6px",
				backgroundColor: colors.orange + "15",
				border: `1px solid ${colors.orange}40`,
				borderRadius: "6px", fontSize: "11px",
				color: colors.orange
			});
			const icon = document.createElement("span");
			icon.textContent = "⚠";
			el.appendChild(icon);
			el.appendChild(document.createTextNode(
				t.noInventoryData || "No inventory: what you own and what you have watched are unknown."
			));
			return el;
		}

		// ---------------------------------------------
		// Aviso de que no hay datos de campañas
		// ---------------------------------------------
		// El mismo razonamiento que el del inventario, para las campañas: si GQL y la API
		// publica fallan las dos, el panel escribia «No se encontraron campañas…», que es una
		// respuesta, cuando lo cierto es que no se pudo preguntar.
		function _updateApiWarning() {
			const el = document.getElementById("twitch-drops-api-warning");
			if (!el) return;
			el.style.display = _apiSinDatos ? "flex" : "none";
		}

		function createApiWarning() {
			const el = document.createElement("div");
			el.id = "twitch-drops-api-warning";
			Object.assign(el.style, {
				display: _apiSinDatos ? "flex" : "none",
				alignItems: "center", gap: "6px",
				padding: "6px 8px", marginBottom: "6px",
				backgroundColor: colors.orange + "15",
				border: `1px solid ${colors.orange}40`,
				borderRadius: "6px", fontSize: "11px",
				color: colors.orange
			});
			const icon = document.createElement("span");
			icon.textContent = "⚠";
			el.appendChild(icon);
			el.appendChild(document.createTextNode(
				t.noApiData || i18n.en.noApiData
			));
			return el;
		}

		function createInventoryCheckboxes(inline = false) {
			const container = document.createElement('div');
			Object.assign(container.style, {
				display: 'flex', flexDirection: 'column', gap: '6px',
				marginTop: inline ? '10px' : '0'
			});

			const makeCheckbox = (id, labelText, initial, onChange) => {
				const wrapper = document.createElement('label');
				wrapper.style.display = 'flex';
				wrapper.style.alignItems = 'center';
				wrapper.style.gap = '6px';
				wrapper.style.cursor = 'pointer';

				const cb = document.createElement('input');
				cb.type = 'checkbox';
				cb.id = id;
				cb.checked = !!initial;
				cb.style.width = '14px';
				cb.style.height = '14px';
				cb.style.accentColor = colors.purple;

				const txt = document.createElement('span');
				txt.textContent = labelText;
				txt.style.fontSize = '11px';
				txt.style.color = colors.text;

				cb.onchange = () => onChange(cb.checked);
				wrapper.appendChild(cb);
				wrapper.appendChild(txt);
				return wrapper;
			};

			const expiredCb = makeCheckbox('cb-hide-expired', t.hideExpired, cleanExpiredInventoryFlag, (checked) => {
				setInventoryExpiredFlag(checked);
				cleanExpiredInventoryFlag = checked;
				if (location.pathname.includes('/inventory')) {
					// Quitarla ya no recarga la pagina, como en la pestaña de campañas de Kick.
					// Más en NOTAS-DEL-CODIGO.md, nota 61.
					if (checked) { cleanInventory("expired"); } else { _revalidarEscondidos(); }
				}
			});

			const activeCb = makeCheckbox('cb-hide-active', t.hideActive, cleanActiveInventoryFlag, (checked) => {
				setInventoryActiveFlag(checked);
				cleanActiveInventoryFlag = checked;
				if (location.pathname.includes('/inventory')) {
					if (checked) { cleanInventory("active"); } else { setCollapseFlag(false); location.reload(); }
				}
			});

			container.appendChild(expiredCb);
			return container;
		}

		/**
		 * Parte un texto largo en frases. Sin lookbehind en la regex —Safari viejo la
		 * rechaza al parsear y eso no se lleva la funcion, se lleva el script entero— y
		 * contando los cierres de CJK e indico, que no llevan espacio detras.
		 * El tailandes no cierra las frases con nada: separa una de otra con un espacio, el
		 * mismo que separa sus incisos, asi que no hay forma de adivinar donde acaba una.
		 * Su texto las separa con un \n, y aqui el \n cuenta como fin de frase.
		 */
		function _splitSentences(text) {
			const out = [];
			let buf = '';
			for (let i = 0; i < text.length; i++) {
				const c = text[i];
				buf += c;
				const cjkEnd = c === '。' || c === '！' || c === '？';
				const plainEnd = (c === '.' || c === '!' || c === '?' || c === '।') &&
					(i + 1 >= text.length || /\s/.test(text[i + 1]));
				const lineEnd = c === '\n';
				if (cjkEnd || plainEnd || lineEnd) { if (buf.trim()) out.push(buf.trim()); buf = ''; }
			}
			if (buf.trim()) out.push(buf.trim());
			return out;
		}

		/** Agrupa las frases en parrafos de `perPara`, para que la prosa respire. */
		function _infoParagraphs(text, perPara) {
			const src = String(text || '');
			const sentences = _splitSentences(src);
			// Japones y chino no separan frases con espacio: unirlas con uno metaria
			// un hueco que el original no tiene. El tailandes las une con el mismo \n que
			// las separa en su texto: en pantalla se ve como el espacio que el tailandes
			// pone entre frases, y el parrafo se puede volver a partir.
			const joiner = (lang === 'ja' || lang === 'zh' || lang === 'zh-TW') ? '' : (lang === 'th' ? '\n' : ' ');
			const out = [];
			for (let i = 0; i < sentences.length; i += perPara) {
				out.push(sentences.slice(i, i + perPara).join(joiner));
			}
			// Una frase sola al final se va con el parrafo anterior.
			// Más en NOTAS-DEL-CODIGO.md, nota 166.
			if (perPara > 1 && out.length > 1 && sentences.length % perPara === 1) {
				out[out.length - 2] += joiner + out.pop();
			}
			return out.length ? out : [src];
		}

		function showInfoModal() {
			// En este script `t` es i18n[lang] || i18n.en, sin merge, asi que una clave
			// que le falte a un idioma sale como undefined en pantalla en vez de caer al
			// ingles. Todas las de este modal estan traducidas en todos, pero se
			// resuelven por aqui para que anadir una nueva no pueda romper la vista.
			const tx = (key) => t[key] || i18n.en[key];
			const { overlay, box } = createModalContainer();
			// Este modal es el unico con contenido de largo imprevisible (la descripcion
			// pasa de 2700 caracteres), asi que en vez de dejar que scrollee la caja
			// entera —lo que se llevaria el titulo y obligaria a bajar hasta el final
			// para encontrar el boton de cerrar— scrollea solo el cuerpo.
			Object.assign(box.style, {
				display: 'flex', flexDirection: 'column', overflowY: 'hidden',
				maxWidth: '560px', lineHeight: '1.55'
			});
			// El arabe se lee al reves: sin esto las etiquetas de la ficha quedan con
			// los dos puntos del lado que no toca.
			if (lang === 'ar') box.dir = 'rtl';

			const hairline = () => {
				const hr = document.createElement('div');
				Object.assign(hr.style, {
					height: '1px', backgroundColor: colors.border,
					margin: '14px 0', flexShrink: '0'
				});
				return hr;
			};

			// --- Cabecera fija: titulo y ficha ---
			const head = document.createElement('div');
			head.style.flexShrink = '0';

			const titleEl = document.createElement('div');
			titleEl.textContent = tx('scriptInfoTitle');
			Object.assign(titleEl.style, {
				fontWeight: 'bold', fontSize: '17px', marginBottom: '12px',
				color: colors.purpleLight
			});
			head.appendChild(titleEl);

			// Ficha en dos columnas. Antes cada dato era "etiqueta en negrita + valor"
			// en la misma linea, asi que el ancho de la etiqueta empujaba al valor y
			// los cinco valores salian escalonados; en una rejilla quedan alineados.
			const meta = document.createElement('div');
			Object.assign(meta.style, {
				display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)',
				columnGap: '10px', rowGap: '5px', fontSize: '13px'
			});
			[
				{ label: tx('scriptInfoName'), value: "Twitch Drops Highlighter + Keywords (Full + i18n)" },
				{ label: tx('scriptInfoVersion'), value: SCRIPT_VERSION },
				{ label: tx('scriptInfoAuthor'), value: "g31w0fw0rld" },
				// Contada del propio i18n y no escrita a mano: vivia como frase final de la
				// descripcion, en los 16 textos, y el agrupado de dos en dos la dejaba sola.
				{ label: tx('scriptInfoLanguages'), value: String(Object.keys(i18n).length) },
				{ label: tx('scriptInfoGitHub'), value: "github.com/g31w0fw0rld/twitch-drops-highlighter", isLink: true },
				{ label: "☕ Ko-fi:", value: "ko-fi.com/g31w0fw0rld", isLink: true }
			].forEach(r => {
				const label = document.createElement('div');
				label.textContent = r.label;
				Object.assign(label.style, {
					fontWeight: '600', color: colors.gray, whiteSpace: 'nowrap'
				});
				meta.appendChild(label);
				const val = document.createElement('div');
				// Sin esto la URL no parte y estira la caja mas alla de su maxWidth.
				Object.assign(val.style, { minWidth: '0', overflowWrap: 'anywhere' });
				if (r.isLink) {
					const a = document.createElement('a');
					a.href = "https://" + r.value;
					a.textContent = r.value;
					a.target = "_blank";
					a.rel = "noopener noreferrer";
					a.style.color = colors.purpleLight;
					a.style.textDecoration = "underline";
					val.appendChild(a);
				} else {
					val.textContent = r.value;
				}
				meta.appendChild(val);
			});
			head.appendChild(meta);
			head.appendChild(hairline());
			box.appendChild(head);

			// --- Cuerpo scrollable: los dos bloques de prosa ---
			const body = document.createElement('div');
			Object.assign(body.style, {
				overflowY: 'auto', minHeight: '0', paddingRight: '4px', fontSize: '13px'
			});
			[
				{ title: tx('scriptInfoDescription'), text: tx('scriptInfoDescriptionText') },
				{ title: tx('scriptInfoPrivacy'), text: tx('scriptInfoPrivacyText') }
			].forEach((s, i) => {
				const h = document.createElement('div');
				// La misma etiqueta de antes, sin los dos puntos: ya no encabeza una
				// linea, encabeza un bloque. Se quitan tambien los de ancho completo
				// del chino y el espacio previo del frances.
				h.textContent = String(s.title || '').replace(/\s*[:：]\s*$/, '');
				Object.assign(h.style, {
					fontWeight: 'bold', color: colors.purpleLight,
					marginTop: i ? '16px' : '0', marginBottom: '6px'
				});
				body.appendChild(h);
				_infoParagraphs(s.text, 2).forEach(p => {
					const para = document.createElement('div');
					para.textContent = p;
					para.style.marginBottom = '8px';
					body.appendChild(para);
				});
			});
			box.appendChild(body);
			box.appendChild(hairline());
			const detach = attachDismissHandlers(overlay, () => { closeOverlayAnimated(overlay); });
			const closeBtn = createButton(tx('accept'), colors.purple, () => {
				detach();
				return closeOverlayAnimated(overlay);
			});
			closeBtn.style.flexShrink = '0';
			// Centrado y a su ancho, como los botones de los demas modales —que lo
			// consiguen con su fila de acciones—. Hace falta decirlo porque `box` es
			// aqui un flex en columna: con el align-items:stretch por defecto, el
			// boton se estiraba a todo el ancho de la caja.
			closeBtn.style.alignSelf = 'center';
			box.appendChild(closeBtn);

			document.body.appendChild(overlay);
			try { setInertOnBodyChildrenExcept(overlay, true); } catch (e) { /* noop */ }
			setTimeout(() => {
				overlay.style.opacity = '1';
				try { box.style.transform = 'translateY(0) scale(1)'; box.style.opacity = '1'; } catch (e) { }
			}, 10);
			// Sin esto el foco se queda en el ℹ️ del panel, que setInertOnBodyChildrenExcept
			// acaba de marcar inert, y se cae a <body>. Mismo gesto que los otros modales.
			setTimeout(() => closeBtn.focus(), 120);
		}

		// =============================================
		// FLOATING PANEL (Kick-style, Twitch purple)
		// =============================================

		// EL ARRASTRE DEL PANEL. buildPanel corre en cada vuelta a campañas y al cambiar de
		// tema, y cada vez colgaba otro mousemove/mouseup de `document` que no se quitaba
		// nunca y retenia el panel viejo con todas sus tarjetas.
		let _arrastrePanel = null;   // { panel, dx, dy } mientras se arrastra
		let _posicionPanel = null;   // { left, top } donde lo soltaste, para el siguiente panel
		let _arrastreEnganchado = false;
		function _engancharArrastrePanel() {
			if (_arrastreEnganchado) return;
			_arrastreEnganchado = true;
			document.addEventListener("mousemove", (e) => {
				if (!_arrastrePanel) return;
				const p = _arrastrePanel.panel;
				p.style.left = (e.clientX - _arrastrePanel.dx) + "px";
				p.style.top = (e.clientY - _arrastrePanel.dy) + "px";
				p.style.right = "auto";
				_posicionPanel = { left: p.style.left, top: p.style.top };
			});
			document.addEventListener("mouseup", () => { _arrastrePanel = null; });
		}

		function buildPanel() {
			const existing = document.getElementById("twitch-drops-panel");
			if (existing) existing.remove();

			const panel = document.createElement("div");
			panel.id = "twitch-drops-panel";
			Object.assign(panel.style, {
				position: "fixed", top: "70px", right: "16px", zIndex: "9999",
				backgroundColor: colors.surface, color: colors.text,
				border: `1px solid ${colors.border}`, borderRadius: "12px",
				padding: "0", fontFamily: "Inter, system-ui, sans-serif",
				fontSize: "13px", boxShadow: "0 4px 20px rgba(0,0,0,0.4)",
				maxWidth: "390px", minWidth: "300px", maxHeight: "80vh",
				display: "flex", flexDirection: "column", overflow: "hidden"
			});

			// Header with gradient
			const header = document.createElement("div");
			Object.assign(header.style, {
				display: "flex", alignItems: "center", justifyContent: "space-between",
				padding: "10px 14px", borderBottom: `1px solid ${colors.border}`,
				cursor: "move", userSelect: "none",
				background: `linear-gradient(135deg, ${colors.purpleDark}22, ${colors.surface})`
			});

			const titleEl = document.createElement("span");
			titleEl.textContent = "🎁 Twitch Drops";
			titleEl.style.fontWeight = "bold";
			titleEl.style.fontSize = "14px";
			titleEl.style.color = colors.purpleLight;
			header.appendChild(titleEl);

			const headerBtns = document.createElement("div");
			headerBtns.style.display = "flex";
			headerBtns.style.gap = "6px";

			const infoBtn = document.createElement("span");
			infoBtn.id = "twitch-drops-info-btn";
			infoBtn.textContent = "ℹ️";
			// Reutiliza la clave que ya nombra ese modal en todos los idiomas en vez de
			// estrenar una: dice exactamente lo que abre.
			infoBtn.title = t.scriptInfoTitle || '';
			infoBtn.style.cursor = "pointer";
			infoBtn.style.fontSize = "14px";
			infoBtn.onclick = showInfoModal;
			headerBtns.appendChild(infoBtn);

			const collapseBtn = document.createElement("span");
			collapseBtn.id = "twitch-drops-collapse-btn";
			const isCollapsed = getCollapseFlag();
			collapseBtn.textContent = isCollapsed ? "🔽" : "🔼";
			// El aviso dice lo que va a HACER el clic, no como esta el panel, asi que
			// cambia con el icono: por eso se escribe tambien en el onclick.
			collapseBtn.title = isCollapsed ? (t.expandPanel || '') : (t.collapsePanel || '');
			collapseBtn.style.cursor = "pointer";
			collapseBtn.style.fontSize = "14px";
			headerBtns.appendChild(collapseBtn);

			header.appendChild(headerBtns);
			panel.appendChild(header);

			// Body (no scroll here — scroll is on each tab pane)
			const body = document.createElement("div");
			body.id = "twitch-drops-panel-body";
			Object.assign(body.style, {
				padding: "10px 14px", overflow: "hidden", flex: "1",
				display: isCollapsed ? "none" : "flex", flexDirection: "column"
			});

			collapseBtn.onclick = () => {
				const collapsed = body.style.display === "none";
				body.style.display = collapsed ? "flex" : "none";
				collapseBtn.textContent = collapsed ? "🔼" : "🔽";
				collapseBtn.title = collapsed ? (t.collapsePanel || '') : (t.expandPanel || '');
				setCollapseFlag(!collapsed);
			};

			// Keyword chips
			const kwSection = document.createElement("div");
			kwSection.style.marginBottom = "10px";
			const kwLabel = document.createElement("div");
			kwLabel.textContent = t.currentKeywords;
			kwLabel.style.marginBottom = "6px";
			kwLabel.style.fontSize = "11px";
			kwLabel.style.color = colors.gray;
			kwSection.appendChild(kwLabel);

			const kwChips = document.createElement("div");
			kwChips.style.display = "flex";
			kwChips.style.flexWrap = "wrap";
			kwChips.style.gap = "4px";

			const currentKws = getStoredKeywords();
			currentKws.forEach(kw => {
				// Las negativas se ven distintas —borde discontinuo y en rojo— sin
				// esconder el `-`: el prefijo es la sintaxis real, y verlo es lo
				// que enseña a escribir la siguiente.
				const negative = kw.startsWith('-');
				const idleBorder = negative ? colors.red + "80" : colors.border;
				const idleColor = negative ? colors.red : colors.text;
				const chip = document.createElement("span");
				chip.textContent = kw;
				chip.title = negative
					? (t.negativeKeywordHint || '') + " · " + t.deleteKeywordTooltip
					: t.deleteKeywordTooltip;
				Object.assign(chip.style, {
					padding: "2px 8px", backgroundColor: colors.bg,
					border: `1px ${negative ? "dashed" : "solid"} ${idleBorder}`,
					borderRadius: "12px",
					fontSize: "11px", cursor: "pointer", transition: "all 0.15s",
					color: idleColor
				});
				// Las negativas ya son rojas en reposo, asi que el hover se marca
				// con opacidad: si no, no habria respuesta visual al pasar por
				// encima justo en las que mas facil es borrar por error.
				chip.onmouseenter = () => {
					chip.style.borderColor = colors.red;
					chip.style.color = colors.red;
					if (negative) chip.style.opacity = "0.6";
				};
				chip.onmouseleave = () => {
					chip.style.borderColor = idleBorder;
					chip.style.color = idleColor;
					chip.style.opacity = "1";
				};
				chip.onclick = () => {
					(async () => {
						// La pregunta entera va en el i18n, con {kw}: cada idioma cierra con su signo, el
						// de sus otras preguntas (; en griego, ؟ en arabe, ？ en chino y japones).
						const ok = await showConfirmModal(t.deleteKeywordQuestion.replace('{kw}', () => kw));
						if (ok) {
							const updated = getStoredKeywords().filter(k => k !== kw);
							setStoredKeywords(updated);
							// Quitar una negativa solo puede AÑADIR coincidencias,
							// asi que no hay nada que purgar.
							// Más en NOTAS-DEL-CODIGO.md, nota 167.
							if (!negative) removeNotificationsNotInKeywords(updated);
							setCollapseFlag(false);
							location.reload();
						}
					})();
				};
				kwChips.appendChild(chip);
			});

			// Add keyword button inline
			const addChip = document.createElement("span");
			addChip.textContent = "+";
			addChip.title = t.addKeyword + " · " + (t.negativeKeywordHint || '');
			Object.assign(addChip.style, {
				padding: "2px 8px", backgroundColor: colors.bg,
				border: `1px solid ${colors.purple}`, borderRadius: "12px",
				fontSize: "11px", cursor: "pointer", transition: "all 0.15s",
				color: colors.purple, fontWeight: "bold"
			});
			addChip.onmouseenter = () => { addChip.style.backgroundColor = colors.purple; addChip.style.color = colors.bg; };
			addChip.onmouseleave = () => { addChip.style.backgroundColor = colors.bg; addChip.style.color = colors.purple; };
			addChip.onclick = () => {
				(async () => {
					const newKeyword = await showInputModal(t.addKeyword + " — " + (t.negativeKeywordHint || ''));
					if (newKeyword) {
						const k = newKeyword.trim().toLowerCase();
						// Un "-" a secas no descarta nada y dejaria la lista con una
						// entrada muerta que ademas parece un error.
						if (k && k !== '-' && !keywords.includes(k)) {
							keywords.push(k);
							setStoredKeywords(keywords);
							removeNotificationsNotInKeywords(keywords);
							setCollapseFlag(false);
							location.reload();
						}
					}
				})();
			};
			kwChips.appendChild(addChip);

			kwSection.appendChild(kwChips);
			body.appendChild(kwSection);

			// Buttons row
			const btnRow = document.createElement("div");
			Object.assign(btnRow.style, {
				display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "10px"
			});
			btnRow.appendChild(createEditKeywordsButton());
			btnRow.appendChild(createResetKeywordsButton());
			btnRow.appendChild(createReloadButton());
			btnRow.appendChild(createResetAlertsButton());
			body.appendChild(btnRow);

			// Inventory checkboxes
			const invCbs = createInventoryCheckboxes();
			invCbs.style.marginBottom = "10px";
			body.appendChild(invCbs);

			// View filters
			body.appendChild(createViewFilterBar());

			// Sort mode
			body.appendChild(createSortBar());

			// Tabs: Active | Expired | Notifications
			const tabBar = document.createElement("div");
			Object.assign(tabBar.style, {
				display: "flex", gap: "0", marginBottom: "10px",
				borderBottom: `1px solid ${colors.border}`
			});

			const tabStyle = {
				flex: "1", padding: "6px 0", cursor: "pointer", fontSize: "11px",
				fontWeight: "bold", border: "none", borderBottom: `2px solid transparent`,
				backgroundColor: "transparent", color: colors.gray, textAlign: "inherit"
			};

			const tabActive = document.createElement("button");
			tabActive.id = "twitch-drops-tab-active";
			tabActive.textContent = t.dropsActive;
			Object.assign(tabActive.style, { ...tabStyle });

			const tabExpired = document.createElement("button");
			tabExpired.id = "twitch-drops-tab-expired";
			tabExpired.textContent = t.dropsExpired;
			Object.assign(tabExpired.style, { ...tabStyle });

			const tabNotifs = document.createElement("button");
			tabNotifs.id = "twitch-drops-tab-notifs";
			tabNotifs.textContent = `${t.changedIcon || "🔔"} (0)`;
			Object.assign(tabNotifs.style, { ...tabStyle });

			tabBar.appendChild(tabActive);
			tabBar.appendChild(tabExpired);
			tabBar.appendChild(tabNotifs);
			body.appendChild(tabBar);

			// Scrollable tab content area (takes remaining space)
			const tabContent = document.createElement("div");
			Object.assign(tabContent.style, {
				flex: "1", overflowY: "auto", minHeight: "0"
			});

			// Active drops pane
			const activePane = document.createElement("div");
			activePane.id = "twitch-drops-active-pane";
			tabContent.appendChild(activePane);

			// Expired drops pane (hidden by default)
			const expiredPane = document.createElement("div");
			expiredPane.id = "twitch-drops-expired-pane";
			expiredPane.style.display = "none";
			tabContent.appendChild(expiredPane);

			// Hidden combined results container (used by renderResults internally)
			const results = document.createElement("div");
			results.id = "twitch-drops-results";
			results.style.display = "none";
			tabContent.appendChild(results);

			// Notifications pane (hidden by default)
			const notifsPane = document.createElement("div");
			notifsPane.id = "twitch-drops-notifs-pane";
			notifsPane.style.display = "none";
			tabContent.appendChild(notifsPane);

			// API loading indicator
			const apiLoadingEl = document.createElement("div");
			apiLoadingEl.id = "twitch-drops-api-loading";
			Object.assign(apiLoadingEl.style, {
				display: _apiDataReady ? "none" : "flex",
				alignItems: "center", gap: "6px",
				padding: "6px 8px", marginBottom: "6px",
				backgroundColor: colors.orange + "15",
				border: `1px solid ${colors.orange}40`,
				borderRadius: "6px", fontSize: "11px",
				color: colors.orange
			});
			const pulseDot = document.createElement("span");
			Object.assign(pulseDot.style, {
				display: "inline-block", width: "8px", height: "8px",
				borderRadius: "50%", backgroundColor: colors.orange,
				animation: "twitch-pulse-dot 1.2s infinite"
			});
			apiLoadingEl.appendChild(pulseDot);
			apiLoadingEl.appendChild(document.createTextNode(t.readingApiDrops || "Reading drop changes from GQL/API..."));
			if (!document.getElementById("twitch-pulse-dot-style")) {
				const style = document.createElement("style");
				style.id = "twitch-pulse-dot-style";
				style.textContent = "@keyframes twitch-pulse-dot { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }";
				document.head.appendChild(style);
			}
			body.appendChild(apiLoadingEl);
			body.appendChild(createApiWarning());
			body.appendChild(createInventoryWarning());
			_scheduleInventoryWarning();

			body.appendChild(tabContent);

			// Tab helper: activate one tab, deactivate others.
			// Más en NOTAS-DEL-CODIGO.md, nota 168.
			function activateTab(activeBtn, accentBorder, accentText) {
				[tabActive, tabExpired, tabNotifs].forEach(btn => {
					btn.style.borderBottom = `2px solid transparent`;
					btn.style.color = colors.gray;
				});
				activeBtn.style.borderBottom = `2px solid ${accentBorder || colors.purple}`;
				activeBtn.style.color = accentText || colors.purpleLight;
				[activePane, expiredPane, notifsPane].forEach(p => p.style.display = "none");
			}

			tabActive.onclick = () => { activateTab(tabActive); activePane.style.display = "block"; };
			tabExpired.onclick = () => { activateTab(tabExpired, colors.red, colors.red); expiredPane.style.display = "block"; };
			tabNotifs.onclick = () => { activateTab(tabNotifs); notifsPane.style.display = "block"; };

			// Check if there are pending notifications to show that tab by default
			const pendingNotifs = getNotifications().filter(n => !n.seen && n.changed);
			if (pendingNotifs.length > 0) {
				activateTab(tabNotifs);
				notifsPane.style.display = "block";
			} else {
				activateTab(tabActive);
				activePane.style.display = "block";
			}

			panel.appendChild(body);

			// Drag support
			// La cabecera es de este panel; el movimiento y la suelta van en `document` y se
			// enganchan una sola vez (ver _engancharArrastrePanel). Y donde lo dejaste se
			// conserva al reconstruirlo: cambiar de pagina lo devolvia a la esquina.
			header.addEventListener("mousedown", (e) => {
				const rect = panel.getBoundingClientRect();
				_arrastrePanel = { panel, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
				e.preventDefault();
			});
			if (_posicionPanel) {
				panel.style.left = _posicionPanel.left;
				panel.style.top = _posicionPanel.top;
				panel.style.right = "auto";
			}
			_engancharArrastrePanel();

			document.body.appendChild(panel);
			// En cuanto TOCAS el panel —rueda, dedo o clic— el foco deja de reponerse: a
			// partir de ahi el panel es tuyo, y un repintado que te devolviera a la
			// tarjeta en mitad de un scroll seria pelearte con el. Los clics que da el
			// propio script (el de la solapa) no pasan por aqui: no generan mousedown.
			['wheel', 'touchstart', 'mousedown'].forEach(ev =>
				panel.addEventListener(ev, _soltarFocoPanel, { passive: true }));
			// Los avisos del script, una sola vez y para todo (panel, marcas de
			// pagina, filas de progreso y el ❌ del inventario). Va aqui y no en el
			// arranque porque hasta que el panel existe no hay ningun control con
			// `title` que servir.
			_initOwnTooltips();
			// LA SOLAPA DE NOTIFICACIONES, PINTADA AL CONSTRUIR EL PANEL.
			// Más en NOTAS-DEL-CODIGO.md, nota 62.
			renderNotificationsTab();
			_iniciarCapaBajoMenus();
			_ajustarCapaPanel();
			return results;
		}

		// EL PANEL SE METE DEBAJO DE LOS MENUS Y MODALES DE TWITCH, no encima.
		// Más en NOTAS-DEL-CODIGO.md, nota 63.
		const PANEL_Z = 9999;
		function _capaDeMenuAbierto() {
			let minima = Infinity;
			for (const el of document.querySelectorAll('.ReactModal__Overlay--after-open')) {
				if (el.closest('#twitch-drops-panel')) continue;
				let z = NaN;
				for (let e = el; e && e !== document.body; e = e.parentElement) {
					const n = parseInt(getComputedStyle(e).zIndex, 10);
					if (Number.isFinite(n)) z = n;
				}
				if (Number.isFinite(z) && z < minima) minima = z;
			}
			return minima;
		}

		function _ajustarCapaPanel() {
			if (!document) return;
			const panel = document.getElementById('twitch-drops-panel');
			if (!panel) return;
			const capa = _capaDeMenuAbierto();
			const z = String(capa <= PANEL_Z ? Math.max(0, capa - 1) : PANEL_Z);
			// Solo si cambia: escribir el mismo valor tambien cuenta como mutacion.
			if (panel.style.zIndex !== z) panel.style.zIndex = z;
		}

		// Dos observers.
		// Más en NOTAS-DEL-CODIGO.md, nota 169.
		let _capaObs = null;
		const _capasVigiladas = new WeakSet();
		function _vigilarCapas() {
			for (const capa of document.querySelectorAll('.tw-dialog-layer')) {
				if (_capasVigiladas.has(capa)) continue;
				_capasVigiladas.add(capa);
				new MutationObserver(_ajustarCapaPanel).observe(capa,
					{ childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
			}
		}
		function _iniciarCapaBajoMenus() {
			if (_capaObs || !document.body) return;
			_capaObs = new MutationObserver(() => { _vigilarCapas(); _ajustarCapaPanel(); });
			_capaObs.observe(document.body, { childList: true });
			_vigilarCapas();
		}

		// =============================================
		// CAMPAIGN CARD RENDERING (Kick-style)
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 64.
		const TWITCH_CAMPAIGNS_URL = 'https://www.twitch.tv/drops/campaigns';

		function _shareUrlFor(campaign, entry) {
			// Primero el id que trae la propia tarjeta: las cerradas de la API viven en
			// _apiClosedCampaigns, que _findEntryForTitle no mira.
			const id = (campaign && campaign.campaignId) || (entry && entry.campaignId) || '';
			return id ? `${TWITCH_CAMPAIGNS_URL}?dropID=${encodeURIComponent(id)}` : TWITCH_CAMPAIGNS_URL;
		}

		function _shareTextFor(campaign) {
			const entry = _findEntryForTitle(campaign && campaign.title);
			const lines = [campaign.title || ''];
			const range = campaign.dateRange || _apiDateRange(entry);
			if (range) lines.push(range);
			// Los tramos van SIN las marcas de reclamado ni de ganado: eso es tuyo, no
			// de la campaña, y a quien se lo mandas no le dice nada —o peor, le dice
			// que ya lo tiene—. Se comparte lo que reparte, no como vas tu.
			const seen = new Set();
			for (const d of ((entry && entry.drops) || [])) {
				const name = (d.rewards && d.rewards.length > 0) ? d.rewards.join(', ') : d.name;
				if (!name) continue;
				const minutes = Number(d.minutes) || 0;
				// Las subs entran en la clave y no solo los minutos —sin ellas, un…
				// Más en NOTAS-DEL-CODIGO.md, nota 170.
				const subs = (Number(d.subs) || 0) > 0 ? 1 : 0;
				const dedupe = name + '|' + minutes + '|' + subs;
				if (seen.has(dedupe)) continue;
				seen.add(dedupe);
				const hours = minutes / 60;
				const tiempo = hours >= 1 ? `${hours} h` : minutes > 0 ? `${minutes} min` : '';
				const coste = [tiempo, _subsCost(subs)].filter(Boolean).join(' + ');
				lines.push(`· ${name}${coste ? ` — ${coste}` : ''}`);
			}
			lines.push(_shareUrlFor(campaign, entry));
			return lines.join('\n');
		}

		// navigator.clipboard puede no estar: hace falta contexto seguro y que la
		// Permissions-Policy del sitio no lo bloquee. El respaldo con textarea +
		// execCommand esta obsoleto pero sigue funcionando en ese hueco, y aqui el
		// clic del usuario ya nos da el gesto que los dos exigen.
		function _copyToClipboard(text) {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				return navigator.clipboard.writeText(text);
			}
			return new Promise((resolve, reject) => {
				try {
					const ta = document.createElement('textarea');
					ta.value = text;
					ta.setAttribute('readonly', '');
					Object.assign(ta.style, { position: 'fixed', top: '-1000px', opacity: '0' });
					document.body.appendChild(ta);
					ta.select();
					const ok = document.execCommand('copy');
					document.body.removeChild(ta);
					ok ? resolve() : reject(new Error('execCommand copy failed'));
				} catch (e) { reject(e); }
			});
		}

		function _createShareButton(campaign) {
			const btn = document.createElement("span");
			btn.className = "drop-share-btn";
			btn.textContent = "🔗";
			btn.title = t.shareCopy || i18n.en.shareCopy;
			Object.assign(btn.style, {
				cursor: "pointer", fontSize: "13px", userSelect: "none",
				lineHeight: "1", transition: "opacity 0.15s"
			});
			btn.onmouseenter = () => { btn.style.opacity = "0.6"; };
			btn.onmouseleave = () => { btn.style.opacity = "1"; };
			btn.onclick = (e) => {
				// La tarjeta entera lleva su propio onclick (hacer scroll hasta la
				// campaña o ir a campañas). Compartir no es eso.
				e.stopPropagation();
				e.preventDefault();
				_copyToClipboard(_shareTextFor(campaign)).then(() => {
					// La confirmacion va en el propio boton y no en un aviso aparte:
					// copiar no deja rastro visible en ningun sitio, asi que sin esto
					// no hay forma de saber si funciono.
					btn.textContent = "✓";
					btn.title = t.shareCopied || i18n.en.shareCopied;
					setTimeout(() => {
						btn.textContent = "🔗";
						btn.title = t.shareCopy || i18n.en.shareCopy;
					}, 1500);
				}).catch((err) => {
					console.warn('[Twitch Drops] no se pudo copiar:', err);
					btn.textContent = "✕";
					setTimeout(() => { btn.textContent = "🔗"; }, 1500);
				});
			};
			return btn;
		}

		function renderCampaignCard(campaign, isActive) {
			const accentColor = isActive ? colors.purple : colors.red;
			const card = document.createElement("div");
			Object.assign(card.style, {
				backgroundColor: colors.bg, border: `1px solid ${accentColor}`,
				borderRadius: "8px", padding: "10px", marginBottom: "8px", cursor: "pointer",
				transition: "all 0.15s"
			});
			card.onmouseenter = () => { card.style.boxShadow = `0 0 12px ${accentColor}40`; };
			card.onmouseleave = () => { card.style.boxShadow = "none"; };

			// Data attributes for notification bell removal
			if (campaign.title) card.setAttribute("data-notif-title", campaign.title);
			if (campaign.id) card.setAttribute("data-notif-id", campaign.id);

			// Header with image and name
			const cardHeader = document.createElement("div");
			cardHeader.style.display = "flex";
			cardHeader.style.alignItems = "center";
			cardHeader.style.gap = "8px";
			cardHeader.style.marginBottom = "6px";

			// La caratula primero y la imagen de la campaña de respaldo, para que la misma
			// campaña se vea igual aqui y en /drops/campaigns.
			// Más en NOTAS-DEL-CODIGO.md, nota 65.
			const _imgTries = [...new Set(
				[campaign.boxArt]
					.concat(_boxArtCandidates(campaign.gameId))
					.concat([campaign.imgSrc])
					.filter(Boolean)
			)];
			if (_imgTries.length > 0) {
				const img = document.createElement("img");
				let intento = 0;
				img.onerror = () => {
					intento++;
					if (intento < _imgTries.length) img.src = _imgTries[intento];
					else img.remove();
				};
				img.src = _imgTries[0];
				img.style.width = "36px";
				img.style.height = "48px";
				img.style.borderRadius = "4px";
				img.style.objectFit = "cover";
				cardHeader.appendChild(img);
			}

			const titleInfo = document.createElement("div");
			const nameEl = document.createElement("div");
			nameEl.textContent = campaign.title || campaign.gameName || '';
			nameEl.style.fontWeight = "bold";
			nameEl.style.fontSize = "13px";
			titleInfo.appendChild(nameEl);

			if (campaign.studio) {
				const studioEl = document.createElement("div");
				studioEl.textContent = campaign.studio;
				studioEl.style.fontSize = "11px";
				studioEl.style.color = colors.gray;
				titleInfo.appendChild(studioEl);
			}

			if (campaign.dateRange) {
				const dateEl = document.createElement("div");
				dateEl.textContent = campaign.dateRange;
				dateEl.style.fontSize = "10px";
				dateEl.style.color = colors.gray;
				titleInfo.appendChild(dateEl);
			}

			cardHeader.appendChild(titleInfo);

			// Los iconos de la derecha, en su propio hueco. El marginLeft:auto pasa a
			// ser del contenedor y no de la campana: cuando eran dos sueltos, el
			// segundo se pegaba al primero y el bloque bailaba segun hubiera 🔔 o no.
			const cardActions = document.createElement("div");
			Object.assign(cardActions.style, {
				marginLeft: "auto", display: "flex", alignItems: "center",
				gap: "6px", flexShrink: "0"
			});

			// Changed indicator (bell icon)
			if (campaign.changed) {
				const bell = document.createElement("span");
				bell.className = "drop-bell-icon";
				bell.textContent = t.changedIcon || "🔔";
				bell.style.color = colors.orange;
				bell.style.fontSize = "14px";
				cardActions.appendChild(bell);
			}

			// Compartir SOLO lo que sigue abierto.
			// Más en NOTAS-DEL-CODIGO.md, nota 171.
			if (isActive) cardActions.appendChild(_createShareButton(campaign));
			// Puede quedar vacio: en Cerrados no hay 🔗, y la 🔔 casi nunca esta —el
			// escaneo no marca cambios en lo cerrado, aunque una tarjeta de la API si
			// puede heredar un aviso previo—. Un div vacio con marginLeft:auto no
			// pinta nada, pero tampoco tiene por que estar.
			if (cardActions.children.length > 0) cardHeader.appendChild(cardActions);

			card.appendChild(cardHeader);

			// Keywords matched chips
			if (campaign.matchedKeywords && campaign.matchedKeywords.length > 0) {
				const kwRow = document.createElement("div");
				kwRow.className = "drop-kw-chips";
				kwRow.style.display = "flex";
				kwRow.style.flexWrap = "wrap";
				kwRow.style.gap = "3px";
				kwRow.style.marginBottom = "4px";
				campaign.matchedKeywords.forEach(kw => {
					const chip = document.createElement("span");
					chip.textContent = kw;
					Object.assign(chip.style, {
						padding: "1px 6px", backgroundColor: accentColor + "20",
						color: accentColor,
						border: `1px solid ${accentColor}40`,
						borderRadius: "8px", fontSize: "10px"
					});
					kwRow.appendChild(chip);
				});
				card.appendChild(kwRow);
			}

			// API drop/reward names (only for active campaigns)
			if (isActive) {
				const dropNames = _findDropNamesForTitle(campaign.title);
				if (dropNames && dropNames.length > 0) {
					_appendUrgencyTo(card, _findEntryForTitle(campaign.title));
					_appendDropNamesTo(card, dropNames);
				}
			}

			// Pulsar la tarjeta lleva a la campaña, este donde este.
			// Más en NOTAS-DEL-CODIGO.md, nota 172.
			card.onclick = () => {
				if (_focusCampaignOnPage(campaign)) return;
				// No esta delante: se apunta el destino y se navega.
				// Más en NOTAS-DEL-CODIGO.md, nota 173.
				_goToCampaignsPage(campaign, true);
			};

			return card;
		}

		// =============================================
		// RENDER RESULTS IN PANEL
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 66.
		function _apiDateRange(entry) {
			const s = Date.parse((entry && entry.startAt) || '');
			const e = Date.parse((entry && entry.endAt) || '');
			const fmt = (ms) => new Date(ms).toLocaleDateString(lang, {
				day: 'numeric', month: 'short', year: 'numeric'
			});
			if (!Number.isFinite(s) && !Number.isFinite(e)) return '';
			if (!Number.isFinite(s)) return fmt(e);
			if (!Number.isFinite(e)) return fmt(s);
			return `${fmt(s)} - ${fmt(e)}`;
		}

		function _apiItemsFor(status, seen) {
			if (!_apiDataReady) return [];
			const notifs = getNotifications();
			const src = status === 'expired' ? _apiClosedCampaigns : _apiDropNames;
			const now = Date.now();
			const out = [];
			for (const [key, entry] of Object.entries(src)) {
				if (!entry || key === '__all') continue;
				if (status === 'active') {
					if (!entry.drops || entry.drops.length === 0) continue;
					// Las campañas de recompensas entran en este mapa sin mirar su
					// estado (su bucle nunca lo miro), asi que una ya vencida podria
					// colarse en Activos. Aqui no.
					const end = Date.parse(entry.endAt || '');
					if (Number.isFinite(end) && end <= now) continue;
				}
				const title = entry.displayTitle || key;
				// Se mira el titulo entero Y el nombre del juego a secas, porque las…
				// Más en NOTAS-DEL-CODIGO.md, nota 67.
				const titleFold = _fold(title.toLowerCase());
				if (seen.has(titleFold) || seen.has(titleFold.split(' - ')[0].trim())) continue;
				// Y por el nombre que la pagina le da al mismo juego, que es el que hay
				// en `seen` cuando Twitch lo traduce: sin esto la tarjeta de la API se
				// añadia junto a la del DOM y la campaña salia dos veces.
				const alias = _fold(_domAliasFor(entry));
				if (alias && (seen.has(alias) || seen.has(alias.split(' - ')[0].trim()))) continue;
				// Y por la MARCA, por lo mismo pero al reves que en _findEntryForTitle:
				// ahi la fila busca su entrada, y aqui la entrada comprueba si la fila ya
				// esta delante.
				// Más en NOTAS-DEL-CODIGO.md, nota 174.
				const marca = _fold(String(entry.brand || '').toLowerCase().trim());
				if (marca && [...seen].some(s => s.split(' - ').some(p => p.trim() === marca))) continue;
				const n = notifs.find(x => x.title === title);
				out.push({
					title, studio: '', id: '', key: title + '|api', status,
					// La campana sale igual que en una tarjeta escaneada: el cambio no
					// depende de en que pagina estes.
					changed: !!(n && !n.seen && n.changed),
					idx: -1, imgSrc: entry.imgSrc || '', dateRange: _apiDateRange(entry),
					// Sobre el texto con el que SE FILTRO, no sobre el titulo (ver el
					// comentario de _mergeSearchText).
					// Más en NOTAS-DEL-CODIGO.md, nota 175.
					matchedKeywords: _matchedPositiveKeywords(entry.searchText || title.toLowerCase()),
					element: null,
					// Viaja en la tarjeta porque las cerradas viven en
					// _apiClosedCampaigns y _findEntryForTitle solo mira las abiertas.
					campaignId: entry.campaignId || '',
					// Para componer la caratula: es la MISMA imagen que pinta la pagina
					// de campañas, y sin ella esta tarjeta saldria con la imagen propia
					// de la campaña —otra distinta para lo mismo—.
					gameId: entry.gameId || '',
					// Y la caratula que la API dio TAL CUAL, que se prueba antes que
					// cualquier suposicion sobre el id (ver _boxArtCandidates).
					boxArt: entry.boxArt || '',
					// La mitad que Twitch no traduce, para encontrar su fila al llegar
					// (ver _findPageHeaderByTitle). Solo la traen las de recompensas.
					marca: entry.marca || '',
					// Marca que esta tarjeta no tiene nodo en esta pagina: al pulsarla
					// se va a campañas, en vez de intentar un scroll a algo que no existe.
					fromApi: true
				});
			}
			return out;
		}

		function renderResults(resultsContainer, activeItems, expiredItems) {
			// Lo escaneado manda y la API completa.
			// Más en NOTAS-DEL-CODIGO.md, nota 176.
			const scanned = new Set();
			for (const i of [].concat(activeItems || [], expiredItems || [])) {
				const titleLower = _fold(String(i.title || '').toLowerCase());
				if (!titleLower) continue;
				scanned.add(titleLower);
				scanned.add(titleLower.split(' - ')[0].trim());
			}
			activeItems = (activeItems || []).concat(_apiItemsFor('active', scanned));
			expiredItems = (expiredItems || []).concat(_apiItemsFor('expired', scanned));
			// Render into separate panes (Active tab / Expired tab)
			const activePane = document.getElementById("twitch-drops-active-pane");
			const expiredPane = document.getElementById("twitch-drops-expired-pane");
			const tabActive = document.getElementById("twitch-drops-tab-active");
			const tabExpired = document.getElementById("twitch-drops-tab-expired");

			const totalActive = activeItems.length;
			const totalExpired = expiredItems.length;

			// Los filtros de vista solo recortan Activos.
			const shownActive = _applyViewFilters(activeItems);

			// TODAVIA NO SE SABE, QUE NO ES LO MISMO QUE NO HAY.
			// Más en NOTAS-DEL-CODIGO.md, nota 177.
			const stillLoading = !_apiDataReady || _apiSinDatos;

			// Update tab labels with counts. Cuando un filtro esconde algo se dice
			// "(3/12)": un contador a secas convertiria un filtro que se quedo
			// encendido de la sesion anterior en "hoy no hay nada".
			if (tabActive) {
				tabActive.textContent = (stillLoading && totalActive === 0)
					? t.dropsActive
					: shownActive.length === totalActive
						? `${t.dropsActive} (${totalActive})`
						: `${t.dropsActive} (${shownActive.length}/${totalActive})`;
			}
			if (tabExpired) {
				tabExpired.textContent = (stillLoading && totalExpired === 0)
					? t.dropsExpired
					: `${t.dropsExpired} (${totalExpired})`;
			}

			// Active pane
			if (activePane) {
				activePane.innerHTML = "";
				if (shownActive.length === 0) {
					// "No hay" y "lo escondiste tu" son cosas distintas y el mensaje
					// lo dice, con la salida a mano.
					// Más en NOTAS-DEL-CODIGO.md, nota 178.
					const hiddenByFilter = totalActive > 0;
					if (hiddenByFilter) {
						const msg = document.createElement("div");
						msg.textContent = "⚙ " + (t.noResultsFiltered || "Nothing matches the active filters.");
						msg.style.color = colors.gray;
						msg.style.fontSize = "12px";
						msg.style.padding = "12px 0 4px";
						msg.style.textAlign = "center";
						activePane.appendChild(msg);
						const clear = document.createElement("div");
						clear.textContent = t.clearFilters || "Clear filters";
						Object.assign(clear.style, {
							color: colors.purpleLight || colors.purple, cursor: "pointer",
							fontSize: "11px", textAlign: "center",
							textDecoration: "underline", paddingBottom: "12px"
						});
						clear.onclick = clearViewFilters;
						activePane.appendChild(clear);
					} else if (!stillLoading) {
						const msg = document.createElement("div");
						msg.textContent = t.noResults;
						msg.style.color = colors.gray;
						msg.style.fontSize = "12px";
						msg.style.padding = "12px 0 4px";
						msg.style.textAlign = "center";
						activePane.appendChild(msg);
					}
				} else {
					// El orden elegido, y solo en Activos: en Cerrados ya se acabo.
					_sortActive(shownActive).forEach(c => {
						activePane.appendChild(renderCampaignCard(c, true));
					});
				}
			}

			// Expired pane
			if (expiredPane) {
				expiredPane.innerHTML = "";
				if (totalExpired === 0 && !stillLoading) {
					const msg = document.createElement("div");
					msg.textContent = t.noResults;
					msg.style.color = colors.gray;
					msg.style.fontSize = "12px";
					msg.style.padding = "12px 0";
					msg.style.textAlign = "center";
					expiredPane.appendChild(msg);
				} else {
					expiredItems.forEach(c => {
						expiredPane.appendChild(renderCampaignCard(c, false));
					});
				}
			}
			// Las tarjetas son nuevas en cada pintado: el foco del panel se vuelve a poner.
			_aplicarFocoPanel();
		}

		// =============================================
		// NOTIFICATIONS TAB (inside panel, not a separate popup)
		// =============================================

		function removeBellFromCard(notifTitle, notifId) {
			// Remove bell icons from campaign cards in both Active and Expired panes
			["twitch-drops-active-pane", "twitch-drops-expired-pane"].forEach(paneId => {
				const pane = document.getElementById(paneId);
				if (pane) {
					pane.querySelectorAll("[data-notif-title]").forEach(card => {
						const cardTitle = card.getAttribute("data-notif-title") || "";
						const cardId = card.getAttribute("data-notif-id") || "";
						if ((notifTitle && cardTitle === notifTitle) || (notifId && cardId === notifId)) {
							const bell = card.querySelector(".drop-bell-icon");
							if (bell) bell.remove();
						}
					});
				}
			});
			// El mismo 🔔 puesto sobre la tarjeta de la pagina: marcarla como vista
			// lo quita de los dos sitios, no solo del panel.
			document.querySelectorAll(".drop-page-bell").forEach(bell => {
				const bellTitle = bell.getAttribute("data-notif-title") || "";
				const bellId = bell.getAttribute("data-notif-id") || "";
				if ((notifTitle && bellTitle === notifTitle) || (notifId && bellId === notifId)) {
					bell.remove();
				}
			});
		}

		function removeAllBellsFromCards() {
			["twitch-drops-active-pane", "twitch-drops-expired-pane"].forEach(paneId => {
				const pane = document.getElementById(paneId);
				if (pane) {
					pane.querySelectorAll(".drop-bell-icon").forEach(bell => bell.remove());
				}
			});
			document.querySelectorAll(".drop-page-bell").forEach(bell => bell.remove());
		}

		// Lightweight update: only refresh notification count badge without re-rendering/switching tabs
		function _updateNotifTabCount() {
			const notifs = getNotifications();
			const pending = notifs.filter(n => !n.seen && n.changed).length;
			const tabNotifs = document.getElementById("twitch-drops-tab-notifs");
			if (tabNotifs) {
				tabNotifs.textContent = `${t.changedIcon || "🔔"} (${pending})`;
				tabNotifs.style.color = pending > 0 ? colors.orange : colors.gray;
			}
			updateNotificationTitleAndSound();
		}

		function renderNotificationsTab() {
			const notifsPane = document.getElementById("twitch-drops-notifs-pane");
			if (!notifsPane) return;
			notifsPane.innerHTML = "";

			const notifs = getNotifications();
			const pending = notifs.filter(n => !n.seen && n.changed);

			// Update tab label with count
			const tabNotifs = document.getElementById("twitch-drops-tab-notifs");
			if (tabNotifs) {
				tabNotifs.textContent = `${t.changedIcon || "🔔"} (${pending.length})`;
				if (pending.length > 0) {
					tabNotifs.style.color = colors.orange;
				}
			}

			if (!pending.length) {
				const emptyMsg = document.createElement("div");
				emptyMsg.textContent = "✓ " + (t.noNotifications || i18n.en.noNotifications);
				emptyMsg.style.color = colors.gray;
				emptyMsg.style.fontSize = "12px";
				emptyMsg.style.textAlign = "center";
				emptyMsg.style.padding = "12px 0";
				notifsPane.appendChild(emptyMsg);
				updateNotificationTitleAndSound();
				return;
			}

			// Mark all as viewed button
			const markAllRow = document.createElement("div");
			Object.assign(markAllRow.style, {
				display: "flex", justifyContent: "flex-end", marginBottom: "8px"
			});
			const markAllBtn = document.createElement("button");
			markAllBtn.textContent = t.markAllAsViewed;
			Object.assign(markAllBtn.style, {
				backgroundColor: colors.surface, border: `1px solid ${colors.purple}`,
				color: colors.text, padding: "4px 8px", borderRadius: "4px",
				cursor: "pointer", fontSize: "11px"
			});
			markAllBtn.onclick = () => {
				markAllNotificationsSeen();
				removeAllBellsFromCards();
				renderNotificationsTab();
			};
			markAllRow.appendChild(markAllBtn);
			notifsPane.appendChild(markAllRow);

			// Notification rows
			pending.forEach(n => {
				const row = document.createElement("div");
				Object.assign(row.style, {
					display: "flex", alignItems: "center", gap: "8px",
					padding: "6px 8px", marginBottom: "4px",
					backgroundColor: colors.bg, borderRadius: "6px",
					border: `1px solid ${colors.border}`
				});

				const titleDiv = document.createElement("div");
				titleDiv.textContent = n.title;
				titleDiv.style.flex = "1";
				titleDiv.style.fontSize = "12px";
				titleDiv.style.overflow = "hidden";
				titleDiv.style.textOverflow = "ellipsis";
				titleDiv.style.whiteSpace = "nowrap";
				row.appendChild(titleDiv);

				const viewBtn = document.createElement("button");
				viewBtn.textContent = t.viewIcon || "👁️";
				viewBtn.title = t.viewed;
				Object.assign(viewBtn.style, {
					backgroundColor: colors.surface, border: `1px solid ${colors.purple}`,
					color: colors.text, padding: "4px 8px", borderRadius: "4px",
					cursor: "pointer", fontSize: "11px", flexShrink: "0"
				});
				viewBtn.onclick = () => {
					const notifTitle = n.title;
					const notifId = (n.key && n.key.includes("|")) ? n.key.split("|")[1] : (n.id || "");
					markNotificationSeen(n.key || n.title);
					removeBellFromCard(notifTitle, notifId);

					// Mismo camino que la tarjeta del panel.
					// Más en NOTAS-DEL-CODIGO.md, nota 179.
					const objetivo = { id: notifId, title: notifTitle, status: 'active' };
					if (!_focusCampaignOnPage(objetivo)) _goToCampaignsPage(objetivo);

					// Remove this notification row from the list
					row.remove();
					// Show empty message if no more pending notifications
					const notifsPane = document.getElementById("twitch-drops-notifs-pane");
					if (notifsPane && !notifsPane.querySelector('[style*="border"]')) {
						const remaining = getNotifications().filter(nn => !nn.seen && nn.changed);
						if (!remaining.length) {
							notifsPane.innerHTML = "";
							const emptyMsg = document.createElement("div");
							emptyMsg.textContent = "✓ " + (t.noNotifications || i18n.en.noNotifications);
							emptyMsg.style.color = colors.gray;
							emptyMsg.style.fontSize = "12px";
							emptyMsg.style.textAlign = "center";
							emptyMsg.style.padding = "12px 0";
							notifsPane.appendChild(emptyMsg);
						}
					}
					
					// Re-render this tab
					renderNotificationsTab();
				};
				row.appendChild(viewBtn);
				notifsPane.appendChild(row);
			});

			updateNotificationTitleAndSound();

			// Auto-switch to notifications tab when there are pending notifications.
			// Salvo si se acaba de llegar desde una tarjeta del panel: lo que se pidio con
			// ese clic es ver ESA campaña, y saltar a 🔔 se la llevaria de delante.
			if (pending.length > 0 && !_focoPanelVivo()) {
				const tabActiveBtn = document.getElementById("twitch-drops-tab-active");
				const tabExpiredBtn = document.getElementById("twitch-drops-tab-expired");
				const activeP = document.getElementById("twitch-drops-active-pane");
				const expiredP = document.getElementById("twitch-drops-expired-pane");
				if (tabActiveBtn && tabExpiredBtn && tabNotifs && activeP && expiredP && notifsPane) {
					[tabActiveBtn, tabExpiredBtn, tabNotifs].forEach(btn => {
						btn.style.borderBottom = `2px solid transparent`;
						btn.style.color = colors.gray;
					});
					tabNotifs.style.borderBottom = `2px solid ${colors.purple}`;
					tabNotifs.style.color = colors.purpleLight;
					activeP.style.display = "none";
					expiredP.style.display = "none";
					notifsPane.style.display = "block";
				}
			}
		}

		// =============================================
		// LOGICA CENTRAL (CORE)
		// =============================================

		let active = [];
		let expired = [];
		let seenTitles = new Set();
		let idx = 0;
		let reseted = false;

		// Los campos que entran en el snapshot son los que definen "la campaña cambio".
		// Más en NOTAS-DEL-CODIGO.md, nota 68.
		function _snapshotFieldsOf(drop) {
			return {
				name: drop.name || '',
				rewards: drop.rewards || [],
				minutes: drop.minutes || 0
			};
		}

		function buildDataSnapshot(displayTitle) {
			const entry = _findEntryForTitle(displayTitle);
			if (!entry || !entry.drops || entry.drops.length === 0) {
				return JSON.stringify({ title: displayTitle.toLowerCase() });
			}
			// Sort drops by name for consistent comparison
			const sortedDrops = [...entry.drops]
				.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
				.map(_snapshotFieldsOf);
			return JSON.stringify({
				drops: sortedDrops,
				startAt: entry.startAt || '',
				endAt: entry.endAt || ''
			});
		}

		// =============================================
		// ENFOCAR UNA CAMPAÑA EN LA PAGINA
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 69.
		const SCROLL_MARGIN_TOP = "100px";

		function scrollToCampaignElement(node) {
			if (!node) return;
			node.style.scrollMarginTop = SCROLL_MARGIN_TOP;
			node.scrollIntoView({ behavior: "smooth", block: "start" });
		}

		// Busca en la pagina la cabecera de campaña que se llama asi.
		// Más en NOTAS-DEL-CODIGO.md, nota 70.
		function _expiredPageHeaders() {
			const all = Array.from(document.querySelectorAll('h4[class^="CoreText-sc"], div.accordion-header'));
			const closed = all.find(h => h.matches('h4[class^="CoreText-sc"]')
				&& CLOSED_HEADER_TEXTS.some(t => _fold(h.textContent.trim().toLowerCase()) === _fold(t.toLowerCase())));
			if (!closed) return null;
			const idx = all.indexOf(closed);
			const set = new Set();
			all.forEach((n, i) => { if (i > idx && n.matches('div.accordion-header')) set.add(n); });
			return set;
		}

		// `status` acota el lado de la pagina.
		// Más en NOTAS-DEL-CODIGO.md, nota 180.
		function _findPageHeaderByTitle(title, status, marca = '') {
			const wanted = _fold(String(title || '').toLowerCase().trim());
			if (!wanted) return null;
			const wantedGame = wanted.split(' - ')[0].trim();
			const wantedMarca = _fold(String(marca || '').toLowerCase().trim());
			const porMarca = [];
			const cerradas = _expiredPageHeaders();
			const lado = !cerradas ? null
				: status === 'expired' ? true
				: status === 'active' ? false
				: null;
			let porJuego = null;
			for (const node of document.querySelectorAll('div.accordion-header')) {
				if (lado !== null && cerradas.has(node) !== lado) continue;
				const ps = node.querySelectorAll('p[class^="CoreText-sc"]').length
					? node.querySelectorAll('p[class^="CoreText-sc"]')
					: node.querySelectorAll('p');
				if (!ps.length) continue;
				const juego = _fold(ps[0].textContent.trim().toLowerCase());
				const estudio = ps.length >= 2 ? _fold(ps[1].textContent.trim().toLowerCase()) : '';
				const compuesto = estudio ? `${juego} - ${estudio}` : juego;
				if (compuesto === wanted) return node;
				// El titulo de la API y el del DOM se componen por separado, asi que
				// pueden discrepar en el estudio. El juego se guarda como segunda
				// opcion y solo se usa si nadie casa entero.
				if (!porJuego && juego === wantedGame) porJuego = node;
				if (wantedMarca && estudio === wantedMarca) porMarca.push(node);
			}
			return porJuego || (porMarca.length === 1 ? porMarca[0] : null);
		}

		// Enfoca la campaña SI ESTA EN ESTA PAGINA. Devuelve si lo consiguio, para que
		// quien llame sepa si todavia hace falta navegar.
		function _focusCampaignOnPage(campaign) {
			if (!campaign) return false;
			if (campaign.element && document.contains(campaign.element)) {
				scrollToCampaignElement(campaign.element);
				return true;
			}
			if (campaign.id) {
				const byId = document.getElementById(campaign.id);
				if (byId) { scrollToCampaignElement(byId); return true; }
			}
			const node = _findPageHeaderByTitle(campaign.title, campaign.status, campaign.marca);
			if (node) { scrollToCampaignElement(node); return true; }
			return false;
		}

		// =============================================
		// IR A UNA CAMPAÑA QUE NO ESTA EN ESTA PAGINA
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 71.
		const FOCUS_TARGET_TTL_MS = 30000;

		// =============================================
		// Y LA MISMA CAMPAÑA, ENFOCADA TAMBIEN EN EL PANEL
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 72.
		const PANEL_FOCUS_MS = 20000;
		const PANEL_FOCUS_ATTR = 'data-panel-focus';
		let _focoPanel = null;   // { title, status, marca, hasta }
		let _focoPanelTimer = null;

		function _focoPanelVivo() {
			if (_focoPanel && Date.now() > _focoPanel.hasta) _soltarFocoPanel();
			return !!_focoPanel;
		}

		function _fijarFocoPanel(target) {
			_focoPanel = { title: target.title, status: target.status || 'active', marca: target.marca || '', hasta: Date.now() + PANEL_FOCUS_MS };
			if (_focoPanelTimer) clearTimeout(_focoPanelTimer);
			_focoPanelTimer = setTimeout(_soltarFocoPanel, PANEL_FOCUS_MS);
			_aplicarFocoPanel();
		}

		// El contorno se va con el foco: mientras se repone dice «esta es la que
		// pulsaste», y despues seria una marca sin significado.
		function _soltarFocoPanel() {
			_focoPanel = null;
			if (_focoPanelTimer) { clearTimeout(_focoPanelTimer); _focoPanelTimer = null; }
			document.querySelectorAll('[' + PANEL_FOCUS_ATTR + ']').forEach(c => {
				c.removeAttribute(PANEL_FOCUS_ATTR);
				c.style.outline = '';
				c.style.outlineOffset = '';
				c.style.backgroundImage = '';
			});
		}

		function _aplicarFocoPanel() {
			if (!_focoPanelVivo()) return false;
			const cerrada = _focoPanel.status === 'expired';
			const pane = document.getElementById(cerrada ? 'twitch-drops-expired-pane' : 'twitch-drops-active-pane');
			if (!pane) return false;
			const wanted = _fold(String(_focoPanel.title).toLowerCase());
			const tarjetas = Array.from(pane.querySelectorAll('[data-notif-title]'));
			const tituloDe = c => _fold(String(c.getAttribute('data-notif-title') || '').toLowerCase());
			// El titulo exacto primero.
			// Más en NOTAS-DEL-CODIGO.md, nota 181.
			let card = tarjetas.find(c => tituloDe(c) === wanted);
			if (!card) {
				const juego = wanted.split(' - ')[0].trim();
				const delJuego = tarjetas.filter(c => tituloDe(c).split(' - ')[0].trim() === juego);
				if (delJuego.length === 1) card = delJuego[0];
			}
			// Y si tampoco, la MARCA de una reward campaign: la otra mitad, la que Twitch no
			// traduce («Pokémon Holiday Collection - Pokemon» llega a una pagina que la
			// titula «Colección navideña de Pokémon - Pokemon»). Igual: solo si hay una.
			if (!card && _focoPanel.marca) {
				const marca = _fold(String(_focoPanel.marca).toLowerCase().trim());
				const deLaMarca = tarjetas.filter(c => tituloDe(c).split(' - ').slice(1).some(p => p.trim() === marca));
				if (deLaMarca.length === 1) card = deLaMarca[0];
			}
			// Puede no estar: un filtro de vista que la deja fuera, o el pintado que aun no
			// la trae. No se insiste aqui; el siguiente pintado lo vuelve a intentar.
			if (!card) return false;
			if (pane.style.display === 'none') {
				const solapa = document.getElementById(cerrada ? 'twitch-drops-tab-expired' : 'twitch-drops-tab-active');
				if (solapa && solapa.onclick) solapa.onclick();
			}
			card.setAttribute(PANEL_FOCUS_ATTR, '1');
			// La marca tiene que distinguirse de las demas tarjetas, que ya llevan un borde
			// del mismo color: un velo del acento por encima del fondo y el contorno por
			// DENTRO, que el borde de la lista no recorta. Más en NOTAS-DEL-CODIGO.md, nota 72.
			const acento = cerrada ? colors.red : colors.purple;
			card.style.outline = `2px solid ${acento}`;
			card.style.outlineOffset = '-2px';
			card.style.backgroundImage = `linear-gradient(${acento}33, ${acento}33)`;
			// El contenedor con scroll es el primer antepasado con overflow propio: la
			// lista de solapas, no el panel entero (que no desplaza).
			let sc = card.parentElement;
			while (sc && sc.id !== 'twitch-drops-panel' && !/auto|scroll/.test(sc.style.overflowY || '')) sc = sc.parentElement;
			if (sc && sc.id !== 'twitch-drops-panel') {
				const r = card.getBoundingClientRect();
				const c = sc.getBoundingClientRect();
				sc.scrollTop += (r.top - c.top) - Math.max(0, (sc.clientHeight - r.height) / 2);
			}
			return true;
		}
		const CAMPAIGNS_LINK_SELECTOR = 'a[href="/drops/campaigns"]';

		function _setFocusTarget(campaign, desdeElPanel = false) {
			if (!campaign || !campaign.title) return;
			try {
				GM_setValue(FOCUS_TARGET_KEY, JSON.stringify({
					title: campaign.title,
					// Solo el clic en una tarjeta del panel pide ademas el foco en el
					// panel. El 👁️ de una notificacion tambien navega, pero venia de la
					// solapa 🔔 y no de una tarjeta que haya que volver a encontrar.
					panel: !!desdeElPanel,
					// Viaja el estado porque al llegar hay que saber de que lado de la
					// pagina buscar: un juego puede tener campaña abierta Y cerrada, y
					// el titulo por si solo no las distingue.
					status: campaign.status || '',
					// Solo las reward campaigns: ver _findPageHeaderByTitle.
					marca: campaign.marca || '',
					ts: Date.now()
				}));
			} catch (e) { /* sin destino, la navegacion sigue valiendo */ }
		}

		// Se lee UNA vez y se borra en el mismo gesto, pase lo que pase despues: el
		// escaneo corre mas de una vez por visita —al encontrar el DOM y otra vez cuando
		// llega la API—, y un destino que sobreviva a su uso volveria a dar el salto.
		function _takeFocusTarget() {
			let raw = null;
			try { raw = GM_getValue(FOCUS_TARGET_KEY, null); } catch (e) { return null; }
			if (!raw) return null;
			try { GM_deleteValue(FOCUS_TARGET_KEY); } catch (e) { /* ignore */ }
			let target = null;
			try { target = JSON.parse(raw); } catch (e) { return null; }
			if (!target || !target.title) return null;
			if (!target.ts || Date.now() - target.ts > FOCUS_TARGET_TTL_MS) return null;
			return target;
		}

		// Apunta el destino y navega. Solo si hay enlace al que ir: si no, se deja el
		// destino sin guardar en vez de colgado esperando una navegacion que no pasa.
		function _goToCampaignsPage(campaign, desdeElPanel = false) {
			if (location.pathname.includes("/campaigns")) return;
			const link = document.querySelector(CAMPAIGNS_LINK_SELECTOR);
			if (!link) return;
			_setFocusTarget(campaign, desdeElPanel);
			link.click();
		}

		// Se llama al terminar cada escaneo, con los nodos ya identificados.
		// Más en NOTAS-DEL-CODIGO.md, nota 182.
		function _focusPendingCampaign(items) {
			const target = _takeFocusTarget();
			if (!target) return;
			if (target.panel) _fijarFocoPanel(target);
			const wanted = _fold(String(target.title).toLowerCase());
			let intentos = 0;
			const reintento = setInterval(() => {
				intentos++;
				// Se busca primero entre lo escaneado para recuperar el NODO; si no
				// esta, _focusCampaignOnPage cae al barrido por titulo.
				// Más en NOTAS-DEL-CODIGO.md, nota 183.
				const found = (items || []).find(c =>
					c && c.element && _fold(String(c.title || '').toLowerCase()) === wanted
					&& (!target.status || c.status === target.status));
				if (_focusCampaignOnPage(found || { title: target.title, status: target.status, marca: target.marca })
					|| intentos >= 10) {
					clearInterval(reintento);
				}
			}, 500);
		}

		// EL ACORDEON ENTERO DE UNA CABECERA: se sube mientras el padre siga sin tener otra
		// cabecera dentro. Es el patron de `_rewardIdDeSuAcordeon` visto desde arriba: ahi
		// se sube desde un enlace del cuerpo hasta la primera cabecera, y aqui se sube desde
		// la cabecera hasta justo antes de tocar la del vecino.
		function _acordeonDeLaCabecera(cabecera) {
			let n = cabecera;
			while (n && n.parentElement &&
				   n.parentElement.querySelectorAll('div.accordion-header').length === 1) {
				n = n.parentElement;
			}
			return n;
		}

		// LA ENTRADA DE LA API RECORTADA A LO QUE ENSEÑA UNA FILA, para la marca de la
		// propia pagina (⏳ / ⏱).
		// Más en NOTAS-DEL-CODIGO.md, nota 184.
		function _entradaDeLaFila(entry, cabecera) {
			if (!entry || !entry.perCampaign || !Array.isArray(entry.drops)) return entry;
			const ids = [...new Set(entry.drops.map(d => d && d.campaignId).filter(Boolean))];
			if (ids.length < 2) return entry;
			const delBloque = [..._recompensasDelBloque(_acordeonDeLaCabecera(cabecera))];
			if (!delBloque.length) return entry;
			const casan = ids.filter((cid) => {
				const suyos = new Set(entry.drops.filter(d => d && d.campaignId === cid)
					.map(d => _claveDeCampaña(d.name)));
				return delBloque.every(k => suyos.has(k));
			});
			if (casan.length !== 1) return entry;
			return Object.assign({}, entry, { drops: entry.drops.filter(d => d && d.campaignId === casan[0]) });
		}

		async function highlightAndLinkDrops() {
			active = [];
			expired = [];
			seenTitles = new Set();
			reseted = false;
			idx = 0;
			// Clear previous drop-match IDs to allow re-scanning (needed when API data arrives after first DOM scan)
			document.querySelectorAll('[id^="drop-match-"]').forEach(el => el.removeAttribute('id'));
			// Las marcas de la pagina (⏳ y 🔔) se borran enteras y se vuelven a
			// poner: asi se van solas las de campañas que dejaron de correr prisa
			// —la reclamaste, o cruzo el umbral— sin llevar la cuenta de cual habia
			// en cada nodo.
			document.querySelectorAll('.twitch-drop-page-mark').forEach(el => el.remove());
			// APPROACH 1: Find closed header using CLOSED_HEADER_TEXTS (28 locales)
			const closedHeader = Array.from(document.querySelectorAll('h4[class^="CoreText-sc"]'))
				.find(h => CLOSED_HEADER_TEXTS.some(text => _fold(h.textContent.trim().toLowerCase()) === _fold(text.toLowerCase())));

			// APPROACH 2: Y-position based — find all relevant nodes
			const allNodes = Array.from(document.querySelectorAll('h4[class^="CoreText-sc"], div.accordion-header'));
			const closedIndex = closedHeader ? allNodes.indexOf(closedHeader) : -1;

			// If we have a closed header, use index-based approach
			// Otherwise, try Y-position approach with CLOSED_DROP_TEXTS
			allNodes.forEach((node, index) => {
				if (!(node instanceof HTMLElement)) return;
				if (!node.matches('div[class^="Layout-sc"]') && !node.matches('div.accordion-header')) return;
				if (node.id?.startsWith('drop-match-')) return;
				if (node.querySelector('p[data-a-target="side-nav-title"]')) return;

				// Extract title + studio from p tags (both used for keyword matching)
				const corePs = node.querySelectorAll('p[class^="CoreText-sc"]');
				let titleText = '';
				let studioText = '';

				if (corePs.length >= 2) {
					titleText = corePs[0].textContent.trim();
					studioText = corePs[1].textContent.trim();
				} else if (corePs.length === 1) {
					titleText = corePs[0].textContent.trim();
				} else {
					const ps = node.querySelectorAll('p');
					if (ps.length >= 2) {
						titleText = ps[0].textContent.trim();
						studioText = ps[1].textContent.trim();
					} else if (ps.length === 1) {
						titleText = ps[0].textContent.trim();
					}
				}

				if (!titleText) return;

				// El elemento del que salio el titulo, para colgar de el la marca de
				// urgencia. Reproduce las ramas de arriba: el primer CoreText si lo
				// hay, y si no el primer <p> suelto.
				const titleEl = corePs[0] || node.querySelector('p') || null;

				// LA CARATULA SE LEE ANTES QUE EL TEXTO, y no es un reordenamiento
				// cosmetico: su `alt` es parte de lo que se compara con las keywords.
				let imgSrc = '';
				const imgEl = node.querySelector('img.partner-thumbnail, img.tw-image, img');
				if (imgEl) imgSrc = imgEl.src;

				// EL NOMBRE DEL JUEGO ENTRA POR EL `alt` DE LA CARATULA.
				// Más en NOTAS-DEL-CODIGO.md, nota 73.
				const artAlt = (imgEl && imgEl.alt ? imgEl.alt : '').trim();
				const searchText = (titleText + " " + studioText + " " + artAlt).toLowerCase();

				// El titulo que se ENSEÑA no cambia: el `alt` sirve para reconocer la fila,
				// no para renombrarla. Metiendolo aqui, «Treasure Hunt Drop» pasaria a
				// llamarse «Treasure Hunt Drop - Minecraft» en la pagina y dejaria de
				// coincidir con lo que Twitch escribe al lado.
				const displayTitle = studioText ? titleText + " - " + studioText : titleText;

				// La caratula del acordeon lleva el id del juego, que es lo unico que no se
				// traduce.
				// Más en NOTAS-DEL-CODIGO.md, nota 74.
				const domGameId = _gameIdFromBoxArt(imgSrc);
				if (domGameId && studioText) _domTitleByGameId[domGameId] = displayTitle.toLowerCase();

				// Determine if expired. ANTES de preguntar a la API, y no despues: la fila
				// solo puede pedir prestada la entrada de su mismo lado (ver abajo).
				let isExpired = false;
				if (closedIndex >= 0 && index > closedIndex) {
					isExpired = true;
				} else if (closedIndex < 0) {
					// Y-position fallback: check if node contains CLOSED_DROP_TEXTS
					const nodeText = _fold((node.innerText || node.textContent || '').toLowerCase());
					if (CLOSED_DROP_TEXTS.some(ct => nodeText.includes(_fold(ct.toLowerCase())))) {
						isExpired = true;
					}
				}

				// Aqui se decide si la fila se marca, y no basta con su propio texto: el
				// filtro de la API vio ademas el nombre de la campaña. La fila tiene la
				// ultima palabra solo cuando dice que NO por una keyword negativa; si
				// simplemente no encuentra ninguna positiva, se le pregunta a la API.
				let apiEntry = null;
				if (!_matchesKeywords(searchText)) {
					if (_hasNegativeKeyword(searchText)) return;
					apiEntry = _apiEntryForCard(titleText, domGameId, isExpired);
					if (!apiEntry) return;
				}

				if (isExpired && !reseted) {
					seenTitles = new Set();
					reseted = true;
				}

				if (seenTitles.has(index)) return;
				seenTitles.add(index);

				const id = `drop-match-${idx++}-${isExpired ? 'expired' : 'active'}`;

				node.id = id;
				if (node.parentElement) node.parentElement.setAttribute('style', isExpired ? EXPIRED_STYLE : ACTIVE_STYLE);

				// DOS FILAS CON EL MISMO TITULO SON UNA TARJETA (2026-12-01).
				// Más en NOTAS-DEL-CODIGO.md, nota 75.
				const tituloDoblado = _fold(displayTitle.toLowerCase());
				const filaGemela = (isExpired ? expired : active)
					.find(it => _fold(String(it.title || '').toLowerCase()) === tituloDoblado) || null;

				// Extract date range from the accordion header date div
				let dateRange = '';
				const allDivs = node.querySelectorAll('div[class^="Layout-sc"]');
				for (const d of allDivs) {
					const txt = d.textContent.trim();
					// Match date patterns like "lun 6 de abr" or "Mar 24, 2026" etc.
					if (txt && d.children.length === 0 && /\d/.test(txt) && (txt.includes('de ') || txt.includes(', ') || txt.includes(' - ') || txt.includes(' – '))) {
						dateRange = txt;
						break;
					}
				}

				// Matched keywords (search against both title + studio).
				// Más en NOTAS-DEL-CODIGO.md, nota 185.
				const matchedKeywords = _matchedPositiveKeywords(
					apiEntry ? (apiEntry.searchText || searchText) : searchText);

				// Update/create notification (using GQL/API data instead of HTML snapshots)
				let changedFlag = false;
				const computedKey = displayTitle + '|' + id;
				if (filaGemela) {
					changedFlag = !!filaGemela.changed;
				} else if (!isExpired) {
					const notifs = getNotifications();
					let existingNotif = notifs.find((n) => n.key === computedKey) || notifs.find((n) => n.title === displayTitle);
					if (_apiDataReady) {
						// Si la campaña ya no tiene drops activos en la API (expiró), no notificar cambio
						const entry = _findEntryForTitle(displayTitle);
						if (!entry || !entry.drops || entry.drops.length === 0) {
							if (existingNotif) changedFlag = !existingNotif.seen && existingNotif.changed;
						} else {
						const dataSnapshot = buildDataSnapshot(displayTitle);
						if (existingNotif) {
							// Siempre actualizar key/id por si cambio el orden del DOM
							const keyChanged = existingNotif.key !== computedKey;
							existingNotif.id = id;
							existingNotif.key = computedKey;
							if (existingNotif.dataSnapshot !== dataSnapshot) {
								existingNotif.changed = true;
								existingNotif.seen = false;
								existingNotif.dataSnapshot = dataSnapshot;
								existingNotif.updatedAt = Date.now();
								changedFlag = true;
								saveNotifications(notifs);
							} else {
								if (keyChanged) saveNotifications(notifs);
								changedFlag = !existingNotif.seen && existingNotif.changed;
							}
						} else {
							const newN = {
								id: id, title: displayTitle, key: computedKey,
								dataSnapshot: dataSnapshot,
								seen: false, changed: true,
								createdAt: Date.now(), updatedAt: Date.now()
							};
							notifs.push(newN);
							saveNotifications(notifs);
							changedFlag = true;
						}
						}
					} else if (existingNotif) {
						changedFlag = !existingNotif.seen && existingNotif.changed;
					} else {
						// No API data y no existia snapshot previo → drop nuevo detectado
						const newN = {
							id: id, title: displayTitle, key: computedKey,
							dataSnapshot: '',
							seen: false, changed: true,
							createdAt: Date.now(), updatedAt: Date.now()
						};
						notifs.push(newN);
						saveNotifications(notifs);
						changedFlag = true;
					}
				}

				// Marcas sobre la propia tarjeta de Twitch, para que la prisa y el
				// cambio se vean haciendo scroll y no solo dentro del panel.
				// Más en NOTAS-DEL-CODIGO.md, nota 186.
				if (titleEl && titleEl.parentElement) {
					const pageMark = (text, color, tooltip, extraClass) => {
						const el = document.createElement('span');
						el.className = 'twitch-drop-page-mark' + (extraClass ? ' ' + extraClass : '');
						el.textContent = text;
						if (tooltip) el.title = tooltip;
						// Los mismos atributos que la tarjeta del panel: es lo que
						// permite que "marcar como vista" quite el 🔔 de los dos sitios.
						el.setAttribute('data-notif-title', displayTitle);
						el.setAttribute('data-notif-id', id);
						Object.assign(el.style, {
							marginLeft: '8px', fontSize: '12px', fontWeight: '700',
							color: color, whiteSpace: 'nowrap'
						});
						titleEl.insertAdjacentElement('afterend', el);
					};
					if (changedFlag) {
						pageMark(t.changedIcon || '🔔', colors.orange, t.changes_detected || '', 'drop-page-bell');
					}
					if (!isExpired) {
						// Lo de ESTA fila, no lo de todas las homonimas: la de la sub de
						// Fallout no pide una hora de visionado (ver _entradaDeLaFila).
						const entry = _entradaDeLaFila(_findEntryForTitle(displayTitle), node);
						const urgency = _computeUrgency(entry);
						if (urgency) {
							// Cuando corre prisa, las dos cosas van juntas en la
							// misma marca: el cierre sin el coste no dice si merece
							// la pena empezar.
							let txt = `⏳ ${_formatCountdown(urgency.minutesLeft)}`;
							if (urgency.needed !== null) {
								txt += ` · ${t.urgentNeed || 'you still need'} ${formatHoursMinutes(urgency.needed)}`;
							}
							pageMark(txt, _urgencyColor(urgency), _urgencyText(urgency));
						} else {
							// Y cuando no corre prisa, el coste solo, en gris: el
							// reloj de arena es del aviso de cierre y aqui no hay
							// cierre que avisar. El 0 se calla porque ya lo dice el
							// 🎁 del panel: ahi no falta tiempo, falta un clic.
							const rest = _remainingMinutes(entry && entry.drops, 'max');
							if (rest !== null && rest > 0) {
								// Mismo caso que urgentMinimum: la definen todos, y si a uno
								// le faltara caeria al ingles por este ||, no por un merge.
								pageMark(`⏱ ${formatHoursMinutes(rest)}`, colors.gray,
									t.remainingToFinish || i18n.en.remainingToFinish);
							}
						}
					}
				}

				// La gemela ya tiene tarjeta (ver `filaGemela`, arriba).
				if (filaGemela) return;

				const item = {
					title: displayTitle, studio: studioText, id, changed: changedFlag,
					key: computedKey, status: isExpired ? 'expired' : 'active',
					idx: index, imgSrc, dateRange, matchedKeywords,
					element: node
				};
				(isExpired ? expired : active).push(item);
			});

			// Render results in the floating panel
			const resultsContainer = document.getElementById("twitch-drops-results");
			if (resultsContainer) {
				renderResults(resultsContainer, active, expired);
			}

			// Show notification popup (separate from panel)
			renderNotificationsTab();

			// Si veniamos del inventario a por una campaña concreta, es aqui donde se
			// cobra: los nodos ya estan identificados y `active`/`expired` llevan su
			// elemento.
			_focusPendingCampaign([].concat(active, expired));
		}


		// =============================================
		// INVENTORY CLEANUP (cleanInventory)
		// =============================================

		let _realDropHrefLogged = false;

		// ESCONDER, NUNCA QUITAR.
		// Más en NOTAS-DEL-CODIGO.md, nota 76.
		function _inventoryContainerOf(img) {
			if (!img) return null;
			for (let n = img.parentElement; n && n !== document.body; n = n.parentElement) {
				if (!n.querySelector) return null;
				if (_abarcaVariasRejillas(n)) return null;
				if (!_esBloqueDeCampaña(n)) continue;
				// El primero que lo es manda: si ya trae varias campañas dentro, no hay
				// ningun antepasado mas arriba que traiga menos.
				return _cuantasCampañas(n) === 1 ? n : null;
			}
			return null;
		}

		// EL ENLACE PROPIO DE UNA CAMPAÑA, que NO es «cualquier `a.tw-link` con `dropID=`».
		// Más en NOTAS-DEL-CODIGO.md, nota 187.
		const SEL_CAMP_LINK = 'a.tw-link[href*="dropID="]:not([href*="/directory/"])';

		// CUANTAS CAMPAÑAS HAY DENTRO DE UN NODO. Se cuenta por los dos marcadores y gana
		// el mayor: `.inventory-campaign-info` es el bloque de informacion de cada campaña
		// y `?dropID=` su enlace, y no hay garantia de que Twitch pinte siempre los dos.
		function _cuantasCampañas(el) {
			if (!el || !el.querySelectorAll) return 0;
			return Math.max(
				el.querySelectorAll('.inventory-campaign-info').length,
				el.querySelectorAll(SEL_CAMP_LINK).length);
		}

		// ¿ES el nodo un bloque de campaña?
		// Más en NOTAS-DEL-CODIGO.md, nota 188.
		function _esBloqueDeCampaña(el) {
			if (!el || !el.querySelector) return false;
			return !!(el.querySelector(SEL_CAMP_LINK)
				|| el.querySelector('.inventory-campaign-info'));
		}

		// ¿Abarca el nodo mas de una rejilla de Twitch? Entonces es el envoltorio de una
		// seccion —o de varias—, nunca una campaña ni la tarjeta de un tramo. Lo
		// preguntan los dos que suben buscando por propiedad: _inventoryContainerOf y
		// _findPerCardWrapper. `tw-tower` es una clase sin hash, como `tw-link`.
		function _abarcaVariasRejillas(el) {
			return !!(el && el.querySelectorAll) && el.querySelectorAll('.tw-tower').length > 1;
		}

		// LA BALDOSA a la que pertenece una imagen de recompensa.
		// Más en NOTAS-DEL-CODIGO.md, nota 77.
		function _inventoryTileOf(img) {
			if (!img) return null;
			let baldosa = null;
			for (let n = img.parentElement; n && n !== document.body; n = n.parentElement) {
				if (!n.querySelectorAll) break;
				// En cuanto el nodo abarca mas de una recompensa ya no es la baldosa: se
				// devuelve el ultimo que abarcaba solo esta.
				if (n.querySelectorAll('img.inventory-drop-image').length > 1) break;
				baldosa = n;
			}
			return baldosa;
		}

		// LAS IMAGENES POR LAS QUE ARRANCA EL BARRIDO DEL INVENTARIO.
		// Más en NOTAS-DEL-CODIGO.md, nota 78.
		function _inventoryImages() {
			const base = Array.from(document.querySelectorAll('img.inventory-opacity-2'));
			const cubiertos = new Set();
			for (const img of base) {
				const c = _inventoryContainerOf(img);
				if (c) cubiertos.add(c);
			}
			for (const img of document.querySelectorAll('img.inventory-drop-image')) {
				const c = _inventoryContainerOf(img);
				if (!c || cubiertos.has(c)) continue;
				// Con una sola basta: el bucle llega al bloque por cualquiera de ellas.
				if (c.querySelector('img.inventory-opacity-2')) continue;
				cubiertos.add(c);
				base.push(img);
			}
			return base;
		}

		// EL ID DE LA CAMPAÑA DE UN BLOQUE, tal cual lo escribe Twitch en su enlace.
		function _idDeCampañaDelBloque(el) {
			const a = el && el.querySelector && el.querySelector(SEL_CAMP_LINK);
			const m = a && (a.getAttribute('href') || '').match(/dropID=([^&]+)/);
			return m ? decodeURIComponent(m[1]) : '';
		}

		// ¿LA CERRO TWITCH? Lo dice la API y nadie mas (ver `_apiCampaignStatusById`).
		// Sin dato se contesta que NO: la direccion segura es dejar la campaña a la vista.
		function _campañaCaducada(el) {
			const id = _idDeCampañaDelBloque(el);
			return !!id && _apiCampaignStatusById[id] === 'expired';
		}

		// LOS BOTONES DE RECLAMAR DE UN BLOQUE.
		// Más en NOTAS-DEL-CODIGO.md, nota 189.
		function _botonesDeReclamarEn(container) {
			if (!container || !container.querySelectorAll) return [];
			return Array.from(container.querySelectorAll("button")).filter(_esBotonDeReclamar);
		}

		// Y el juicio de UN boton, aparte, porque lo mira un tercer sitio: el oyente de
		// clics que relee el inventario tras reclamar (_programarReleerInventario).
		function _esBotonDeReclamar(btn) {
			const label = btn.querySelector('[data-a-target="tw-core-button-label-text"]');
			const text = (label ? label.textContent : btn.textContent || "").trim().toLowerCase();
			const testSelector = (btn.getAttribute('data-test-selector') || '').toLowerCase();
			const targetSelector = (btn.getAttribute('data-a-target') || '').toLowerCase();
			const innerWithClaim = btn.querySelector('[data-test-selector*="claim"], [data-a-target*="claim"]');
			const hasClaimAttr = testSelector.includes('claim') || targetSelector.includes('claim') || !!innerWithClaim;
			return text.includes("reclamar") || text.includes("claim") || hasClaimAttr;
		}

		// LO GANADO QUE NO SE PUEDE COBRAR PORQUE FALTA VINCULAR LA CUENTA.
		// Más en NOTAS-DEL-CODIGO.md, nota 79.
		function _enlacesDeConectarEn(container) {
			if (!container || !container.querySelectorAll) return [];
			return Array.from(container.querySelectorAll('a[href]')).filter((a) => {
				if (a.closest('.inventory-campaign-info')) return false;
				if (!a.querySelector('[data-a-target="tw-core-button-label-text"]')) return false;
				try {
					const host = new URL(a.href, location.href).hostname;
					return !(host === 'twitch.tv' || host.endsWith('.twitch.tv'));
				} catch (e) { return false; }
			});
		}

		// ¿Queda en esto algo ganado y sin cobrar? Lo que decide si se puede esconder.
		function _quedaPorCobrarEn(container) {
			return _botonesDeReclamarEn(container).length > 0
				|| _enlacesDeConectarEn(container).length > 0;
		}

		// Y se esconde con una REGLA CSS, no con un `style.display` inline.
		// Más en NOTAS-DEL-CODIGO.md, nota 190.
		const HIDDEN_ATTR = 'data-twitch-drops-hidden';
		// POR QUE se escondio.
		// Más en NOTAS-DEL-CODIGO.md, nota 191.
		const HIDDEN_WHY = 'data-twitch-drops-hidden-why';
		function _ensureHiddenStyle() {
			if (document.getElementById('twitch-drops-hidden-css')) return;
			const st = document.createElement('style');
			st.id = 'twitch-drops-hidden-css';
			st.textContent = '[' + HIDDEN_ATTR + '="1"] { display: none !important; }';
			(document.head || document.documentElement).appendChild(st);
		}
		function _hideInventoryNode(el, porque) {
			if (!el || el.getAttribute(HIDDEN_ATTR) === '1') return;
			_ensureHiddenStyle();
			el.setAttribute(HIDDEN_WHY, porque || 'campaña');
			el.setAttribute(HIDDEN_ATTR, '1');
		}
		function _mostrarInventoryNode(el) {
			el.removeAttribute(HIDDEN_ATTR);
			el.removeAttribute(HIDDEN_WHY);
		}

		// ¿SIGUE SIENDO VERDAD LO QUE SE DIJO DE ESE NODO AL ESCONDERLO?
		// Más en NOTAS-DEL-CODIGO.md, nota 192.
		function _sigueCuadrando(el) {
			const porque = el.getAttribute(HIDDEN_WHY);
			// Baldosa y caducada las esconde SOLO la casilla de «ocultar cerrados/
			// completados»: con ella quitada ya no cuadra ninguna, y este repaso las
			// devuelve. Es lo que deja quitar la casilla sin recargar la pagina. La
			// descartada no depende de la casilla —es la ✕— y se queda donde esta.
			if ((porque === 'baldosa' || porque === 'caducada') && !cleanExpiredInventoryFlag) return false;
			if (porque === 'baldosa') {
				// Una baldosa es UNA recompensa y ninguna campaña dentro. Si ahora abarca
				// dos imagenes, o se ha convertido en el envoltorio de una campaña, React
				// reutilizo el nodo para otra cosa.
				if (el.querySelectorAll('img.inventory-drop-image').length !== 1) return false;
				if (_cuantasCampañas(el) !== 0) return false;
				// Y sigue siendo de UNA campaña a medias, que es la otra mitad de lo que
				// exige el barrido. Sin esto, una baldosa de «Reclamada» escondida por
				// error se quedaba escondida: pasaba todas las pruebas de baldosa.
				const bloque = _inventoryContainerOf(el.querySelector('img.inventory-drop-image'));
				if (!bloque || !_algoEnCurso(bloque)) return false;
				// Y nada en curso dentro ni por cobrar: es lo mismo que exige el barrido
				// para esconderla.
				return !_algoEnCurso(el) && _enlacesDeConectarEn(el).length === 0;
			}
			// Los otros tres motivos son de bloque: una campaña, y una sola.
			if (!_esBloqueDeCampaña(el) || _cuantasCampañas(el) !== 1) return false;
			if (porque === 'caducada') {
				// La misma prueba que lo escondio, no una parecida: que la API siga
				// dandola por cerrada y que no haya aparecido dentro nada por cobrar.
				// Si el indice se quedara sin ese id, esto devuelve la campaña a la
				// vista, que es la direccion segura.
				return _campañaCaducada(el) && !_quedaPorCobrarEn(el);
			}
			if (porque !== 'descartada') return true;
			// Y la descartada tiene que seguir siendo LA que se descarto. Un nodo
			// reutilizado para otra campaña no hereda el descarte de la anterior.
			const enlace = el.querySelector(SEL_CAMP_LINK);
			const id = enlace && (enlace.getAttribute('href').match(/dropID=([^&]+)/) || [])[1];
			return !!id && deletedInventoryDrops.includes(id);
		}

		// DEVOLVER A LA VISTA LO QUE YA NO CUADRA.
		// Más en NOTAS-DEL-CODIGO.md, nota 193.
		function _revalidarEscondidos() {
			for (const el of document.querySelectorAll('[' + HIDDEN_ATTR + '="1"]')) {
				// Fuera del documento no hay nada que devolver: React lo recreara si toca.
				if (!document.body.contains(el)) continue;
				if (!_sigueCuadrando(el)) _mostrarInventoryNode(el);
			}
		}

		// Y SE REPASA MIENTRAS DURE LA PAGINA, no solo mientras dure el barrido.
		// Más en NOTAS-DEL-CODIGO.md, nota 194.
		let _observadorEscondidos = null;
		let _repasoPendiente = null;
		function _vigilarEscondidos() {
			if (_observadorEscondidos) return;
			_observadorEscondidos = new MutationObserver(() => {
				if (!_enDrops()) return;
				if (_repasoPendiente) return;
				_repasoPendiente = setTimeout(() => {
					_repasoPendiente = null;
					_revalidarEscondidos();
				}, 300);
			});
			_observadorEscondidos.observe(document.body, { childList: true, subtree: true });
		}

		// =============================================
		// EL ENLACE DE «CANAL EN VIVO QUE PARTICIPE», FILTRADO POR SU CAMPAÑA
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 80.
		const DIR_LINK_SEL = 'a[href*="/directory/category/"]';

		// EL ENLACE CAMBIADO SE VE.
		// Más en NOTAS-DEL-CODIGO.md, nota 195.
		const DIR_LINK_ATTR = 'data-drop-dir-filtered';
		function _ensureDirLinkStyle() {
			if (document.getElementById('twitch-drops-dir-css')) return;
			const st = document.createElement('style');
			st.id = 'twitch-drops-dir-css';
			st.textContent = '[' + DIR_LINK_ATTR + '="1"] { font-weight: 700 !important; }';
			(document.head || document.documentElement).appendChild(st);
		}

		// DOS VIAS, y cual toca lo decide la pagina sin preguntar por la URL.
		// Más en NOTAS-DEL-CODIGO.md, nota 196.
		function _dropIDdeSuCampaña(a) {
			return _dropIDporVecindad(a) || _dropIDporNombre(a);
		}

		function _dropIDporVecindad(a) {
			let scope = a.closest('.inventory-campaign-info');
			if (!scope) {
				let n = a.parentElement;
				for (let i = 0; i < 8 && n; i++, n = n.parentElement) {
					if (n.querySelector(SEL_CAMP_LINK)) { scope = n; break; }
				}
			}
			if (!scope) return '';
			const links = scope.querySelectorAll(SEL_CAMP_LINK);
			if (links.length !== 1) return '';
			const m = (links[0].getAttribute('href') || '').match(/dropID=([^&]+)/);
			return m ? m[1] : '';
		}

		// EL NOMBRE DE LA SUB-CAMPAÑA A LA QUE PERTENECE UN ENLACE.
		// Más en NOTAS-DEL-CODIGO.md, nota 81.
		function _nombreDeSuCampaña(a) {
			// EN EL INVENTARIO NO HAY `<strong>`: el nombre de la campaña es el primer `<p>` de
			// su `.inventory-campaign-info`.
			// Más en NOTAS-DEL-CODIGO.md, nota 82.
			const bloqueInv = a.closest('.inventory-campaign-info');
			if (bloqueInv) {
				const primero = bloqueInv.querySelector('p');
				let txt = '';
				if (primero) {
					const copia = primero.cloneNode(true);
					copia.querySelectorAll('[data-drop-remove]').forEach(el => el.remove());
					txt = copia.textContent.replace(/\s+/g, ' ').trim();
				}
				if (txt) return txt;
			}
			const bloque = _bloqueDeSuCampaña(a);
			return bloque ? _titulosDeCampañaEn(bloque)[0].textContent.trim() : '';
		}

		// EL BLOQUE de la sub-campaña de un enlace: el ancestro mas cercano con
		// EXACTAMENTE UN `<strong>` de nombre de campaña (ver `_nombreDeSuCampaña`). Si al
		// subir se pasa de cero a varios, no hay bloque.
		function _titulosDeCampañaEn(n) {
			return [...n.querySelectorAll('strong')]
				.filter(st => !st.closest('.drop-details__label'));
		}
		function _bloqueDeSuCampaña(a) {
			let n = a.parentElement;
			for (let i = 0; i < 12 && n; i++, n = n.parentElement) {
				const titulos = _titulosDeCampañaEn(n);
				if (titulos.length === 1) return n;
				if (titulos.length > 1) return null;
			}
			return null;
		}

		// LAS RECOMPENSAS QUE ENSEÑA UN BLOQUE, con la clave de los nombres de campaña.
		// Más en NOTAS-DEL-CODIGO.md, nota 197.
		function _recompensasDelBloque(bloque) {
			const out = new Set();
			if (!bloque) return out;
			bloque.querySelectorAll('.drop-benefit__image-container').forEach((img) => {
				const baldosa = img.parentElement;
				if (!baldosa) return;
				const p = [...baldosa.querySelectorAll('p')].find(x => !img.contains(x));
				const k = _claveDeCampaña(p ? p.textContent : '');
				if (k) out.add(k);
			});
			return out;
		}

		// EL DESEMPATE DE LAS HOMONIMAS VIVAS DE UN JUEGO, por lo que reparte cada una (ver
		// `_apiHomonimosVivosPorJuego`).
		// Más en NOTAS-DEL-CODIGO.md, nota 83.
		function _dropIDporRecompensas(a, enJuego) {
			const candidatas = (_apiHomonimosVivosPorJuego[enJuego] || [])
				.filter(id => _apiCampaignStatusById[id] === 'active');
			if (candidatas.length < 2) return '';
			if (!candidatas.every(id => _apiRecompensasPorCampaña[id])) return '';
			const delBloque = [..._recompensasDelBloque(_bloqueDeSuCampaña(a))];
			if (!delBloque.length) return '';
			const casan = candidatas.filter(id => delBloque.every(k => _apiRecompensasPorCampaña[id].has(k)));
			return casan.length === 1 ? casan[0] : '';
		}

		// EL JUEGO AL QUE PERTENECE UN ENLACE, leido de la caratula de SU acordeon.
		// Más en NOTAS-DEL-CODIGO.md, nota 84.
		function _juegoDeSuAcordeon(a) {
			let n = a.parentElement;
			for (let i = 0; i < 14 && n; i++, n = n.parentElement) {
				const cab = n.querySelector('div.accordion-header');
				if (!cab) continue;
				const img = cab.querySelector('img[src*="ttv-boxart"]');
				return img ? _gameIdFromBoxArt(img.getAttribute('src')) : '';
			}
			return '';
		}

		function _dropIDporNombre(a) {
			const clave = _claveDeCampaña(_nombreDeSuCampaña(a));
			if (!clave) return '';
			// Cuatro intentos, de mas acotado a menos.
			// Más en NOTAS-DEL-CODIGO.md, nota 85.
			const enJuego = _claveDeCampañaEnJuego(_juegoDeSuAcordeon(a), clave);
			return _apiCampaignIdsVivosPorJuego[enJuego] ||
				   _dropIDporRecompensas(a, enJuego) ||
				   _apiCampaignIdsPorJuego[enJuego] ||
				   _apiCampaignIdsVivos[clave] ||
				   _apiCampaignIds[clave] || '';
		}

		// EL ENLACE DE CATEGORIA DE UNA CAMPAÑA DE RECOMPENSAS, que Twitch escribe a secas.
		// Más en NOTAS-DEL-CODIGO.md, nota 86.
		const DIR_LINK_REWARD_ATTR = 'data-drop-dir-reward';
		// LA CAMPAÑA DE RECOMPENSAS DE UN ACORDEON CUANDO SU NOMBRE NO BASTA (ver
		// `_apiRewardCampaignHomonimas`).
		// Más en NOTAS-DEL-CODIGO.md, nota 198.
		function _rewardIdPorRecompensas(clave, acordeon) {
			const candidatas = _apiRewardCampaignHomonimas[clave] || [];
			if (candidatas.length < 2) return '';
			if (!candidatas.every(id => _apiRecompensasPorRewardCampaign[id])) return '';
			const delBloque = [..._recompensasDelBloque(acordeon)];
			if (!delBloque.length) return '';
			const casan = candidatas.filter(id => delBloque.every(k => _apiRecompensasPorRewardCampaign[id].has(k)));
			return casan.length === 1 ? casan[0] : '';
		}

		function _rewardIdDeSuAcordeon(a) {
			let n = a.parentElement;
			for (let i = 0; i < 14 && n; i++, n = n.parentElement) {
				const cab = n.querySelector('div.accordion-header');
				if (!cab) continue;
				// Sin contar los que ya reescribio esta misma regla: tras el primero de
				// los tres enlaces de CONTROL, los otros dos veian un `filter=drops` en su
				// acordeon —el nuestro— y se quedaban sin tocar.
				if (n.querySelector('a[href*="/directory/category/"][href*="filter=drops"]:not([' + DIR_LINK_REWARD_ATTR + '])')) return '';
				const p = cab.querySelector('p');
				const clave = _claveDeCampaña(p ? p.textContent : '');
				if (!clave) return '';
				const img = cab.querySelector('img[src*="ttv-boxart"]');
				const gid = img ? _gameIdFromBoxArt(img.getAttribute('src')) : '';
				const k = gid ? _claveDeCampañaEnJuego(gid, clave) : clave;
				// Con homonimas en FILAS distintas (Fallout 76: World Pets), la de esta fila
				// es la que reparte lo que enseña su acordeon. Si eso no las separa, la
				// primera, como antes.
				return _rewardIdPorRecompensas(k, n) ||
					(gid ? _apiRewardCampaignIdsPorJuego[k] : _apiRewardCampaignIdsSinJuego[k]) || '';
			}
			return '';
		}

		function _filtrarEnlacesDeCanales(root) {
			// Un canal tambien enlaza su categoria a /directory/category/: no es de una campaña.
			if (!_enDrops()) return 0;
			let hechos = 0, sinCampaña = 0;
			const noResueltos = [];
			(root || document).querySelectorAll(DIR_LINK_SEL).forEach((a) => {
				const href = a.getAttribute('href') || '';
				if (!/[?&]filter=drops\b/.test(href)) {
					// Un `dropID` que no venga con `filter=drops` no lo pusimos nosotros.
					if (/[?&]dropID=/.test(href)) return;
					const idRc = _rewardIdDeSuAcordeon(a);
					if (!idRc) return;
					// Sin modal, a proposito: la lista de canales sale de
					// `DropCampaignDetails`, que es de campañas de drops, y preguntarle por
					// una de recompensas es una consulta que no puede contestar.
					a.setAttribute('href', href + (href.indexOf('?') === -1 ? '?' : '&') +
						'filter=drops&dropID=' + encodeURIComponent(idRc));
					_ensureDirLinkStyle();
					a.setAttribute(DIR_LINK_ATTR, '1');
					a.setAttribute(DIR_LINK_REWARD_ATTR, '1');
					_avisarRecompensaSinLista(a);
					_abrirHrefReescritoAlPulsar(a);
					hechos++;
					return;
				}
				// Ya filtrado.
				// Más en NOTAS-DEL-CODIGO.md, nota 87.
				if (/[?&]dropID=/.test(href)) {
					if (a.hasAttribute(DIR_LINK_REWARD_ATTR)) { _avisarRecompensaSinLista(a); return; }
					const idYa = (href.match(/[?&]dropID=([^&]+)/) || [])[1];
					const yaSabidos = idYa ? _apiCampaignChannels[decodeURIComponent(idYa)] : null;
					if (yaSabidos && yaSabidos.length === 0) _avisarTodaLaCategoria(a);
					if (yaSabidos) _ponerCuentaDeCanales(a, yaSabidos.length);
					return;
				}
				const id = _dropIDdeSuCampaña(a);
				if (!id) {
					sinCampaña++;
					// CON EL NOMBRE, y no solo la cuenta.
					// Más en NOTAS-DEL-CODIGO.md, nota 199.
					const nombre = _nombreDeSuCampaña(a);
					if (nombre) noResueltos.push(nombre);
					return;
				}
				a.setAttribute('href', href + '&dropID=' + encodeURIComponent(id));
				_ensureDirLinkStyle();
				a.setAttribute(DIR_LINK_ATTR, '1');
				_engancharModalDeCanales(a, id);
				_abrirHrefReescritoAlPulsar(a);
				hechos++;
			});
			if (hechos || sinCampaña) {
				console.log('[Twitch Drops] enlaces de canales participantes filtrados por campaña:',
					hechos, sinCampaña ? `| sin campaña a la vista: ${sinCampaña}` : '',
					noResueltos.length ? noResueltos : '');
			}
			return hechos;
		}

		// EL CLIC ABRE EL MODAL SOLO SI HAY ALGO QUE ENSEÑAR.
		// Más en NOTAS-DEL-CODIGO.md, nota 88.
		function _avisarTodaLaCategoria(a) {
			if (!a || !a.isConnected) return;
			if (a.hasAttribute(TIP_STASH_ATTR)) return;
			a.title = t.wholeCategoryChannels;
		}

		// Y EL AVISO DE LAS CAMPAÑAS DE RECOMPENSAS, que no tienen modal.
		// Más en NOTAS-DEL-CODIGO.md, nota 200.
		function _avisarRecompensaSinLista(a) {
			if (!a || !a.isConnected) return;
			if (a.hasAttribute(TIP_STASH_ATTR)) return;
			const texto = t.rewardCampaignNoList || i18n.en.rewardCampaignNoList;
			if (a.getAttribute('title') !== texto) a.title = texto;
		}

		// «VER LOS 119 CANALES PARTICIPANTES», COMO AVISO.
		// Más en NOTAS-DEL-CODIGO.md, nota 201.
		function _ponerCuentaDeCanales(a, n) {
			if (!a || !a.isConnected || !(n >= 2)) return;
			if (a.hasAttribute(TIP_STASH_ATTR)) return;
			const texto = String(t.seeAllChannels || i18n.en.seeAllChannels).replace('{n}', n);
			if (a.getAttribute('title') !== texto) a.title = texto;
		}

		function _engancharModalDeCanales(a, campaignId) {
			// Lo que ya se sabe se dice sin esperar a que nadie apunte: la campaña que
			// paso tus keywords trae su lista pedida desde el arranque.
			const yaConocidos = _apiCampaignChannels[campaignId];
			if (yaConocidos && yaConocidos.length === 0) _avisarTodaLaCategoria(a);
			if (yaConocidos) _ponerCuentaDeCanales(a, yaConocidos.length);
			const precargar = () => {
				// El aviso se escribe al RESOLVER, no al apuntar: en el primer hover la
				// respuesta todavia viene de camino y el motor de avisos —que espera un
				// cuarto de segundo— puede llegar antes. Ahi no sale nada, y en el
				// siguiente hover si. Es preferible a inventar una frase antes de saber.
				Promise.resolve(_canalesDeCampaña(campaignId)).then((canales) => {
					if (canales && canales.length === 0) _avisarTodaLaCategoria(a);
					if (canales) _ponerCuentaDeCanales(a, canales.length);
				});
			};
			a.addEventListener('mouseenter', precargar);
			a.addEventListener('focus', precargar);
			a.addEventListener('click', (ev) => {
				if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
				const canales = _apiCampaignChannels[campaignId];
				if (!canales || canales.length === 0) return;
				ev.preventDefault();
				_abrirModalDeCanales(campaignId, _nombreDeSuCampaña(a), a.href, canales);
			});
		}

		// EL CLIC VA AL HREF REESCRITO, NO A LA RUTA DE REACT.
		// Más en NOTAS-DEL-CODIGO.md, nota 89.
		const _enlacesConClicPropio = new WeakSet();
		function _abrirHrefReescritoAlPulsar(a) {
			if (_enlacesConClicPropio.has(a)) return;
			_enlacesConClicPropio.add(a);
			a.addEventListener('click', (ev) => {
				if (ev.defaultPrevented) return;
				if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
				// El href se lee al pulsar: si React lo repinto, el observer lo reescribe,
				// y lo que vale es lo que haya ahora.
				if (!/[?&]dropID=/.test(a.getAttribute('href') || '')) return;
				ev.preventDefault();
				window.open(a.href, '_blank', 'noopener');
			});
		}

		// LOS ENLACES A UN CANAL, EN PESTAÑA NUEVA (pedido el 2026-10-23).
		// Más en NOTAS-DEL-CODIGO.md, nota 90.
		const RE_CANAL_TWITCH = /^\/[A-Za-z0-9_]{2,25}\/?$/;
		const TWITCH_RUTAS_NO_CANAL = new Set(['directory', 'drops', 'settings', 'subscriptions',
			'inventory', 'wallet', 'search', 'downloads', 'turbo', 'prime', 'friends', 'following',
			'messages', 'payments', 'store', 'jobs', 'p', 'u', 'videos', 'bits', 'broadcast',
			'moderator', 'privacy', 'legal', 'login', 'signup', 'logout']);
		function _canalEnPestañaNueva(a) {
			if (!a || (a.target && a.target !== '_self')) return null;
			if (a.closest('#twitch-drops-panel')) return null;
			const enMain = a.closest('main');
			if (!enMain && (document.querySelector('main') || a.closest('nav, aside, [data-a-target="side-nav"]'))) return null;
			let u;
			try { u = new URL(a.getAttribute('href') || '', location.href); } catch (e) { return null; }
			if (u.origin !== location.origin || !RE_CANAL_TWITCH.test(u.pathname)) return null;
			const slug = u.pathname.replace(/^\/|\/$/g, '').toLowerCase();
			return TWITCH_RUTAS_NO_CANAL.has(slug) ? null : u.href;
		}
		window.addEventListener('click', (ev) => {
			if (ev.defaultPrevented) return;
			// Solo en drops: en /directory o en un canal, abrir cada canal en otra pestaña
			// cambiaria como navega Twitch entera.
			if (!_enDrops()) return;
			if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
			const a = ev.target && ev.target.closest && ev.target.closest('a[href]');
			const href = _canalEnPestañaNueva(a);
			if (!href) return;
			ev.preventDefault();
			ev.stopPropagation();
			window.open(href, '_blank', 'noopener');
		}, true);

		// EL NOMBRE DE UNA CAMPAÑA EN EL INVENTARIO LLEVA AL LISTADO, COMO SU TARJETA
		// (pedido el 2026-12-12). Twitch lo enlaza a `/drops/campaigns?dropID=<uuid>`, que
		// abre el listado arriba del todo y sin enfocar nada; ahora el clic simple hace lo
		// mismo que la tarjeta del panel: va a «Todas las campañas», enfoca la campaña en la
		// pagina y su tarjeta en el panel. Más en NOTAS-DEL-CODIGO.md, nota 106.
		function _campañaDelEnlaceDelInventario(a) {
			if (!a || !a.matches || !a.matches(SEL_CAMP_LINK)) return null;
			if (a.closest('#twitch-drops-panel')) return null;
			const m = (a.getAttribute('href') || '').match(/dropID=([^&]+)/);
			let id = '';
			try { id = m ? decodeURIComponent(m[1]) : ''; } catch (e) { return null; }
			const destino = id && _apiDestinoPorId[id];
			if (!destino || !destino.title) return null;
			return { title: destino.title, status: destino.status || '', marca: destino.marca || '' };
		}
		window.addEventListener('click', (ev) => {
			if (ev.defaultPrevented) return;
			if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
			if (!location.pathname.includes('/inventory')) return;
			const a = ev.target && ev.target.closest && ev.target.closest('a[href]');
			const campaña = _campañaDelEnlaceDelInventario(a);
			// Sin la API todavia, o con una campaña que ya no devuelve, se deja el enlace
			// de Twitch: mejor su pagina que un clic que no hace nada.
			if (!campaña || !document.querySelector(CAMPAIGNS_LINK_SELECTOR)) return;
			ev.preventDefault();
			ev.stopPropagation();
			_goToCampaignsPage(campaña, true);
		}, true);

		// React repinta el inventario —al reclamar, al recargar drops— y se lleva por
		// delante el href reescrito. El observer se ancla en el propio enlace y NO se ve
		// a si mismo: lo unico que escribimos son atributos, y aqui solo se mira
		// `childList`. Es el mismo argumento que ya sostiene a `_startRowsObserver`.
		let _dirObserver = null;
		let _dirTimer = null;

		function _traeEnlaceDeCanales(n) {
			if (!n || n.nodeType !== 1) return false;
			return !!(n.matches && n.matches(DIR_LINK_SEL)) ||
				   !!(n.querySelector && n.querySelector(DIR_LINK_SEL));
		}

		// =============================================
		// EL MODAL DE CANALES PARTICIPANTES
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 91.
		const _apiCampaignChannels = {};
		// El juego de cada campaña, de la misma respuesta: un canal en directo con OTRO
		// juego se marca «Desconectado» (ver _estadoParaLaCampaña).
		const _apiCampaignGame = {};

		function _normalizaCanales(allow) {
			if (!allow) return null;
			return (allow.channels || [])
				.map(c => ({ login: String(c.name || '').toLowerCase(), nombre: c.displayName || c.name || '' }))
				.filter(c => c.login);
		}

		// `null` = no se pudo saber (la consulta fallo o ya no viene el campo), que NO es
		// lo mismo que una lista vacia —esa significa «participa toda la categoria»— y por
		// eso el modal los cuenta distinto.
		async function _canalesDeCampaña(campaignId) {
			if (_apiCampaignChannels[campaignId]) return _apiCampaignChannels[campaignId];
			try {
				// `channelLogin` va a 'twitch' porque aqui no tenemos el dueño de la
				// campaña: esto se pide al hacer clic, fuera del bucle que si lo sabe. Es
				// el mismo respaldo que ya usa ese bucle cuando la campaña no trae dueño.
				const d = await _gqlGetCampaignDetails(campaignId, 'twitch');
				const canales = _normalizaCanales(d?.user?.dropCampaign?.allow);
				if (canales) _apiCampaignChannels[campaignId] = canales;
				const juego = _gameIdOf(d?.user?.dropCampaign);
				if (juego) _apiCampaignGame[campaignId] = String(juego);
				return canales;
			} catch (e) {
				return null;
			}
		}

		function _abrirModalDeCanales(campaignId, nombreCampaña, urlDirectorio, canales) {
			const { overlay, box } = createModalContainer();
			box.style.padding = '22px 24px';

			const titulo = document.createElement('div');
			titulo.textContent = nombreCampaña || t.participatingChannels;
			Object.assign(titulo.style, { fontSize: '16px', fontWeight: '700', color: colors.text });
			box.appendChild(titulo);

			// El subtitulo solo cuando el titulo es OTRA cosa. Sin nombre de campaña el
			// titulo ya es «Canales participantes», y repetirlo debajo en gris no dice
			// nada: se lee como un fallo de pintado.
			if (nombreCampaña) {
				const sub = document.createElement('div');
				sub.textContent = t.participatingChannels;
				Object.assign(sub.style, { fontSize: '11px', color: colors.gray, margin: '2px 0 12px' });
				box.appendChild(sub);
			} else {
				titulo.style.marginBottom = '12px';
			}

			// La frase que explica la lista va FUERA del contenedor con scroll: es
			// texto fijo sobre lo que viene debajo, no una fila mas. Dentro, se iba
			// hacia arriba en cuanto bajabas por la lista —y con 576 canales eso es
			// enseguida—, asi que quien mas la necesitaba era quien antes la perdia.
			const hint = document.createElement('div');
			hint.textContent = t.participatingChannelsHint;
			Object.assign(hint.style, { fontSize: '12px', color: colors.gray, marginBottom: '10px' });
			box.appendChild(hint);

			const cuerpo = document.createElement('div');
			// El tope de altura es del CUERPO y no de la caja: asi el titulo, esta frase
			// y el pie
			// —donde vive el enlace al directorio— no se van con el scroll de una lista de
			// 576 nombres.
			Object.assign(cuerpo.style, {
				fontSize: '13px', color: colors.gray,
				maxHeight: '46vh', overflowY: 'auto'
			});
			box.appendChild(cuerpo);

			const pie = document.createElement('div');
			Object.assign(pie.style, {
				display: 'flex', justifyContent: 'space-between', alignItems: 'center',
				gap: '12px', marginTop: '16px', flexWrap: 'wrap'
			});
			const enVivo = document.createElement('a');
			enVivo.href = urlDirectorio;
			enVivo.target = '_blank';
			enVivo.rel = 'noopener noreferrer';
			enVivo.textContent = t.whoIsLiveNow;
			Object.assign(enVivo.style, { color: colors.purpleLight, fontSize: '12px' });
			pie.appendChild(enVivo);

			const cerrar = document.createElement('button');
			cerrar.textContent = t.accept || 'OK';
			Object.assign(cerrar.style, {
				padding: '6px 12px', backgroundColor: colors.surface,
				color: colors.purple, border: `1px solid ${colors.purple}`,
				borderRadius: '6px', cursor: 'pointer', fontWeight: '600'
			});
			pie.appendChild(cerrar);
			box.appendChild(pie);

			// EL DIRECTO, SOLO EN CAMPAÑAS ABIERTAS (pedido el 2026-10-05).
			// Más en NOTAS-DEL-CODIGO.md, nota 92.
			const abierta = _apiCampaignStatusById[campaignId] === 'active';
			const filas = _pintarCanalesEn(cuerpo, canales);
			if (!abierta) filas.forEach(f => f.badge.remove());

			// EN DIRECTO, Y OTRA VEZ CADA MINUTO MIENTRAS ESTE ABIERTO. Las filas salen ya,
			// en el orden de la campaña y con «…»; al llegar la respuesta se marcan y se
			// reordenan. El intervalo se para al cerrar, y por si el modal se fuera por
			// otro camino, la propia consulta lo para al ver que ya no esta en el documento.
			let refresco = null;
			const parar = () => { if (refresco) { clearInterval(refresco); refresco = null; } };
			const consultar = (maxEdad) => estadoTwitch(canales.map(c => c.login), maxEdad).then((estados) => {
				if (!overlay.isConnected) { parar(); return; }
				_actualizarFilasDeCanales(cuerpo, filas, _estadoParaLaCampaña(estados, _apiCampaignGame[campaignId]));
			}, () => { /* sin respuesta, las marcas se quedan en «…» */ });
			const cerrarModal = () => { parar(); closeOverlayAnimated(overlay); };

			const detach = attachDismissHandlers(overlay, cerrarModal);
			cerrar.onclick = () => { detach(); cerrarModal(); };

			document.body.appendChild(overlay);
			try { setInertOnBodyChildrenExcept(overlay, true); } catch (e) { /* noop */ }
			requestAnimationFrame(() => {
				overlay.style.opacity = '1';
				box.style.transform = 'translateY(0) scale(1)';
				box.style.opacity = '1';
			});
			setTimeout(() => { cerrar.focus(); }, 100);

			if (!abierta) {
				estadoTwitch(canales.map(c => c.login)).then((estados) => {
					if (!overlay.isConnected) return;
					for (const f of filas) {
						const e = estados[f.c.login];
						if (e && e.avatar && f.img.getAttribute('src') !== e.avatar) f.img.src = e.avatar;
					}
				}, () => { /* sin respuesta, el circulo gris */ });
				return;
			}
			consultar();
			// Con la pestaña oculta no se pide nada: nadie lo esta mirando. Al volver, el
			// siguiente tick lo pone al dia.
			refresco = setInterval(() => { if (!document.hidden) consultar(0); }, LIVE_TTL_MS);
		}

		// Una fila por canal: foto, nombre y la marca de directo. Devuelve las filas con
		// sus piezas para que la respuesta las actualice EN SU SITIO —cambiando el texto
		// de la marca y moviendo la fila— en vez de rehacer la lista: rehacerla cada
		// minuto le quitaria al usuario la fila que tiene debajo del raton.
		function _pintarCanalesEn(cuerpo, canales) {
			const filas = [];
			for (const c of canales) {
				const fila = document.createElement('a');
				fila.href = 'https://www.twitch.tv/' + encodeURIComponent(c.login);
				fila.target = '_blank';
				fila.rel = 'noopener noreferrer';
				fila.setAttribute('data-canal', c.login);
				Object.assign(fila.style, {
					display: 'flex', alignItems: 'center', gap: '10px',
					padding: '7px 4px', fontSize: '14px',
					color: colors.text, textDecoration: 'none',
					borderBottom: `1px solid ${colors.border}`
				});

				// La foto va sobre un circulo gris: es lo que queda si la consulta no
				// contesta o la imagen no carga, en vez del icono de imagen rota.
				// Más en NOTAS-DEL-CODIGO.md, nota 202.
				const avatar = document.createElement('span');
				Object.assign(avatar.style, {
					width: '28px', height: '28px', flex: '0 0 28px', borderRadius: '50%',
					overflow: 'hidden', backgroundColor: colors.border, display: 'inline-block'
				});
				const img = document.createElement('img');
				img.alt = '';
				img.loading = 'lazy';
				img.decoding = 'async';
				Object.assign(img.style, {
					width: '100%', height: '100%', objectFit: 'cover', display: 'block',
					opacity: '0', transition: 'opacity .15s'
				});
				img.addEventListener('load', () => { img.style.opacity = '1'; });
				img.addEventListener('error', () => { img.style.opacity = '0'; });
				avatar.appendChild(img);

				const nombre = document.createElement('span');
				nombre.setAttribute('data-canal-nombre', '');
				nombre.textContent = c.nombre || c.login;
				Object.assign(nombre.style, {
					flex: '1 1 auto', minWidth: '0', overflow: 'hidden',
					textOverflow: 'ellipsis', whiteSpace: 'nowrap'
				});

				const badge = document.createElement('span');
				_pintarMarcaDirecto(badge, null);

				fila.append(avatar, nombre, badge);
				fila.addEventListener('mouseenter', () => { fila.style.color = colors.purpleLight; });
				fila.addEventListener('mouseleave', () => { fila.style.color = colors.text; });
				cuerpo.appendChild(fila);
				filas.push({ c, fila, img, badge });
			}
			return filas;
		}

		function _actualizarFilasDeCanales(cuerpo, filas, estados) {
			for (const f of filas) {
				const e = estados[f.c.login];
				_pintarMarcaDirecto(f.badge, e);
				if (e && e.avatar && f.img.getAttribute('src') !== e.avatar) f.img.src = e.avatar;
			}
			const orden = _ordenarPorDirecto(filas, f => estados[f.c.login], f => f.c.nombre || f.c.login);
			// Mover con appendChild y solo si algo cambio de sitio: mover una fila que ya
			// esta donde toca es una mutacion igual, y hace saltar el scroll en algunos
			// navegadores.
			const actuales = [...cuerpo.children];
			if (orden.some((f, i) => actuales[i] !== f.fila)) {
				const scroll = cuerpo.scrollTop;
				for (const f of orden) cuerpo.appendChild(f.fila);
				cuerpo.scrollTop = scroll;
			}
		}

		// =============================================
		// ¿ESTA EN DIRECTO?
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 93.
		const LIVE_TTL_MS = 60000;
		const LIVE_LOTE = 100;
		const LIVE_QUERY = 'query DropsHighlighterChannelStatus($logins: [String!]) {' +
			' users(logins: $logins) { login profileImageURL(width: 50) stream { id viewersCount game { id } } } }';
		const _estadoCanalTwitch = {}; // login -> { estado: 'live'|'offline'|'unknown', viewers, avatar, t }
		let _avisoGqlDirecto = false;

		// Devuelve { login: estado } para TODOS los logins pedidos. Exportable al panel:
		// no toca el DOM. `maxEdad` 0 obliga a pedirlo de nuevo, que es lo que hace el
		// refresco del minuto: con la cache de un minuto, en cada tick la entrada tendria
		// 59 s y pasaria por fresca, y el modal se refrescaria cada DOS minutos.
		async function estadoTwitch(logins, maxEdad = LIVE_TTL_MS) {
			const unicos = [...new Set(logins.map(l => String(l).toLowerCase()))];
			const ahora = Date.now();
			const faltan = unicos.filter(l => !(_estadoCanalTwitch[l] && ahora - _estadoCanalTwitch[l].t < maxEdad));
			for (let i = 0; i < faltan.length; i += LIVE_LOTE) {
				const lote = faltan.slice(i, i + LIVE_LOTE);
				let users = null;
				try {
					const res = await _gqlRequest([{
						operationName: 'DropsHighlighterChannelStatus',
						query: LIVE_QUERY, variables: { logins: lote }
					}]);
					users = res?.[0]?.data?.users;
					if (!Array.isArray(users) && !_avisoGqlDirecto) {
						_avisoGqlDirecto = true;
						console.warn('[Twitch Drops] La consulta de canales en directo no devolvio datos:', res?.[0]?.errors || res);
					}
				} catch (e) { /* users sigue en null: todo el lote queda desconocido */ }
				const porLogin = {};
				if (Array.isArray(users)) for (const u of users) if (u && u.login) porLogin[u.login.toLowerCase()] = u;
				for (const l of lote) {
					const u = porLogin[l];
					const previo = _estadoCanalTwitch[l];
					_estadoCanalTwitch[l] = u
						? { estado: u.stream ? 'live' : 'offline', viewers: Number(u.stream?.viewersCount) || 0,
							juego: u.stream?.game?.id ? String(u.stream.game.id) : null,
							avatar: u.profileImageURL || '', t: Date.now() }
						// Un fallo no se guarda como fresco (t: 0): el siguiente refresco lo
						// vuelve a pedir. La foto que ya hubiera se conserva.
						: { estado: 'unknown', viewers: 0, avatar: previo?.avatar || '', t: Array.isArray(users) ? Date.now() : 0 };
				}
			}
			const out = {};
			for (const l of unicos) out[l] = _estadoCanalTwitch[l];
			return out;
		}

		// EN DIRECTO CON OTRO JUEGO = «DESCONECTADO».
		// Más en NOTAS-DEL-CODIGO.md, nota 203.
		function _estadoParaLaCampaña(estados, juegoCampaña) {
			if (!juegoCampaña) return estados;
			const out = {};
			for (const [login, e] of Object.entries(estados)) {
				out[login] = (e && e.estado === 'live' && e.juego !== juegoCampaña)
					? Object.assign({}, e, { estado: 'offline', viewers: 0 })
					: e;
			}
			return out;
		}

		// En directo primero, de mas a menos espectadores; despues los que no emiten, por
		// orden alfabetico; y al final lo que no se sabe. `null` (aun sin respuesta)
		// cuenta como desconocido, pero el modal no reordena hasta tener la primera.
		function _ordenarPorDirecto(items, estadoDe, nombreDe) {
			const rango = (e) => !e || e.estado === 'unknown' ? 2 : (e.estado === 'live' ? 0 : 1);
			return items.map((it, i) => ({ it, i, e: estadoDe(it) })).sort((a, b) =>
				rango(a.e) - rango(b.e)
				|| (rango(a.e) === 0 ? b.e.viewers - a.e.viewers : 0)
				|| String(nombreDe(a.it)).localeCompare(String(nombreDe(b.it)), undefined, { sensitivity: 'base' })
				|| a.i - b.i
			).map(x => x.it);
		}

		// La cifra corta del idioma del script («1,2 mil», «1.2K»), la que usa Twitch en
		// sus propias tarjetas; la exacta va en el aviso.
		function _cifraCorta(n) {
			try { return new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(n); }
			catch (e) { return String(n); }
		}
		function _cifraLarga(n) {
			try { return new Intl.NumberFormat(lang).format(n); } catch (e) { return String(n); }
		}

		// La marca. Se escribe SOLO lo que cambia: el modal la repinta cada minuto, y el
		// aviso puede estar arriba —en ese caso el texto vive en el atributo de escondite
		// y no en `title`, asi que se actualiza ahi para no sacar la caja del navegador
		// encima de la nuestra—.
		const LIVE_COLOR = '#9146FF';
		const OFFLINE_COLOR = '#6B6B6B';
		function _pintarMarcaDirecto(b, e) {
			let texto, fondo, color, borde, aviso;
			if (!e) {
				texto = '…'; fondo = 'transparent'; color = colors.gray; borde = colors.border;
				aviso = t.liveTipChecking || i18n.en.liveTipChecking;
			} else if (e.estado === 'live') {
				texto = '● ' + _cifraCorta(e.viewers); fondo = LIVE_COLOR; color = '#ffffff'; borde = LIVE_COLOR;
				aviso = (t.liveTipLive || i18n.en.liveTipLive).replace('{n}', _cifraLarga(e.viewers));
			} else if (e.estado === 'offline') {
				texto = t.liveBadgeOffline || i18n.en.liveBadgeOffline; fondo = OFFLINE_COLOR; color = '#ffffff'; borde = OFFLINE_COLOR;
				aviso = t.liveTipOffline || i18n.en.liveTipOffline;
			} else {
				texto = '?'; fondo = 'transparent'; color = colors.gray; borde = colors.gray;
				aviso = t.liveTipUnknown || i18n.en.liveTipUnknown;
			}
			if (!b.classList.contains('twitch-live-badge')) {
				b.className = 'twitch-live-badge';
				Object.assign(b.style, {
					flex: '0 0 auto', fontSize: '11px', fontWeight: '700', lineHeight: '16px',
					padding: '1px 7px', borderRadius: '9px', whiteSpace: 'nowrap',
					border: '1px solid transparent', cursor: 'default'
				});
			}
			const estado = e ? e.estado : 'pending';
			if (b.getAttribute('data-live') !== estado) b.setAttribute('data-live', estado);
			if (b.textContent !== texto) b.textContent = texto;
			Object.assign(b.style, { backgroundColor: fondo, color, borderColor: borde });
			const donde = b.hasAttribute(TIP_STASH_ATTR) ? TIP_STASH_ATTR : 'title';
			if (b.getAttribute(donde) !== aviso) b.setAttribute(donde, aviso);
		}

		function _startDirLinksObserver() {
			if (_dirObserver) return;
			_dirObserver = new MutationObserver((muts) => {
				if (!_enDrops()) return;
				let hay = false;
				for (const m of muts) {
					for (const n of m.addedNodes) if (_traeEnlaceDeCanales(n)) { hay = true; break; }
					if (hay) break;
				}
				if (!hay) return;
				if (_dirTimer) clearTimeout(_dirTimer);
				_dirTimer = setTimeout(() => _filtrarEnlacesDeCanales(), 300);
			});
			_dirObserver.observe(document.body, { childList: true, subtree: true });
		}

		// =============================================
		// COPIAR EL CODIGO DE UNA OFERTA (pedido el 2026-11-17)
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 94.
		const COPY_CODE_ATTR = 'data-twitch-drops-copiar';
		const COPY_CODE_SEL = '[role="dialog"] .tw-combo-input';
		const COPY_CODE_FEEDBACK_MS = 1800;
		const COPY_CODE_RETRIES = 10;
		const COPY_CODE_RETRY_MS = 300;
		let _copyCodeObserver = null;
		let _copyCodeTimer = null;

		function _ensureCopyCodeStyle() {
			if (document.getElementById('twitch-drops-copy-code-css')) return;
			const st = document.createElement('style');
			st.id = 'twitch-drops-copy-code-css';
			st.textContent =
				'[' + COPY_CODE_ATTR + '] { flex: 0 0 auto; height: 3.2rem; padding: 0 1rem; margin: 0;' +
				' border: 0; border-radius: 0; cursor: pointer; white-space: nowrap;' +
				' font-family: inherit; font-size: var(--font-size-6, 1.4rem); font-weight: var(--font-weight-semibold, 600);' +
				' color: var(--color-text-button-secondary, #efeff1);' +
				' background-color: var(--color-background-button-secondary-default, rgba(83, 83, 95, 0.38)); }' +
				'[' + COPY_CODE_ATTR + ']:hover { background-color: var(--color-background-button-secondary-hover, rgba(83, 83, 95, 0.48)); }' +
				'[' + COPY_CODE_ATTR + ']:active { background-color: var(--color-background-button-secondary-active, rgba(83, 83, 95, 0.55)); }' +
				'[' + COPY_CODE_ATTR + ']:focus-visible { outline: 2px solid var(--color-border-input-focus, #a970ff); outline-offset: -2px; }';
			(document.head || document.documentElement).appendChild(st);
		}

		// El portapapeles de verdad primero; si el navegador no lo deja, el copiar de
		// siempre sobre el propio campo. Si fallan los dos, el codigo se queda
		// SELECCIONADO en el campo, para que copiarlo a mano sea un atajo de teclado.
		async function _copiarCodigo(texto, campo) {
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					await navigator.clipboard.writeText(texto);
					return true;
				}
			} catch (e) { /* cae al de siempre */ }
			try {
				campo.focus();
				campo.select();
				const ok = document.execCommand('copy');
				if (ok) campo.setSelectionRange(0, 0);
				return !!ok;
			} catch (e) {
				return false;
			}
		}

		function _botonCopiarCodigo(campo) {
			const b = document.createElement('button');
			b.type = 'button';
			b.setAttribute(COPY_CODE_ATTR, '1');
			b.textContent = t.copyCode || i18n.en.copyCode;
			let vuelta = null;
			b.addEventListener('click', async (e) => {
				// El modal es de React: que el clic no le llegue como si fuera suyo.
				e.preventDefault();
				e.stopPropagation();
				// El valor se lee AHORA y no al crear el boton: es el que hay en pantalla.
				const codigo = (campo.value || '').trim();
				if (!codigo) return;
				const ok = await _copiarCodigo(codigo, campo);
				b.textContent = ok ? (t.copyCodeDone || i18n.en.copyCodeDone)
								   : (t.copyCodeFailed || i18n.en.copyCodeFailed);
				b.setAttribute('data-copiado', ok ? '1' : '0');
				if (vuelta) clearTimeout(vuelta);
				vuelta = setTimeout(() => {
					b.textContent = t.copyCode || i18n.en.copyCode;
					b.removeAttribute('data-copiado');
				}, COPY_CODE_FEEDBACK_MS);
			});
			return b;
		}

		// Pone el «Copiar» en cada modal de oferta que tenga codigo. Devuelve si quedo
		// alguno con el campo todavia vacio, para volver a mirar.
		function _ponerBotonesDeCopiar() {
			let pendientes = false;
			for (const combo of document.querySelectorAll(COPY_CODE_SEL)) {
				if (combo.querySelector('[' + COPY_CODE_ATTR + ']')) continue;
				const campo = combo.querySelector('input[readonly]');
				const canjear = Array.from(combo.querySelectorAll('button'))
					.find(b => !b.hasAttribute(COPY_CODE_ATTR));
				if (!campo || !canjear) continue;
				if (!(campo.value || '').trim()) { pendientes = true; continue; }
				// Delante del hijo del combo que contiene «Canjear» (su envoltorio), para
				// quedar entre el campo y el boton.
				const ancla = Array.from(combo.children).find(c => c.contains(canjear));
				if (!ancla) continue;
				_ensureCopyCodeStyle();
				combo.insertBefore(_botonCopiarCodigo(campo), ancla);
			}
			return pendientes;
		}

		function _revisarCopiarCodigo(intento = 0) {
			if (_copyCodeTimer) { clearTimeout(_copyCodeTimer); _copyCodeTimer = null; }
			const pendientes = _ponerBotonesDeCopiar();
			if (pendientes && intento < COPY_CODE_RETRIES) {
				_copyCodeTimer = setTimeout(() => _revisarCopiarCodigo(intento + 1), COPY_CODE_RETRY_MS);
			}
		}

		function _startCopiarCodigo() {
			if (_copyCodeObserver) return;
			_revisarCopiarCodigo();
			_copyCodeObserver = new MutationObserver((muts) => {
				// Fuera de drops un dialogo con campo de solo lectura no es una oferta.
				if (!_enDrops()) return;
				// Solo cuando entra un dialogo o algo dentro de uno: el resto de la
				// pagina repinta mucho y no tiene nada que copiar.
				let hay = false;
				for (const m of muts) {
					for (const n of m.addedNodes) {
						if (n.nodeType !== 1) continue;
						if (n.matches('.tw-combo-input') || n.querySelector('.tw-combo-input') ||
							n.closest('[role="dialog"]')) { hay = true; break; }
					}
					if (hay) break;
				}
				if (hay) _revisarCopiarCodigo();
			});
			_copyCodeObserver.observe(document.body, { childList: true, subtree: true });
		}

		// LA CAMPAÑA QUE CERRO SIN QUE LLEGARAS A TIEMPO…
		// Más en NOTAS-DEL-CODIGO.md, nota 95.
		const _estadoPreguntado = new Set();

		async function _preguntarEstadoDeCampaña(id) {
			if (!id || _estadoPreguntado.has(id)) return;
			_estadoPreguntado.add(id);
			let c = null;
			try {
				// `channelLogin` va al respaldo de siempre: la campaña se busca por su
				// dropID y ese parametro solo da contexto (ver _gqlGetCampaigns).
				const d = await _gqlGetCampaignDetails(id, 'twitch');
				c = d?.user?.dropCampaign || null;
			} catch (e) { /* sin respuesta no se opina */ }
			if (!c) {
				console.warn('[Twitch Drops] la campaña', id, 'no esta en el panel y su detalle'
					+ ' no respondio: se queda a la vista.');
				return;
			}
			if (!c.status && !c.endAt) {
				console.warn('[Twitch Drops] el detalle de', c.name || id, 'llega sin status ni'
					+ ' endAt: no se puede saber si cerro, se queda a la vista.');
				return;
			}
			const estado = _campaignStatus(c);
			console.log('[Twitch Drops] campaña fuera del panel:', c.name || id, '->', estado,
				'| status:', c.status || '(no viene)', '| endAt:', c.endAt || '(no viene)');
			_apiCampaignStatusById[id] = estado;
			// El barrido ya paso: se repite para que la respuesta surta efecto ahora y no
			// en la siguiente vuelta, que puede no haberla. El guardia de arriba impide
			// que esto se llame a si mismo en bucle.
			_esconderCampañasCaducadas();
		}

		function _esconderCampañasCaducadas() {
			if (!location.pathname.includes('/inventory')) return 0;
			if (!cleanExpiredInventoryFlag) return 0;
			let hechas = 0;
			const vistos = new Set();
			for (const img of _inventoryImages()) {
				const container = _inventoryContainerOf(img);
				if (!container || vistos.has(container)) continue;
				vistos.add(container);
				if (container.getAttribute(HIDDEN_ATTR) === '1') continue;
				if (!_esBloqueDeCampaña(container)) continue;
				if (!_campañaCaducada(container)) {
					// Que no conste cerrada tiene DOS motivos que no son lo mismo: que
					// este abierta —y entonces no hay nada que hacer— o que el indice no
					// sepa nada de ella. Solo el segundo se pregunta.
					const id = _idDeCampañaDelBloque(container);
					if (_apiDataReady && id && !(id in _apiCampaignStatusById)) {
						_preguntarEstadoDeCampaña(id);
					}
					continue;
				}
				// Ni un boton de reclamar ni un «Conectar» de lo ya ganado (ver
				// _enlacesDeConectarEn): las dos cosas son un premio que aun te espera.
				if (_quedaPorCobrarEn(container)) continue;
				_hideInventoryNode(container, 'caducada');
				hechas++;
			}
			return hechas;
		}

		function cleanInventory(type = "expired") {
			// EL MODO SE LEE EN CADA VUELTA, no se fija al arrancar.
			// Más en NOTAS-DEL-CODIGO.md, nota 204.
			const modo = () => (!_enDrops() || (type === "expired" && !cleanExpiredInventoryFlag)) ? "" : type;
			let attempts = 0;
			const maxAttempts = 10;
			const interval = 500;
			const aToRemoveAdded = [];

			// El icono X de "Cerrar" del popover de notificaciones usa EXACTAMENTE el mismo
			// path SVG que el boton "eliminar" de cada notificacion individual
			// (persistent-notification__delete).
			// Más en NOTAS-DEL-CODIGO.md, nota 205.
			const CLOSE_X_PATH = "M6.414 5 5 6.414l5.588 5.588L5 17.59l1.414 1.414 5.588-5.588 5.588 5.588 1.414-1.414-5.588-5.588 5.588-5.588L17.59 5l-5.588 5.588L6.414 5Z";

			const checkNotifications = function (dropTextArrayVar) {
				if (dropTextArrayVar.length === 0) return;
				const path_noti = document.querySelector(`path[d="${NOTIFICATION_SVG_PATH}"]`);
				const openNotifBtn = path_noti?.closest('button');
				if (!openNotifBtn) return;
				openNotifBtn.click();

				setTimeout(() => {
					// El popover de notificaciones es [data-test-selector="center-window__balloon"]
					// (ancla estable e independiente del idioma).
					// Más en NOTAS-DEL-CODIGO.md, nota 206.
					const findCloseBtn = () => {
						const balloon = document.querySelector('[data-test-selector="center-window__balloon"]');
						if (!balloon || !document.body.contains(balloon)) return null;
						const header = balloon.querySelector('.tw-popover-header') || balloon;
						for (const p of header.querySelectorAll(`path[d="${CLOSE_X_PATH}"]`)) {
							const btn = p.closest('button');
							if (btn && !btn.closest('.persistent-notification')) return btn;
						}
						return header.querySelector('button[aria-label="Cerrar"], button[aria-label="Close"]');
					};

					const closePanel = () => {
						let tries = 0;
						const tryClose = () => {
							const btn = findCloseBtn();
							if (btn) { btn.click(); return; }
							if (++tries < 5) { setTimeout(tryClose, 300); return; }
							// Fallback: si el popover sigue abierto pero no hallamos su X,
							// re-clic en la campana para alternar el cierre.
							if (document.querySelector('[data-test-selector="center-window__balloon"]')) openNotifBtn.click();
						};
						tryClose();
					};

					// Filtramos primero las que realmente vamos a borrar, asi el cierre se agenda
					// tras la ultima borrada de verdad (no condicionado a que la ultima del DOM
					// coincida con la keyword ni tenga boton de borrado).
					// Más en NOTAS-DEL-CODIGO.md, nota 207.
					const esDeCodigo = (n) => {
						if (!_codeRewards.length) return false;
						const texto = _fold((n.innerText || n.textContent || '').toLowerCase());
						for (const c of _codeRewards) {
							if (c.nombre && texto.includes(c.nombre)) return true;
							if (c.asset && n.querySelector(`img[src*="${c.asset}"]`)) return true;
						}
						return false;
					};
					const toDelete = Array.from(document.querySelectorAll('.persistent-notification')).filter((n) => {
						if (!n.querySelector('button[data-test-selector="persistent-notification__delete"]')) return false;
						if (esDeCodigo(n)) {
							console.log('[Twitch Drops] se barre un aviso de drop de codigo:',
								(n.innerText || n.textContent || '').trim().slice(0, 120));
							return true;
						}
						// El aviso de emote o emblema concedido NO dice «drop» en
						// ningun idioma —«¡Recibiste el emote "Bop2bop Emote"!»—, asi
						// que por texto se quedaba siempre. Su enlace si lleva un
						// marcador de Twitch, que no se traduce.
						if (n.querySelector(`a[href*="${EARNED_REWARD_NOTIF_MARK}"]`)) return true;
						const body = n.querySelector('.persistent-notification__body');
						if (!body) return false;
						// textContent de respaldo: `innerText` es propiedad del renderizado
						// y no existe fuera de un navegador de verdad. Sin esto, este
						// filtro no se puede ejercitar en ninguna prueba.
						const notifText = (body.innerText || body.textContent || '').toLowerCase();
						return !!notifText && dropTextArrayVar.some(d => notifText.includes(d));
					});

					if (toDelete.length === 0) {
						setTimeout(closePanel, 1000);
						return;
					}

					toDelete.forEach((n, i) => {
						const deleteBtn = n.querySelector('button[data-test-selector="persistent-notification__delete"]');
						setTimeout(() => {
							deleteBtn.click();
							if (i === toDelete.length - 1) setTimeout(closePanel, 1000);
						}, 500 + i * 150);
					});
				}, 1000);
			};

			// Al auto-reclamar drops, Twitch muestra un banner "Drop reclamado" con un boton de
			// cerrar (aria-label "Descartar mensaje", localizado) que usa el mismo icono X que
			// el resto (CLOSE_X_PATH).
			// Más en NOTAS-DEL-CODIGO.md, nota 96.
			const ALERT_BANNER_SELECTOR = '.tw-alert-banner, [role="alert"]';
			const dismissClaimedBanners = function () {
				document.querySelectorAll(`path[d="${CLOSE_X_PATH}"]`).forEach((p) => {
					const btn = p.closest('button[aria-label]');
					if (!btn) return;
					if (btn.closest('.persistent-notification')) return;
					if (btn.closest('[data-test-selector="center-window__balloon"]')) return;
					const banner = btn.closest(ALERT_BANNER_SELECTOR);
					if (!banner) return;
					if (!(banner.innerText || '').toLowerCase().includes('drop')) return;
					btn.click();
				});
			};

			if (type === "expired") {
				// Ya no espera al historial: esa espera (1.3.20) existia para no borrar
				// por una carrera el aviso de un codigo, y esos avisos vuelven a borrarse
				// (ver esDeCodigo). Sin el historial, el barrido solo pierde el rastro en
				// consola de cual era de codigo.
				setTimeout(() => {
					if (modo() === "expired") checkNotifications(['drop']);
				}, 2000);
				// El banner aparece de forma asincrona tras reclamar; reintentar unas veces.
				[3000, 6000, 9000].forEach((ms) => setTimeout(() => {
					if (modo() === "expired") dismissClaimedBanners();
				}, ms));
			}

			// LA ✕ DE CADA CAMPAÑA, y el re-escondido de las que ya se descartaron con ella.
			// Más en NOTAS-DEL-CODIGO.md, nota 208.
			const ponerEquis = function (container) {
				const linkElement = container.querySelector(SEL_CAMP_LINK);
				if (!linkElement) return;
				const dropIDMatch = (linkElement.getAttribute('href') || '').match(/dropID=([^&]+)/);
				if (!dropIDMatch) return;
				const dropID = dropIDMatch[1];
				// El enlace que compone el boton de compartir (_shareUrlFor) se construye
				// a mano, y la RUTA es lo unico de el que no se pudo verificar en el
				// codigo. Este es el unico sitio donde Twitch nos enseña uno de verdad: se
				// vuelca el primero y se calla, que si no son uno por drop.
				if (!_realDropHrefLogged) {
					_realDropHrefLogged = true;
					console.log('[Twitch Drops] enlace real de campaña (para comprobar _shareUrlFor):', linkElement.href);
				}
				if (aToRemoveAdded.includes(dropID)) return;
				aToRemoveAdded.push(dropID);
				if (deletedInventoryDrops.includes(dropID)) {
					_hideInventoryNode(container, 'descartada');
					return;
				}
				const newLink = document.createElement('a');
				newLink.textContent = t.removeIcon || '❌';
				newLink.href = '#';
				newLink.style.marginLeft = '10px';
				newLink.style.color = colors.purple;
				newLink.title = t.removeInventory;
				newLink.dataset.dropOwnTip = '1';
				// Va DENTRO del <p> del nombre de la campaña, asi que quien lea ese nombre
				// tiene que saltarselo: ver _nombreDeSuCampaña.
				newLink.dataset.dropRemove = '1';
				newLink.onclick = (e) => {
					e.preventDefault();
					// El descarte se apunta ANTES de esconder: `_sigueCuadrando` pregunta
					// por la lista para decidir si ese nodo sigue mereciendo estar
					// escondido, y un repaso que cayera entremedias lo devolveria a la vista.
					deletedInventoryDrops.push(dropID);
					setInventoryDeletedKeys(deletedInventoryDrops);
					_hideInventoryNode(container, 'descartada');
				};
				if (!linkElement.dataset.buttonAdded) {
					linkElement.dataset.buttonAdded = "true";
					linkElement.parentNode.insertBefore(newLink, linkElement.nextSibling);
				}
			};

			// El repaso de lo escondido va ANTES que nada y en cada vuelta: si algo se
			// escondio mal en la vuelta anterior, esta lo devuelve. Y el observador se
			// queda puesto para cuando el barrido ya no este.
			_vigilarEscondidos();
			const checker = setInterval(() => {
				attempts++;
				const type = modo();
				_revalidarEscondidos();
				_esconderCampañasCaducadas();
				const imgs = _inventoryImages();
				if (imgs.length > 0) {
					const toRemove = [];
					imgs.forEach(function (img) {
						const firstParentDiv = img.closest("div");
						if (!firstParentDiv) return;
						const secondParentDiv = firstParentDiv.parentElement;
						if (!secondParentDiv) return;
						const hasP = secondParentDiv.querySelector("p") !== null;

						if ((type === "expired" && hasP) || (type === "active" && !hasP)) {
							const container = _inventoryContainerOf(img);
							if (container) {
								// La ✕ tambien por este camino: ver ponerEquis.
								ponerEquis(container);
								const notificationPath = container.querySelector(`path[d="${NOTIFICATION_SVG_PATH}"]`);
								if (!notificationPath && _esBloqueDeCampaña(container)) {
									// UNA CAMPAÑA COMPLETAMENTE RECLAMADA NO SE TOCA: ni el
									// bloque ni sus baldosas.
									// Más en NOTAS-DEL-CODIGO.md, nota 97.
									if (!_algoEnCurso(container)) return;
									if (type === "active") {
										toRemove.push({ el: container, porque: 'campaña' });
									} else {
										// Y en «cerrados/completados» se va la BALDOSA ya
										// cobrada, no el bloque: lo que estorba de una
										// campaña a medias es lo que ya tienes, y lo que
										// se viene a ver es lo que falta.
										const baldosa = _inventoryTileOf(img);
										// Y la ganada que pide «Conectar» tampoco: no
										// esta cobrada (ver _enlacesDeConectarEn).
										if (baldosa && !_algoEnCurso(baldosa)
											&& _enlacesDeConectarEn(baldosa).length === 0) {
											toRemove.push({ el: baldosa, porque: 'baldosa' });
										}
									}
								}
							}
						} else {
							const container = _inventoryContainerOf(img);
							if (container) {
								ponerEquis(container);
								// Per-tier tooltip + click-to-modal.
								// Más en NOTAS-DEL-CODIGO.md, nota 209.
								if (!hasP) {
									const cardWrapper = _findPerCardWrapper(img);
									if (cardWrapper && document.body.contains(cardWrapper)) {
										const cardDropID = _findDropIDByCardName(cardWrapper);
										attachDropTooltipAndModal(cardWrapper, cardDropID);
									}
								}
								// LA REJILLA DE RECLAMADOS NO SE TOCA.
								// Más en NOTAS-DEL-CODIGO.md, nota 98.
								const images = (_esBloqueDeCampaña(container) && _algoEnCurso(container))
									? container.querySelectorAll("img.inventory-drop-image")
									: [];
								images.forEach((im) => {
									if (im.classList.contains('inventory-opacity-2')) return;
									const imgToRemove = _inventoryTileOf(im);
									// Y LA QUE TIENE UNA BARRA A MEDIAS NO SE ESCONDE, tenga la
									// clase o no.
									// Más en NOTAS-DEL-CODIGO.md, nota 99.
									if (imgToRemove && _algoEnCurso(imgToRemove)) return;
									// Ni la ganada que pide «Conectar» (ver _enlacesDeConectarEn).
									if (imgToRemove && _enlacesDeConectarEn(imgToRemove).length > 0) return;
									if (imgToRemove && type === "expired") {
										const notificationPath = imgToRemove.querySelector(`path[d="${NOTIFICATION_SVG_PATH}"]`);
										if (!notificationPath) {
											toRemove.push({ el: imgToRemove, porque: 'baldosa' });
										}
									}
								});
								// AQUI VIVIA «SI NO QUEDA NADA A LA VISTA, SE VA EL BLOQUE
								// ENTERO», y se retiro el 2026-09-17 a peticion del usuario.
								// Más en NOTAS-DEL-CODIGO.md, nota 100.
								const buttons = _botonesDeReclamarEn(container);
								if (type === "expired") {
									if (buttons.length > 0) {
										buttons.forEach((btn, i) => {
											if (!btn.dataset.buttonClicked) {
												btn.dataset.buttonClicked = "true";
												// Y si la casilla se quito entre medias, no se
												// pulsa y se le quita la marca: volver a ponerla
												// tiene que poder reclamarlo.
												setTimeout(() => {
													if (modo() === "expired") btn.click();
													else delete btn.dataset.buttonClicked;
												}, i * 150);
											}
										});
									}
								}
							}
						}
					});
					toRemove.forEach(function (x) {
						_hideInventoryNode(x.el, x.porque);
					});
				}
				if (attempts >= maxAttempts) clearInterval(checker);
			}, interval);
		}

		// =============================================
		// CICLO DE VIDA / INICIALIZACION
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 101.

		function waitForDropsFunction() {
			const path = location.pathname;
			const isCampaigns = path.includes("/campaigns");
			const isInventory = path.includes("/inventory");
			actualPath = isCampaigns ? "/drops/campaigns" : isInventory ? "/drops/inventory" : path;

			// Build the floating panel
			const resultsContainer = buildPanel();

			// Va en las DOS paginas de drops y antes de cualquier rama: el enlace de
			// canales participantes sale en el inventario y en las campañas, y la
			// funcion no depende de cual sea —pregunta por el enlace, no por la URL—.
			_filtrarEnlacesDeCanales();
			_startDirLinksObserver();
			// El «Copiar» de los modales de oferta con codigo. Visto desde el inventario;
			// va en las dos paginas porque pregunta por el modal y no por la URL.
			_startCopiarCodigo();

			if (isInventory) {
				// ---------------------------------------------
				// AQUI YA NO SE CAMBIA DE PESTAÑA
				// ---------------------------------------------
				// Más en NOTAS-DEL-CODIGO.md, nota 102.
				cleanInventory(cleanExpiredInventoryFlag ? 'expired' : '');
				// Un primer pintado con lo que haya. Si la API todavia no llego se
				// queda el aviso de carga y repinta _refreshPanelAfterLateData.
				_rerenderPanes();
				return;
			}

			_startDropsPolling();
		}

		// =============================================
		// LAS FILAS QUE SE MONTAN DESPUES DEL PRIMER ESCANEO
		// =============================================
		// Más en NOTAS-DEL-CODIGO.md, nota 103.
		const ROWS_DEBOUNCE_MS = 400;
		let _rowsObserver = null;
		let _rowsTimer = null;

		function _traeFila(n) {
			if (!n || n.nodeType !== 1) return false;
			return !!(n.matches && n.matches('div.accordion-header')) ||
				   !!(n.querySelector && n.querySelector('div.accordion-header'));
		}

		function _startRowsObserver() {
			if (_rowsObserver) return;
			_rowsObserver = new MutationObserver((muts) => {
				// Los observers se arrancan una vez y siguen puestos al salir de drops, pero
				// fuera no trabajan: en un canal el chat muta sin parar.
				if (!_enDrops()) return;
				let filas = false;
				for (const m of muts) {
					for (const n of m.addedNodes) if (_traeFila(n)) { filas = true; break; }
					if (!filas) for (const n of m.removedNodes) if (_traeFila(n)) { filas = true; break; }
					if (filas) break;
				}
				if (!filas) return;
				if (_rowsTimer) clearTimeout(_rowsTimer);
				_rowsTimer = setTimeout(() => {
					_rowsTimer = null;
					try {
						highlightAndLinkDrops();
						_updateAllCardsWithDropNames();
					} catch (e) {
						console.warn('[Twitch Drops] Fallo al re-escanear las filas nuevas', e);
					}
					// Lo que ese escaneo acabe de generar no cuenta como fila nueva. El
					// callback es asincrono, asi que sus mutaciones ya estan en la cola.
					if (_rowsObserver) _rowsObserver.takeRecords();
				}, ROWS_DEBOUNCE_MS);
			});
			_rowsObserver.observe(document.body, { childList: true, subtree: true });
		}

		function _startDropsPolling() {
			_startRowsObserver();
			let attempts = 0;
			const maxAttempts = 10;
			let waitForDrops = setInterval(() => {
				let found = 0;
				const seenTitlesLocal = new Set();

				document.querySelectorAll("div.accordion-header").forEach((header) => {
					const titleP = header.querySelector("p");
					if (!titleP) return;
					// EL SONDEO TIENE QUE MIRAR LO MISMO QUE EL ESCANEO, y miraba menos:
					// Más en NOTAS-DEL-CODIGO.md, nota 104.
					const artImg = header.querySelector('img.partner-thumbnail, img.tw-image, img');
					const text = (Array.from(header.querySelectorAll('p'))
						.map(p => p.textContent).join(' ') + ' ' +
						(artImg && artImg.alt ? artImg.alt : '')).trim().toLowerCase();
					if (!_matchesKeywords(text)) return;
					if (seenTitlesLocal.has(text)) return;
					seenTitlesLocal.add(text);
					found++;
				});

				if (found >= 1) {
					clearInterval(waitForDrops);
					highlightAndLinkDrops();
					// Inject drop names from API into rendered cards
					_updateAllCardsWithDropNames();
				} else {
					attempts++;
					if (attempts >= maxAttempts) {
						clearInterval(waitForDrops);
						// Aqui se pintaban tres textos —"Buscando...", "sin resultados"…
						// Más en NOTAS-DEL-CODIGO.md, nota 105.
						_rerenderPanes();
					}
				}
			}, 500);
		}

		// =============================================
		// URL CHANGE OBSERVER (SPA navigation)
		// =============================================

		// Se fue con el recorrido el pestillo `skipNextUrlChange`: existia solo para
		// que los dos saltos que daba el script (a campañas y de vuelta) no se
		// confundieran con una navegacion tuya. Ya no hay saltos propios, asi que todo
		// cambio de URL que llega aqui lo pediste tu.
		let actualPath = "";

		function onUrlChange(callback) {
			const pushState = history.pushState;
			const replaceState = history.replaceState;

			history.pushState = function () {
				pushState.apply(history, arguments);
				callback();
			};
			history.replaceState = function () {
				replaceState.apply(history, arguments);
				callback();
			};

			window.addEventListener("popstate", callback);
		}

		// ¿ESTAMOS EN LAS PAGINAS DE DROPS? El @match solo carga el script en /drops/*, pero
		// Twitch es una SPA: un canal de la barra lateral se abre sin recargar y el script
		// sigue vivo en el directo. Todo lo que actua sobre la pagina —el panel, el barrido
		// de la campana, los clics que se interceptan, la recarga— pregunta esto antes.
		function _enDrops() {
			return location.pathname.startsWith('/drops/');
		}

		// FUERA DE DROPS NO QUEDA NADA A LA VISTA: ni el panel, que tapaba el chat, ni el
		// pitido de avisos. Al volver, waitForDropsFunction lo repone todo.
		function _salirDeDrops() {
			const panel = document.getElementById('twitch-drops-panel');
			if (panel) panel.remove();
			stopNotificationSound();
			_hideTip();
		}

		onUrlChange(() => {
			const newPath = location.pathname;
			// Un viaje de reclamo solo va al inventario. Cualquier otra ruta en medio es
			// que navegaste tu, y entonces no se te devuelve a campañas (la vuelta propia
			// ya cerro el viaje antes de pulsar la pestaña).
			if (_viaje && !newPath.startsWith('/drops/inventory')) _terminarViaje();
			if (newPath !== actualPath) {
				const veniaDeFuera = !actualPath.startsWith('/drops/');
				actualPath = newPath;
				// EL REPARTO VA POR LO QUE ES LA RUTA, NO POR DESCARTE. El `else` de antes
				// daba por hecho «inventario», y un canal abierto desde la barra lateral
				// corria ahi el barrido del inventario: a los 2 s abria el centro de
				// notificaciones de Twitch encima del directo.
				if (!_enDrops()) {
					_salirDeDrops();
				} else if (newPath.startsWith("/drops/campaigns") || veniaDeFuera) {
					// De vuelta desde otra pagina el panel no existe: waitForDropsFunction
					// lo construye, tambien en el inventario.
					waitForDropsFunction();
				} else if (newPath.startsWith("/drops/inventory")) {
					cleanInventory(cleanExpiredInventoryFlag ? 'expired' : '');
					// La navegacion de SPA no vuelve a pasar por waitForDropsFunction en
					// esta rama, asi que el repintado del inventario se quedaria con el
					// enlace de Twitch hasta la siguiente mutacion.
					_filtrarEnlacesDeCanales();
				}
			}
		});

		// Observe theme changes (Twitch toggles data-color-theme on <html>)
		const _themeObserver = new MutationObserver(() => {
			const nowDark = isDarkTheme();
			if (nowDark !== _isDark) {
				_isDark = nowDark;
				colors = _isDark ? {
					purple: "#9147ff", purpleLight: "#bf94ff", purpleDark: "#772ce8",
					green: "#00c274", red: "#ff4d4d", gray: "#adadb8", orange: "#ff9900",
					bg: "#0e0e10", text: "#efeff1", surface: "#18181b", border: "#2f2f35"
				} : {
					purple: "#9147ff", purpleLight: "#6441a5", purpleDark: "#772ce8",
					green: "#00a67e", red: "#d92f2f", gray: "#53535f", orange: "#cc7a00",
					bg: "#ffffff", text: "#0e0e10", surface: "#f7f7f8", border: "#dad8de"
				};
				// Fuera de drops no hay panel que repintar: los colores ya quedan puestos
				// para cuando vuelvas.
				if (!_enDrops()) return;
				// Rebuild panel with new colors
				const resultsContainer = buildPanel();
				if (active.length || expired.length) {
					renderResults(resultsContainer, active, expired);
					renderNotificationsTab();
					// Re-inject drop names into new cards
					_updateAllCardsWithDropNames();
				}
			}
		});
		_themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-color-theme', 'data-theme'] });

		// Start
		_reanudarViaje();
		waitForDropsFunction();

		// Auto-refresh every 15 minutes
		// Solo en drops —fuera, recargar era cortar el directo que estuvieras viendo— y sin
		// pisar un dialogo abierto: el de keywords perdia lo escrito y el de «Reclamar oferta»
		// el codigo. Con uno delante se vuelve a mirar cada 30 s hasta que se cierre.
		const RECARGA_MS = 15 * 60 * 1000;
		const RECARGA_REINTENTO_MS = 30 * 1000;
		function _hayDialogoAbierto() {
			for (const d of document.querySelectorAll('[role="dialog"], .' + MODAL_CLASS)) {
				// Uno montado y escondido no cuenta: no hay nada que perder en el.
				if (d.closest('[hidden], [aria-hidden="true"]')) continue;
				const cs = getComputedStyle(d);
				if (cs.display === 'none' || cs.visibility === 'hidden') continue;
				return true;
			}
			return false;
		}
		function _programarRecarga(ms) {
			setTimeout(() => {
				if (!_enDrops()) { _programarRecarga(RECARGA_MS); return; }
				if (_hayDialogoAbierto()) { _programarRecarga(RECARGA_REINTENTO_MS); return; }
				location.reload();
			}, ms);
		}
		_programarRecarga(RECARGA_MS);
	});
})();
