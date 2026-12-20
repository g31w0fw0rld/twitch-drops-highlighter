# Notas del código de twitch-drops-highlighter

Estos son los comentarios largos del script: el porqué de cada decisión, con lo que se midió y la fecha.
Vivían dentro del `.user.js` hasta la 1.3.40, cuando el fichero se acercó al límite de OpenUserJS, que no
acepta un script de más de 1 MiB (1.048.576 bytes). En el código queda la primera frase de cada uno y una
línea «Más en NOTAS-DEL-CODIGO.md, nota N»; aquí está el comentario entero, tal cual estaba.

Cada nota dice junto a qué línea de código va, para encontrarla aunque cambien los números de línea.
Los comentarios cortos siguen en el script.

El 2026-12-14 vino la segunda tanda, la misma que en Kick: con los catorce idiomas que entraron el
2026-12-13 (de 16 a 30) el script pesaba 907 KB, y las notas 107 en adelante son los comentarios que
aún tenían cinco líneas o más. Los títulos de sección (raya, título, raya) se quedan en el código y
se mueve lo que va debajo. En el mismo cambio la sangría del script pasó de cuatro espacios a un
tabulador, que ahorró otros 104 KB sin quitar nada.

## Nota 1

Junto a: `` let _onDropClaimed = null; // lo pone el script cuando ya puede releer el inventario ``

```text
EL RECLAMO, VISTO PASAR. El inventario se pedia UNA vez, al cargar, y de esa
respuesta cuelga todo lo que dice «reclamado» —el ✓ del panel, el 🎁 de lo
ganado sin recoger, el «te faltan», los filtros—. Asi que al reclamar, a mano o
con la casilla, el badge se quedaba en 🎁 hasta recargar la pagina, mientras que
en Kick pasaba a ✓ en segundos: alli la propia pagina vuelve a pedir
/drops/progress tras reclamar y el interceptor lo lee. Este interceptor, en
cambio, no lee ninguna respuesta —solo toma las cabeceras—, y no esta visto si
la pagina de Twitch vuelve a pedir `Inventory` al reclamar ni con que hash. Asi
que no se lee de paso: se pide.

La señal buena es la respuesta de la mutacion —para entonces Twitch ya lo ha
apuntado—, y se reconoce por su `operationName`. El nombre que se espera es
`DropsPage_ClaimDropRewards`, pero NO esta visto en ningun volcado de este repo,
asi que la regex acepta cualquier operacion con Claim…Drop en el nombre y,
ademas, el clic en el boton de reclamar programa la misma relectura con mas
margen (ver _programarReleerInventario). Si el nombre no casa, el ✓ llega igual,
solo que unos segundos mas tarde. Casar de mas cuesta una consulta de
inventario, nada mas: es de solo lectura.

El body es un string JSON (asi lo manda Twitch, igual que _gqlRequest). Si
llegara como otra cosa, simplemente no casa y queda el respaldo del clic.
```

## Nota 2

Junto a: `` function _fold(s) { ``

```text
---------------------------------------------
Comparacion sin acentos
---------------------------------------------
El mismo nombre se escribe con tilde y sin ella segun quien lo teclee: la
fila de la pagina dice «Pokémon» y la entrada de la API «Pokemon». Con la
keyword `pokemon` eso marcaba unas campañas y no otras, sin nada visible
que lo explicara. Se compara sin diacriticos por el mismo motivo por el que
se compara en minusculas: la tilde es ortografia del titulo, no parte de lo
que el usuario quiso filtrar.

Y no solo el filtro: el MISMO criterio rige el cruce entre la pagina y la API
—titulos, alias, marcas, encabezados de seccion, nombres de recompensa—, que
es donde una tilde de diferencia no deja de marcar una campaña sino que la
pierde: la tarjeta no encuentra su entrada, la deduplicacion no la reconoce y
la misma campaña sale dos veces, o el aviso no encuentra su campaña. Un cruce
que compare con mas rigor que el filtro es un cruce que falla justo donde el
filtro acerto.

Solo TILDES DE VOCALES. La ñ no se toca: 'ñ' y 'n' son letras distintas y
verlas casar seria raro, mientras que «Pokemon»/«Pokémon» son la misma palabra
mal copiada. Se consigue borrando la marca solo cuando cuelga de una vocal.

NFD separa cada letra de su tilde y el rango U+0300-U+036F son las tildes ya
sueltas, asi que 'é' queda en 'e'. Y se RECOMPONE al salir (NFC) para que lo
devuelto sea la cadena de entrada menos las tildes de vocales y nada mas: la ñ
vuelve a ser un solo caracter y el hangul y el CJK salen intactos. Sin ese
segundo paso el texto seguia descompuesto y CRECIA —'한' pasa a tres jamo—, lo
que le daba ventaja a un titulo coreano en la puntuacion por longitud de
_titleScore. De paso, una cadena que llegue ya descompuesta casa con la misma
cadena compuesta, que antes no casaba.

Se aplica SOLO al comparar, nunca al guardar ni al enseñar: la keyword se
sigue almacenando tal como se escribio, el chip de la tarjeta la devuelve con
su tilde y los titulos se pintan como los escribe cada fuente. Los datos que
se PERSISTEN quedan fuera a proposito (buildDataSnapshot, _domTitleByGameId):
doblarlos cambiaria cadenas ya guardadas y el primer arranque tras actualizar
veria «cambios» donde no hay ninguno.
```

## Nota 3

Junto a: `` const NOTIF_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000; ``

```text
---------------------------------------------
Poda del almacenamiento local
---------------------------------------------
Ni el historial de notificaciones ni la lista de inventario descartado
tenian tope. Una campaña que expiraba dejaba su entrada para siempre
(el chequeo de cambios solo hace "continue" cuando ya no quedan drops),
y las claves descartadas solo se borraban con los botones de reinicio.
Ahora se acotan al leer y al escribir, asi que el limite se aplica siempre.
Y es lo UNICO que las acota sin que tu lo pidas: antes habia ademas un
vaciado por cambio de @version —de golpe, y solo si habia release—, que se
quito por borrar avisos sin verlos. A mano esta «Restablecer alertas y ocultos».

Una campaña de drops dura semanas: a los 60 dias sin actualizarse la
entrada ya no describe nada vivo, este vista o no.

SALVO QUE SIGA VIVA. Hay campañas de mas de 60 dias —la Great Ball de tiempo
duro ~67— y la marca de tiempo solo se mueve cuando la campaña cambia o la
marcas como vista. Podada viva, la siguiente lectura de la API no la
encontraba y la daba por nueva: 🔔, «(N)» en el titulo y pitido. Ahora la
edad solo poda lo que la API ya no lista (ver _avisoDeCampañaViva), y antes de
que la API conteste —o si no contesto nadie, ni GQL ni la API publica— no se
poda por edad: todavia no se sabe que sigue viva.
El tope de 200 entradas no cambia.
```

## Nota 4

Junto a: `` const _apiClosedCampaigns = {}; ``

```text
Las campañas YA CERRADAS, en su propio mapa y sin sus tramos. Aparte de
_apiDropNames por dos motivos:
  · _apiDropNames es de donde salen la urgencia, el coste y los badges de
    reclamado, y todo eso se pregunta por titulo (_findEntryForTitle). Meter
    ahi una campaña cerrada del mismo juego que una abierta fundiria las dos
    entradas y sus tramos vencidos pasarian a contar como pendientes: un
    "te faltan 10 h" de algo que ya no se puede ganar.
  · la solapa de Cerrados no pinta tramos —renderCampaignCard solo los añade
    si isActive—, asi que pedir DropCampaignDetails de cada campaña cerrada,
    que es UNA CONSULTA POR CAMPAÑA, seria pagar por un dato que nadie mira.
```

## Nota 5

Junto a: `` const _apiCampaignIds = {}; ``

```text
Que valores de `status` devolvio Twitch y cuantas veces. Se vuelca en consola
al final del fetch; ver el porque alli.
NOMBRE DE CAMPAÑA -> SU ID, y aparte de los otros dos mapas por dos motivos.

Existe porque en `/drops/campaigns` el DOM NO trae ni un `dropID`: verificado
sobre `tests/fixture-campanas-acordeon-expandido.html`, dos acordeones
desplegados, cero. En el inventario si viene al lado del enlace, asi que alli
esto no hace falta; aqui el unico puente entre lo que se ve y la campaña es el
nombre que Twitch imprime en negrita sobre cada sub-campaña.

  · va indexado por CAMPAÑA y no por juego, que es justo lo que `_apiDropNames`
    no puede dar: ese funde las sub-campañas de un juego en una entrada y se
    queda con el id de la primera que llego. Un acordeon de LEGO Batman trae
    cuatro, con cuatro ids, y todas enlazan el mismo slug.
  · se puebla ANTES del filtro de keywords. Los enlaces que hay que arreglar
    son los de la pagina entera, no solo los de las campañas que te interesan,
    y el id ya viene en `ViewerDropsDashboard`: no cuesta una consulta mas.

Un nombre repetido entre dos campañas guarda `null` a proposito: ese nombre
deja de servir para identificar nada y su enlace se queda como esta.
```

## Nota 6

Junto a: `` const _apiCampaignIdsPorJuego = {}; ``

```text
EL MISMO INDICE, PERO DENTRO DE SU JUEGO. Y no es una optimizacion: sin el,
los nombres de campaña mas corrientes no identifican nada y su enlace se queda
sin filtrar, que es justo lo que se veia el 2026-09-13 en la pagina de
campañas:

  · «Twitch Drops» a secas es el nombre de la unica campaña de Lords Mobile Y
    de la unica de Doomsday: Last Survivors —las dos de IGG—, asi que las dos
    se anulaban entre si y ninguno de los dos enlaces se toco;
  · «September Week 2» de MARVEL Contest of Champions corrio la misma suerte,
    mientras su vecina «September Week 2 - CCP», que si es unica, se filtraba
    bien. De ahi el sintoma reportado —«funciona con la primera campaña y no
    con la segunda»—, que no era el orden: era el nombre.

El desempate es el JUEGO, y esta en las dos fuentes sin pedir nada: la API lo
trae en `game.id` y la pagina lo lleva en la caratula del acordeon
(`ttv-boxart/<id>`), que es el mismo numero (ver `_gameIdFromBoxArt`). Un
nombre repetido DENTRO de un mismo juego sigue guardando `null`: ahi el
desempate no existe y el enlace se queda como esta.
```

## Nota 7

Junto a: `` const _apiCampaignIdsVivos = {}; ``

```text
Y EL MISMO INDICE OTRA VEZ, CON SOLO LAS QUE ESTAN CORRIENDO AHORA.

Porque el juego no desempata cuando el homonimo es de SU MISMO juego, y eso
tampoco es un caso raro: un torneo reparte UNA CAMPAÑA POR DIA y las llama a
todas igual. El 2026-09-20, en el acordeon de Rocket League, «RL World
Championship» era la campaña del dia 20 y tambien la del 19 y la del 18, asi
que la clave `30921|rl world championship` guardaba `null` y ese enlace se
quedaba sin filtrar —ni `dropID`, ni negrita, ni modal— mientras su vecina «RL
Worlds Sub Drops», que si es unica, funcionaba. Reproducido con el volcado de
ese acordeon en `tests/test-enlace-canales-nombre-repetido-en-el-juego.js`.

Quien desempata ahi es el RELOJ: de esas tres campañas homonimas solo una esta
viva, y es justo la que la pagina esta enseñando —/drops/campaigns no lista lo
vencido—. Asi que las campañas activas llevan su propio indice y se mira
ANTES; lo demas se queda como estaba, de respaldo.

El orden de consulta es juego primero y reloj despues (ver `_dropIDporNombre`),
y no al reves: el juego es el desempate fuerte —dice de QUE acordeon es el
enlace— y el reloj solo separa a las de dentro. Con el reloj por delante, un
bloque cuya campaña ya no esta activa podria llevarse el id de otro juego que
si lo esta, que es mandar al usuario a la campaña equivocada; el fallo que esto
arregla, en cambio, solo deja el enlace como lo escribio Twitch.
```

## Nota 8

Junto a: `` const _apiHomonimosVivosPorJuego = {}; ``

```text
Y CUANDO NI EL RELOJ DESEMPATA: dos campañas VIVAS del mismo juego con el mismo
nombre. Visto el 2026-11-24 en Old School RuneScape: «OSRS Hardcore Worlds» es a
la vez la campaña de «RuneScape Bones» (60 min) y la de «RuneScape GnomePlush» (1
sub), las dos de Twitch Gaming, con dos minutos de diferencia en el arranque y el
mismo cierre. La clave `459931|osrs hardcore worlds` se anula en los cuatro
indices de arriba y los dos enlaces se quedaban como los escribio Twitch: sin
`dropID`, sin negrita y sin el aviso de «toda la categoria», que es lo que son.

Lo que las separa esta en la pagina sin pedir nada: cada bloque enseña SUS
recompensas, y la API dice que reparte cada campaña. Por eso aqui se guardan,
sin anular, los ids de las homonimas vivas de cada juego, y abajo lo que
reparte cada campaña (ver `_dropIDporRecompensas`).
```

## Nota 9

Junto a: `` const _apiRewardCampaignIdsPorJuego = {}; ``

```text
NOMBRE DE CAMPAÑA DE RECOMPENSAS -> SU ID, aparte de los de drops y por dos
motivos que son el mismo: CONTROL Resonant tiene una campaña de cada clase y las
dos se llaman «CONTROL Resonant launch» (la de drops con un espacio al final,
que la clave se come). En un indice comun se anularian entre si, y el enlace de
la de drops —que funciona hoy— dejaria de funcionar por culpa de la otra.

Aqui NO se anula el homonimo, al reves que en los de drops: gana el primero. Las
tres campañas de Pokemon se llaman igual y la pagina las junta en un solo
acordeon, asi que sus tres ids enfocan lo mismo (verificado el 2026-09-08 con
`?dropID=`, ver el comentario de `campaignId` en el bucle de recompensas).

Las de juego nulo (las sitewide) van solo por nombre; las demas, solo dentro de
su juego, que es lo que la caratula del acordeon permite comprobar.
```

## Nota 10

Junto a: `` const _apiRewardCampaignHomonimas = {}; ``

```text
Y LAS HOMONIMAS DE RECOMPENSAS QUE LA PAGINA NO JUNTA (2026-12-01). Lo de «gana la
primera» de arriba se escribio con Pokemon, cuyas tres campañas homonimas iban en
UN acordeon. «Fallout 76: World Pets» son dos campañas de recompensas del mismo
juego, con el mismo nombre y las mismas fechas —una de 60 min (World Pets Watch
Drops 1) y otra de 1 sub (World Pets Sub Drops)— y la pagina pinta una fila por
campaña. Con la primera ganando siempre, el enlace de categoria de la fila de la
sub se llevaba el id de la de 60 min.

Lo que las separa esta en la propia fila, igual que con las homonimas de drops de
OSRS (ver `_dropIDporRecompensas`): cada acordeon enseña SUS premios. Aqui se
guarda, por clave, la lista entera de ids, y por id lo que reparte cada una, con
la misma clave que los nombres de campaña. Se llena antes del filtro de keywords,
como los dos mapas de arriba, y por la misma razon: los enlaces se arreglan en
toda la pagina.
```

## Nota 11

Junto a: `` const _apiCampaignStatusById = {}; ``

```text
EL ESTADO DE CADA CAMPAÑA, POR SU ID. Es el unico indice de los cinco que NO va
por nombre, y por eso hace falta aparte: el inventario si escribe el id en el
DOM —`?dropID=` en el enlace del bloque— asi que ahi no hay que adivinar nada.

Existe porque la pagina NO dice en ningun idioma-independiente si una campaña
cerro: lo dice con una fecha traducida («Fecha de termino: dom 20 de sep») y con
una frase traducida («Esta recompensa ya no esta disponible»), y las dos habria
que acertarlas en 28 locales. El estado si viene en `ViewerDropsDashboard`, que
ya se pide igualmente.

Se llena ANTES del filtro de keywords, como los de nombre: la casilla de
«ocultar cerrados» habla del inventario entero, no solo de las campañas que te
interesan.

Y NO se vacia al rehacer el indice, al contrario que los demas. Rehacerlo deja
una ventana con el mapa vacio, y en esa ventana `_sigueCuadrando` diria que una
campaña caducada ya no lo esta y `_revalidarEscondidos` la devolveria a la vista
para volver a esconderla al instante siguiente. Sobreescribir entrada a entrada
es inofensivo: una campaña que cerro no vuelve a abrirse.
```

## Nota 12

Junto a: `` async function _gqlGetCampaigns() { ``

```text
Get all drop campaigns + reward campaigns

EL HASH ES EL DE HOY, y la segunda vez que esto muerde. Una persisted query
identifica una VERSION de la consulta: el hash viejo NO falla —responde 200, con
sus datos— pero devuelve los campos que aquella version pedia. Nada se rompe y
nada avisa; solo faltan cosas.

Aqui faltaba `rewardGroups`, que es donde viven los ESCALONES de una campaña de
recompensas. Sin el, el codigo cae a `rc.rewards` + `rc.unlockRequirements`, que
son una sola recompensa y un solo umbral. Reportado el 2026-09-21 con CONTROL
Resonant: reparte Sierra Suit (60 min), Sierra Vest (120) y Sierra Helmet (240),
y el panel enseñaba «Sierra Helmet (4 h)» y nada mas. Coincidia con lo apuntado
el 2026-09-11 («rewardGroups dejo de venir»), que no era Twitch retirando el
campo: era este hash quedandose atras.

Medido el 2026-09-22 en el navegador, interceptando `fetch` y comparando las dos
peticiones. La de la pagina lleva `69750554…` y sus cuatro campañas de
recompensas llegan con 1, 3, 3 y 3 grupos; la nuestra llevaba `5a4da2ab…`. Las
`variables` son las mismas (`fetchRewardCampaigns: true`), asi que lo unico que
cambiaba era la version de la consulta.

Y una diferencia que SI hay que saber: en esta respuesta `owner` trae `{id,
name}` y no `login`, asi que `_gqlGetCampaignDetails` usa su respaldo `'twitch'`
como `channelLogin`. No es nuevo ni es un daño: ese respaldo ya estaba actuando
—la campaña de drops de CONTROL, cuyo owner es «Twitch Gaming», entregaba sus dos
tramos con nombre— porque ese parametro solo da contexto: la campaña se busca por
su `dropID`.

Como se comprueba que un hash se ha quedado viejo, sin tener que sospecharlo: el
aviso de mas abajo, que canta en consola la campaña de recompensas que llega sin
`rewardGroups`. Es lo que faltaba las dos veces.
```

## Nota 13

Junto a: `` let _miIdDeUsuario = null; ``

```text
EL `channelLogin` DE `DropCampaignDetails` ES AHORA EL ID DEL USUARIO, no un
login. Reportado el 2026-10-15: el panel paso de 23 campañas a una y la consola
decia «tipos de recompensa: {}», o sea que ningun detalle traia tramos. La
peticion de la propia pagina lleva en `channelLogin` el id NUMERICO de la
cuenta, y un hash nuevo (`1f4903ec…`). Medido ese mismo dia en el navegador:
con `'twitch'` la respuesta llega con `user: null`, SIN error y sin datos, con
el hash viejo y con el nuevo; con el id, `user` resuelve. O sea que lo que
rompio fue el parametro, y que el fallo es mudo: nada avisa, solo faltan cosas.

El hash se cambia igualmente al de la pagina, que es el que trae los campos de
hoy (la respuesta pegada por el usuario lleva todos los que se leen aqui).

El id sale de `ViewerDropsDashboard` si lo trae; si no, de una consulta propia
`currentUser { id }`, que no pide integridad (comprobado el mismo dia). Se pide
UNA vez y se guarda, con un tope de 4 s: sin id se cae al login de antes, que es
lo que habia.
```

## Nota 14

Junto a: `` const INVENTORY_HASHES = [ ``

```text
Get user inventory (drops in progress with currentMinutesWatched)

DOS hashes a proposito. `Inventory` es una persisted query: el hash identifica
una VERSION concreta de la consulta, con los campos que pedia entonces. El
viejo seguia respondiendo, asi que nada fallaba y nada avisaba —pero devolvia
`earnedDropRewards` VACIO, que es justo donde Twitch apunta lo concedido, y de
ahi venia que los emotes no se marcaran nunca—. El nuevo es el que usa hoy la
propia pagina del inventario, cazado en su trafico el 2026-08-07.

El viejo se queda de respaldo porque el nuevo caducara a su vez: los hashes
rotan con cada cambio del cliente de Twitch, y quedarse sin inventario es
peor que quedarse sin `earnedDropRewards` —sin el no se sabe ni lo reclamado
ni lo visto—.
```

## Nota 15

Junto a: `` let _earnedRewardsByCampaign = {}; ``

```text
LO CONCEDIDO, POR CAMPAÑA: campaignId -> [{ id, name }]. Es otra cosa que los
conjuntos de arriba, que responden «¿tienes ESTE tramo?». Este responde «¿que
te dio esta campaña?», y hace falta porque hay recompensas cuyo id NO se puede
preguntar: las reward campaigns reparten CONTENEDORES —la Poké Ball de Pokemon—
y el historial no apunta el contenedor, apunta lo que salio de el.

Verificado el 2026-09-01 con «First Partners Collection»: la campaña
`92f516f7-…` ofrece la recompensa `9a604770-…` («Poké Ball») y lo que consta
concedido es `7e978af0-…` («Pichu», BADGE). Los dos ids no se parecen y el de
la bola no aparece en el historial NUNCA. Lo unico que cruza es `campaign.id`,
que si es el mismo espacio de ids que el `id` de la reward campaign.
```

## Nota 16

Junto a: `` let _estadoDeGrupos = {}; ``

```text
EL ESTADO DE CADA GRUPO DE UNA REWARD CAMPAIGN, DICHO POR TWITCH:
groupId -> { status, grantCount, repeticiones, contenido }. Lo llena
_pedirEstadoDeGrupos con `dropsCampaign(id)`, que es lo que lee la propia pagina
para las campañas que pinta a medida (`Gta6Collection`, `PokemonCampaignSections`).

Hace falta porque el historial NO cuenta repeticiones. Verificado el 2026-11-26
con «GTAVI Launch Celebration»: el DVD Chest se abre una vez al dia seis dias y el
usuario tenia las seis cadenas, y `earnedDropRewards` traia UNA sola entrada de
ese grupo —Purple Chain, la primera— mientras `dropsCampaign` decia `status:
CLAIMED, grantCount: 6`. Leido en crudo, no en la cache de Apollo: no era una
fusion por id. Asi que el panel enseñaba «✓ Purple Chain» y el cofre sin tachar.

`contenido` son los nombres plegados de lo que reparte el grupo —la recompensa
y, si es un cofre, lo que hay dentro—, para saber de que grupo salio lo que
apunta el historial. Y `_gruposPorCampaña` dice que grupos tiene cada campaña.
```

## Nota 17

Junto a: `` let _codeRewards = []; ``

```text
LAS RECOMPENSAS QUE SE CANJEAN CON UN CODIGO: `{ nombre, asset }` por cada una.

Existio para que el barrido de notificaciones de Twitch NO se llevara por delante
el aviso que trae el canje (1.3.20). Desde el 2026-10-23 esos avisos se borran
como los demas, a peticion del usuario, y esto solo sirve para decir en consola
cual de los barridos era de codigo (ver esDeCodigo).

Verificado el 2026-09-22 en `earnedDropRewards` de este usuario:
    item: { name: "Corrupted Creeper Cape", distributionType: "CODE",
            thumbnailURL: ".../REWARD/07bed736-….png" }
O sea que Twitch lo dice en el MISMO campo que ya separa `EMOTE` y `BADGE`
(ver AUTO_GRANTED_TYPES): un solo enum, dos sitios donde aparece.

Se guardan las DOS señas, y con que case una basta:
  · el NOMBRE, porque el aviso de Twitch lo escribe («¡Recibiste el emote
    "Bop2bop Emote"!» es la forma conocida de esta familia de avisos);
  · y el ASSET de su imagen, que es un uuid y no se traduce, asi que salva el
    caso de que el texto del aviso no nombre la recompensa.
Ninguna de las dos esta comprobada CONTRA UN AVISO DE CODIGO REAL —cuando se
fue a mirar, esa campaña ya habia cerrado— asi que si las dos fallan, el aviso
se borra igual y solo falta la linea de consola.
```

## Nota 18

Junto a: `` let _campaignScopeUsable = true; ``

```text
Que los ids de campaña de earnedDropRewards son los MISMOS que los de las
campañas quedo comprobado el 2026-08-12 en la consola de este usuario (1 en
curso, 65 en el historial, casaron). Si no lo fueran, acotar no casaria nunca y
todo saldria sin reclamar. Por eso se sigue vigilando, pero se acota por
defecto y solo se desactiva con PRUEBAS de que no casan.

Y «prueba» quiere decir un caso que DEBERIA casar y no casa, no la falta de
casos que casen: las dos veces que este interruptor ha fallado ha sido por
confundir las dos cosas. Primero exigiendo la prueba para activarlo —bastaba
no tener ninguna campaña en curso para que el arreglo se apagara solo—, y
luego apagandolo porque ninguna campaña en curso constara en el historial, que
es el estado normal de quien esta viendo campañas nuevas (2026-09-06, ver el
centinela en fetchInventoryProgress).
```

## Nota 19

Junto a: `` const campaignIdsEarned = new Set(); ``

```text
La fuente que faltaba. `earnedDropRewards` es el historial de lo
concedido, y ahi SI constan los emotes y los emblemas: el nodo del
Bop2bop llego con `status: "CLAIMED"` sin que nadie lo reclamara,
porque para Twitch concederlo ES reclamarlo. Su `id` es el mismo
`benefit.id` que ya guardamos en benefitIds, asi que el cruce es
exacto y no hace falta ninguna heuristica.

Verificado el 2026-08-07 con la campaña «8.08 Week» de Twitch Gaming:
el emote no aparecia en dropCampaignsInProgress —la campaña sale al
completarse— ni en gameEventDrops —que solo lleva lo que se reclama a
mano—, y aqui si, y sigue estando despues de borrar la notificacion.

Solo CLAIMED: cualquier otro estado no es «lo tienes», y un estado
que no conozcamos no se presume a favor.

Y cada nodo dice ADEMAS de que campaña salio, que es lo que permite no
confundir ediciones. Se indexa por las dos vias: plana para lo que no
sabe de que campaña es —el respaldo publico—, y acotada para lo demas.
```

## Nota 20

Junto a: `` let scopeUsable = true; ``

```text
Las dos formas en que acotar dejaria de valer, y solo esas dos. Las dos
son PRUEBAS de que no casa, nunca la ausencia de prueba de que si: el
modo plano marca de mas, y marcar de mas es tachar como tuyo un drop
que aun puedes ganar, o sea perderlo.

Cuanto cuesta equivocarse aqui, medido: el 2026-09-06 este centinela
dejo el indice en plano —«ningun id de campaña en comun con las que
estan en curso», 2 en curso, 65 en el historial, 149 pares— y los tres
«RLCS 2025 Exotic/Import/Very Rare Drop» de la temporada nueva salieron
tachados nada mas aparecer, que es exactamente el fallo que el acotado
venia a arreglar en 1.2.18.

Y lo hizo con el historial INTACTO: los 149 pares dicen que
`campaign.id` llegaba y que acotar funcionaba. Lo que fallaba era la
regla, que razonaba desde una ausencia: «campañas en curso + historial
y ninguna en común» no es señal de nada, porque `dropCampaignsInProgress`
son las campañas donde tienes PROGRESO y `earnedDropRewards` las que ya
te CONCEDIERON algo. Ver dos campañas nuevas sin haber cobrado todavia
ningun tramo da interseccion vacia por lo normal, no por incompatibilidad
—y es el estado mas comun que hay—.

Lo que si prueba el desajuste son los tramos que Twitch mismo marca
`isClaimed` en una campaña en curso: esos TIENEN que constar en el
historial bajo su campaña. Que uno conste en el historial pero no bajo
la suya es un caso que deberia casar y no casa —prueba positiva—, y
basta con que UNO case para dar el espacio de ids por bueno.
```

## Nota 21

Junto a: `` const AUTO_GRANTED_TYPES = ['EMOTE', 'BADGE']; ``

```text
=============================================
LOS TRAMOS QUE NO SE RECLAMAN
=============================================
Twitch reparte emotes y emblemas SOLO al cumplir el tiempo: no hay boton, van
derechos al selector del chat. Para el inventario eso significa que su
`isClaimed` se queda en `false` PARA SIEMPRE, porque no hay nada que reclamar.

Y eso hacia dano por partida doble: el tramo no se marcaba nunca como
obtenido, y ademas, al cumplir el tiempo con `isClaimed: false`, _isDropEarned
lo daba por «ganado sin reclamar» y le ponia el 🎁. O sea que te pedia un clic
por algo que Twitch ya te habia dado.

El discriminador es `benefit.distributionType`, verificado el 2026-08-07 en un
volcado real: el tramo de la campaña de Twitch Gaming llega con `[EMOTE]`.
Viene en `DropCampaignDetails` y tambien en `Inventory`, asi que clasificar no
cuesta ni una peticion mas — solo habia que dejar de tirarlo al leer.

Lo que NO discrimina es la imagen: se probo y el emote de Twitch cuelga del
mismo `twitch-quests-assets/REWARD/` que el contenido de juego. Tampoco el
nombre: en el historial de este usuario habia nueve «... Emote» de Marvel
Rivals que son objetos DENTRO del juego, con enlace de vinculacion de cuenta y
reclamables. Guiarse por cualquiera de las dos rompia esos nueve.

Se exige que TODOS los benefits sean de un tipo conocido que no se reclama. Un
tipo que no conozcamos no cuenta como concedido: preferimos no marcar a marcar
de mas, que es la regla del resto del archivo.
```

## Nota 22

Junto a: `` const EARNED_REWARD_NOTIF_MARK = 'quests_viewer_reward_campaign_earned'; ``

```text
Marcador que Twitch mete en el enlace del aviso de «te concedimos esto». Se
compara el PREFIJO, sin el sufijo final, y las DOS variantes estan vistas en
notificaciones reales:
  emote   (2026-08-07, Bop2bop)
    help.twitch.tv/s/article/how-to-use-emotes?tt_content=..._earned_emote
  emblema (2026-08-08, EWC 2026 Platinum)
    help.twitch.tv/s/article/how-to-use-badges?tt_content=..._earned_badge
Cambia el articulo de ayuda y cambia el sufijo; lo que no cambia es este
prefijo. Si un dia Twitch usara otra cadena, simplemente no casa: nunca puede
acertarle a una notificacion ajena.
```

## Nota 23

Junto a: `` if (drop.rewardCampaign) { ``

```text
CONTENEDORES: una reward campaign no reparte premios, reparte cajas —«Poké
Ball», «Great Ball»— que se abren solas al cumplir el tiempo y sueltan un
emblema. El historial apunta el EMBLEMA y nunca la caja (el `reward.id` de
la bola no aparece en `earnedDropRewards` por construccion), asi que estos
tramos llegan con `benefitIds: []` y por el camino de abajo no podrian
marcarse jamas. Lo que si se puede es contar: cuantas cajas prometio la
campaña contra cuantas concesiones lleva.

Se compara POR CAMPAÑA y no recompensa a recompensa, y es deliberado. El
historial dice de que campaña salio cada emblema, pero no de que caja, asi
que repartir las concesiones entre varias recompensas de la misma campaña
seria inventarselo. Comparando totales, esto solo puede dar `true` cuando
TODOS los grupos han entregado —o sea cuando no queda ninguna caja por
abrir—: mientras la campaña esta a medias marca de menos, que es el lado
bueno del error y la regla de la casa.

Ejemplo con lo que hay hoy (2026-09-08, «First Partners Collection»): la
Poké Ball es 1 grupo y su campaña concedio «Pichu», asi que 1 >= 1 y la
bola sale tachada; las dos campañas de Great Ball son 3 grupos cada una y
van por 0, asi que no se tocan. Lo que hace generalizable esto es que
ninguna de las dos cifras esta escrita aqui: las dos salen de la API.

Y falla por defecto tambien si dos cajas dieran el MISMO emblema: el indice
deduplica por (id + nombre), contaria una y no marcaria. Preferible a lo
contrario.
```

## Nota 24

Junto a: `` if (drop.campaignId && drop.name) { ``

```text
POR NOMBRE, ANTES QUE POR CUENTA. Lo de arriba vale para las cajas, que
no se llaman como lo que sueltan; pero una campaña de recompensas tambien
puede repartir la recompensa TAL CUAL, y entonces el historial apunta
exactamente el nombre del tramo. Reportado el 2026-09-23 con CONTROL
Resonant: tres grupos —Sierra Suit, Vest y Helmet— y el Suit ya
concedido. Con solo la cuenta daba 1 < 3 y no se tachaba nada, mientras
el chip de «lo que ya te dio» pintaba «✓ Sierra Suit» al lado: el mismo
premio dos veces, una pendiente y otra hecha.

Con homonimos dentro de la campaña hacen falta tantas concesiones con
ese nombre como tramos lo llevan: una sola «Great Ball» concedida no
dice cual de las tres fue, y tachar las tres seria marcar de mas.
```

## Nota 25

Junto a: `` if (!(drop.id && _dropIdsDeLaUltimaLectura.has(drop.id))) { ``

```text
El cruce por benefit es un RECURSO, no la fuente buena, y solo vale
cuando no hay dato por tramo: si la campaña esta en el inventario, Twitch
ya dijo tramo a tramo lo que tienes (self.isClaimed, arriba) y esto solo
puede contradecirlo.

Contradecirlo pasaba de verdad, y no en un caso raro: una campaña puede
repartir LA MISMA recompensa en varios tramos, y entonces todos comparten
un unico benefit.id. Visto en Overwatch - Blizzard, cinco tramos de «100
Comp Points» a 2/4/6/8/10 h con el id `9620a89d-...-ae832fa6985e_CUSTOM_
ID_1852792` en los cinco: reclamar el de 2 h metia ese id en el indice y
los cinco pasaban a salir con ✓. En el historial de este usuario hay 8 ids
que se repiten asi, o sea que no es una campaña rara.

Fuera del inventario —campaña completada o cerrada— no hay nada por tramo
y esto es lo unico que queda, con su imprecision: si comparten id, o salen
todos o ninguno. Se prefiere marcarlos, que es lo que hace que los emotes
y emblemas consten; ahi el tramo suele ser uno solo.

Y hay una segunda forma de contradecirlo, peor porque no se nota: el
benefit.id tambien se REPITE ENTRE EDICIONES de una campaña. Visto el
2026-08-11 con «RLCS 2025 Exotic/Import/Very Rare Drop», que son nuevos y
acumulables cada temporada: en el historial de este usuario los mismos tres
ids constan bajo CUATRO campañas distintas, asi que los de este año salian
con ✓ nada mas aparecer, y solo se corregian al empezar a ver stream —al
entrar la campaña en el inventario, este bloque deja de opinar—. Por eso el
cruce va acotado a la campaña del tramo: la misma recompensa concedida en
la edicion del año pasado ya no dice nada de la de este.

«Estar en el inventario» se pregunta a la ULTIMA lectura
(`_dropIdsDeLaUltimaLectura`), no a `_inventoryProgress`, que no se vacia
nunca. Hasta 1.3.43 se preguntaba a `_inventoryProgress`, y fallaba justo
al reclamar lo ultimo de una campaña: Twitch la saca de «en curso» y apunta
los premios en `earnedDropRewards`, pero la entrada vieja (cumplido, sin
reclamar) seguia ahi, este cruce no llegaba a mirarse y el 🎁 se quedaba
hasta recargar. Visto el 2026-12-13 con Overwatch S6, cinco tramos
reclamados de golpe: la pestaña que reclamo pintaba 🎁 en los cinco y otra
abierta despues, con los mismos datos de Twitch, ✓ en los cinco.
`_isDropEarned` pregunta lo mismo, por la misma razon: un tramo que ya no
esta en ninguna campaña en curso no tiene boton que pulsar. Test:
`test-releer-tras-reclamar.js`, caso H.
```

## Nota 26

Junto a: `` function formatHoursMinutes(totalMinutes) { ``

```text
=============================================
TOOLTIP + MODAL: TIEMPO RESTANTE EN DROPS EN PROGRESO
=============================================

Desde 24 h, con DIAS: «157h 22m» obligaba a dividir de cabeza, y pasa a
«6d 13h 22m». Pedido el 2026-11-29 para el modal del drop en curso; va aqui y
no solo alli porque el tooltip, el «te faltan» y la ⏱ dicen la misma cifra, y
un dato escrito de dos formas acaba pareciendo dos datos.

Solo `d`, sin semanas ni años, y es a proposito: d/h/m se leen igual en todos
los idiomas —h y m ya iban sin traducir a ninguno—, mientras que una semana pediria
su letra en cada idioma (w, sem, Wo., нед…). Y un año de visualizacion no lo
pide ningun drop. Las partes a cero se callan: «1d», «2d 5m».
```

## Nota 27

Junto a: `` for (const p of card.querySelectorAll('p')) { ``

```text
FORMATO DIRECTO: «6/20m (Day 1)». Lo estrenaron las campañas por dias
—la de Pokemon del 2026-08-26— y no lleva porcentaje ni la palabra
«minutos», asi que el barrido de abajo no encontraba nada, devolvia null
y con el se caian LAS DOS COSAS a la vez: sin progreso no se escribe el
`title` (no hay tooltip) y _openDropModal se sale por su primera linea
(no hay modal). El ❌ si salia, que va por otro camino, y eso hacia
parecer que la tarjeta estaba enganchada.

Va PRIMERO porque es mejor dato que el otro: ahi los minutos vistos se
reconstruyen multiplicando el total por un porcentaje ya redondeado, y
aqui vienen contados.

Y NO se usa la barra en este formato, aunque la tarjeta la tenga. Son
dos cuentas distintas: en el volcado la barra marca 10 —el 6 sobre los
60 minutos de los TRES dias, que es lo que dicen sus dos marcadores al
33% y al 66%— mientras el texto habla de los 20 de hoy. Se dice lo que
dice la tarjeta: lo que te falta HOY, que ademas es lo accionable.

La `h` no esta vista en ninguna tarjeta; entra porque el dia que aparezca
«1/3h» leerlo como 3 minutos seria peor que no leerlo.
```

## Nota 28

Junto a: `` const TIP_ID = 'twitch-drops-tip'; ``

```text
=============================================
LOS AVISOS SON DEL SCRIPT, NO DEL SITIO
=============================================
Una caja propia para TODO lo que este script pinta: el panel, las marcas
que mete en la tarjeta de Twitch, las filas de progreso del inventario y el
❌ que inyecta ahi. Antes solo la llevaban las filas de progreso —siguiendo
al raton— y el resto se quedaba con el `title` del navegador, que sale con
un segundo de retraso y con la caja del sistema operativo en medio de un
panel que no se parece en nada.

La regla que decide de quien es el aviso es DE QUIEN ES EL CONTROL, no si
el sitio tiene sistema propio. Todo lo de aqui lo dibuja el script, asi que
una caja con su misma paleta no imita a nadie: se lee como parte suya.

Y aqui esa regla decide algo, porque Twitch SI tiene componente propio: su
boton de "Mas opciones" lleva `aria-label` y ningun `title`, o sea que el
aviso lo pinta React y no el navegador. NO se reutiliza, por dos razones
distintas y las dos bastan por si solas:
  1. Sus clases son hashes de compilacion de styled-components
     (`ScCoreButton-sc-ocjdkq-0 eBQIRH`) y cambian en cada build, asi que
     replicarlo seria firmar una rotura futura.
  2. Aunque no cambiaran, la caja resultante seria la de Twitch dentro de un
     widget que no es de Twitch — y lo que se pide es lo contrario.
Es el mismo motor que el de kick-drops-highlighter, con su id, su acento y
su ambito: los dos scripts se mantienen a la par a proposito.

El motor es el mismo que ya funciona en indiegala-bulk-join: caja colgada
del <body>, delegacion en `document` leyendo el `title` YA PUESTO, y el
`title` guardado en un atributo mientras la caja esta arriba y devuelto al
cerrarla —sigue siendo el respaldo y el nombre accesible—.
```

## Nota 29

Junto a: `` function _algoEnCurso(el) { ``

```text
Walks up from a per-tier image (img.inventory-opacity-2) and returns the
smallest ancestor that contains exactly ONE [role="progressbar"]. That
ancestor is the per-tier card wrapper.

We use progressbar count (not dropID links) because Twitch's inventory
does NOT expose per-tier dropID links — only one campaign-level link
exists per campaign. Each tier does have its own progressbar though,
so that's what gives us per-tier isolation.

Returns the FIRST (smallest) ancestor with exactly 1 progressbar so the
tooltip/click area stays tight on the actual card and not the full row
or campaign block.
¿HAY ALGO EN CURSO AQUI DENTRO? Se pregunta por la barra, pero mirando su
CIFRA y no su existencia.

«Tiene barra = sigue en curso» fue verdad mientras las barras que se veian
estaban a medias (la Poké Ball al 10 % en el volcado del 2026-08-26). Deja de
serlo con una al 100 %, y ahi el error cambia de signo: una barra llena es
prueba de lo CONTRARIO, de que ese tramo ya esta hecho.

Donde se nota es en las campañas de emblemas y emotes, porque son las unicas
que se quedan quietas: Twitch las concede solas al cumplir el tiempo, no hay
boton que pulsar, y por eso la campaña NUNCA sale de «En progreso» por su
cuenta. Visto el 2026-09-02 en «Ironmouse Subathon 2026»: el emblema
«Mouseathon», al 100 % de 15 min y con su nodo CLAIMED en el historial, seguia
en la pagina con la casilla de ocultar completados puesta, mientras el otro
tramo de la misma campaña iba por el 56 %.

Sin cifra fiable se presume EN CURSO y no se esconde: es la direccion en la que
un fallo no borra nada de la vista.
```

## Nota 30

Junto a: `` function _imageUrlOf(raw) { ``

```text
Twitch sirve las imagenes con plantilla —el box art lleva {width}x{height}—
y el <img> de la tarjeta pide la URL tal cual, asi que una con llaves no
carga. Se prueban varios campos porque la consulta es PERSISTIDA: su
seleccion la fija Twitch y no se puede pedir un campo concreto.
Un campo de imagen no siempre es una cadena: las reward campaigns traen
`image` como OBJETO, y al concatenarlo salia un src de "[object Object]" —la
imagen rota que se veia en el inventario en «Boss Run Marathon - Minecraft»,
y solo ahi: en campañas esa tarjeta la pinta el DOM, con su <img> de verdad—.

No se pide un nombre de campo concreto porque la consulta es PERSISTIDA: su
seleccion la fija Twitch, asi que se coge el primer valor del objeto que sea
una URL. Adivinar el nombre envejece peor.
```

## Nota 31

Junto a: `` function _boxArtUrlOf(c) { ``

```text
La CARATULA manda, y las imagenes propias de la campaña quedan de respaldo.
Es lo que hace que la misma campaña se vea igual en las dos paginas: en
/drops/campaigns la tarjeta la pinta el DOM, cuyo <img> es la caratula, asi
que preferir aqui `imageURL` hacia que en el inventario saliera OTRA imagen
para lo mismo. Visto en «FF14 Support a Streamer»:
    DOM        ttv-boxart/24241_IGDB-120x160.jpg
    imageURL   twitch-quests-assets/CAMPAIGN/67ca517b-....jpeg
Precio a pagar, y se asume: la caratula es del JUEGO, asi que dos campañas
del mismo juego se ven iguales. Ya pasaba con las de drops —ese mapa va
indexado por juego— y el titulo es quien las distingue.
La carátula TAL Y COMO LA DA LA API, y solo ella. Se separa de _apiImage
—que cae a la imagen propia de la campaña y al avatar del dueño— porque en la
tarjeta hay que poder distinguir «esta URL me la dio Twitch» de «esta URL me
la he inventado yo con el id»: la primera se prueba antes que ninguna
suposicion, y la segunda no se puede comprobar (ver _boxArtCandidates).
```

## Nota 32

Junto a: `` function _gameIdFromBoxArt(url) { ``

```text
El NOMBRE del juego lo traduce Twitch en la pagina y no en la API: el DOM dice
"Eventos especiales" donde la API dice "Special Events", y "DJ" donde dice
"DJs". Como todo el cruce entre las dos fuentes iba por titulo, esas campañas
salian DOS veces en el panel —la tarjeta del DOM y la de la API— y ademas la
del DOM se quedaba sin chips de recompensa, porque _findEntryForTitle tampoco
las encontraba.

El id del juego si es el mismo en los dos lados, y no hace falta pedirlo
aparte: viene DENTRO de la URL de la caratula, que las dos fuentes publican.
    DOM  Eventos especiales -> ttv-boxart/509663-120x160.jpg
    API  Special Events     -> game.id "509663"
El sufijo _IGDB de algunas (ttv-boxart/23020_IGDB-120x160.jpg) no estorba
porque solo se leen los digitos de delante.
```

## Nota 33

Junto a: `` function _boxArtCandidates(gameId) { ``

```text
La caratula a partir del id del juego. Es una SUPOSICION, y solo se usa
cuando la API no da la URL (ver _boxArtUrlOf): `game` trae el id pero no
siempre el `boxArtURL`. La trampa conocida es que unas van como
`ttv-boxart/509663-...` y otras como `ttv-boxart/24241_IGDB-...`.

Y LA QUE NO SE PUEDE COMPROBAR: aqui habia escrito que «se prueban las dos y
quien decide es el navegador, con el onerror del <img>». Eso es falso, y por
eso el orden importa. Twitch NO da 404 a una caratula que no existe: redirige
a su propio placeholder, que carga bien. Medido el 2026-09-02:

  509663_IGDB-144x192.jpg -> 302 -> ttv-static/404_boxart-144x192.jpg (200, JPEG)
  509663-144x192.jpg      -> 200, el PNG de verdad
  24241-144x192.jpg y 24241_IGDB-144x192.jpg -> las DOS 200 directo

O sea que un candidato equivocado se CARGA, el `onerror` no salta y la cadena
no avanza nunca: la tarjeta se queda con el marco gris de «sin caratula», que
es justo lo que se veia en «Eventos especiales - Twitch Gaming» en el panel del
inventario. Con `_IGDB` delante, cualquier juego cuya caratula sea de la forma
plana perdia su imagen.

El plano va primero porque es el que no falla en los dos casos medidos: en
24241 —que ES de los `_IGDB`— la forma plana responde 200 igual. `_IGDB` se
queda detras por si algun dia hay un juego al reves, sabiendo que si el plano
cayera en el placeholder tampoco lo sabriamos. Que es otro motivo para
preferir SIEMPRE la URL que da la API antes que cualquiera de estas dos.
```

## Nota 34

Junto a: `` function _mergeSearchText(entry, searchText) { ``

```text
El MISMO texto contra el que se acaba de filtrar, guardado en la entrada. Se
guarda porque si no, la tarjeta no puede decir POR QUE esta ahi: las
etiquetas se calculaban sobre el titulo que se muestra, y el filtro mira
ademas el nombre de la campaña, que en Twitch NO entra en el titulo
—displayTitle es "<juego> - <propietario>"—. Una campaña que casara solo por
el nombre de campaña salia en el panel SIN NINGUNA ETIQUETA, o sea sin
explicacion, y eso es indistinguible de un fallo del filtro.

Se acumula sin repetir: un juego funde sus campañas en una sola entrada y
cada una pudo entrar por una keyword distinta, asi que quedarse con el texto
de la primera dejaria a las demas sin etiqueta.
```

## Nota 35

Junto a: `` function _ampliarRango(entry, startAt, endAt) { ``

```text
LAS FECHAS DE UNA ENTRADA SON LAS DE TODAS SUS CAMPAÑAS: el inicio mas temprano
y el cierre mas tardio. Hasta el 2026-11-29 eran las de la PRIMERA que llegaba,
y con Marvel Rivals eso hacia tres cosas mal a la vez:
  - la tarjeta decia «28 nov 2026 - 29 nov 2026» mientras listaba tramos de
    «2026 Grand Finals IV», que cierra el 27 de diciembre;
  - al pasar el 29, la tarjeta ENTERA salia de Abiertos (_apiItemsFor la corta
    por `endAt`) hasta recargar, con Grand Finals IV todavia abierta;
  - y como el orden de la API no esta garantizado (ver `soloHermana`), la fecha
    podia cambiar de una carga a otra sin que cambiara nada.
El aviso de cierre ya no lee esto: cada tramo lleva el `endAt` de su campaña
(ver _computeUrgency). Esto es lo que dice la TARJETA, que es del juego.

Ojo, la instantanea de los avisos (buildDataSnapshot) lleva estas dos fechas,
asi que un juego con varias campañas abiertas levanta UN 🔔 la primera vez que
carga esta version. Asumido el 2026-11-29: es una vez y deja la fecha estable.
```

## Nota 36

Junto a: `` const _juegosDeInteres = new Map(); ``

```text
LOS JUEGOS QUE YA TE INTERESAN, antes de recorrer nada.

El filtro de keywords es POR CAMPAÑA y la tarjeta del panel es POR JUEGO, y
esos dos ambitos no casan: basta con que UNA campaña de un juego pase el
filtro para que el juego tenga tarjeta, y entonces esa tarjeta enseña solo
los tramos de esa campaña y calla los de sus hermanas, sin decir que se
deja nada.

Reportado el 2026-09-20 con League of Legends, y la consola lo deja
demostrado: el acordeon reparte «Love, Sera» (campaña «Split 3 - Sub Drop
(Pt.2)», de Riot Games) y «WSCI Chat Badge» (campaña «WSCI 2026», de
Twitch), y el panel enseñaba solo el segundo. La entrada existia por la
keyword `twitch`, que casa con el OWNER de esa campaña; la de Riot Games no
casa con ninguna y no entraba. Se ve en que la entrada NO sale en la linea
«casan por algo que no esta en el titulo» —su `displayTitle` es «League of
Legends - Twitch», asi que la keyword si esta en el titulo— y aun asi la
tarjeta del DOM, que dice «Riot Games», llevaba el chip `twitch`.

Asi que un juego que ya te interesa se lleva TODAS sus campañas abiertas. Lo
que esto cuesta es una consulta de detalle por hermana —`DropCampaignDetails`
es una por campaña— y solo en juegos que ya tienen tarjeta: no se abre la
puerta a las 116 campañas de la API, solo a las hermanas de las 26 que ya
pasaban.

Tres cosas que NO hace:
  · no toca las CERRADAS. Una hermana vencida no tiene donde salir en la
    tarjeta de un juego abierto (es el mismo motivo por el que Kick filtra
    sus tramos por estado), y meterla en «Cerrados» inventaria una tarjeta
    que nadie pidio.
  · no se salta una NEGATIVA. «-dead by daylight» es una orden, y una
    hermana que la lleve se queda fuera aunque su juego tenga tarjeta.
  · no añade etiquetas. El chip sigue diciendo la keyword que metio al
    juego en el panel, que es la respuesta a «por que estoy viendo esto».

Y POR ESO ES UN MAPA Y NO UN CONJUNTO: juego -> el texto de las campañas que
lo metieron. Una hermana no casa por si misma, asi que con su propio texto
su tarjeta sale SIN NINGUN CHIP. En las de drops no se notaba porque se
funden en la entrada del juego, que ya lleva el texto de la que casa; pero
una campaña de recompensas tiene entrada propia (va por campaña, no por
juego) y se quedaba muda. Reportado el 2026-09-23 con CONTROL Resonant: en
el inventario su tarjeta no decia «twitch», y en campañas si, porque ahi la
fila del DOM toma el texto de la entrada de drops del juego. El texto del
juego solo se suma a las ETIQUETAS (`searchText` no decide nada mas: el
filtro ya se aplico arriba), asi que no puede meter a nadie en el panel.
```

## Nota 37

Junto a: `` const _censoTipos = {}; ``

```text
QUE CLASE DE RECOMPENSAS ESTA REPARTIENDO TWITCH HOY, y cuales se CANJEAN.

Esto no adorna: es el unico sitio desde el que se puede reconocer un tipo
de recompensa NUEVO sin que nadie lo sospeche antes. `distributionType` ya
decide cosas aqui —`AUTO_GRANTED_TYPES` separa lo que Twitch concede solo
de lo que hay que reclamar— asi que un valor que no conozcamos cambia el
comportamiento en silencio.

Y el motivo inmediato (2026-09-22): hay drops que se entregan como CODIGO
—la pagina les pinta una pildora «CÓDIGO» y un boton «Canjear»— y se quiso
que su notificacion no se borrara sola. No se pudo hacer: cuando se fue a
medir, la campaña del ejemplo («Corrupted Creeper Cape», de Minecraft) ya
habia cerrado, y escribir la deteccion sin ver el dato seria adivinar entre
dos candidatos —un `distributionType` propio o el par
`redemptionURL`/`redemptionInstructions` de las campañas de recompensas—.
Con estas dos lineas, la proxima campaña de codigo se delata sola en la
consola el dia que aparezca, sin tener que volver a montar una medicion.
```

## Nota 38

Junto a: `` const casaSola = _matchesKeywords(searchText); ``

```text
LA MISMA REGLA DE HERMANAS QUE LAS CAMPAÑAS DE DROPS, y por el mismo
motivo: el filtro es por campaña y la tarjeta es por juego. Un juego que
ya te interesa se lleva TODAS sus campañas abiertas, y una campaña de
recompensas es una campaña abierta mas de ese juego.

Faltaba aqui porque este bucle es anterior a la regla (2026-09-20) y se
quedo con el filtro de antes. Lo que costaba: CONTROL Resonant reparte
tres cosas en su campaña de recompensas —Sierra Suit, Vest y Helmet— y la
fila de la pagina no podia enseñar ninguna, porque su campaña no casa con
ninguna keyword por si misma (el juego esta en el panel por la campaña de
DROPS, que casa por su owner «Twitch Gaming»). La fila acababa enseñando
los premios de esa otra campaña, que es lo que se reporto.

Y no abre la puerta a todo: `_juegosDeInteres` solo tiene los juegos que
ya tienen tarjeta, la negativa sigue mandando, y esto no cuesta ninguna
consulta extra —las recompensas vienen enteras en el mismo payload, no
como los tramos de drops, que piden un `DropCampaignDetails` por campaña—.
```

## Nota 39

Junto a: `` const tieneEscalones = !!(rc.rewardGroups && rc.rewardGroups.length); ``

```text
LOS ESCALONES ESTAN EN `rewardGroups`, y `rewards` es solo el primero.
Verificado el 2026-08-26 con «Dungeon Crawler Carl Badges»: `rewards`
trae EnchantedBigBoiBoxers y punto, mientras los grupos traen ademas
«2 subs -> PrincessDonutPink + PrincessDonutBrown», que se perdia
entero. Cada grupo lleva su propio `unlockRequirements`, asi que el
coste va POR GRUPO y no uno para toda la campaña.

La caida a `rewards` no es decorativa: es lo unico que hay si Twitch
sirve una campaña sin grupos, y asi esta rama sigue dando lo mismo que
daba antes en vez de vaciarse.
```

## Nota 40

Junto a: `` const subs = g.unlockRequirements?.subsGoal || 0; ``

```text
LO QUE PIDE EL TRAMO CUANDO NO PIDE TIEMPO. `unlockRequirements`
trae los dos numeros y hasta ahora solo se leia el de los minutos,
asi que un escalon de subs llegaba al panel como un 0: sin coste en
la etiqueta y con el tooltip vacio, o sea indistinguible de una
recompensa gratis.

Verificado el 2026-09-11 leyendo lo que sirve `rewardCampaignsAvailableToUser`:
«First Partners Collection» son TRES campañas con el mismo nombre y
una recompensa cada una, y cada una pide una cosa distinta —
    92f516f7  Poké Ball   minuteWatchedGoal 20, subsGoal 0
    9bdb6607  Great Ball  minuteWatchedGoal  0, subsGoal 2
    19f00aac  Great Ball  minuteWatchedGoal 20, subsGoal 0
— asi que el «2 subs» que se pinta es el numero de Twitch, no una
cuenta de aqui. Ojo si se compara con la pagina: ella escribe «x3»
sobre la Great Ball, y ese 3 NO esta en ninguno de estos campos.

Y dos detalles del mismo volcado que no son anecdota:
  · las DOS Great Ball son la misma recompensa, con el mismo
    `reward.id` (87989657-9661-11f1-9e11-0a58a9feac02). Son dos vias
    de conseguir lo mismo —una por subs y otra por tiempo—, no dos
    premios, asi que cualquier cuenta que las sume cuenta de mas.
  · y no caducan a la vez: la de subs acaba el 1 de octubre y la de
    tiempo el 1 de noviembre. Tratar la campaña como una sola fecha
    adelantaria un mes el cierre de la mitad que aun vive.

Se lee el dato y no se deduce de que los minutos sean 0: un tramo
de una campaña de drops normal tambien puede llegar con 0 minutos
sin pedir ninguna sub —y cuando si la pide, lo dice en su propio
campo, `requiredSubs`, que es otro (ver la rama de drops)—. Los
otros dos goals (`turboSubsGoal`, `eventTriggerGoal`) no han
aparecido nunca en un volcado, asi que no se pintan: el dia que uno
llegue se vera aqui, no en una suposicion de hoy.
```

## Nota 41

Junto a: `` campaignGroups: grupos.length, ``

```text
CUANTAS cajas promete esta campaña, que es lo que decide si
se tacha (ver _isDropClaimed).

Y VUELVE A DECIRLO, desde el 2026-09-22. Entre el 09-11 y esa
fecha `rewardGroups` no venia en la respuesta —no un array
vacio: el campo no aparecia—, asi que `grupos` era siempre la
caida al requisito de la campaña entera y esto valia 1
SIEMPRE. Se anoto como «Twitch dejo de servirlo» y era falso:
el campo seguia ahi y quien se habia quedado atras era NUESTRO
hash de `ViewerDropsDashboard` (ver _gqlGetCampaigns).

Mientras duro, el daño era este: una Great Ball se tachaba en
cuanto su campaña concedia lo primero, aunque la pagina siguiera
anunciando tres. Marcar de mas es esconder algo que aun se puede
ganar, que es justo el error que este contador viene a evitar.
Con el hash al dia vuelven los 1/3/3 medidos el 2026-09-08 y con
ellos la cuenta buena, asi que una Great Ball con una sola
concesion DEJA de salir tachada. Es un cambio visible y es el
correcto: quedan dos cajas por abrir.
```

## Nota 42

Junto a: `` const cajasIguales = Object.keys(_porNombre).length === 1; ``

```text
SI TODOS LOS GRUPOS REPARTEN LA MISMA CAJA, que es cuando la cuenta de
_isDropClaimed («concesiones >= grupos») puede tachar. Esa cuenta supone
que cada grupo da UNA cosa UNA vez y, como el historial no dice de que
caja salio cada premio, solo sirve si las cajas son intercambiables: la
Poké Ball (1 grupo) y las Great Ball (3 grupos de la misma bola), que es
para lo que se hizo.

Con cajas DISTINTAS se rompe, visto el 2026-11-24 con «GTAVI Launch
Celebration». `ViewerDropsDashboard` da 8 grupos —GTA DVD Chest (60 min),
tres GTA Sub Emote Chest y tres GTA Sub Badge Chest (1, 2 y 3 subs) y el
Golden Iguana (60 min)— pero la campaña reparte 13 premios: el DVD Chest
se abre una vez al dia SEIS dias, cada uno con una cadena distinta (Purple,
Bronze, Silver, Gold, Diamond, Miami), y el Golden Iguana llega solo
cuando ya tienes los otros doce. Con las seis cadenas y una sub (que abre
un emote y un emblema) son 8 concesiones de 8 grupos, y la cuenta tachaba
la campaña ENTERA: el Golden Iguana y las cuatro cajas de sub que faltan.

Lo de «seis veces» no viene en esta consulta: los grupos solo traen `id`,
`unlockRequirements` y `rewards`. Lo sabe `Gta6Collection`, una consulta
que la pagina hizo para esta campaña
(`progressCriteria.repeatableConfig.repeatableTimes: 6`), asi que con
ESTA consulta la repeticion no se puede leer y lo unico que se puede saber
es si las cajas son la misma. Desde el 2026-11-26 se pregunta aparte a
`dropsCampaign` (ver _estadoDeGrupos), y cuando contesta manda lo suyo:
esta regla queda para cuando no. En una campaña mezclada se tacha solo lo que el historial
nombre —el Golden Iguana, cuando llegue— y lo demas lo dice el chip de
lo concedido («✓ Purple Chain»). Marca de menos, que es el lado bueno.

Lo que esto NO cubre: una campaña de una sola caja que se repita (un
cofre diario solo) seguiria tachandose con la primera concesion. No se ha
visto ninguna; si aparece, el dato para distinguirla no esta aqui.
```

## Nota 43

Junto a: `` if (!_apiDropNames[key]) { ``

```text
Aqui el titulo YA lleva las dos mitades del texto filtrado, asi
que searchText es coherente por si solo. Se guarda igual para que
las cuatro entradas tengan la misma forma y nadie tenga que
acordarse de la excepcion.
SIN gameId, y no es un olvido. El alias por juego vale para las
campañas de drops porque ese mapa va indexado POR JUEGO y hay una
entrada como mucho; estas van indexadas por campaña, asi que un
juego puede tener varias, y todas compartirian el mismo alias: la
primera tarjeta de ese juego que trajera el DOM las habria
deduplicado a TODAS de golpe. Tampoco les hace falta: su clave
lleva el nombre de la campaña, que Twitch no traduce.

CON campaignId, y esto CORRIGE lo que aqui decia antes. La nota
vieja afirmaba que NO existe enlace profundo a una reward campaign,
comprobado el 2026-08-08 con «FF14 Support a Streamer»: se le paso su
id a `?dropID=` y Twitch abrio la lista sin enfocar nada, asi que el
🔗 caia al enlace generico. Era cierto de ESA campaña y se generalizo
de mas.

Lo que lo tumba no es un razonamiento, es Twitch: el panel «Drops y
Mas» del canal escribe el enlace el mismo —«Visita la campaña First
Partners Collection» apunta a `?dropID=92f516f7-…`, que es el `rc.id`
de la Poké Ball—. Y abrirlo funciona: verificado el 2026-09-08 con
LOS TRES ids de la campaña de Pokemon (`92f516f7…`, `9bdb6607…`,
`19f00aac…`), que llevan a /drops/campaigns → «Campañas de
recompensas abiertas» y despliegan el acordeon de Pokémon.

Los tres valen igual, asi que da lo mismo cual quede: la pagina las
junta en UN acordeon —el mismo que muestra «Great Ball x3» y «Poké
Ball» juntas— igual que este mapa las junta en una entrada. Se pone
en la creacion y no se sobreescribe: la primera que llegue gana, y
como el orden de la API no esta garantizado, esa arbitrariedad tiene
que ser inofensiva. Lo es porque los tres enfocan lo mismo; si algun
dia dejaran de hacerlo, esto es lo que habria que decidir a mano.

Por que sigue sin haber garantia general: lo verificado es esta
campaña, no «toda reward campaign». Con FF14 el enlace era inerte, y
la hipotesis mas simple —sin comprobar— es que «Support a Streamer»
no sale en /drops/campaigns, asi que no habia nada que enfocar. Un id
que no enfoque degrada a abrir la lista, que es lo que hacia el
generico: el peor caso es el comportamiento viejo.

Y se ACUMULA, no se asigna. Una marca reparte varias campañas con
el MISMO nombre —«First Partners Collection» son tres ids: la
Poké Ball por tiempo, las tres Great Ball por tiempo y las Great
Ball por subs— y la pagina las junta en un solo acordeon. Con la
asignacion de antes ganaba la ultima y las otras dos desaparecian
sin dejar rastro; ahora sus tramos entran en la misma entrada, que
es lo que ya se hace con las campañas de drops que comparten juego.
```

## Nota 44

Junto a: `` for (const campaign of dropCampaigns) { ``

```text
LOS INDICES DE NOMBRE -> ID, EN UNA PASADA PROPIA Y SIN ESPERAS.

Vivian dentro del bucle de abajo, que ESPERA el detalle de cada campaña
(`DropCampaignDetails`, una consulta por campaña). Entre una espera y otra
el filtrado de enlaces puede correr —lo dispara el observer de la pagina— y
veia el indice A MEDIAS: de dos homonimas vivas solo estaba la primera, asi
que su nombre parecia unico y el enlace del bloque de la OTRA se llevaba su
id. Y un enlace que ya lleva `dropID` no se vuelve a mirar, asi que el error
se quedaba. Destapado el 2026-11-24 al probar las homonimas de OSRS en el
arnes; en el navegador ese dia no se vio porque los dos enlaces salieron sin
tocar, pero es el fallo que mas se teme aqui: mandar a la campaña equivocada.
Con el indice completo antes de la primera espera, eso no puede pasar.
```

## Nota 45

Junto a: `` subs: drop.requiredSubs || 0, ``

```text
UNA CAMPAÑA DE DROPS TAMBIEN PUEDE PEDIR SUSCRIPCION, y lo
dice en su propio campo: `requiredSubs`. No es el mismo
sistema que las reward campaigns —esas lo llevan en
`unlockRequirements.subsGoal`— y por eso el emblema de GTA V
salia mudo mientras la Great Ball de Pokemon si decia su
coste: son dos consultas distintas con dos formas distintas.

Verificado el 2026-09-11 en `DropCampaignDetails`: SEIS
tramos llegaron con `requiredSubs: 1` y `requiredMinutesWatched: 0`
—«nopixel V Launch» (GTA V), «Onimusha Armament», «Harley
Mayhem», «Sorcerer Rogier», «WARDOGS Beta & Launch» y
«Dawnwalker Launch»—, los seis con un unico benefit de
`distributionType: BADGE`. O sea que no es un caso raro: es
como Twitch reparte hoy los emblemas de suscriptor.
```

## Nota 46

Junto a: `` _apiDropNames[apiKey] = { drops: [], startAt: campaign.startAt || '', endAt: campaign.endAt || '', … ``

```text
campaignId es lo que hace compartible la tarjeta (ver
_shareUrlFor). Se queda con el de la PRIMERA campaña del
juego: la clave del mapa es el juego, asi que un juego con
varias campañas las funde en una entrada y solo cabe un id.
Es la misma limitacion que ya funde sus badges.
`soloHermana` dice que esta entrada la creo una campaña que
entro prestada, por su juego. Importa por el TITULO: el
orden en que la API devuelve las campañas no esta
garantizado, asi que sin esto el `displayTitle` de un juego
podria cambiar de una carga a otra —y ese titulo es la clave
de los avisos, o sea que cambiarlo levanta un 🔔 de «campaña
nueva» que no lo es—. Con la marca, manda siempre el titulo
de una campaña que casa por si misma.
```

## Nota 47

Junto a: `` function _campaignKeyScore(ct, key) { ``

```text
LAS ENTRADAS INDEXADAS POR CAMPAÑA SE PUNTUAN APARTE, y no con _titleScore. Su
clave es «<campaña> - <juego>», asi que la mitad de delante es el nombre de la
CAMPAÑA; la ultima rama de _titleScore compara las mitades de delante DANDO POR
HECHO que las dos son el juego, y ahi eso es falso.

Lo que costaba: con «CONTROL Resonant launch - CONTROL Resonant» en el mapa, la
fila del JUEGO —«CONTROL Resonant - Twitch Gaming»— sacaba con ella la misma
puntuacion que con su propia entrada («control resonant», 16 letras), y al
empatar ganaba la que se hubiera guardado antes: las campañas de recompensas se
recorren primero, asi que la tarjeta del juego enseñaba los premios de la
campaña de recompensas.

Lo unico que se quita es esa rama. Quitar ademas las subcadenas fue de mas y lo
canto test-panel-antes-de-las-filas: la campaña «Pokémon» —sin `game` y sin
`brand`, asi que su clave es el nombre pelado— la encuentra su fila «Pokémon -
Pokemon» justamente por ahi, y sin eso la fila se quedaba sin marca de coste.
```

## Nota 48

Junto a: `` function _apiEntryForCard(titleText, domGameId, cerrada = false) { ``

```text
Lo que la fila de la pagina NO puede saber por si sola. Una fila dice
«<juego> - <estudio>» y nada mas, pero el filtro de la API mira ADEMAS el
nombre de la campaña, asi que una campaña que casa solo por ahi entraba en el
panel y la pagina la dejaba sin marcar: dos respuestas distintas a la misma
pregunta, y la unica pista era el contador de «casan por algo que no esta en
el titulo». Visto el 2026-08-13 con «OneState - Chillbase», que casa por
`twitch` porque lo lleva el nombre de la campaña, no la fila.

El cruce se exige EXACTO —mismo id de juego, o mismo nombre de juego entero— y
deliberadamente NO se usa _findEntryForTitle, que puntua por subcadena:
aflojar el filtro de la pagina con una regla laxa marcaria filas de mas, que
es peor que la falta que arregla. Las dos vias se complementan: el nombre
falla cuando la pagina lo traduce y el id falla cuando la fila no trae
caratula.

CADA FILA BUSCA SOLO EN LAS DE SU LADO: la abierta en las abiertas
(`_apiDropNames`) y la cerrada en las cerradas. Antes se miraban las dos porque
la fila no sabia aun de que lado del separador caia, y por el cruce por id de
juego eso dejaba que una campaña CERRADA metiera en el panel la fila abierta
de su juego. Reportado el 2026-11-15 con League of Legends: «Worlds 2026 Chat
Badge» y «K/DA Chat Badge», de Twitch Gaming, casaban por `twitch` y cerraron
ese dia; la unica abierta, «Worlds - Sub Drop Pt. 2» de Riot Games, no casa con
nada. La fila abierta del juego entraba igual —con el chip `twitch` de las
cerradas— y salia en Abiertos SIN NINGUNA recompensa, porque las recompensas
se buscan solo entre las abiertas (_findEntryForTitle) y alli no habia nada
del juego. Ahora esa fila no entra, y el juego se queda donde le toca: en
Cerrados, con sus campañas de Twitch Gaming.
```

## Nota 49

Junto a: `` function _subsCost(subs) { ``

```text
LO QUE PIDE UN TRAMO QUE NO PIDE TIEMPO.

Hay reward campaigns que se desbloquean con SUSCRIPCIONES y no viendo el
directo: su `minuteWatchedGoal` es 0 y el requisito de verdad esta en
`subsGoal`. Como el panel solo sabia de minutos, esas recompensas salian con la
etiqueta pelada y el tooltip vacio —el unico caso en el que una etiqueta no
dice nada al pasar el raton—, que se lee como "esto es gratis" cuando es lo
contrario: es lo unico que cuesta dinero.

SE DICE QUE HACE FALTA UNA SUSCRIPCION, NO CUANTAS. El numero llega —es
`subsGoal`— y se pinto durante un dia, pero no describe lo que pide la campaña:

  «First Partners Collection» de Pokemon reparte TRES emblemas, y cada Great
  Ball se consigue con UNA suscripcion, propia o regalada: hacen falta tres. La
  API declara `subsGoal: 2` en la unica de sus tres campañas que pide subs
  (volcado del 2026-09-11, detallado mas arriba), y el 3 no aparece en ningun
  campo de la respuesta.

O sea que la cifra ni coincide con la pagina ni se puede deducir de aqui, y
pintarla es dar por cierto un numero que la propia campaña desmiente. Se dice
el TIPO de requisito, que es lo que si consta y es lo que cambia la decision
—esto no se saca mirando, se saca pagando—; el cuanto lo explica la pagina de
la campaña, que es la unica fuente que lo tiene bien.

Por eso la unidad va SIEMPRE en singular, y con ella se fue `subsShort` (el
plural) de los 16 idiomas: sin cifra delante no hay nada que concordar.

Escrito en un solo sitio porque lo usan la etiqueta del panel, su tooltip y el
texto que copia el 🔗, y son tres sitios que tienen que decir lo mismo.
```

## Nota 50

Junto a: `` const grouped = new Map(); ``

```text
Group by minutes: un chip por tramo de visualizacion. Dentro del chip va
un span POR DROP, no un texto unico. El drop es la unidad de reclamo
—un tramo entrega todas sus recompensas de golpe—, y una campaña puede
tener varios drops en el mismo tramo, cada uno con su propio estado.

El tramo son sus DOS requisitos, minutos Y subs, y no solo los minutos:
un tramo que pide suscripcion caia en el grupo 0 junto a los gratis, y alli
el deduplicado por nombre lo fundia con ellos en una etiqueta sin coste.

Pero las subs entran en la clave como SI/NO, no por su cifra. La etiqueta
ya no escribe cuantas (ver _subsCost), asi que separar por ese numero
partiria un premio en varias etiquetas de TEXTO IDENTICO —tres «Great Ball
(sub)» seguidas, que no se leen como tres escalones sino como un fallo de
pintado— y el deduplicado por nombre no podria juntarlas, porque viven en
grupos distintos. Agrupar por lo que se muestra es lo unico que mantiene
«una etiqueta, una cosa que decir».
```

## Nota 51

Junto a: `` const concedidos = []; ``

```text
LO QUE LA CAMPAÑA YA TE DIO, cuando lo que ofrece es un CONTENEDOR.

Las reward campaigns reparten Poké Balls, y una Poké Ball no es una
recompensa que se tenga: es una caja que se abre sola al cumplir el tiempo
y suelta un emblema. El historial apunta el emblema —«Pichu»— y no la caja,
asi que por el camino normal esta fila no puede marcarse NUNCA: su id no
existe en el historial (verificado el 2026-09-01, ver _earnedRewardsByCampaign).

Este chip dice QUE te dio, que es otra pregunta que si la bola esta hecha.
Esa segunda la responde ahora _isDropClaimed contando grupos contra
concesiones (2026-09-08), asi que la bola SI puede acabar tachada; lo que
no cambia es que el nombre de lo concedido solo se sabe por aqui. Los dos
se pintan: «✓ Poké Ball» dice que no queda ninguna por abrir y «✓ Pichu»
dice lo que salio de ella.
```

## Nota 52

Junto a: `` function _watchedMinutesFor(drop) { ``

```text
Minutos ya vistos. Twitch lo EXPONE dentro de cada tramo, pero el numero
es de la campaña, igual que en Kick. Verificado en un volcado real de
/drops/inventory: los 5 tramos de EWC 2026 (60/120/180/360/720 min)
marcaban 131 los cinco, y los 6 de Ignite MSF marcaban 75 los seis, con
dos ya reclamados. De ahi salen tres reglas:
  - reclamar un tramo NO reinicia el contador;
  - terminar una campaña cuesta el tramo mas alto que quede sin reclamar,
    NO la suma de los pendientes;
  - lo visto puede pasarse de lo requerido (131 > 120), asi que restar
    sin un Math.max(0, ...) daria negativos.
Devuelve null —no 0— mientras no haya llegado el inventario: decirle "te
faltan 10 h" a quien lleva 9 vistas es peor que no decir nada. Un drop
ausente del inventario si es un 0 real: la campaña no esta en curso, o sea
que no la has empezado.
```

## Nota 53

Junto a: `` function _computeUrgency(entry) { ``

```text
Recibe la entrada del API ({drops, endAt}) y no solo los drops, por el
`endAt` de la entrada, que es el respaldo de los tramos que no traen el suyo.
Devuelve {level, minutesLeft, needed, minNeeded, feasible, unclaimed} o null si
no corre prisa.

EL CIERRE ES EL DE LA CAMPAÑA DE CADA TRAMO, NO EL DE LA ENTRADA. La entrada va
por JUEGO y funde todas sus campañas, pero su `endAt` es solo el de la primera.
Reportado el 2026-11-29 con Marvel Rivals: la tarjeta juntaba la campaña del
28-29 de noviembre, ya completa, con «2026 Grand Finals IV», que cierra el 27 de
diciembre y tenia cuatro tramos a medias. El aviso decia «cierra en 3 h · te
faltan 6h 34m» midiendo los tramos de diciembre contra el cierre de la campaña
terminada. Ahora manda el cierre mas proximo DE LO QUE TE FALTA —lo mismo que
hace Kick, donde cada recompensa trae su `ends_at`—, y los minutos solo se
cuentan de los tramos que cierran en ese plazo.
```

## Nota 54

Junto a: `` let needed = null; ``

```text
De los tramos que quedan se sacan DOS numeros, porque responden a
preguntas distintas y confundirlos es lo que hacia enganosa la linea:
  needed    = el mas caro -> lo que cuesta llevarse TODO lo que queda.
              Es el numero que se enseña: el minuto no cuenta si te
              dejas recompensas por el camino.
  minNeeded = el mas barato -> lo unico que decide si todavia se puede
              sacar algo. Si el mas barato no entra, ninguno entra, y
              por eso es el que manda en "no da tiempo".
Como el contador es por campaña y no por tramo, reclamar uno no reinicia
nada: el resto de cada tramo se mide siempre contra los mismos minutos
vistos. Por eso el total NO es la suma de los pendientes, sino el mas
alto. Se ignoran los de resto 0 (ganados y sin reclamar): ahi no falta
tiempo, falta pulsar, y eso se cuenta aparte.
```

## Nota 55

Junto a: `` function _passesViewFilter(id, entry) { ``

```text
=============================================
FILTROS DE VISTA: QUE TARJETAS SE ENSEÑAN
=============================================

Una lente sobre el panel, no una segunda lista de keywords: no tocan el
resaltado de la pagina, ni las marcas de la tarjeta, ni las
notificaciones. Por eso se pueden encender y apagar sin consecuencias y
sin recargar.

Se combinan en Y —todos los encendidos tienen que cumplirse—, que es lo
que se espera al ir sumando condiciones.

Solo actuan sobre Activos a proposito: en Cerrados ya no queda ninguna
decision que tomar.

REGLA DE ORO: lo que no se puede juzgar NO se esconde. _isDropClaimed y
_isDropEarned devuelven null hasta que llega el inventario; si eso
contara como "no cumple", el panel apareceria vacio durante el arranque y
pareceria roto justo cuando el usuario acaba de entrar.
```

## Nota 56

Junto a: `` function _remainingMinutes(drops, mode) { ``

```text
=============================================
LO QUE TE QUEDA Y EN QUE ORDEN
=============================================

Minutos de visualizacion que te faltan de una campaña. Dos lecturas del
mismo dato, porque son dos preguntas distintas y cada una tiene su sitio:
  'max' = lo que cuesta llevarte TODO lo que queda, o sea el tramo
          pendiente mas caro. Es lo que enseña la ⏱ de la tarjeta.
  'min' = lo que cuesta sacar algo, o sea el tramo pendiente mas barato.
          Es lo que ordena "lo mas barato", que desde el 2026-12-17 le
          pasa solo los tramos de tiempo (nota 211).

El mas caro y no la suma de los pendientes, porque el contador de Twitch es
por campaña: los minutos que llevas cuentan para todos sus tramos a la vez.

Ninguna de las dos mira fechas: es lo que cuesta, corra prisa o no. El
"te faltan" del aviso de cierre es otra cuenta y va por su lado.

Tres valores con tres significados distintos, y hay que respetarlos:
  null = no se sabe (sin inventario) o no queda nada pendiente
  0    = ya te lo ganaste y solo falta pulsar
  >0   = minutos de visualizacion que te faltan
```

## Nota 57

Junto a: `` const RELEER_TRAS_MUTACION_MS = 1000; ``

```text
RELEER EL INVENTARIO TRAS RECLAMAR (ver _esReclamoDeDrop, arriba del todo).
Dos avisos con dos margenes, sobre UN solo temporizador:
  - la respuesta de la mutacion: Twitch ya lo ha apuntado, basta 1 s;
  - el clic en el boton de reclamar: es el respaldo por si el nombre de la
    mutacion cambia, y sale ANTES de que Twitch conteste, asi que espera 4 s.
Cada aviso reprograma el temporizador, de modo que una tanda de reclamos —la
casilla los pulsa escalonados de 150 ms— acaba en UNA sola consulta, despues
del ultimo. Mismo esquema que _scheduleProgressRefetch en el script de Kick.

Y SI LA RELECTURA LLEGA SIN EL RECLAMO, SE VUELVE A PEDIR. Reportado el
2026-10-16: con el reclamo automatico, a veces el chip se quedaba en 🎁 hasta
recargar. Con una sola relectura, una respuesta que todavia no traiga el
reclamo apuntado —el reclamo tarda en contestar, o el inventario va un paso
por detras— se quedaba como la ultima palabra. Cual de las dos pasa no esta
visto; la consola lo dice ahora: cada aviso escribe por donde llego, y cada
reintento, que el inventario seguia sin darlo por reclamado.

El reintento se decide por el DATO y no por el reloj: solo si tras releer
sigue habiendo un tramo cumplido y sin reclamar (_quedaGanadoSinReclamar). Con
todo apuntado no hay consulta de mas, y con un tramo que no se puede reclamar
—p. ej. falta vincular la cuenta— el tope lo deja en dos.
```

## Nota 58

Junto a: `` const VIAJE_KEY = 'twitch_drops_viaje_reclamo'; ``

```text
=============================================
DE CAMPAÑAS AL INVENTARIO A RECLAMAR, Y DE VUELTA (2026-12-01)
=============================================
Pedido ese dia: con la reclamacion automatica puesta y la pestaña en «Todas las
campañas», que vaya al inventario, reclame y vuelva. Los botones de reclamar solo
existen en el inventario, asi que una pestaña que se queda en campañas —que es
donde se deja el panel abierto, y que se recarga sola cada 15 min— no cobraba
nunca nada: el 🎁 se quedaba ahi hasta que entraras tu.

NO es el recorrido que se quito (ver «AQUI YA NO SE CAMBIA DE PESTAÑA», en
waitForDropsFunction). Aquel te sacaba del inventario a campañas en CADA carga para
leer el DOM, con un velo tapando la pagina; este solo sale cuando hay algo que
cobrar, va en el otro sentido y no tapa nada.

Los frenos, por orden:
  · la CASILLA, la misma que ya enciende el reclamo en el inventario;
  · algo GANADO SIN RECLAMAR segun el inventario —el dato del 🎁—, sin contar
    emotes ni emblemas, que Twitch concede solos y no tienen boton;
  · UNA VEZ POR DROP. Cada id por el que se viaja queda apuntado (una semana), asi
    que lo que no se pueda cobrar desde ahi —p. ej. el que pide «Conectar», que
    la casilla nunca pulsa— no te saca de campañas cada 15 minutos. Se viaja otra
    vez solo cuando aparece algo nuevo;
  · NADA ABIERTO: con un dialogo delante —el de canales del script, la oferta de
    un codigo— se espera a que se cierre;
  · y la VUELTA solo si sigues en el inventario: si en medio te fuiste a otra
    parte, el viaje se da por cancelado y no se te arrastra a ningun sitio.

Se navega pulsando las PESTAÑAS de la pagina (el `role="tab"` de la `tablist`),
que son navegacion de SPA, y no los «inventario de Drops» de las descripciones de
las campañas, que apuntan a lo mismo pero no estan garantizados como SPA. Y el
viaje en curso se guarda en `sessionStorage` —esta pestaña, y sobrevive a una
recarga— para poder terminarlo si a medio camino la pagina se recarga entera.
```

## Nota 59

Junto a: `` function playBeep() { ``

```text
=============================================
FUNCIONES DE AUDIO / NOTIFICACION SONORA
=============================================

Aqui vivian las notificaciones de ESCRITORIO: se pedia permiso al cargar
—un cuadro del navegador nada mas entrar en Twitch, sin haber pedido nada—
y luego se lanzaba una notificacion nativa, con GM_notification de respaldo.
Se van enteras. Lo que avisa de un cambio sigue siendo el 🔔 del panel, el
contador en el titulo de la pestaña y el pitido; todo eso vive DENTRO de la
pagina, que es donde el aviso significa algo. Con ellas se va el permiso que
se pedia y el @grant GM_notification.
```

## Nota 60

Junto a: `` const MODAL_CLASS = 'twitch-drops-modal'; ``

```text
EL ANCHO DEL MODAL EN PANTALLAS ESTRECHAS
==========================================
El ancho de la caja lo decide su CONTENIDO, acotado entre el minWidth y los
520px de abajo. Con textos cortos —el detalle de un drop lo es: dos lineas y
un boton— se queda pegada al minimo. En un movil de verdad eso llena la
pantalla y se ve bien; en una ventana de tamaño medio se ve como una tarjeta
pequeña en medio de mucho hueco. No es que falle nada: es que 340px son
muchos en un visor de 400 y pocos en uno de 900.

Asi que por debajo de 1024px se le da un ancho de verdad en vez de dejarla
encogerse: el 96% del visor hasta el MISMO tope de 520px que ya tenia. Por
encima de 1024 no cambia absolutamente nada.

Va como regla CSS y no como estilo inline a proposito: asi responde a girar
el movil o a redimensionar la ventana sin tener que cerrar y volver a abrir.
Y se aplica a TODOS los modales del script —detalle, informacion, entrada de
texto— porque los tres salen de esta misma caja y uno solo comportandose
distinto se leeria como un fallo.
```

## Nota 61

Junto a: `` if (checked) { cleanInventory("expired"); } else { _revalidarEscondidos(); } ``

```text
Quitarla ya no recarga la pagina, como en la pestaña de campañas de
Kick. Lo que la casilla escondio lleva su motivo apuntado (baldosa,
caducada), asi que el repaso de siempre lo devuelve —ver
_sigueCuadrando— y lo descartado con la ✕ se queda escondido. Un
barrido que siga en marcha deja de esconder y de reclamar en su
siguiente vuelta (ver `modo` en cleanInventory).

Lo que NO se deshace, ni antes con la recarga: lo que ya se reclamo,
y las notificaciones que se borraron, que son el boton de borrar del
propio Twitch.
```

## Nota 62

Junto a: `` renderNotificationsTab(); ``

```text
LA SOLAPA DE NOTIFICACIONES, PINTADA AL CONSTRUIR EL PANEL.

`buildPanel` crea el panel vacio y hasta ahora solo lo llenaba quien pasara
despues por `renderNotificationsTab`, que NO es todo el mundo:
  · `/drops/campaigns` la llama al final del escaneo, asi que alli salia
    siempre y por eso el fallo parecia intermitente;
  · `/drops/inventory` no escanea —su rama hace `cleanInventory` y
    `_rerenderPanes`, y ninguna de las dos la llama—, asi que el pane se
    quedaba con CERO hijos: ni notificaciones ni el «no hay ninguna».
    Reproducido con jsdom sobre el volcado del inventario el 2026-09-12.
  · `_processSnapshotsFromAPI` solo la llama `if (hasChanges)`, o sea que
    cuando no cambiaba nada tampoco tapaba el agujero.
  · y al cambiar de tema el panel se reconstruye, pero el repintado va
    dentro de un `if (active.length || expired.length)`.

Ponerlo aqui los cierra los cuatro de una vez, que es la razon de que vaya
en la construccion y no en cada uno de los caminos: el estado inicial de un
pane es cosa de quien lo crea.

No hace ruido: la rama con notificaciones pendientes NO llama a
`updateNotificationTitleAndSound` —solo lo hace la vacia, para CALLAR el
sonido—, asi que repintar lo ya guardado no suena. Sonar aqui habria sido
ademas un aviso por notificaciones viejas, que es justo lo que no se quiere.
```

## Nota 63

Junto a: `` const PANEL_Z = 9999; ``

```text
EL PANEL SE METE DEBAJO DE LOS MENUS Y MODALES DE TWITCH, no encima.

Pedido el 2026-10-15 con capturas: el menu de la cuenta, el de Bits, los
susurros, las menciones, las notificaciones y el de Prime/Luna se abrian POR
DEBAJO del panel. Medido ese dia: Twitch los monta todos igual, como un
`.ReactModal__Overlay--after-open` dentro de `.tw-dialog-layer`, una capa
colgada de <body> con `z-index: 5000`. El panel tenia 9999.

Lo mismo que en Kick: no se copia el 5000, se lee de la capa abierta y el panel
se pone una por debajo; al cerrarse vuelve a 9999. Se mira el overlay y no la
capa, porque la capa se queda montada y vacia cuando no hay nada abierto.
```

## Nota 64

Junto a: `` const TWITCH_CAMPAIGNS_URL = 'https://www.twitch.tv/drops/campaigns'; ``

```text
=============================================
CAMPAIGN CARD RENDERING (Kick-style)
=============================================

=============================================
COMPARTIR UNA CAMPAÑA
=============================================
El enlace profundo de Twitch a una campaña concreta es
/drops/campaigns?dropID=<id de campaña>. Que `dropID` sea el ID DE CAMPAÑA
—y no el del tramo— esta verificado por dos sitios del propio codigo:
  · _gqlGetCampaignDetails recibe una variable que Twitch llama `dropID` y
    se le pasa `campaign.id`;
  · el enlace del inventario (a.tw-link[href*="dropID="]) es de campaña, no
    de tramo, segun la nota ya verificada sobre DOM real en _findPerCardWrapper.
Y la ruta quedo COMPROBADA EN VIVO el 2026-08-08: abriendo el enlace copiado
por el 🔗, Twitch reconoce el id y despliega esa campaña.

Vale TAMBIEN para las reward campaigns, y esto cambio el 2026-09-08. Aqui se
decia que Twitch no reconocia su id —cierto de «FF14 Support a Streamer» el
2026-08-08— y que por eso sus entradas iban sin `campaignId`. Ya no: el propio
panel del canal enlaza `?dropID=<rc.id>` para la campaña de Pokemon, y los tres
ids de esa campaña despliegan su acordeon en /drops/campaigns. El porque
completo, con los ids y la parte que sigue sin garantizarse, esta en el
comentario de la rama donde se construyen esas entradas.

cleanInventory sigue volcando en consola el primer href real que encuentra:
ya no hace falta para comprobar la ruta, pero es lo que avisaria si Twitch
la cambiara.
```

## Nota 65

Junto a: `` const _imgTries = [...new Set( ``

```text
La caratula primero y la imagen de la campaña de respaldo, para que la
misma campaña se vea igual aqui y en /drops/campaigns. Sin candidatos no se
pinta nada, como antes.

El orden NO es cosmetico: la que DA la API va delante de las dos que se
componen con el id, porque un candidato compuesto que no exista no falla
—Twitch redirige a su placeholder y el `onerror` no salta— asi que la
cadena de respaldo no puede corregirse a si misma (ver _boxArtCandidates).
Con la URL buena delante, en las campañas donde la API la trae ya no se
adivina nada.
```

## Nota 66

Junto a: `` function _apiDateRange(entry) { ``

```text
=============================================
RENDER RESULTS IN PANEL
=============================================

---------------------------------------------
LAS CAMPAÑAS QUE NO ESTAN DELANTE
---------------------------------------------
El escaneo del DOM solo ve /drops/campaigns. Entrando por el inventario no
hay ni un acordeon que leer, y antes eso se resolvia yendo a campañas y
volviendo; ahora lo que falta se saca de la API, que devuelve la lista
entera en una peticion (ver waitForDropsFunction).

Se dedupla contra lo ya escaneado por TITULO: la campaña que si esta delante
se queda con su tarjeta del DOM, que es mejor —lleva el rango de fechas tal
y como lo escribe Twitch y sabe hacer scroll hasta ella—. De la API vienen
solo las que no tienen tarjeta propia.
```

## Nota 67

Junto a: `` const titleFold = _fold(title.toLowerCase()); ``

```text
Se mira el titulo entero Y el nombre del juego a secas, porque las
dos fuentes lo componen por su cuenta: el DOM pega el estudio que
imprime la pagina y la API el `owner.name` de la campaña, que no
siempre es la misma cadena. Comparando solo el titulo completo, un
"Rust - Facepunch Studios" y un "Rust - Facepunch" son campañas
distintas y la tarjeta salia DOS veces en /drops/campaigns, que es
donde el DOM ya las trae todas. Sin riesgo de esconder de mas:
_apiDropNames va indexado por juego, asi que por juego hay como
mucho una entrada de la API a la que renunciar.

`seen` llega ya doblado desde renderResults, asi que la entrada de la
API se dobla tambien: si no, «Pokémon - Pokemon» escaneado y «Pokemon
- …» de la API son dos cosas y la campaña sale dos veces.
```

## Nota 68

Junto a: `` function _snapshotFieldsOf(drop) { ``

```text
Los campos que entran en el snapshot son los que definen "la campaña
cambio". Se proyectan de forma explicita en vez de serializar el drop
entero: los objetos de _apiDropNames llevan ademas identidad (id,
benefitIds) y, sobre todo, NO puede entrar aqui nada que dependa del
usuario. Si el estado de reclamado formara parte del snapshot, reclamar un
drop marcaria su campaña como cambiada y levantaria un 🔔 falso cada vez.

Las subs que pide un tramo (`drop.subs`) NO entran, y es a proposito: añadir un
campo cambia el JSON de TODAS las campañas, incluidas las que no tienen subs, y
el primer arranque con la version nueva levantaria un 🔔 falso en cada una. Lo
que se perderia a cambio es avisar de que una campaña cambio su escalon de 2 a 3
subs, que no se ha visto ocurrir; el dia que pase, este es el sitio.
```

## Nota 69

Junto a: `` const SCROLL_MARGIN_TOP = "100px"; ``

```text
=============================================
ENFOCAR UNA CAMPAÑA EN LA PAGINA
=============================================
Deja el TITULO de la campaña pegado al borde de arriba.

El nodo escaneado es `div.accordion-header`, que ya ES la fila del titulo, asi
que no hay que buscar ancla dentro como en Kick. Lo que si hace falta es el
`scroll-margin-top`: el ACTIVE_STYLE que lo lleva se aplica al PADRE del nodo
—es el que se resalta—, y el margen solo cuenta en el elemento al que se hace
scroll. Sin ponerlo aqui, la cabecera fija de Twitch se come el titulo justo
cuando acaba de llegar.
```

## Nota 70

Junto a: `` function _expiredPageHeaders() { ``

```text
Busca en la pagina la cabecera de campaña que se llama asi. Hace falta ademas
de lo escaneado por un caso concreto: una campaña puede estar en el panel
porque su NOMBRE DE CAMPAÑA caso una keyword, y ese nombre no sale en el DOM
—la pagina imprime juego y estudio—, asi que el escaneo, que filtra por lo que
lee del DOM, ni la mira. Esta si.
Que cabeceras caen BAJO el separador de «Cerrados». Devuelve null cuando la
pagina no lo tiene, que no es lo mismo que «ninguna esta cerrada»: sin
separador no se puede saber de que lado esta cada una, y eso hay que poder
distinguirlo de un conjunto vacio.

Se reproduce el mismo criterio que usa el escaneo —posicion respecto al h4—
en vez de inventar otro: si los dos no coinciden, la tarjeta que se resalta y
la que se enfoca dejan de ser la misma.
```

## Nota 71

Junto a: `` const FOCUS_TARGET_TTL_MS = 30000; ``

```text
=============================================
IR A UNA CAMPAÑA QUE NO ESTA EN ESTA PAGINA
=============================================
Estando en el inventario, el panel lista campañas que viven en /drops/campaigns.
Pulsar una significa "llevame alli", y llegar no basta: hay que dejarte delante
de la campaña.

Antes no se intentaba siquiera. La tarjeta de la API se iba por una rama que
navegaba y volvia sin apuntar destino, y la del DOM apuntaba en una variable
en memoria cuyo consumidor cruzaba por `id`; los ids son `drop-match-N-status`
y se reparten POR ORDEN en cada escaneo, asi que el de antes de navegar no
significa nada al llegar. Y su ultimo recurso hacia scroll a la tarjeta DEL
PANEL, que es la que acabas de pulsar: se daba por bueno sin mover la pagina.

El destino va a GM_setValue en vez de a una variable. Las pestañas de Twitch
son navegacion de SPA y la memoria sobreviviria, pero eso es justo lo que no
se puede comprobar leyendo codigo: asi el arreglo vale igual si un dia esa
navegacion recarga, y la pregunta deja de importar.

Caduca a los 30 s: si la navegacion no llega a ocurrir, un destino olvidado
haria saltar el scroll en una visita cualquiera de mañana sin que nadie lo
hubiera pedido.
```

## Nota 72

Junto a: `` const PANEL_FOCUS_MS = 20000; ``

```text
=============================================
Y LA MISMA CAMPAÑA, ENFOCADA TAMBIEN EN EL PANEL
=============================================
Pulsas una tarjeta del panel estando en el inventario, el script te lleva a
campañas y enfoca la campaña en la pagina. Pero el panel se RECONSTRUYE con el
cambio de pagina —buildPanel lo crea de cero—, asi que su lista vuelve arriba
del todo y a la solapa que toque (🔔 si hay avisos), y la tarjeta que acabas de
pulsar ya no esta a la vista. Pedido el 2026-10-02: que el panel tambien vuelva
a ella.

NO SE PONE UNA VEZ: SE REPONE DURANTE UN RATO. El panel se repinta varias veces
al llegar —el escaneo, la API, el inventario, las filas que React monta tarde—
y cada repintado crea las tarjetas de nuevo y deja la lista donde caiga. Asi
que el foco vive unos segundos y cada pintado lo vuelve a aplicar (al final de
renderResults y de _updateAllCardsWithDropNames). Se suelta antes si tocas el
panel, que es la señal de que ya lo estas usando tu.

Lo que hace, y nada mas: abrir la solapa de la tarjeta, desplazar la lista del
panel hasta dejarla en medio y marcarla. La lista se desplaza a mano y no con
scrollIntoView, que movería tambien la PAGINA y le quitaria el sitio a la
campaña que se acaba de enfocar alli.

LA MARCA SE CAMBIO EL 2026-12-11, porque no se veia. Era un contorno de 2 px
del color de la solapa, por fuera: el mismo morado del borde que llevan TODAS
las tarjetas abiertas, asi que la marcada parecia una mas. Y como la lista la
deja arriba del todo cuando no cabe centrada, el borde de la lista recortaba
el contorno por arriba. Visto en el navegador: la tarjeta SI subia y llevaba
`data-panel-focus`, pero el usuario no veia ningun foco. Ahora lleva un velo
del acento por encima del fondo —`backgroundImage`, que se pinta sobre el
`backgroundColor` de la tarjeta sin tocarlo, y se quita con el foco— y el
contorno va por dentro (`outlineOffset: -2px`), donde nada lo recorta.
```

## Nota 73

Junto a: `` const artAlt = (imgEl && imgEl.alt ? imgEl.alt : '').trim(); ``

```text
EL NOMBRE DEL JUEGO ENTRA POR EL `alt` DE LA CARATULA.

Hasta aqui el texto que se comparaba era `titulo + estudio`, y eso da por
supuesto que la fila dice de que juego es. NO SIEMPRE LO DICE: la cabecera
del acordeon puede traer UN solo <p> en vez de dos, y entonces el estudio
se queda vacio. Reportado el 2026-09-04 con «Treasure Hunt Drop»
(Minecraft): salia en el panel como «Treasure Hunt Drop - Minecraft» —la
API si sabe el juego— pero su fila no se marcaba, porque en
`"treasure hunt drop "` la keyword `minecraft` no aparece por ningun lado
y no puede aparecer nunca. Al lado, Pokemon SI se marcaba: su cabecera
trae los dos <p> («Pokémon» y «Pokemon»).

El `alt` de la caratula es el nombre del juego —«Minecraft»— y esta en la
fila, asi que la fila pasa a delatarse sola. Se elige esto y no preguntarle
a la API por dos razones:
  · es señal LOCAL del DOM, asi que no depende de que las dos fuentes se
    reconozcan entre si —que es precisamente lo que falla aqui: la clave de
    una reward campaign es `campaña - juego` y la fila solo dice la campaña—;
  · no puede casar varias campañas a la vez, que es el riesgo del cruce por
    id del juego (ver _domAliasFor).

Y entra en el MISMO texto que ya se usaba, no en un segundo criterio: asi
las negativas siguen mandando —un `-minecraft` descarta esta fila igual— y
la etiqueta de la tarjeta puede explicar por que aparece.
```

## Nota 74

Junto a: `` const domGameId = _gameIdFromBoxArt(imgSrc); ``

```text
La caratula del acordeon lleva el id del juego, que es lo unico que
no se traduce. Se apunta como el nombre que la PAGINA usa para ese
juego, para que la entrada de la API se reconozca por el (ver
_domTitleByGameId). Se apunta de todas las filas que casen o no: antes
solo se aprendia de las que ya casaban, y el alias sirve justamente
para reconocer las que su propio texto no delata.

PERO SOLO DE LAS FILAS QUE DICEN DE QUE JUEGO SON, que son las que
traen DOS <p>: el juego y el estudio. La cabecera de un solo <p> se
titula con el nombre de la CAMPAÑA, y apuntar eso como apodo del juego
es meter una mentira en el mapa que decide que entrada de la API le
toca a cada fila.

Reportado el 2026-09-21 con CONTROL Resonant, que tiene dos campañas
abiertas —una de drops y una de recompensas— y las dos se llaman
«CONTROL Resonant launch». La fila de recompensas trae un solo <p> con
ese nombre, asi que el juego 1338428218 quedaba apodado «control
resonant launch»; con ese apodo, _findEntryForTitle le daba a la fila
la entrada de la campaña de DROPS con puntuacion de coincidencia
exacta, y la fila enseñaba los premios de la otra campaña (y su coste:
«⏱ 1h» donde lo suyo son 4 h). De paso, la entrada de la API se
consideraba ya vista por ese mismo apodo y la tarjeta del juego
desaparecia del panel.

Las tres filas reales verificadas dicen lo mismo:
  · «Pokémon» + «Pokemon»            (2 <p>) -> el primero ES el juego
  · «CONTROL Resonant» + «Twitch Gaming» (2) -> el primero ES el juego
  · «Treasure Hunt Drop»             (1 <p>) -> es el nombre de la campaña
Y el caso que justifica el mapa entero —«Eventos especiales - Twitch
Gaming», el juego que Twitch traduce— lleva sus dos <p>, asi que sigue
aprendiendose. No se usa el `alt` de la caratula para decidirlo: ahi
pone el nombre del juego, pero no esta comprobado que la pagina lo
traduzca igual que el titulo, y si no lo tradujera esta comparacion
dejaria fuera justamente el caso para el que existe el alias.
```

## Nota 75

Junto a: `` const tituloDoblado = _fold(displayTitle.toLowerCase()); ``

```text
DOS FILAS CON EL MISMO TITULO SON UNA TARJETA (2026-12-01). «Fallout 76:
World Pets» son dos campañas de recompensas homonimas —60 min una, 1 sub la
otra— y la pagina pinta una fila por campaña. Cada fila hacia su propia
tarjeta en el panel, y las dos salian IDENTICAS, con los dos premios cada
una: todo lo que la tarjeta enseña se busca por titulo
(`_findEntryForTitle`), y la API ya junta a las homonimas en una entrada
(ver `_apiRewardCampaignIdsSinJuego`). O sea que una segunda tarjeta con el
mismo titulo no puede decir nada distinto de la primera: solo repetirla. Y
por la misma razon no toca su aviso, que tambien va por titulo —con dos
filas, cada pasada le cambiaba la clave dos veces—.

La fila SI se marca en la pagina, con su borde y con su propia ⏱ (abajo):
lo que sobra es la tarjeta repetida, no la fila.

Solo dentro de su seccion: una abierta y una cerrada con el mismo titulo
son dos cosas, y cada una va a su solapa.
```

## Nota 76

Junto a: `` function _inventoryContainerOf(img) { ``

```text
ESCONDER, NUNCA QUITAR. Estos nodos son de React, no nuestros, y sacarlos del
arbol deja a Twitch con punteros a hijos que ya no cuelgan de su padre. Al
siguiente repintado revienta con «NotFoundError: Failed to execute
'insertBefore' on 'Node'» dentro de su DropsInventoryPageLatencyTracking-
ErrorBoundary — y ese error boundary no falla en silencio: **borra el
inventario entero**. Reportado el 2026-08-26 escondiendo dos campañas con la ✕
y dejando sola la de Pokemon: al recargar, la pagina salia en blanco.

Es la misma leccion que ya costo la rejilla de Kick (_hideKickClaimedBlocks):
display:none y se acabo.

Y SI HAY PAREJA «DEVOLVER» (`_revalidarEscondidos`), que antes no existia. El
motivo por el que no estaba era bueno —no habia quien la llamara, y escribirla
sin uso es codigo muerto— pero la razon para llamarla ya estaba escrita en el
parrafo siguiente: React REUTILIZA nodos, asi que uno que escondamos puede
volver con otro contenido dentro y quedarse invisible. Quitandolo no pasaba
—React lo recreaba—. Es el mismo riesgo que se acepto en Kick con los bloques
de reclamados, y alli SI hay `_restoreKickClaimedBlocks` para deshacerlo.

Un escondido de este script es por tanto una afirmacion que se vuelve a
comprobar, no una marca definitiva: si el nodo deja de ser lo que era cuando se
escondio, vuelve a la vista. Es lo unico que hace que un error de juicio aqui se
pueda ver y se corrija solo, en vez de dejar media pagina en blanco hasta que
alguien recargue.
El bloque de campaña al que pertenece una imagen de recompensa: nueve padres
arriba. Estaba escrito dos veces dentro del bucle y ahora lo usa ademas
_inventoryImages, asi que vive en un solo sitio: si esa cuenta cambia con un
rediseño, tiene que cambiar en uno.
Y SE COMPRUEBA QUE LO SEA, en vez de dar por bueno lo que haya nueve padres
arriba. Contar a ciegas da por supuesto que toda imagen de recompensa vive
dentro de un bloque de campaña, y eso es FALSO en un inventario donde no queda
nada en curso: ahi la seccion «Reclamada» es una rejilla plana de baldosas, sin
un solo bloque de campaña, asi que los nueve padres se pasan de largo y aterrizan
en el envoltorio de la SECCION —el que lleva su cabecera y su parrafo—.

Esconder eso borraba la pagina entera, cabeceras incluidas. Reportado el
2026-09-04 con la casilla de «ocultar cerrados/completados» marcada, y medido
sobre el volcado (docs/dom-inventory-no-progress-2026-09.html): cero apariciones
de `dropID=` y cero de `inventory-campaign-info`, o sea ninguna campaña; el nodo
que se ocultaba contenia las 12 baldosas Y el texto de la cabecera.

La marca de que algo ES un bloque de campaña es la que ya usa el resto del
archivo: el enlace `?dropID=` de la campaña, o su bloque de informacion. Sin
ninguna de las dos no se devuelve nada, y entonces solo se esconden las baldosas
una a una —que es lo que se pidio— sin tocar el andamio de la pagina. Es la
direccion segura: esconder de menos deja cosas a la vista, esconder de mas borra
el inventario.

Y AQUI YA NO SE CUENTAN PADRES. Contar nueve era una profundidad fija sobre un
arbol que no la tiene, y la diferencia no es un rediseño futuro: esta DENTRO del
mismo inventario. Medido sobre `tests/fixture-inventario-pokemon.html`, de sus 26
imagenes de recompensa
    6  en curso   -> su bloque de campaña esta a  9 padres
    20 ya cobradas -> su bloque de campaña esta a 8 padres
O sea que una recompensa cuelga un nivel MAS ARRIBA en cuanto pasa a cobrada, que
es justo lo que hace reclamarla. Con la cuenta fija, esas 20 aterrizaban un nivel
por encima de su campaña: en el nodo que contiene LAS TRES. Y la guarda de 1.3.5
no lo paraba —`_esBloqueDeCampaña` solo rechazaba los nodos con CERO campañas, no
los que tienen varias—, asi que esconderlo se llevaba el inventario entero.
Reportado el 2026-09-17: «al reclamar el ultimo drop de alguna campaña borra toda
la seccion de inventarios».

Se busca por PROPIEDAD, como ya hacen `_inventoryTileOf` y `_findPerCardWrapper`:
el bloque es el antepasado MAS CERCANO que es una campaña, y se exige ademas que
sea UNA SOLA. Dos o mas es un envoltorio de seccion por definicion, y ahi se
devuelve null en vez de un nodo que alguien pueda esconder. La misma direccion
segura de siempre: de menos deja cosas a la vista, de mas borra el inventario.

Y UNA CAMPAÑA SOLA NO BASTA PARA SER SU BLOQUE. Contar campañas distingue el
bloque del envoltorio de seccion solo si hay mas de una: con UNA en curso, el
envoltorio de «En progreso» y «Reclamada» (`inventory-max-width`) tambien
contiene exactamente una, y desde una baldosa de «Reclamada» era el primer
antepasado con campaña. Se tomaba por el bloque de esa campaña, y como iba a
medias el barrido escondia todo lo cobrado de dentro: la rejilla de
«Reclamada» entera. Reportado el 2026-10-16 con dos sesiones de la misma
cuenta, una con cuatro campañas en el DOM (bien) y otra con una (vacia).

Lo que si separa los dos casos son las REJILLAS: un bloque de campaña trae una
sola `tw-tower` —la de sus tramos, medido en los seis volcados de inventario—
y el envoltorio trae ademas la de «Reclamada». En cuanto se abarcan dos, ya no
hay ningun antepasado mas arriba que sea una campaña.
```

## Nota 77

Junto a: `` function _inventoryTileOf(img) { ``

```text
LA BALDOSA a la que pertenece una imagen de recompensa.

Se busca por una PROPIEDAD y no contando padres: la baldosa es el nodo mas
grande que contiene ESA imagen y ninguna otra. Contar —seis arriba— da por
hecho una profundidad fija, y eso es falso entre los dos inventarios que
existen: medido sobre los dos volcados, en el anidado los dos criterios dan el
MISMO nodo en 4 de 4, y en la rejilla plana de «Reclamada» difieren en 12 de
12, porque ahi los seis padres se pasan de largo hasta el `tw-tower` —con las
doce imagenes dentro— mientras el criterio de una sola imagen acierta la
baldosa.

Es la misma forma de preguntar que ya usa _findPerCardWrapper, que sube hasta
el nodo con exactamente UNA barra de progreso en vez de contar niveles.

Ahi el efecto visible coincidia —las doce estaban cobradas, se iban todas— asi
que no se notaba; pero es la misma suposicion que dejo la pagina en blanco un
nivel mas arriba, y con otra forma de inventario volveria a pasarse de largo.
```

## Nota 78

Junto a: `` function _inventoryImages() { ``

```text
LAS IMAGENES POR LAS QUE ARRANCA EL BARRIDO DEL INVENTARIO.

Era `img.inventory-opacity-2` a secas, y esa clase Twitch solo se la pone a
algunas: en el volcado del 2026-08-26 —`tests/fixture-inventario-pokemon.html`,
que es la entrada del test— hay 26 imagenes de recompensa y solo 5 la llevan. No
se notaba mientras CADA campaña aportara al menos una, porque el bucle sube al
bloque entero y desde ahi alcanza a las demas: en ese mismo volcado, una campaña
aporta 1 imagen y gobierna 21.

La de Pokemon rompe esa suposicion: trae UNA imagen y sin la clase, asi que por
ella no entraba nadie. De ahi los tres sintomas a la vez —no se podia descartar
con la ✕, la casilla no la ocultaba y no abria el modal—, que eran uno solo.

Se añade UNA imagen por cada bloque que no aportara ninguna, y ni un nodo mas.
Ampliar el selector a `img.inventory-drop-image` a secas habria metido en el
bucle las otras veinte, cada una decidiendo por su cuenta si esconder el bloque
que comparten: la clase que falta es la excepcion, no la regla.
```

## Nota 79

Junto a: `` function _enlacesDeConectarEn(container) { ``

```text
LO GANADO QUE NO SE PUEDE COBRAR PORQUE FALTA VINCULAR LA CUENTA.

Reportado el 2026-10-27 con «Modern Warfare 4 Launch»: «MW4 Emblem - Point
Man», al 100 % de 20 min, desaparecia con la casilla puesta mientras sus dos
hermanas iban por el 51 y el 38 %. Para el barrido era una baldosa cobrada
—barra llena y nada en curso—, y no lo es: Twitch pone en su sitio, donde iria
el «Reclamar», un enlace-boton «Conectar» a la web del juego
(profile.callofduty.com/cod/twitch/reauth). Esconderla es esconder lo unico que
dice que ese premio sigue esperando, y la casilla no puede cobrarlo por ti.

Cuenta como un boton de reclamar a efectos de esconder, y por lo mismo: es un
premio que aun no tienes. Medido en el inventario real ese dia, el enlace de la
baldosa se distingue de los demas «Conectar» por donde vive:
  · el de la cabecera de la campaña va dentro de `.inventory-campaign-info`
    (con `data-test-selector="DropsCampaignInProgressDescription-connect-
    button"`) y sale tambien en campañas cerradas que no te dieron nada
    —«Fortune's Frontier #2», al 1 %—, asi que no dice que haya algo ganado;
  · el de «Reclamada» es un `<button>` deshabilitado, no un enlace.
Se reconoce sin texto, que esta traducido: un enlace con forma de boton de
Twitch que sale fuera de Twitch.
```

## Nota 80

Junto a: `` const DIR_LINK_SEL = 'a[href*="/directory/category/"]'; ``

```text
=============================================
EL ENLACE DE «CANAL EN VIVO QUE PARTICIPE», FILTRADO POR SU CAMPAÑA
=============================================
Twitch escribe ese enlace apuntando a la CATEGORIA con el filtro de drops
—`/directory/category/<slug>?filter=drops`— y eso lista a todo el que lleve
el tag de drops puesto, participe de verdad en esta campaña o no. El tag lo
pone el canal, asi que no es una promesa de nada: es justo la queja de la que
sale esto.

La misma pagina admite ademas `?dropID=<id de campaña>` y entonces si filtra
por la campaña. Verificado el 2026-09-12 sobre «Halo: The Master Chief
Collection», cruzando el listado filtrado contra los 8 canales que
twitchdrops.app da para esa campaña: SIETE de los ocho, con dos diferencias que
son justo las que confirman que el parametro hace algo.

  · `Griizzzy_` sale en twitchdrops.app y NO en el directorio: no estaba
    emitiendo. Es la asimetria de fondo entre las dos superficies —una lista la
    campaña, la otra lista quien esta EN VIVO— y no un fallo del filtro. De ahi
    que un directorio vacio a horas muertas no signifique campaña sin canales.
  · `TheGravemindTTV` sale en el directorio y NO en twitchdrops.app, y esto
    quedo RESUELTO el 2026-09-12 preguntandoselo a la API en vez de deducirlo
    de la pagina: `allow.channels` de «BTB Ladies Night-SEP12» trae OCHO logins
    —los mismos ocho de twitchdrops.app, `griizzzy_` incluido— y ese canal no
    esta entre ellos. O sea que `?dropID=` NO se limita a la lista de canales
    de la campaña: trae esos y ademas alguno mas de la categoria.

    Por el camino se probaron dos explicaciones por el aspecto de la pagina —el
    marco de color de las miniaturas— y las dos se cayeron. No se decide mirando
    como pinta Twitch sus tarjetas; se decide con el campo que dice quien
    participa.

    LA CONSECUENCIA ES DE TEXTO, no de codigo: este enlace NO puede describirse
    como «los canales que participan», ni en el README ni en la ficha ni en la
    descripcion. Lo que hace es acotar a la campaña en vez de al tag, que sigue
    siendo mejor de lo que Twitch enlaza ahi.

    Lo que sostiene el cambio sigue en pie: con `filter=drops` a secas el
    listado son los del tag y con `dropID` son ocho, siete de ellos los de la
    campaña. Los dos listados no son el mismo.

Y DE CAMINO, por si alguien vuelve con la idea de enseñar los canales en vez de
enlazar el directorio: `allow.channels` llega (verificado el 2026-09-12 con el
hash de entonces), pero en 26 campañas reales venia asi —0 canales en 21, un
canal en 2, y luego 8, 48 y 576—. O sea que en cuatro de cada cinco campañas
NO HAY LISTA porque participa toda la categoria; en las de un canal Twitch ya
lo nombra en la frase; y una lista de 576 no la quiere leer nadie. La franja
donde un desplegable aporta algo es estrecha: una sola de las 26.

AQUI NO HACE FALTA NI LA API NI ADIVINAR EL SLUG: las dos piezas ya estan en
el DOM, una al lado de la otra. Medido con jsdom sobre
`tests/fixture-inventario-pokemon.html`, los dos enlaces del volcado cuelgan
de un `.inventory-campaign-info` que contiene tambien el
`a.tw-link[href*="dropID="]` de SU campaña, cinco niveles mas arriba. El slug
viene ya escrito en el href de Twitch.

Se REESCRIBE el href en vez de añadir un enlace al lado. Es una decision, no
un descuido: el enlace de Twitch lleva a una lista peor que la nuestra, y dos
enlaces seguidos a lo mismo obligan al lector a elegir entre dos cosas que no
sabe distinguir. El precio es que si Twitch cambia esa pagina, esto falla en
silencio; por eso queda la marca `data-drop-dir-filtered` en el ancla y el
recuento en consola.

TRES GUARDRAILES, y los tres existen porque el fallo silencioso seria mandar
al usuario a la campaña EQUIVOCADA, que es peor que no tocar nada:
  · solo se tocan los enlaces que YA traen `filter=drops`. Un enlace de
    categoria a secas no promete drops y no es nuestro.
  · el ambito preferido es `.inventory-campaign-info`; subir contando padres
    es el respaldo, no el camino.
  · si en ese ambito hay mas de un `dropID`, es que se subio de mas y estamos
    mirando el envoltorio de varias campañas: se deja el enlace como esta.

El `@match` del script ya acota esto a las paginas de drops, asi que no hay
enlace de categoria de ningun otro sitio de Twitch al alcance.
```

## Nota 81

Junto a: `` function _nombreDeSuCampaña(a) { ``

```text
EL NOMBRE DE LA SUB-CAMPAÑA A LA QUE PERTENECE UN ENLACE.

Un acordeon es UN JUEGO y dentro caben varias campañas, cada una con su bloque,
su fecha y su propio «Como obtener el Drop» —cuatro en el de LEGO Batman— y
todas enlazando el MISMO slug. Asi que el ambito no puede ser el acordeon: seria
darle a las cuatro el id de una.

El bloque se busca por una propiedad y no contando padres, como ya hacen
`_findPerCardWrapper` y `_baldosaDe`: es el ancestro mas cercano que contiene
EXACTAMENTE UN `<strong>` de nombre de campaña. Los `<strong>` de «Recompensas»,
«Como obtener el Drop» y «Conexion» no cuentan porque viven dentro de
`.drop-details__label`, que es una clase de verdad y no un hash de
styled-components como `hXUAvr` —esas cambian en cada build de Twitch y no se
pueden usar para nada—.

Si al subir se pasa de cero a varios, es que el bloque no existe como tal y se
devuelve vacio: el enlace se queda con lo que Twitch escribio.
```

## Nota 82

Junto a: `` const bloqueInv = a.closest('.inventory-campaign-info'); ``

```text
EN EL INVENTARIO NO HAY `<strong>`: el nombre de la campaña es el primer
`<p>` de su `.inventory-campaign-info`. Verificado con jsdom sobre
`tests/fixture-inventario-pokemon.html`: «SQUADRA SEASON 6.2 Drops» y
«Sorcerer's Grassy Garb», los dos exactos.

Sin esto el modal salia ahi con el titulo y el subtitulo diciendo LO MISMO
—«Canales participantes» dos veces—, porque al no encontrar nombre caia al
generico que ya usa el subtitulo. Visto en la captura del 2026-09-13.

Y ese `<p>` NO es solo de Twitch: el ❌ de descartar se inserta ahi dentro,
justo detras del enlace, asi que su textContent traia el ❌ pegado al nombre
y el modal salia titulado «TSG WarzoneShowdown-SEP26❌». Reportado el
2026-09-26. Se lee de una copia sin lo que pone el script.
```

## Nota 83

Junto a: `` function _dropIDporRecompensas(a, enJuego) { ``

```text
EL DESEMPATE DE LAS HOMONIMAS VIVAS DE UN JUEGO, por lo que reparte cada una
(ver `_apiHomonimosVivosPorJuego`). Se exige lo mismo que en el resto de este
filtrado —mandar a la campaña equivocada es peor que no tocar nada—, asi que
devuelve un id SOLO si:
  · todas las candidatas tienen su lista de recompensas (una sin dato podria
    repartir lo mismo y no se sabria);
  · el bloque enseña al menos una recompensa;
  · y exactamente UNA candidata reparte todas las del bloque. Si dos las
    reparten —la misma recompensa por dos vias, como las dos Great Ball de
    Pokemon—, no hay desempate y el enlace se queda como esta.
```

## Nota 84

Junto a: `` function _juegoDeSuAcordeon(a) { ``

```text
EL JUEGO AL QUE PERTENECE UN ENLACE, leido de la caratula de SU acordeon.

Se sube hasta el primer ancestro que contenga una `div.accordion-header` —el
envoltorio del acordeon— y de ahi sale la caratula con el id dentro. Es el
mismo patron que `_dropIDporVecindad`: se busca por una propiedad y se para en
el primero que la cumple, porque mas arriba estan los acordeones de todos los
demas juegos y ahi el dato ya seria de otro.

El slug que Twitch escribe en el propio href (`/directory/category/lords-mobile`)
sirve para lo mismo y estaba mas a mano, pero cruzarlo con la API obligaria a
fabricar el slug a partir del `displayName` —o sea a adivinar como Twitch trata
los dos puntos, las cifras romanas y los acentos—. El id no se adivina.
```

## Nota 85

Junto a: `` const enJuego = _claveDeCampañaEnJuego(_juegoDeSuAcordeon(a), clave); ``

```text
Cuatro intentos, de mas acotado a menos. Primero dentro de su juego, que
es el unico ambito donde un nombre como «Twitch Drops» significa una sola
campaña, y ahi primero entre las que estan corriendo, que es lo unico que
desempata a las homonimas de un mismo juego (un torneo diario). Los dos
indices globales quedan de respaldo para donde no haya acordeon del que
leer el juego. Una clave anulada por homonimia vale `null` y cae al
siguiente intento.

Y entre el primero y el segundo, el desempate por recompensas: si la clave
viva del juego esta anulada es que hay dos vivas con ese nombre, y entonces
la del juego sin reloj tambien lo esta. Lo unico que queda es lo que reparte
cada una (OSRS, 2026-11-24).
```

## Nota 86

Junto a: `` const DIR_LINK_REWARD_ATTR = 'data-drop-dir-reward'; ``

```text
EL ENLACE DE CATEGORIA DE UNA CAMPAÑA DE RECOMPENSAS, que Twitch escribe a secas.

Las campañas de drops enlazan `/directory/category/<slug>?filter=drops` y de eso
se ocupa lo de arriba. Las de recompensas casi nunca enlazan nada —Minecraft y
Pokemon no nombran categoria—, pero la de CONTROL Resonant (2026-09-23) dice
«Mira 60 minutos de un canal participante [...] en la categoria CONTROL
Resonant» y enlaza `/directory/category/control-2` SIN filtro: la categoria
entera, participe cada canal o no. Es la misma queja que origino el filtrado de
los de drops, asi que recibe el mismo trato: `filter=drops&dropID=<su id>`, y la
negrita de siempre.

De que campaña es el enlace no lo dice el bloque: sus `<strong>` son los minutos
(«60 minutos»), no un nombre, asi que `_nombreDeSuCampaña` devolveria eso. Lo
dice la CABECERA del acordeon —la fila de recompensas se titula con el nombre de
la campaña, un solo <p>, ver el escaneo— y la caratula, que da el juego.

TRES GUARDAS, por lo mismo que las de arriba: mandar a la campaña equivocada es
peor que no tocar nada.
  · el acordeon no puede traer ningun enlace con `filter=drops`: eso es un
    acordeon de DROPS y lo que hubiera ahi a secas no es de esta regla.
  · la cabecera tiene que nombrar una campaña de recompensas que la API conozca,
    y de ESE juego si la caratula lo dice.
  · y si no se encuentra, el enlace se queda como lo escribio Twitch.

VERIFICADO EN EL NAVEGADOR el 2026-09-23 con CONTROL Resonant: el directorio
acepta el id de una campaña de RECOMPENSAS en `dropID`, no falla ni sale vacio.
Ese dia el listado era EL MISMO que sin el filtro, asi que no se puede decir que
lo acote —el README no lo promete—; se deja porque apunta a lo que dice la frase
de la pagina, y el dia que la campaña no abarque a toda la categoria sera la
diferencia.
```

## Nota 87

Junto a: `` if (/[?&]dropID=/.test(href)) { ``

```text
Ya filtrado. Se pregunta por el HREF y no por la marca a proposito:
React puede repintar el enlace y devolverle el suyo, y entonces hay
que volver a escribirlo aunque el atributo propio siguiera puesto.

Pero antes de salir se repasa el AVISO, que no puede ponerse a la vez
que el enlace: el id de campaña llega con `ViewerDropsDashboard` y la
lista de canales una consulta mas tarde, asi que un enlace reescrito en
ese hueco se quedaba sin frase para siempre —la siguiente pasada lo
saltaba por llevar ya el `dropID`—. Aqui se le da otra oportunidad en
cada repaso, que es lo que hace que el aviso no dependa del momento en
que se engancho.
```

## Nota 88

Junto a: `` function _avisarTodaLaCategoria(a) { ``

```text
EL CLIC ABRE EL MODAL SOLO SI HAY ALGO QUE ENSEÑAR.

La regla es una sola y no admite estados intermedios: se intercepta cuando YA
tenemos la lista de canales y esa lista no esta vacia. En cualquier otro caso
—campaña abierta a toda la categoria, lista todavia sin llegar, consulta
fallida— el enlace se queda siendo un enlace y lleva al directorio.

Antes no era asi y se veia: el 2026-09-12, «No Man's Sky» —que casa con tus
keywords, asi que su lista ya estaba pedida— iba derecho al directorio, mientras
«September 2026» de Wolvesville —que no casa— abria un modal para decir que
tampoco tenia canales. El mismo caso acabando en dos sitios distintos segun si
la campaña era o no de las tuyas, que es algo que el usuario no puede deducir.
Un modal que solo dice «esto no tiene lista, toma el enlace que ibas a usar» es
un clic de peaje.

Lo que hace viable la regla es PRECARGAR AL APUNTAR: al pasar el raton o al
llegar tabulando se pide la lista, asi que cuando el clic llega ya esta. Solo se
consulta lo que apuntas —no las 123 campañas activas— y el peor caso es el
comportamiento de Twitch, no un modal a medias.

Y se respeta ctrl/cmd/shift/alt y el boton central: esos son «abremelo en otra
pestaña» y quitarselos a cambio de un modal es un mal negocio.
CUANDO NO HAY MODAL, LO DICE EL AVISO.

Un enlace que en unas campañas abre una lista y en otras te lleva al directorio
no explica por si solo la diferencia, y la diferencia es informacion util: que
ahi participa toda la categoria y no una lista de canales. Asi que lo que en
esas campañas no puede ser un modal es una frase.

Va en el `title` y lo pinta el motor de avisos propio, no el del navegador: el
enlace lleva nuestra marca `data-drop-dir-filtered`, que se añadio al ambito de
ese motor para esto. Twitch no le pone `title` a ese enlace, asi que no se pisa
nada suyo.

No se escribe si el motor tiene el aviso guardado (la caja esta abierta ahora
mismo sobre este enlace): lo devuelve al cerrarse y sobreescribiria esto.
```

## Nota 89

Junto a: `` const _enlacesConClicPropio = new WeakSet(); ``

```text
EL CLIC VA AL HREF REESCRITO, NO A LA RUTA DE REACT. Reportado el 2026-10-05
con «Blue Creeper Cape» de Minecraft y con CONTROL Resonant: el enlace llevaba
`filter=drops&dropID=` en el href —se ve en el DOM— y aun asi el clic aterrizaba
en el directorio SIN el `dropID`.

Porque ese `<a>` es el `Link` del enrutador de Twitch: en un clic simple navega
con la ruta que React guarda en sus props, no con el atributo que leemos y
escribimos aqui. El href reescrito solo lo usaba el navegador en los clics que
React deja pasar —ctrl/cmd, boton central—, que es por lo que abrir en otra
pestaña si funcionaba. El modal nunca lo sufrio: hace `preventDefault`, y el
`Link` no navega si el evento ya viene cancelado.

Asi que el clic simple se resuelve aqui y en una pestaña nueva, igual que los
enlaces de dentro del modal. Va DESPUES del modal en el mismo nodo y la misma
fase, o sea que corre detras: si el modal se quedo el clic, `defaultPrevented`
lo dice y aqui no se hace nada. El resto de clics se dejan al navegador, que ya
usa el href bueno.
```

## Nota 90

Junto a: `` const RE_CANAL_TWITCH = /^\/[A-Za-z0-9_]{2,25}\/?$/; ``

```text
LOS ENLACES A UN CANAL, EN PESTAÑA NUEVA (pedido el 2026-10-23). En campañas,
«Cómo obtener el Drop» dice «Ve a un canal participante en vivo, como
RocketLeague, RocketLeagueSAM…», y cada nombre es un `<a href="/rocketleague">`
que navega en la misma pestaña con el enrutador de Twitch; en el inventario
pasa lo mismo con los canales que salgan ahi. Volver a /drops es recargar la
pagina —y con ella el barrido del script— para seguir mirando la lista. Los
canales del modal propio ya abrian en otra pestaña (`target="_blank"`), y esto
hace lo mismo con los de Twitch.

Va por delegacion en `window` y en fase de CAPTURA, como el de Kick: llega antes
que el manejador de React, que escucha en la raiz, y el `stopPropagation` le
quita la navegacion interna. Y `window.open` y no `target`: el `Link` de Twitch
navega con la ruta de sus props en un clic simple (ver arriba), asi que cambiar
el atributo no bastaria.

Solo el clic simple —ctrl/cmd/shift ya abren pestaña o ventana— y solo enlaces de
UN segmento que no sean una ruta de Twitch: eso es un canal. Y solo dentro del
contenido de la pagina (`main`): los canales recomendados de la barra lateral no
son parte de la campaña y siguen como estaban. Lo que ya trae `target` (los del
modal, «otros» a la categoria) lo decide su propio target.
```

## Nota 91

Junto a: `` const _apiCampaignChannels = {}; ``

```text
=============================================
EL MODAL DE CANALES PARTICIPANTES
=============================================
Lo que Kick da nativo —un dialogo con los canales de la campaña, que es donde
salio la idea— y Twitch no tiene en ninguna de sus dos paginas de drops.

La lista sale de `allow.channels` de `DropCampaignDetails`, que es EXACTAMENTE
la que publica twitchdrops.app: los ocho logins de «BTB Ladies Night-SEP12»
casaron uno a uno el 2026-09-12. No sale del directorio, y por eso el modal y
el enlace NO son la misma cosa ni se sustituyen:

  · `allow.channels` dice QUIEN PUEDE, este o no emitiendo. Es la campaña.
  · el directorio con `?dropID=` dice QUIEN ESTA EN DIRECTO, y ademas trae algun
    canal que no esta en esa lista (ver el caso `TheGravemindTTV` mas arriba).

Por eso el enlace al directorio viaja DENTRO del modal. Un modal con 576 nombres
—que los hay— sin saber cual esta emitiendo seria peor que el enlace.

LO QUE `allow.channels` NO TRAE —foto y «en directo»— va en una consulta aparte
(ver _estadoTwitch, mas abajo), y una sola sirve para las dos cosas: es el mismo
`users(logins:)`, de cien en cien. El enlace del pie se queda igual: la marca
dice quien de ESTA lista emite, y el directorio sigue trayendo a los que
emiten sin estar en ella.

Y UNA DIFERENCIA CON EL DE KICK que se queda: sin boton de seguir. El corazon de
Kick ESCRIBE en la cuenta; eso es una mutacion, no una lectura, y aqui no se hace
—«solo lee» es lo que promete la descripcion del script—.

Y el reparto real, medido sobre 26 campañas el 2026-09-12, es lo que explica que
el modal no se abra casi nunca: 21 no tienen lista (participa toda la categoria),
2 tienen un solo canal que Twitch ya nombra en su propia frase, y las otras tres
traen 8, 48 y 576. O sea que el caso normal es que el enlace siga siendo un
enlace, y el modal es la excepcion.
```

## Nota 92

Junto a: `` const abierta = _apiCampaignStatusById[campaignId] === 'active'; ``

```text
EL DIRECTO, SOLO EN CAMPAÑAS ABIERTAS (pedido el 2026-10-05). En una proxima o
cerrada el modal sigue siendo util —es la lista de quien participa—, pero
quien esta en directo no: ver a un canal fuera de la ventana de la campaña no
da nada. Ahi la lista sale en el orden de la campaña y sin marca —una «…» que
nunca se resuelve diria que algo esta pendiente—, y sin refresco.

Las FOTOS si, y con UNA consulta al abrir. Decidido el mismo dia, con la
cuenta hecha: la foto sale de la misma `users(logins:)` que el directo —una
peticion por cada cien canales, traiga lo que traiga—, asi que pedir solo la
foto cuesta lo mismo que una consulta de directo. Lo que ahorraba el pedido
era el refresco de cada minuto, y ese no vuelve. La cache de un minuto de
estadoTwitch hace que reabrir el modal enseguida no pida nada.

Sin estado conocido cuenta como no abierta: el directo es lo que hay que
justificar, no su ausencia.
```

## Nota 93

Junto a: `` const LIVE_TTL_MS = 60000; ``

```text
=============================================
¿ESTA EN DIRECTO?
=============================================
Una consulta GQL propia, `users(logins:)`, que trae a la vez si emite —`stream`
es null si no—, cuantos le ven y la foto. Va por `_gqlRequest`, o sea con la
sesion que ya usa todo lo demas del script, y por eso no Helix: Helix exige
registrar una aplicacion y que cada usuario la autorice con su cuenta, y lo
unico que daria a cambio es lo mismo por otra puerta. Esta consulta NO es una
persisted query: se manda el texto, asi que no hay hash que se quede viejo.
Lo que si puede pasar es que Twitch deje de aceptar consultas en texto; entonces
`data` llega vacio, todas las marcas salen en «?» y la consola lo dice.

De cien en cien (el tope de `logins`), con cache de un minuto por canal, que es
tambien el ritmo al que se refresca el modal. Un canal que la consulta no
devuelve —cuenta cerrada o suspendida— queda como desconocido, no como offline:
no se sabe, y la regla es que lo que no se sabe va al final con marca neutra.
```

## Nota 94

Junto a: `` const COPY_CODE_ATTR = 'data-twitch-drops-copiar'; ``

```text
=============================================
COPIAR EL CODIGO DE UNA OFERTA (pedido el 2026-11-17)
=============================================
Las recompensas que Twitch entrega como CODIGO —en el inventario llevan la
pildora «CÓDIGO» y un «Canjear»— abren un modal «Reclamar oferta» con el codigo
en un campo de solo lectura pegado al boton «Canjear». El campo es estrecho y
corta el codigo, asi que copiarlo era seleccionar a ciegas dentro de el. Aqui
se añade un «Copiar» entre los dos que lo deja en el portapapeles entero.

La forma, verificada el 2026-11-17 en el modal de «Toying Around Add-On»
(Minecraft), abierto desde el inventario:

  div[role="dialog"][aria-modal="true"]
    … div.tw-combo-input                         display:flex, fila
        div.tw-combo-input__input  > … > input[data-a-target="tw-input"][readonly]
        div                        > button[aria-label="Botón de canjear"] «Canjear»

Se reconoce por esa FORMA —un `tw-combo-input` dentro de un dialogo, con un campo
de solo lectura y un boton— y no por el texto ni por el `aria-label`, que van
traducidos; `tw-combo-input` es una clase propia del sistema de Twitch, no un
hash de styled-components. Y SOLO SI HAY CODIGO: un campo vacio no saca boton,
y como el valor puede llegar despues de montarse el modal, se vuelve a mirar unas
cuantas veces antes de rendirse.

El boton es nuestro y no un clon del «Canjear»: lleva los colores del boton
secundario de Twitch por sus variables (`--color-background-button-secondary-*`),
asi que sigue al tema claro y al oscuro, y no compite en morado con el que si
lleva a canjear. Va con las esquinas rectas porque queda en medio del combo: el
campo redondea la izquierda y «Canjear» la derecha.

No toca nada de Twitch: no lee ninguna API ni reclama nada, solo copia lo que
el modal ya enseña.
```

## Nota 95

Junto a: `` const _estadoPreguntado = new Set(); ``

```text
LA CAMPAÑA QUE CERRO SIN QUE LLEGARAS A TIEMPO
=============================================
Reportado el 2026-09-20: con la casilla de «ocultar cerrados/completados»
puesta, «PEC: Fall Finals 1_DAY3» —caducada, al 45 %, con su unica recompensa
diciendo «Esta recompensa ya no esta disponible»— NO desaparecia. Y tampoco le
salia la ✕, asi que no habia forma de quitarla ni a mano.

Las dos guardas del barrido la dejaban pasar, y las dos por el mismo motivo de
fondo: las dos se escribieron pensando en una campaña ABIERTA.

  · con la barra al 45 %, `_algoEnCurso` dice «queda algo por ganar» y el
    barrido no toca la baldosa. En una campaña abierta es cierto; en una cerrada
    ese 45 % no es progreso, es el sitio donde te quedaste.
  · y con la barra al 100 %, la regla de 1.3.16 —«una campaña completamente
    reclamada no se toca»— la salta entera. Comprobado con el mismo volcado
    subiendo la barra: tampoco se escondia, o sea que no era una guarda sino las
    dos, cada una por su lado.

Asi que una campaña cerrada no es ninguno de los dos casos: no le queda nada que
ganar y no esta «completa». Es justo lo que la casilla dice en su primera
palabra —«ocultar CERRADOS/completados»— y lo unico que hacia era lo segundo.

Se esconde el BLOQUE entero y no sus baldosas, al reves que en una campaña a
medias: ahi lo que estorba es lo que ya tienes y lo que se viene a ver es lo que
falta, y aqui no falta nada. Esconder solo las baldosas dejaria la cabecera
—nombre, fechas, «Acerca de este Drop»— sobre una rejilla vacia, que es el mismo
argumento que retiro esa regla en 1.3.16.

DOS FRENOS, y los dos son de la direccion segura:
  · lo cerrado lo dice la API por el id del enlace, no la pagina. La fecha y la
    frase estan traducidas a 28 locales y acertarlas seria adivinar; sin dato en
    el indice no se esconde nada.
  · y si dentro quedara un boton de reclamar, no se toca: lo que caduca es el
    plazo para ganarlo, no necesariamente el de cobrarlo, y tapar un boton que
    todavia responde seria perder el premio. El mismo criterio que ya rige en
    Kick para su pestaña de cerradas.

Va en su propio paso, fuera del bucle por imagenes del barrido, porque hay que
poder repetirlo cuando llegue la API: el barrido dura 5 s (10 intentos) y
`_fetchDropsViaGQL` pide UNA CONSULTA DE DETALLE POR CAMPAÑA, asi que con 26
entradas el indice no esta listo dentro de esa ventana casi nunca.
LA CAMPAÑA QUE EL PANEL YA NO LISTA, PERO SIGUE EN TU INVENTARIO.

`_apiCampaignStatusById` se llena con lo que devuelve `ViewerDropsDashboard`, y
esa consulta deja de traer una campaña poco despues de que cierre. El inventario
no: lo que ganaste ahi se queda. Asi que hay una franja —los dias siguientes al
cierre— en la que el bloque esta delante y el indice no sabe nada de el, y
`_campañaCaducada` contesta que no, que es la direccion segura pero deja la
campaña a la vista con la casilla puesta.

Medido el 2026-09-22 con «PEC: Fall Finals 1_DAY3» (afe7cb0a-…) y «Jynxzi
Invitational» (703bea65-…), las dos terminadas el dia 20: de las tres campañas
que el barrido dejaba a la vista, esas dos NO estaban entre los 122 ids del
indice, y la tercera —«OWCS Stage 3 Asia Kickoff»— si estaba y daba `active`,
que es correcto y por eso se queda.

Se PREGUNTA por ese id en vez de leer la pagina. El bloque dice que cerro de dos
formas y las dos estan traducidas a 28 locales —la fecha («Fecha de termino: dom
20 de sep») y la frase («Esta recompensa ya no esta disponible»)—, asi que
acertarlas seria adivinar en 26 idiomas que no se pueden comprobar desde aqui. El
id, en cambio, esta escrito en el enlace del propio bloque y no se traduce.

Una consulta por campaña desconocida, no por campaña: lo normal es cero —el
indice trae 122— y aqui fueron dos. Y solo con la casilla puesta y la API ya
contestada, para no preguntar por algo que el dashboard todavia podia responder.

Si la respuesta no trae ni `status` ni `endAt`, no se escribe nada y se dice en
consola: es una persisted query y su seleccion de campos la fija Twitch, asi que
el dia que deje de traerlos hay que verlo, no deducirlo de que ya nada se esconde.
```

## Nota 96

Junto a: `` const ALERT_BANNER_SELECTOR = '.tw-alert-banner, [role="alert"]'; ``

```text
Al auto-reclamar drops, Twitch muestra un banner "Drop reclamado" con un
boton de cerrar (aria-label "Descartar mensaje", localizado) que usa el mismo
icono X que el resto (CLOSE_X_PATH). Lo cerramos junto con la limpieza de
notificaciones de drops.

Verificado sobre el DOM real (2026-08-02): el banner NO expone data-a-target ni
data-test-selector; no los tiene el boton, ni el banner, ni ninguno de sus
ancestros hasta <body>. Las unicas anclas estables son las del componente de
alerta de Twitch:
    <div role="alert" class="... ScAlertBanner-sc-1i6rgt3-0 ... tw-alert-banner">
`tw-alert-banner` no va hasheada -- es el mismo tipo de ancla que .tw-popover-header
(ya usada mas arriba) y que tw-link / tw-image / tw-svg -- y `role="alert"` es
semantica ARIA. El resto de clases son styled-components cuyo hash cambia en cada
build. Pedimos cualquiera de las dos, asi que Twitch tendria que quitar ambas para
romperlo. closest() nos ahorra ademas el paseo a ciegas por N ancestros.

El componente de alerta es generico (Twitch lo reutiliza para otros avisos), asi
que dentro de el seguimos comprobando por texto que el aviso sea de un drop:
"Drop" es marca y se conserva sin traducir en casi todos los idiomas. La
diferencia con la version anterior es que ese texto ahora se lee del banner ya
identificado y no del innerText de ancestros anonimos, que era un falso positivo
real: en /drops/inventory el <header id="twilight-sticky-header-root"> que
envuelve al banner incluye el titulo "Drops y recompensas", de modo que el bucle
acababa encontrando "drop" ahi y cerraba CUALQUIER alerta, fuese o no de drops.
```

## Nota 97

Junto a: `` if (!_algoEnCurso(container)) return; ``

```text
UNA CAMPAÑA COMPLETAMENTE RECLAMADA NO SE TOCA: ni el
bloque ni sus baldosas. Decidido el 2026-09-17, y no
por miedo al fallo que trajo aqui —ese era el nodo mal
elegido y esta arreglado en `_inventoryContainerOf`—
sino porque las dos alternativas son peores: esconder
el bloque deja de lado el unico sitio donde se ve lo
que ganaste en ella, y esconder solo sus baldosas deja
la cabecera —nombre, fechas, «Acerca de este Drop»—
sobre una rejilla vacia, que ocupa lo mismo y ya no
dice nada.

La prueba de «no queda nada por hacer aqui» es
positiva y es la de siempre: ninguna barra por debajo
del 100 % (ver _algoEnCurso). Vale para las dos
casillas: si nada esta en curso, tampoco hay nada
«abierto» que ocultar.
```

## Nota 98

Junto a: `` const images = (_esBloqueDeCampaña(container) && _algoEnCurso(container)) ``

```text
LA REJILLA DE RECLAMADOS NO SE TOCA.

Lo que la casilla promete es despejar el inventario de lo que ya
esta hecho, y eso son las CAMPAÑAS terminadas. La seccion
«Reclamada» es otra cosa: es el escaparate de lo que tienes, o
sea justo a lo que vas cuando entras aqui. Vaciarla no despeja
nada —deja la cabecera, su parrafo y un «Cargar mas» sobre un
hueco— y encima se lee como si hubieras perdido el inventario.
Reportado el 2026-09-04.

No es un cambio de criterio a ojo: se distingue midiendo. La
marca de que un bloque es una campaña es su enlace `?dropID=` o
su `.inventory-campaign-info`, y contando esas marcas en el
contenedor de cada recompensa sobre los tres volcados sale
    con «En progreso»  4 img  -> contenedor con 2 marcas
    Pokemon            6 img  -> 2 marcas   /  20 img -> 6 marcas
    sin «En progreso»  12 img -> 0 marcas
O sea que el contenedor de la rejilla plana no tiene NINGUNA, y
el de una campaña tiene dos o mas. La misma prueba que ya decide
si se puede esconder el contenedor decide si se pueden esconder
sus baldosas, que es lo coherente: si ahi no hay campaña, no hay
nada «completado» que ocultar.

Y equivocarse en esta direccion no borra nada: deja cosas a la
vista, que es el error que se puede ver y deshacer.

Y CON UNA CONDICION MAS desde el 2026-09-17: la campaña
tiene que seguir teniendo algo EN CURSO. Con todo
reclamado no se esconde ni una baldosa, porque entonces
se irian todas y quedaria la cabecera sobre una rejilla
vacia —el mismo argumento que retiro la regla de «si no
queda nada a la vista, se va el bloque entero»—. Lo que
la casilla despeja es lo que ya tienes de una campaña
que aun te debe algo; una campaña saldada se queda tal
como la pinta Twitch.
```

## Nota 99

Junto a: `` if (imgToRemove && _algoEnCurso(imgToRemove)) return; ``

```text
Y LA QUE TIENE UNA BARRA A MEDIAS NO SE ESCONDE, tenga la clase o no.

Este barrido daba por cobrada toda imagen sin
`inventory-opacity-2`, que es la misma suposicion que ya
rompio la campaña de Pokemon un poco mas arriba: su Poké
Ball esta EN CURSO y no lleva esa clase, asi que en cuanto
el bucle empezo a alcanzar ese bloque, la casilla de
«ocultar completados» se llevaba por delante la unica
recompensa que quedaba por ganar.

La barra es prueba POSITIVA de que algo sigue en curso, y
por eso se usa en ese sentido y no en el contrario: en el
volcado del 2026-08-26, de las 21 imagenes que este
barrido escondia, 20 son cobradas —llevan su «hace N
dias»— y ninguna tiene barra; la unica que la tiene es la
Poké Ball. Al reves —«sin barra = cobrada»— es justo el
error que se paga aqui, y el mismo que costo un rato en
Kick. Añadir la condicion solo puede esconder MENOS, nunca
mas, asi que no puede estrenar un falso escondido.

Lo que si hacia falta corregir es la LECTURA de la barra: se
preguntaba si EXISTE, y hay que preguntar por su CIFRA (ver
_algoEnCurso). Al 100 % la barra dice justo lo contrario de
lo que se le estaba entendiendo.
```

## Nota 100

Junto a: `` const buttons = _botonesDeReclamarEn(container); ``

```text
AQUI VIVIA «SI NO QUEDA NADA A LA VISTA, SE VA EL BLOQUE
ENTERO», y se retiro el 2026-09-17 a peticion del usuario.

Lo que resolvia era real —esconder las baldosas una a una
dejaba la cabecera de la campaña sobre una rejilla vacia—
pero lo resolvia por el lado caro: escondiendo el bloque.
Ahora esa situacion no llega a darse, porque las baldosas
de una campaña sin nada en curso ya no se esconden (ver el
bucle de arriba). O sea que no se ha cambiado un problema
por otro: se ha quitado la causa en vez del sintoma.

Con ella se va tambien el ayudante `fuera()`, que existia
solo para contar cuantas baldosas quedaban a la vista.
```

## Nota 101

Junto a: `` function waitForDropsFunction() { ``

```text
=============================================
CICLO DE VIDA / INICIALIZACION
=============================================

Aqui vivia un overlay a pantalla completa —«Buscando drops...», con un velo
negro por encima de toda la pagina— mientras se esperaba a que el DOM
pintara los acordeones. Tapaba Twitch hasta 5 s (10 intentos de 500 ms) para
decir algo que el propio panel ya dice sin tapar nada: el aviso naranja de
«Leyendo cambios en drops desde GQL/API». Dos avisos para lo mismo y solo uno
de los dos te dejaba usar la pagina, asi que se queda el que no estorba.

Con el se fue su clave i18n `loadingDrops`, que no la usaba nadie mas.
```

## Nota 102

Junto a: `` cleanInventory(cleanExpiredInventoryFlag ? 'expired' : ''); ``

```text
---------------------------------------------
AQUI YA NO SE CAMBIA DE PESTAÑA
---------------------------------------------
Habia un recorrido que saltaba a campañas, escaneaba y volvia. NO
estaba roto —las pestañas de Twitch si son navegacion de SPA, asi
que funcionaba—, pero te sacaba del inventario y te devolvia con la
pantalla tapada por un overlay durante unos segundos, y todo para
leer del DOM algo que la API ya devuelve entero.

El panel se llena ahora de ViewerDropsDashboard (ver _apiItemsFor),
que es la MISMA consulta que usa la pagina de campañas: las dos
solapas en una peticion y sin moverte de donde estabas. Lo que se
lee del DOM sigue siendo solo lo que tienes delante, que es lo unico
que hace falta para el resaltado sobre las tarjetas.

Y el auto-reclamo arranca ya, en vez de esperar a la vuelta: nunca
dependio del recorrido, solo del DOM del inventario.
```

## Nota 103

Junto a: `` const ROWS_DEBOUNCE_MS = 400; ``

```text
=============================================
LAS FILAS QUE SE MONTAN DESPUES DEL PRIMER ESCANEO
=============================================
`_startDropsPolling` sondea cada 500 ms hasta 10 veces y, en cuanto encuentra
filas, escanea UNA vez y se para. Lo segundo esta bien —no hay que sondear para
siempre— pero deja un agujero: una fila que React monte despues no la escanea
nadie, porque no queda nada mirando. Y son 5 segundos de ventana.

Reportado el 2026-09-04 y reproducido en el arnes (test-panel-antes-de-las-filas):
con las filas llegando a los 6 s, el panel se queda con la tarjeta de la API
—«Pokémon» a secas, sin imagen, en vez de «Pokémon - Pokemon» con la del DOM— y la
fila NO se marca. Por eso el fallo era intermitente: dependia de si Twitch monto la
lista antes o despues de que se acabara el sondeo.

El observer se ancla en `div.accordion-header`, y eso lo hace inmune a su propio
trabajo por construccion, que es el problema que costo un rato en Kick: lo que el
marcado escribe son atributos (`id`, `style`) —que no se observan— y los <span> de
la marca de pagina, que van DENTRO de la cabecera y por tanto ni son una cabecera
ni contienen una. Asi que no hace falta filtrar nodos propios: no califican.

Y de paso queda acotado a la pagina de campañas sin preguntar por la URL: en el
inventario no hay ni una `accordion-header` (comprobado en los dos volcados), asi
que ahi no puede disparar.
```

## Nota 104

Junto a: `` const artImg = header.querySelector('img.partner-thumbnail, img.tw-image, img'); ``

```text
EL SONDEO TIENE QUE MIRAR LO MISMO QUE EL ESCANEO, y miraba menos:
solo el PRIMER <p>. Eso lo hacia mas estrecho que el filtro de verdad,
y una pagina cuya unica coincidencia fuera una fila que no dice su
juego en el titulo —«Treasure Hunt Drop»— se quedaba en `found = 0`:
agotaba los 10 intentos y NO se escaneaba nada, ni esa fila ni las
demas. O sea que arreglar el filtro sin arreglar esto no se habria
notado en esa pagina.

Se compone a proposito con TODOS los <p> y el `alt`, que es un
superconjunto de lo que compara el escaneo (titulo + estudio + alt):
aqui solo se decide si merece la pena escanear, y equivocarse hacia
«escanea» no marca nada de mas —lo que se marca lo decide el escaneo—,
mientras equivocarse hacia «no escanees» deja la pagina sin tocar.
```

## Nota 105

Junto a: `` _rerenderPanes(); ``

```text
Aqui se pintaban tres textos —"Buscando...", "sin resultados"
y el aviso de ir a campañas— y los tres iban DENTRO de
#twitch-drops-results, que se crea con display:none y no se
muestra nunca: no los vio nadie. El "sin resultados" que si se
ve lo pintan los paneles desde renderResults, y el aviso
ademas ya era falso: el panel se llena de la API sin salir del
inventario. Con ellos se fueron sus claves i18n.

El DOM no dio nada, pero la API puede haber llegado ya: se
pinta lo que haya en vez de dejar el panel en blanco.
```

## Nota 106

Junto a: `` function _campañaDelEnlaceDelInventario(a) { ``

```text
EL NOMBRE DE UNA CAMPAÑA EN EL INVENTARIO LLEVA AL LISTADO, COMO SU TARJETA
Pedido el 2026-12-12. En el inventario, el nombre de cada campaña («S6: Chasing
Shadows») es un enlace de Twitch a /drops/campaigns?dropID=<uuid>. Esa pagina
abre el listado arriba del todo: no desplaza hasta la campaña ni toca el panel,
asi que habia que buscarla a mano. La tarjeta del panel ya sabia hacerlo —va a
«Todas las campañas», enfoca la campaña en la pagina y la tarjeta en el panel—,
y el usuario pidio que el enlace hiciera exactamente eso.

Por eso no hay camino propio: se llama a _goToCampaignsPage con la marca de
«vino del panel», que es lo que hace el clic de la tarjeta. Lo unico nuevo es
traducir el id del enlace al titulo de la tarjeta, que es por lo que cruza todo
lo demas (_focusPendingCampaign en la pagina, _aplicarFocoPanel en el panel).
Ese titulo se compone igual que el de la tarjeta —juego, o nombre de la campaña
si no hay juego, y dueño: «Overwatch - Blizzard»— y se apunta por id en la misma
pasada que el estado, ANTES del filtro de keywords: el enlace puede ser de una
campaña que no casa con ninguna, y entonces se enfoca en la pagina aunque no
haya tarjeta que marcar. El enlace es de la SUB-campaña y el foco va al juego,
igual que la tarjeta: la pagina las agrupa asi.

Las REWARD CAMPAIGNS van por el mismo camino (corregido el mismo dia, a la
primera prueba): el inventario enlaza «Pokémon Holiday Collection» igual, con
el id de la reward campaign en dropID, y la primera version solo apuntaba la
rama de drops, asi que ese clic seguia abriendo el listado arriba. Ahora
_apiDestinoPorId ({ title, status }) lo llenan las dos ramas. La de recompensas
apunta `tituloRc` —nombre y juego, o nombre y MARCA si `game` llega a null—,
que es la misma variable que despues hace de clave de su tarjeta, para que no
puedan divergir. Su estado sale de las fechas (startsAt/endsAt): su `status`
llega «UNKNOWN» aun estando viva (ver el bucle). Abierta si ya empezo y no ha
acabado; si no, sin estado, que busca en los dos lados de la pagina en vez de
suponer uno.

QUE TWITCH TRADUZCA EL NOMBRE SI ESTORBA, y se tardo una vuelta en verlo.
Comprobado en Chrome el 2026-12-12: la API que lee el script da el nombre de las
reward campaigns en INGLES («Pokémon Holiday Collection»; la tarjeta del panel en
el inventario se titula «Pokémon Holiday Collection - Pokemon», y la cache de
Apollo de la propia pagina lo guarda igual), pero la fila de «Todas las
campañas» lo pinta traducido: «Colección navideña de Pokémon» / «Pokemon». Al
llegar, ni el titulo entero ni su primera mitad casan, asi que la pagina se
quedaba arriba y el panel sin marcar —con el enlace y con la tarjeta, que lleva
el mismo titulo—. Lo que engaño la primera vez: en la pagina de campañas la
tarjeta es la del DOM, con el titulo traducido, y trae los premios de la API
porque _findEntryForTitle cruza por la marca (_brandScore). Parecia que la API
hablaba español y era el cruce por marca.

La salida es esa misma marca: `marca` (juego o marca, la segunda mitad del
titulo, la que Twitch no traduce) viaja aparte en el destino —la llevan
_apiDestinoPorId y las tarjetas de recompensas de la API— y es la ultima red de
_findPageHeaderByTitle (la fila cuyo segundo <p> es esa marca entera) y de
_aplicarFocoPanel (la tarjeta cuya segunda mitad lo es). En los dos sitios solo
si hay UNA: con dos, elegir seria adivinar. Las campañas de drops no la llevan:
su titulo es «juego - dueño» y el juego no se traduce.

El inventario, ademas, no titula todas igual que la API: la 668eb1c7 sale ahi
como «Evoluciones» y la API la llama «Pokémon Holiday Collection» (es una de las
cuatro con ese nombre, la del Empoleon). Da igual: el enlace lleva el id.

Se deja el enlace de Twitch tal cual cuando:
  · el clic lleva ctrl/cmd/shift/alt o no es el boton izquierdo —abrir en otra
    pestaña lo decide el navegador—;
  · la API aun no ha llegado o ya no devuelve esa campaña (una cerrada hace
    dias sigue en el inventario y deja de salir en ViewerDropsDashboard): sin
    titulo no hay a donde ir, y su pagina es mejor que un clic que no hace nada;
  · no esta la pestaña «Todas las campañas», que es el enlace que se pulsa.
El enlace de «canal en vivo que participe» tambien lleva dropID (lo escribe
este script), pero apunta a /directory/ y SEL_CAMP_LINK lo deja fuera.
```

## Nota 107

Junto a: `` const LEGACY_GQL_STORAGE_KEY = '__twitch_gql_state__'; ``

```text
=============================================
GQL STATE CAPTURE (runs before page loads)
=============================================
El token OAuth y el client-integrity viven SOLO en memoria: persistirlos en
localStorage los dejaba legibles de forma durable por cualquier otro script,
extension o XSS que corriera en twitch.tv, y sobrevivian al cierre del
navegador. El interceptor de fetch los recaptura en cada carga de pagina,
asi que no hay nada que guardar.
```

## Nota 108

Junto a: `` if (options?.body == null && url && typeof url === 'object' && typeof url.clone === 'function') { ``

```text
Y EL CUERPO TAMBIEN PUEDE VENIR DENTRO DEL `Request`, igual que las
cabeceras de arriba: con `fetch(new Request(url, init))` las opciones no
existen y el reclamo pasaba sin verse, dejando solo el respaldo del clic.
Se lee de una COPIA y antes de mandarlo: el cuerpo de un Request se consume
una sola vez, y el que se manda tiene que llegar entero a Twitch.
```

## Nota 109

Junto a: `` da: { ``

```text
Los catorce de abajo entraron el 2026-12-13: son los que la lista de idiomas de
Twitch ofrecia y el script no. Los botones y pestañas de Twitch que cita
scriptInfoDescriptionText salen literales de su propio catalogo de traducciones
(el modulo `messages` de cada idioma), no traducidos aqui: el lector los busca en
su pantalla. El tailandes no cierra frases con punto: las separa con \n, que es
lo que _splitSentences cuenta como fin de frase.
```

## Nota 110

Junto a: `` function _splitKeywords(list) { ``

```text
---------------------------------------------
Keywords positivas y negativas
---------------------------------------------
Las negativas viven en la MISMA lista, con un `-` delante, para que se
editen, se borren y se guarden por los caminos que ya existen: chips,
edicion en bloque, reinicio. Se separan al usarlas, nunca al guardarlas,
asi que el almacenamiento sigue siendo un array de cadenas y una version
vieja del script leeria "-fortnite" como una keyword que no casa con
nada, que es el fallo inofensivo.
```

## Nota 111

Junto a: `` function _hasNegativeKeyword(searchText) { ``

```text
La mitad negativa de _matchesKeywords, suelta. Hace falta aparte porque «no
casa» tiene dos motivos que NO son intercambiables: no haber encontrado
ninguna positiva —que otra fuente todavia puede desmentir, ver
_apiEntryForCard— o haber encontrado una negativa, que es una orden y no
admite segunda opinion.
```

## Nota 112

Junto a: `` function _avisoDeCampañaViva(n) { ``

```text
UNA CAMPAÑA QUE SIGUE VIVA NO CADUCA POR EDAD. La marca de tiempo solo se mueve
cuando cambia la campaña o la marcas como vista, y hay campañas de mas de 60 dias
(la Great Ball de tiempo duro ~67): podada viva, la siguiente lectura de la API
la tomaba por nueva y sonaba la alarma. Sin la API todavia no se sabe que sigue
viva, asi que hasta entonces no se poda por edad, solo por cantidad. Y lo mismo
si no contesto nadie (_apiSinDatos): una lista vacia no dice que hayan cerrado.
```

## Nota 113

Junto a: `` const _apiRecompensasPorCampaña = {}; ``

```text
LO QUE REPARTE CADA CAMPAÑA DE DROPS, por su id: los nombres de sus tramos y de
sus recompensas, con la misma clave que los nombres de campaña. Sale de
`DropCampaignDetails`, que solo se pide para las campañas que casan con tus
keywords (y sus hermanas): de las demas no hay dato y su homonimia se queda sin
desempatar, como antes.
```

## Nota 114

Junto a: `` const _apiDestinoPorId = {}; ``

```text
EL TITULO DE SU TARJETA DEL PANEL Y SU ESTADO, POR ID DE CAMPAÑA (2026-12-12):
{ title, status, marca }. Lo pide el enlace de cada campaña en el inventario, que
lleva el id y no el titulo (ver _campañaDelEnlaceDelInventario). Lo llenan las DOS
ramas, drops y reward campaigns («Pokémon Holiday Collection»), porque el
inventario enlaza las dos igual; `marca` solo la de recompensas (ver
_findPageHeaderByTitle). Se apunta ANTES del filtro de keywords: el enlace puede
ser de una campaña que no casa con ninguna.
```

## Nota 115

Junto a: `` reject('GQL state timeout — token: ' + (_gqlState.token ? 'si' : 'NO') ``

```text
Que pieza falto, y no un «timeout» a secas: es lo unico que
distingue un interceptor que no ve pasar nada (faltan las dos)
de una pagina que no pide integrity (falta solo esa). Reportado
el 2026-10-15: en movil, y en escritorio simulando movil, la
consulta fallaba y no se sabia por que.
```

## Nota 116

Junto a: `` const GQL_TIMEOUT_MS = 15000; ``

```text
GQL request helper
UNA RESPUESTA CON ERRORES Y SIN DATOS ES UN FALLO, NO UNA LISTA VACIA. Un hash que
Twitch ya no reconoce (`PersistedQueryNotFound`) llega como JSON con `errors`, y
`res.json()` no lanza; un estado HTTP de error tampoco se miraba. Asi que todo
seguia como si Twitch hubiera contestado «no hay nada»: el panel decia «no hay
campañas» y nunca pasaba al respaldo. Ahora lanza, y quien llama decide (ver
fetchDropsFromAPI). Lo que trae errores Y datos —un campo suelto que falla— se
devuelve tal cual y se avisa.
```

## Nota 117

Junto a: `` const GRUPOS_SEL = 'id rewardGroups { id progressCriteria { repeatableConfig { repeatableTimes } } ' ``

```text
EL ESTADO DE LOS GRUPOS DE LAS REWARD CAMPAIGNS (ver _estadoDeGrupos), en UNA
peticion para todas las del panel, con un alias por campaña. Es una consulta en
texto, como la del id de la cuenta: no hay hash que se quede viejo. Probado el
2026-11-26 desde la pagina con tres campañas y un id inventado: las tres
contestan y la inventada llega como `null`, sin tumbar a las demas.

Los ids van escritos dentro de la consulta, asi que solo pasan los que tienen
forma de uuid.
```

## Nota 118

Junto a: `` let _claimedDropIds = new Set(); ``

```text
Ids de lo ya reclamado. Son dos conjuntos porque hay dos formas de saberlo
y cubren casos distintos: `self.isClaimed` marca el tramo dentro de una
campaña que sigue EN CURSO, mientras que `gameEventDrops` es la lista de
recompensas ya concedidas, que sobrevive aunque la campaña deje de estar en
curso por haberla completado.
```

## Nota 119

Junto a: `` let _claimedBenefitsByCampaign = new Set(); ``

```text
El mismo historial, pero con la campaña pegada: "campaignId|benefitId". Existe
porque un benefit.id se REUTILIZA entre ediciones de la misma campaña, asi que
el conjunto plano de arriba no distingue «ya lo tienes» de «tuviste el del año
pasado». Ver _isDropClaimed, que explica el caso con nombres y fechas.

Solo lo alimenta `earnedDropRewards`, que es el unico que dice de que campaña
salio cada cosa; `gameEventDrops` llega sin campaña y no se puede acotar. No se
pierde nada: en el volcado del 2026-08-11 sus 18 ids estaban TODOS tambien en
earnedDropRewards, que es el historial completo. Sigue en el plano por si acaso.
```

## Nota 120

Junto a: `` if (!inv) { ``

```text
NO SE PUDO LEER NO ES «NO TIENES NADA». `_gqlGetInventory` devuelve null
cuando ningun hash contesto, y tratarlo como un inventario vacio apagaba el
aviso de «sin inventario» y, en la relectura tras reclamar, devolvia el 🎁 a
lo ya cobrado (los tramos siguen en `_inventoryProgress`). Se conserva la
lectura anterior; si no habia ninguna, el aviso sigue diciendolo.
```

## Nota 121

Junto a: `` const reclamadosEnCurso = []; ``

```text
Los tramos que Twitch MISMO da por reclamados, con su campaña. Es el
unico control positivo que hay del acotado por campaña: un tramo
reclamado tiene que constar en el historial bajo SU campaña, asi que
si no consta, los dos lados hablan de espacios de id distintos. Ver
el centinela, mas abajo.
```

## Nota 122

Junto a: `` if (c?.id && (c.status || c.endAt)) { ``

```text
EL ESTADO, SI ESTA CONSULTA LO TRAE, y sale gratis: esta respuesta
ya esta pagada. Importa porque `ViewerDropsDashboard` deja de
devolver una campaña poco despues de que cierre y aun asi la
campaña sigue en tu inventario (ver _preguntarEstadoDeCampaña).

Solo se escribe cuando hay dato de verdad: sin `status` ni `endAt`,
`_campaignStatus` contesta 'upcoming' por descarte, y eso no es una
lectura sino un relleno con aspecto de dato.
```

## Nota 123

Junto a: `` _refreshPanelAfterLateData(); ``

```text
Los badges ya estan pintados (los nombres salen de otra consulta,
mas rapida); este es el pase que les añade las marcas de obtenido. Y
repinta el panel entero, no solo las tarjetas: el inventario es lo que
hace juzgables "lo mas barato" y los filtros de estado, asi que hasta
ahora no habia con que ordenar ni con que filtrar.
```

## Nota 124

Junto a: `` const grupo = drop.groupId ? _estadoDeGrupos[drop.groupId] : null; ``

```text
LO PRIMERO, LO QUE DICE TWITCH DEL GRUPO (2026-11-26, ver
_estadoDeGrupos). `CLAIMED` es que no queda nada que abrir —con el DVD
Chest de GTA, las seis veces—, y eso no lo puede deducir ni el nombre ni
la cuenta de abajo. Un grupo que se repite y no esta completo NO se tacha
por nada mas: el historial apunta su primera concesion y la tacharia al
primer dia. Uno que no se repite sigue al cruce por nombre, por si Twitch
usara otro estado para «concedido»; la cuenta ya no, que es justo la
adivinanza que el dato de Twitch sustituye.
```

## Nota 125

Junto a: `` const gruposPrometidos = Number(drop.campaignGroups) || 0; ``

```text
LA CUENTA SOLO VALE SI TODAS LAS CAJAS SON LA MISMA (ver cajasIguales,
donde se construyen estas filas). Llegar al total dice CUANTAS cajas se
abrieron, no CUALES: con una sola caja repetida da igual, y con cajas
distintas se tacharian las que no han dado nada. Es el caso de «GTAVI
Launch Celebration», que tacharia el Golden Iguana con premios por ganar.
```

## Nota 126

Junto a: `` function _isDropEarned(drop) { ``

```text
Ganado y sin reclamar: el tiempo ya esta hecho y solo falta pulsar. Es un
estado propio y no un "casi": lo que le falta no es tiempo, es un clic, y
se pierde igual que lo demas cuando la campaña cierra. Twitch no lo marca
con ningun flag, asi que se deduce del inventario —minutos vistos contra
los que pide el tramo—; un drop que no esta en el inventario es que su
campaña no esta en curso, o sea que no lo tienes ganado.
```

## Nota 127

Junto a: `` dayLabel: (m[4] || '').trim(), ``

```text
LA ETIQUETA DEL DIA, tal cual la escribe Twitch: «Day 1». Venia en
el mismo texto y se tiraba, y sin ella el modal AFIRMABA algo falso:
con 20/20 decia «100%», que se lee como «ya esta» cuando es el
primero de tres dias. La tarjeta no miente —pone «20/20m (Day 1)»—,
mentia el modal al quedarse con la mitad.

Se copia literal y no se traduce: es texto de Twitch, no nuestro, y
en una UI en español tambien viene en ingles. Traducirlo seria
inventarse un dato con aspecto de dato.
```

## Nota 128

Junto a: `` const TIP_SCOPE = '#twitch-drops-panel, .twitch-drop-page-mark, ' + ``

```text
Donde vive un aviso nuestro. El panel es un contenedor; las marcas de
pagina y las filas de progreso viven dentro del DOM de Twitch, asi que van
por su propia marca. Fuera de esto no se toca nada: un aviso de Twitch sigue
saliendo con su componente, como hasta ahora.

`[data-drop-own-tip]` es la marca de adhesion para lo que inyectamos suelto
en la pagina, hoy el ❌ del inventario. No se le pone
`.twitch-drop-page-mark`: esa clase se BORRA entera al empezar cada escaneo
y se llevaria el boton por delante.
```

## Nota 129

Junto a: `` function _positionTip(anchor) { ``

```text
Coloca la caja. Dos reglas segun donde viva el control, porque el sitio
libre no esta en el mismo lado:
  - En el PANEL, al lado del panel entero y centrada en el control. El
    panel es estrecho y sus controles van apilados, asi que una caja encima
    del control taparia al de arriba; anclando al panel todos los avisos
    salen alineados en la misma columna en vez de bailar. Si a la izquierda
    no cabe (el panel se puede arrastrar), al otro lado.
  - En la pagina, encima del control y centrada en el, como cualquier
    tooltip. Si arriba no cabe, debajo.
```

## Nota 130

Junto a: `` function _tipDynamicText(anchor) { ``

```text
El texto de una fila de progreso se calcula al apuntarla, porque los
minutos que faltan cambian mientras ves el stream. Se devuelve tambien para
que el `title` guardado se actualice: asi el respaldo no se queda con una
cifra de hace media hora.

El dropID viaja en el dataset y no en un closure porque aqui ya no hay
ninguno: el enganche es por delegacion. Puede faltar —el cruce por nombre es
best-effort— y no pasa nada: _resolveDropProgress cae al DOM de la tarjeta,
que es ademas la fuente autoritativa del progreso.
```

## Nota 131

Junto a: `` const fromDom = _parseProgressFromCard(card); ``

```text
The DOM is authoritative for current/required: aria-valuenow and the
"X% de N horas" text are always for THIS card and stay accurate while
the user watches. The API is a secondary source (used only for
metadata like reward names + image and as a fallback if the DOM can't
be parsed). Preferring API was buggy because:
  - the per-card dropID lookup can resolve to the wrong tier, and
  - the API snapshot is taken once at init and grows stale.
```

## Nota 132

Junto a: `` function _findPerCardWrapper(img) { ``

```text
Lo que no tiene barra propia —una baldosa de «Reclamada»— sube hasta la primera
que encuentre, y con UNA sola campaña en curso esa era la de la pagina entera:
el tooltip del tramo y el cursor de mano acababan en `inventory-page`. Medido
el 2026-10-16 en el volcado del usuario. Al abarcar dos rejillas se ha salido
de la campaña, y ahi ya no hay tarjeta que encontrar.
```

## Nota 133

Junto a: `` function _findDropIDByCardName(cardWrapper) { ``

```text
Best-effort: match a per-tier card to its API entry by tier name. The
DOM shows e.g. "Love, Reddysh" while the API exposes "Love, Reddysh
Spray", so we match with a substring check in either direction. Returns
the dropID (tier ID from the GQL Inventory) or null if no match. Only
used for metadata (reward names + image); progress is read from the DOM.
```

## Nota 134

Junto a: `` if (dropID) card.dataset.dropId = dropID; ``

```text
El aviso ya no se engancha aqui: lo pinta el motor por delegacion
leyendo el `title`, igual que los del panel (ver _initOwnTooltips). Aqui
solo se deja PUESTO ese `title`, y eso añade algo que antes no habia: si
la caja fallara, sale el aviso del navegador en su lugar. El dropID viaja
en el dataset porque el texto se recalcula al apuntar —los minutos que
faltan cambian mientras ves— y ahi ya no hay closure donde leerlo.
```

## Nota 135

Junto a: `` function _campaignStatus(campaign) { ``

```text
En que solapa cae una campaña. `status` es lo que dice Twitch, pero se
contrasta con endAt: una marcada ACTIVE cuya fecha de cierre ya paso esta
cerrada, y la fecha es el dato duro. Lo que no es ni lo uno ni lo otro
(UPCOMING) se descarta a proposito: la pagina de campañas tampoco lo lista,
asi que no hay solapa donde ponerlo y meterlo en Cerrados seria mentir.
```

## Nota 136

Junto a: `` const _domTitleByGameId = {}; ``

```text
Titulo con el que la PAGINA llama a cada juego, indexado por id. Lo llena el
escaneo del DOM y lo consultan la deduplicacion y la busqueda de recompensas.
Va en un mapa aparte, y no pegado a la entrada de la API, porque las dos
fuentes llegan por su cuenta: si se guardara en la entrada, un escaneo previo
a la respuesta de la API no tendria donde dejarlo y el alias se perderia.
```

## Nota 137

Junto a: `` const _sinEscalones = []; ``

```text
LAS QUE LLEGAN SIN ESCALONES, para cantarlas al final. Un hash de consulta
que se queda viejo no da error: responde de menos, y eso se ve como «esta
campaña solo da una cosa», que es una frase perfectamente creible. Ha pasado
dos veces (los emotes en agosto, los escalones ahora) y las dos se tardo en
ver porque nadie lo decia. Con esto, la proxima se lee en la consola.
```

## Nota 138

Junto a: `` const campaignName = rc.name || ''; ``

```text
NO se filtra por `status`, y ahora se sabe por que: una reward
campaign viva llega con `status: "UNKNOWN"` —visto el 2026-08-08 en
«FF14 Support a Streamer», abierta y en la pagina—. Descartar lo que
no sea ACTIVE las escondia todas. Lo que si acota es la fecha, en
_apiItemsFor. Por eso este filtro se queda fuera; no lo reactives.
```

## Nota 139

Junto a: `` const brand = rc.brand || ''; ``

```text
LA MARCA, que es la palabra por la que la gente busca esto. En las
campañas sitewide `game` viene a NULL —las cuatro que devolvia
`rewardCampaignsAvailableToUser` el 2026-08-26 lo traian asi—
y el unico sitio donde aparece "Pokemon" es `brand`. Sin meterlo aqui,
el texto filtrado de la campaña de Pokemon era "first partners
collection" a secas: no casaba con la keyword `pokemon` y la campaña se
descartaba ENTERA antes de mirar sus premios, asi que su tarjeta salia
en el panel —la trae el DOM— pero sin una sola recompensa.
```

## Nota 140

Junto a: `` const tituloRc = gameName ? `${campaignName} - ${gameName}` ``

```text
Key by "campaignName - gameName" for precise matching against card titles.
Con `game` a null se usa la MARCA como segunda mitad: sin ella la
clave quedaba en «First Partners Collection» pelada, que no se
parece a lo que la pagina escribe en la fila («Pokémon - Pokemon»)
por ningun lado.
```

## Nota 141

Junto a: `` const marcaRc = gameName || brand; ``

```text
LA MITAD DEL TITULO QUE TWITCH NO TRADUCE: el juego o la marca. El nombre
de la campaña llega de la API en ingles («Pokémon Holiday Collection») y
la pagina lo pinta traducido («Colección navideña de Pokémon»), asi que al
llegar el titulo entero no casa; la marca («Pokemon») si. Viaja con el
destino (ver _findPageHeaderByTitle y _aplicarFocoPanel).
```

## Nota 142

Junto a: `` const minutes = g.unlockRequirements?.minuteWatchedGoal || 0; ``

```text
Un tramo de 0 minutos no se filtra: hay campañas enteras que se
desbloquean SOLO con subs (la de Audible son 1 y 2 subs), y
quitarlas las borraria del panel. El pintado ya lo contempla —sin
minutos no escribe coste, no escribe "0 min"—, asi que la fila
sigue diciendo lo unico cierto: que esa recompensa existe.
```

## Nota 143

Junto a: `` campaignId: rc.id || '', ``

```text
La campaña SI se guarda. Estuvo vacia mientras «acotar» solo
significaba acotar el cruce por benefit —y sin benefits no hay
nada que acotar, que sigue siendo cierto: con `benefitIds` vacio
ese cruce se sale por su primera linea y esta recompensa no se
marca por ahi—. Lo que ha cambiado es que ahora hay una segunda
pregunta que responder con este id: QUE concedio esta campaña
(ver _earnedRewardsByCampaign), que es lo unico que se puede
saber de un contenedor cuyo propio id no consta en el historial.
```

## Nota 144

Junto a: `` id: drop.id || '', ``

```text
Identidad del drop, para cruzarlo con el inventario y
saber si ya esta reclamado. Se guardan las dos claves
posibles porque el reclamado se puede mirar por tramo
(id del drop) o por recompensa concreta (id del
benefit), y no son intercambiables: un tramo reparte
varios benefits de golpe.
```

## Nota 145

Junto a: `` const entradas = Object.values(_apiDropNames).concat(Object.values(_apiClosedCampaigns)); ``

```text
De aqui salen LAS DOS SOLAPAS cuando entras por el inventario, asi que
queda dicho que estados devolvio Twitch y cuantas campañas quedaron en
cada una. Si "cerrados" sale a 0 con campañas cerradas en la web, es que
ViewerDropsDashboard no las devuelve y hay que sacarlas de otro sitio.

La cuenta de imagenes va por lo mismo: la consulta es persistida —su
seleccion de campos la fija Twitch— asi que si un dia deja de traer
imagen, las tarjetas de la API se quedarian sin ella en silencio.
```

## Nota 146

Junto a: `` const PUBLIC_API_URL = 'https://dropsalerts.com/api/twitch/drops'; ``

```text
Public API fallback: la API publica de SunkwiBOT (github.com/SunkwiBOT/twitch-drops-api).
Se mudo a dropsalerts.com; el host viejo, twitch-drops-api.sunkwi.com, se apaga el
2027-05-05. La respuesta ya no es una lista sino { games, refreshedAt, rateLimit },
y trae tambien las campañas anunciadas (UPCOMING). Sin clave admite una peticion
cada 5 min por IP; un 429 cae en el `!resp.ok` y el panel se queda sin respaldo.

POR ESO LA ULTIMA RESPUESTA BUENA SE GUARDA 5 MINUTOS. Editar una keyword o pulsar
«Recargar drops» recarga la pagina, y con GQL caido la segunda peticion se comia el
429. Se guarda recortada a los campos que se leen abajo: la respuesta entera trae
los canales en directo de cada juego, que aqui no pintan nada.
```

## Nota 147

Junto a: `` campaignId: '', ``

```text
La API publica SI trae el id de la campaña (`reward.id`),
pero se deja vacio a proposito: con el, estos tramos
entrarian en el cruce por campaña, que no se ha probado
con estos datos. Es el respaldo y se usa solo cuando GQL
no responde, asi que se queda con el cruce plano.
```

## Nota 148

Junto a: `` function _titleScore(ct, k, compararMitades = true) { ``

```text
Find full API entry for a card title (best match wins) — returns {drops, startAt, endAt}
`compararMitades` apaga la ultima rama —la que cruza lo que hay antes del « - »
de los dos lados— para las entradas indexadas POR CAMPAÑA: ahi esa mitad es el
nombre de la campaña y no el del juego, asi que compararla con la del titulo es
comparar dos cosas distintas (ver _campaignKeyScore).
```

## Nota 149

Junto a: `` function _brandScore(ct, brand) { ``

```text
La MARCA de una reward campaign, contra el titulo de la fila. Se exige que sea
una de las dos mitades ENTERA y no una subcadena, que es lo que hace el resto
de _titleScore: las marcas son cortas —«EA», «Audible»— y con `includes` una
de dos letras casaria con media pagina. Puntua por su longitud para que, entre
dos entradas que casen, gane la marca mas especifica.
```

## Nota 150

Junto a: `` const score = entry.perCampaign ``

```text
Se puntua contra la clave de la API Y contra el nombre que la pagina
le da al mismo juego: si no, una tarjeta que dice "Eventos especiales"
no encuentra nunca la entrada "Special Events" y se queda sin chips.

Y contra la MARCA, que es la unica pasarela cuando `game` viene a null:
la fila de la pagina se titula «Pokémon - Pokemon» y la entrada de la
API «First Partners Collection - Pokemon». Por delante no se parecen en
nada, asi que sin esto la tarjeta no encontraba sus recompensas nunca.
```

## Nota 151

Junto a: `` const minutosTexto = minutes ? `${minutes} min` : ''; ``

```text
El tooltip NO repite la palabra: `subsRequirement` ya es una frase que
dice que esto se desbloquea suscribiendose, asi que anteponerle el
«sub» de la etiqueta daria «sub · Se desbloquea con suscripciones, no
viendo», que es lo mismo dicho dos veces. Cuando la cifra estaba, ese
prefijo si aportaba; sin ella, sobra.

Los minutos siguen delante porque un tramo puede pedir las dos cosas y
esa cifra no la dice nadie mas.
```

## Nota 152

Junto a: `` if ((_gruposPorCampaña[d.campaignId] || []).some(gid => { ``

```text
Y si sale de un grupo que se REPITE, tampoco: el historial apunta solo
su primera concesion, asi que pintarla sola dice «esto y nada mas»
cuando pueden ser seis. Ese grupo ya lleva su cuenta en su propio
chip («GTA DVD Chest 6/6»). Reportado el 2026-11-26: el panel
enseñaba «✓ Purple Chain» con las seis cadenas ya conseguidas.
```

## Nota 153

Junto a: `` function _formatCountdown(totalMinutes) { ``

```text
Cuenta atras gruesa: para un cierre no importan los minutos salvo en la
ultima hora. formatHoursMinutes() sigue siendo la de los tiempos de
visualizacion, donde el minuto si cuenta.

Desde 24 h tambien con dias, por la misma razon que formatHoursMinutes() y
porque van en la misma linea: «cierra en 63 h · te faltan 1d 11h» obligaba a
pasar una de las dos a la unidad de la otra para compararlas.
```

## Nota 154

Junto a: `` if (u.minNeeded !== null && u.minNeeded < u.needed && ``

```text
El minimo solo cuando aporta, que es un caso concreto: llevarselo todo
ya no entra en el plazo, pero el tramo mas barato si. Ahi —y solo ahi—
"te faltan 5h" con un cierre en 4h se leeria como que no hay nada que
hacer, y todavia se puede salvar algo. Si el total entra, el minimo no
aporta; si no entra ni el minimo, ya lo dice "no da tiempo".
```

## Nota 155

Junto a: `` function _cheapestSortKey(item) { ``

```text
Lo mas barato primero, y barato es el tramo pendiente MINIMO: responde a
"¿que saco con el rato que tengo?", no a "¿que me cuesta terminarla?" —eso
lo dice la ⏱ de la tarjeta—. Por eso una campaña puede subir del todo
enseñando un ⏱ de 5 h: son dos cuentas distintas a proposito.

Un tramo ya ganado vale 0 y sube del todo: no le falta tiempo, le falta un
clic. Lo que no se puede juzgar se va al final con Infinity y conserva el
orden de la pagina, porque sort() es estable —la misma regla que usa el
orden por urgencia—.

Los tramos que piden suscripcion no entran en la cuenta: ver la nota 211.
```

## Nota 156

Junto a: `` const LEGACY_VERSION_KEY = 'twitch_drop_script_version'; ``

```text
Aqui vivia checkAndHandleScriptVersion, que al cambiar la @version borraba
TODAS las notificaciones. Borrar por publicar no tiene nada que ver con lo
que el aviso dice —que una campaña cambio—, asi que una release cualquiera
te tiraba avisos que no habias visto. Del volumen ya se encargan los topes
de pruneNotifications (60 dias / 200 entradas), y para vaciarlas a mano
esta el boton de «Restablecer alertas y ocultos» (antes era «Recargar drops»).
```

## Nota 157

Junto a: `` function _idsGanadosSinReclamar() { ``

```text
¿Hay algun tramo al 100 % que el inventario no de por reclamado? Es la misma
pareja de datos que pinta el 🎁: el progreso y el indice de reclamados.

Sin los que Twitch concede solos (emotes, emblemas): esos no tienen boton y su
`isClaimed` no cambia nunca, asi que contarlos aqui era pedir una relectura que no
podia traer nada distinto —y, desde el viaje al inventario, viajar en balde—.
```

## Nota 158

Junto a: `` document.addEventListener('click', (e) => { ``

```text
En captura y por delegacion: cubre el clic a mano y el `btn.click()` de la
casilla, que tambien despacha un evento click. Los botones del propio panel
quedan fuera: ninguno reclama nada, y el filtrado por texto de
_esBotonDeReclamar casa con cualquier «reclamar» o «claim» que lleve la etiqueta.
(El filtro «Sin reclamar» lleva la palabra, pero es un <span> y no llega aqui.)
```

## Nota 159

Junto a: `` function removeNotificationsNotInKeywords(list) { ``

```text
Deja solo las notificaciones que siguen casando con la lista dada. Se
llama tambien al AÑADIR una keyword y al borrar una desde su chip, no solo
al editarlas en bloque:
añadir una negativa tiene que llevarse por delante las notificaciones de
lo que acaba de quedar descartado. Para una positiva es inofensivo, no
hay nada guardado que deje de casar.
```

## Nota 160

Junto a: `` const foco = document.activeElement; ``

```text
El foco se suelta ANTES de ocultar: si se queda en un boton del panel
—el que abrio este modal—, Chrome bloquea el `aria-hidden` del panel
(«Blocked aria-hidden on an element because its descendant retained
focus»). Visto en la consola el 2026-10-15. El modal enfoca su propio
boton un instante despues.
```

## Nota 161

Junto a: `` maxHeight: '100%', overflowY: 'auto', boxSizing: 'border-box', ``

```text
Sin tope de altura, un modal con mucho contenido (el de informacion lo es:
el aviso de privacidad ocupa un parrafo largo) crece por encima de la
ventana. Y como el overlay centra con align-items:center, lo que se sale
se sale por ARRIBA y por abajo a la vez, y la parte de arriba no se puede
recuperar con scroll. El padding del overlay ya reserva el margen; 100% es
su area de contenido. border-box para que el padding de la caja no se sume
a ese 100% y lo desborde.
```

## Nota 162

Junto a: `` function createReloadButton(inline = false) { ``

```text
«Recargar drops» recarga y NADA MAS. Antes vaciaba de paso la lista de avisos y
la de descartados con la ✕, y lo primero no era inocuo: con la lista vacia,
el siguiente escaneo da por nueva cada campaña que case con tus keywords, asi
que recargar volvia a poner un 🔔 en todas. Lo que borra va ahora en su propio
boton, con nombre propio y confirmacion (createResetAlertsButton).
```

## Nota 163

Junto a: `` function _refreshPanelAfterLateData() { ``

```text
Los datos llegan tarde y por DOS vias independientes —las campañas por GQL y
el inventario por su propia consulta—, asi que el primer pintado del panel se
hace casi siempre a ciegas. Repintar solo las tarjetas NO basta: el orden, los
filtros y la cuenta de la pestaña se DECIDEN en renderResults, y sin volver a
pasar por ahi se quedan congelados. Ese era el fallo al recargar: badges y ✓
recien puestos conviviendo con el orden de la pagina y un "(13/14)" de un
filtro que ya solo deja pasar tres.
```

## Nota 164

Junto a: `` if (active.length === 0 && expired.length === 0 && !_apiDataReady) { ``

```text
Sin escaneo todavia no hay tarjetas que reordenar, y renderResults pintaria
un "no hay resultados" de un instante. El primer render ya vendra con estos
datos, asi que aqui basta con el parcheo (que ademas no hace nada).

Salvo que la API ya haya llegado: entonces SI hay tarjetas que pintar
aunque el DOM no diera ninguna, que es justo lo que pasa en el inventario.
Con el atajo puesto sin esta salvedad, el panel se quedaba en blanco ahi.
```

## Nota 165

Junto a: `` const defs = [ ``

```text
El tooltip va solo en "lo mas barato" porque es la unica de las dos
que sorprende: ordena por el tramo pendiente MINIMO mientras la ⏱ de
la tarjeta enseña el MAXIMO, asi que la primera de la lista puede
llevar un ⏱ de 5 h y parecer un error. La de urgencia ordena por
fecha y nadie espera que coincida con un tiempo, no necesita nota.
```

## Nota 166

Junto a: `` if (perPara > 1 && out.length > 1 && sentences.length % perPara === 1) { ``

```text
Una frase sola al final se va con el parrafo anterior. Con un numero impar
de frases el agrupado la dejaba suelta, y desde la 1.3.0 la suelta era
«16 idiomas.» —en 15 de los 16 idiomas de Twitch—, un parrafo de dos
palabras que parecia un resto. Cada frase que se añade cambia la paridad,
asi que no vale con cuadrar el texto: lo arregla el agrupado.
```

## Nota 167

Junto a: `` if (!negative) removeNotificationsNotInKeywords(updated); ``

```text
Quitar una negativa solo puede AÑADIR coincidencias,
asi que no hay nada que purgar. Y quitar una positiva purga
solo lo que ya no casa con NINGUNA: borrar por la palabra
quitada se llevaba «LEGO Batman» aunque siguiera «batman»,
y al recargar volvia como nueva, con 🔔 y pitido.
```

## Nota 168

Junto a: `` function activateTab(activeBtn, accentBorder, accentText) { ``

```text
Tab helper: activate one tab, deactivate others.
El acento del tab activo es parametrizable para que "Drops Cerrados" se
active en rojo (igual que en el script de Kick) en vez del morado de
Twitch: el color refuerza que ese tab lista campanas ya cerradas, y
coincide con el borde rojo de sus cards (renderCampaignCard con
isActive=false). Los demas tabs siguen con el morado por default.
```

## Nota 169

Junto a: `` let _capaObs = null; ``

```text
Dos observers. El de <body>, solo `childList`, ve aparecer `.tw-dialog-layer`
—Twitch la crea al abrir el primer menu—; el de cada capa mira DENTRO, porque el
overlay se monta ahi y el `--after-open` llega despues como cambio de clase. El
panel no esta en ninguna capa ni es hijo de una, asi que lo que se le escribe no
despierta a ninguno de los dos.
```

## Nota 170

Junto a: `` const subs = (Number(d.subs) || 0) > 0 ? 1 : 0; ``

```text
Las subs entran en la clave y no solo los minutos —sin ellas, un
tramo de suscripcion se copiaba como una linea sin coste—, pero entran
como SI/NO igual que en las etiquetas: el texto ya no lleva la cifra,
asi que separar por ella repetiria la MISMA linea tres veces en lo que
se copia al portapapeles.
```

## Nota 171

Junto a: `` if (isActive) cardActions.appendChild(_createShareButton(campaign)); ``

```text
Compartir SOLO lo que sigue abierto. Mandar una campaña cerrada es
mandar a alguien a por algo que ya no puede conseguir, y el mensaje ni
siquiera lo diria: el texto lleva fechas, no un "esto ya acabo".

De paso se cae un fallo real. _shareTextFor saca los tramos con
_findEntryForTitle, que busca solo en _apiDropNames —las abiertas— y
casa por aproximacion contra el nombre del juego. Una campaña cerrada de
un juego que ademas tiene una abierta se llevaba los tramos DE LA
ABIERTA bajo el titulo de la cerrada.
```

## Nota 172

Junto a: `` card.onclick = () => { ``

```text
Pulsar la tarjeta lleva a la campaña, este donde este.

Un solo camino para los dos casos, y a proposito: la tarjeta de la API y la
del DOM se distinguen en que una trae nodo y la otra no, y de eso ya se
ocupa _focusCampaignOnPage. Antes cada una tenia su rama y ninguna de las
dos enfocaba nada al venir del inventario.
```

## Nota 173

Junto a: `` _goToCampaignsPage(campaign, true); ``

```text
No esta delante: se apunta el destino y se navega. Al llegar lo cobra
_focusPendingCampaign, por la MISMA funcion que acaba de fallar aqui,
para que los dos caminos no puedan divergir.

Y con la marca de que salio de una TARJETA DEL PANEL: al llegar, el
panel se reconstruye y la lista vuelve arriba del todo, asi que la
tarjeta que acabas de pulsar se perderia de vista (ver _aplicarFocoPanel).
```

## Nota 174

Junto a: `` const marca = _fold(String(entry.brand || '').toLowerCase().trim()); ``

```text
Y por la MARCA, por lo mismo pero al reves que en _findEntryForTitle:
ahi la fila busca su entrada, y aqui la entrada comprueba si la fila ya
esta delante. Las dos mitades no se parecen —«Pokémon - Pokemon» contra
«First Partners Collection - Pokemon»—, asi que sin esto la campaña
salia DOS veces en el panel: la fila escaneada y su propia entrada.
```

## Nota 175

Junto a: `` matchedKeywords: _matchedPositiveKeywords(entry.searchText || title.toLowerCase()), ``

```text
Sobre el texto con el que SE FILTRO, no sobre el titulo (ver el
comentario de _mergeSearchText). Vale para las dos solapas: el
`src` de arriba ya trae la entrada buena, tambien la de Cerrados,
que _findEntryForTitle no sabe encontrar. Se cae al titulo solo
por si alguna entrada no lo trae.
```

## Nota 176

Junto a: `` const scanned = new Set(); ``

```text
Lo escaneado manda y la API completa. Se hace aqui —y no al escanear—
porque las dos fuentes llegan por su cuenta: repintar por cualquiera de
las dos vuelve a pasar por este punto y el panel queda coherente.

La deduplicacion es CONTRA LAS DOS SECCIONES, no contra la propia: si una
campaña esta delante, la API no vuelve a meterla por la otra solapa.
Mirando solo su seccion, un juego que la pagina lista como abierto y la
API tiene por cerrado saldria en las dos a la vez.
```

## Nota 177

Junto a: `` const stillLoading = !_apiDataReady || _apiSinDatos; ``

```text
TODAVIA NO SE SABE, QUE NO ES LO MISMO QUE NO HAY. Mientras la API no
ha contestado y no hay nada escaneado, la solapa no lleva contador y el
panel no escribe su "no se encontró nada": los dos dirian cero, y el
cero es una respuesta. El aviso naranja de "leyendo drops" ya esta ahi
diciendo lo unico cierto en ese momento, y sobreescribirlo con un cero
era decir las dos cosas a la vez.

En cuanto llega la API —o falla y se agota— _apiDataReady se pone a
true y el cero se escribe, que entonces si es informacion. Salvo que no
contestara nadie (_apiSinDatos): ese cero tampoco es una respuesta, y lo
explica el aviso de «sin datos».
```

## Nota 178

Junto a: `` const hiddenByFilter = totalActive > 0; ``

```text
"No hay" y "lo escondiste tu" son cosas distintas y el mensaje
lo dice, con la salida a mano. Y "todavia no se sabe" es una
tercera: ahi el panel se queda callado. Ojo, el filtro se avisa
igualmente aunque se este cargando: que un filtro esconda algo
ya se sabe sin la API, y es lo unico que explica un panel vacio
teniendo tarjetas.
```

## Nota 179

Junto a: `` const objetivo = { id: notifId, title: notifTitle, status: 'active' }; ``

```text
Mismo camino que la tarjeta del panel. Tenia el mismo fallo y uno
suyo encima: cruzaba por `notifId`, que sale de la key de la
notificacion y es el `drop-match-N` de un escaneo viejo, asi que
fuera de esa pasada apunta a otra campaña o a nada. Se pasa igual
porque cuando la notificacion es de esta misma visita es exacto,
pero detras va el titulo, que no caduca.
'active' explicito: las notificaciones solo se crean para campañas
abiertas, y dejarlo vacio haria que el barrido no acotara el lado.
```

## Nota 180

Junto a: `` function _findPageHeaderByTitle(title, status, marca = '') { ``

```text
`status` acota el lado de la pagina. Sin el, una campaña CERRADA de un juego
que ademas tiene una abierta acababa enfocando la ABIERTA: el titulo entero no
casaba, se caia al nombre del juego y la primera cabecera con ese nombre es
siempre la de arriba, o sea la abierta. Se pasa como null cuando no se sabe
—y tambien cuando la pagina no trae separador— para no dejar de enfocar por no
poder decidir; ahi vuelve a valer la primera, que es lo de antes.
`marca` es la ultima red, para las reward campaigns: la mitad de su titulo que
Twitch no traduce. Con ella vale la fila cuyo SEGUNDO <p> es esa marca entera
—la regla de _brandScore—, y solo si hay UNA: con dos, elegir seria adivinar.
```

## Nota 181

Junto a: `` let card = tarjetas.find(c => tituloDe(c) === wanted); ``

```text
El titulo exacto primero. Y si no, el JUEGO —lo de antes del « - »—, porque la
misma campaña no se titula igual en las dos paginas: la tarjeta que pulsaste
pudo salir de la API («KICK - 11 expired drops») y al llegar la pinta el DOM
(«KICK»). Solo si en esa solapa hay UNA tarjeta de ese juego: con dos, marcar
la primera seria adivinar.
```

## Nota 182

Junto a: `` function _focusPendingCampaign(items) { ``

```text
Se llama al terminar cada escaneo, con los nodos ya identificados. El cruce es
POR TITULO y no por id, por lo dicho arriba. Se reintenta unas cuantas veces
porque las campañas cerradas cuelgan al final de la pagina y pueden tardar en
pintarse; el destino ya se consumio en el primer intento, asi que los reintentos
no lo resucitan.
```

## Nota 183

Junto a: `` const found = (items || []).find(c => ``

```text
Se busca primero entre lo escaneado para recuperar el NODO; si no
esta, _focusCampaignOnPage cae al barrido por titulo. El estado entra
en la comparacion por lo mismo que arriba: el mismo juego puede estar
en las dos solapas, y quedarse con el primero era llevarte al abierto
habiendo pulsado el cerrado.
```

## Nota 184

Junto a: `` function _entradaDeLaFila(entry, cabecera) { ``

```text
LA ENTRADA DE LA API RECORTADA A LO QUE ENSEÑA UNA FILA, para la marca de la
propia pagina (⏳ / ⏱). La entrada de unas homonimas lleva los premios de todas
—es lo que pinta su tarjeta del panel, una sola—, pero cada fila de la pagina es
UNA de ellas: la de la sub de «Fallout 76: World Pets» salia con «⏱ 1h», que es lo
que pide la de 60 min.

Cada premio de la entrada lleva su `campaignId`, y la fila enseña los suyos (ver
`_recompensasDelBloque`). Se recorta solo si eso deja UNA campaña sin dudas; si no,
la entrada entera, que es lo que se hacia.
```

## Nota 185

Junto a: `` const matchedKeywords = _matchedPositiveKeywords( ``

```text
Matched keywords (search against both title + studio). Si la fila entro
por la API, las etiquetas salen de SU texto: con el de la fila no
saldria ninguna —la keyword no esta ahi, por eso hizo falta la API— y
una tarjeta sin etiquetas no explica por que aparece, que es
indistinguible de un fallo del filtro.
```

## Nota 186

Junto a: `` if (titleEl && titleEl.parentElement) { ``

```text
Marcas sobre la propia tarjeta de Twitch, para que la prisa y el
cambio se vean haciendo scroll y no solo dentro del panel. Van
como HERMANAS del titulo y nunca dentro: el titulo se relee con
textContent en cada pasada, asi que un hijo acabaria colandose en
el texto que se compara con las keywords y en el nombre de la
campaña. Se insertan en orden inverso al que se leen, porque cada
una entra pegada al titulo y empuja a la anterior.
```

## Nota 187

Junto a: `` const SEL_CAMP_LINK = 'a.tw-link[href*="dropID="]:not([href*="/directory/"])'; ``

```text
EL ENLACE PROPIO DE UNA CAMPAÑA, que NO es «cualquier `a.tw-link` con `dropID=`».

Este script escribe `&dropID=` tambien en el enlace de «canal en vivo que
participe» (ver _filtrarEnlacesDeCanales), que vive dentro del mismo bloque y
apunta a `/directory/category/…`. O sea que en cuanto ese enlace se reescribe,
un bloque de UNA campaña pasa a tener DOS enlaces con `dropID`, y todo lo que
cuente enlaces para saber cuantas campañas hay cuenta el doble —y lo que coja
«el primero» puede coger el nuestro—. Se excluye por la ruta y no por la marca
`data-…` propia, porque la ruta es cierta antes de que la marca exista.
```

## Nota 188

Junto a: `` function _esBloqueDeCampaña(el) { ``

```text
¿ES el nodo un bloque de campaña? Se pregunta SOLO antes de esconderlo, nunca
para usarlo como ambito: el nodo de nueve padres arriba sirve igual de bien para
buscar dentro las baldosas y los botones —eso nunca estuvo mal— y anularlo
desactivaba de paso el ocultado de baldosas, que vive dentro de ese `if`.

La marca es la que ya usa el resto del archivo: el enlace `?dropID=` de la
campaña o su bloque de informacion. Un nodo sin ninguna de las dos no es una
campaña sino el envoltorio de una SECCION, y esconderlo se lleva su cabecera y
todo lo que cuelgue de ella.
```

## Nota 189

Junto a: `` function _botonesDeReclamarEn(container) { ``

```text
LOS BOTONES DE RECLAMAR DE UN BLOQUE. Estaba escrito dentro del barrido y se
saca aqui porque ahora lo miran DOS sitios —el barrido, para pulsarlos, y el
escondido de caducadas, para no tapar uno—: con la deteccion duplicada, el dia
que Twitch cambie el boton uno de los dos se quedaria atras y el que se quedara
atras seria el que esconde.
```

## Nota 190

Junto a: `` const HIDDEN_ATTR = 'data-twitch-drops-hidden'; ``

```text
Y se esconde con una REGLA CSS, no con un `style.display` inline. React
repinta el inventario mientras la API sigue llegando, y en ese repintado
vuelve a escribir el `style` del nodo: el escondido se perdia y este barrido
ya no estaba para rehacerlo —dura 10 vueltas de medio segundo—. Con la marca
en un atributo que React no conoce (y por tanto no toca) y el `display` en una
hoja de estilo con `!important`, lo escondido sigue escondido pase lo que pase
con el atributo `style`. Reportado el 2026-08-26: dos campañas descartadas con
la ✕ reaparecian al recargar, y encima sin su ✕ —porque para el script SI
estaban descartadas—.
```

## Nota 191

Junto a: `` const HIDDEN_WHY = 'data-twitch-drops-hidden-why'; ``

```text
POR QUE se escondio. No es documentacion: es lo que permite volver a juzgarlo.
Sin el motivo, «devolver» tendria que adivinar que se esperaba de ese nodo, y
adivinar es como se llego hasta aqui. Tres motivos y ni uno mas:
  descartada — el usuario pulso la ✕ de esa campaña
  campaña    — la casilla de «ocultar abiertos» se llevo el bloque entero
  baldosa    — una recompensa ya cobrada dentro de una campaña aun en curso
```

## Nota 192

Junto a: `` function _sigueCuadrando(el) { ``

```text
¿SIGUE SIENDO VERDAD LO QUE SE DIJO DE ESE NODO AL ESCONDERLO?

Se comprueba la MISMA condicion que lo escondio, no una parecida: si la prueba
de aqui fuera mas floja que la de alla, esto no seria un repaso sino un sello
de goma.
```

## Nota 193

Junto a: `` function _revalidarEscondidos() { ``

```text
DEVOLVER A LA VISTA LO QUE YA NO CUADRA. Es la pareja de `_hideInventoryNode` y
la unica red que hay debajo de todo esto: cualquier nodo que se esconda por
error —porque React lo reutilizo, porque Twitch rediseño el inventario, porque
una regla de aqui se equivoco— reaparece en el siguiente repaso en vez de
quedarse invisible hasta que alguien recargue la pagina.
```

## Nota 194

Junto a: `` let _observadorEscondidos = null; ``

```text
Y SE REPASA MIENTRAS DURE LA PAGINA, no solo mientras dure el barrido. El
barrido son 10 vueltas de medio segundo y se acaba; los repintados de React no,
y el que reutilice un nodo escondido puede llegar mucho despues. Un observador
que solo MIRA y como mucho quita atributos no puede verse a si mismo: no toca el
arbol, asi que no genera las mutaciones que lo despiertan.
```

## Nota 195

Junto a: `` const DIR_LINK_ATTR = 'data-drop-dir-filtered'; ``

```text
EL ENLACE CAMBIADO SE VE. Es la contrapartida de reescribir en vez de añadir:
sin ninguna marca, la unica forma de saber si el script hizo algo es pasar el
raton por encima y leer la barra de estado.

Va en una hoja de estilo colgada del atributo propio y NO en `style.fontWeight`
por lo mismo que el ocultado del inventario: React repinta y se lleva por
delante lo que escribamos en `style`, pero no conoce `data-drop-dir-filtered`
y no lo toca.
```

## Nota 196

Junto a: `` function _dropIDdeSuCampaña(a) { ``

```text
DOS VIAS, y cual toca lo decide la pagina sin preguntar por la URL.

En el INVENTARIO el id esta en el DOM, al lado del enlace. En CAMPAÑAS no esta
en ningun sitio —cero `dropID` en los dos acordeones del volcado— y el unico
puente es el nombre en negrita de la sub-campaña, que se cruza con el indice
que deja la API.
```

## Nota 197

Junto a: `` function _recompensasDelBloque(bloque) { ``

```text
LAS RECOMPENSAS QUE ENSEÑA UN BLOQUE, con la clave de los nombres de campaña.
Cada baldosa es el padre de un `.drop-benefit__image-container` —una clase de
verdad, no un hash de styled-components— y su nombre es el primer `<p>` que no
esta dentro de la imagen. Visto en OSRS el 2026-11-24 («RuneScape Bones») y en
el volcado del torneo de Rocket League (`fixture-campanas-torneo-diario.html`).
```

## Nota 198

Junto a: `` function _rewardIdPorRecompensas(clave, acordeon) { ``

```text
LA CAMPAÑA DE RECOMPENSAS DE UN ACORDEON CUANDO SU NOMBRE NO BASTA (ver
`_apiRewardCampaignHomonimas`). Las mismas tres exigencias que el desempate de las
de drops: todas las candidatas con su lista de premios, el acordeon enseñando al
menos uno, y exactamente UNA candidata que los reparta todos. Si no, '' y quien
llama se queda con lo de antes.
```

## Nota 199

Junto a: `` const nombre = _nombreDeSuCampaña(a); ``

```text
CON EL NOMBRE, y no solo la cuenta. La parte de esto que no se
puede comprobar en el arnes es que el `<strong>` del DOM y el
`campaign.name` de la API sean la misma cadena: un test con un
payload propio los hace casar por construccion. Aqui, en el
navegador, un nombre en esta lista teniendo la campaña delante es
exactamente ese fallo.
```

## Nota 200

Junto a: `` function _avisarRecompensaSinLista(a) { ``

```text
Y EL AVISO DE LAS CAMPAÑAS DE RECOMPENSAS, que no tienen modal. Pedido el
2026-10-05 con Minecraft y CONTROL, «como el de toda la categoria». No es ESE
texto a proposito: de una campaña de recompensas Twitch no da `allow.channels`,
asi que no se sabe si participa toda la categoria —la de Minecraft nombra tres
canales en su resumen, y decirle «toda la categoria» seria inventarlo—. Lo que
se sabe es que no hay lista, y a donde lleva el enlace: al directorio, que es
quien esta en directo, filtre la campaña o no (ver `_rewardIdDeSuAcordeon`).
```

## Nota 201

Junto a: `` function _ponerCuentaDeCanales(a, n) { ``

```text
«VER LOS 119 CANALES PARTICIPANTES», COMO AVISO. Pedido por el usuario el
2026-10-03: en una campaña con lista, el enlace no decia que al pulsarlo saldria
la lista entera. Va en el `title` y lo pinta el motor de avisos propio, igual que
`_avisarTodaLaCategoria` en las campañas sin lista: el enlace ya lleva la marca
que lo mete en su ambito. El TEXTO no se toca —se probo un sufijo «(ver los 64
canales)» dentro del enlace y el usuario prefirio el aviso: el texto es de
Twitch, y la negrita ya dice que el enlace cambio—. Solo con la lista ya
conocida y de dos o mas canales; con uno, Twitch ya lo nombra en su frase. Y no
se escribe con la caja abierta sobre el enlace: el motor devolveria el suyo.
```

## Nota 202

Junto a: `` const avatar = document.createElement('span'); ``

```text
La foto va sobre un circulo gris: es lo que queda si la consulta no
contesta o la imagen no carga, en vez del icono de imagen rota. Se
esconde con OPACIDAD y no con `display: none`: una imagen `lazy` que no
se pinta no se descarga nunca, asi que con `display: none` hasta el
`load` el `load` no llegaba —todas las fotos en gris, visto en el
navegador el 2026-10-03; jsdom no carga imagenes y no lo podia ver—.
```

## Nota 203

Junto a: `` function _estadoParaLaCampaña(estados, juegoCampaña) { ``

```text
EN DIRECTO CON OTRO JUEGO = «DESCONECTADO». Decidido por el usuario el 2026-10-03,
igual que en Kick: para el drop es lo mismo, con otro juego no se gana. Aqui, a
diferencia de Kick, se SABE que esta en directo con otro juego —viene en la misma
consulta—, y se eligio igualmente decir «Desconectado» para que los dos scripts
digan lo mismo. Sin juego de campaña conocido no se filtra nada. Se aplica por
modal y no en la cache: el estado del canal es uno, el juego es de la campaña.
```

## Nota 204

Junto a: `` const modo = () => (!_enDrops() || (type === "expired" && !cleanExpiredInventoryFlag)) ? "" : type; ``

```text
EL MODO SE LEE EN CADA VUELTA, no se fija al arrancar. Quitar la casilla ya
no recarga la pagina, asi que un barrido «expired» lanzado con ella puesta
puede seguir vivo —10 vueltas de medio segundo, y los avisos programados
hasta los 9 s— cuando ya esta quitada. Sin esto seguiria escondiendo y
reclamando por su cuenta. Degrada a '' y no se para: el barrido tambien
pone la ✕ y el tooltip de progreso, que no dependen de la casilla.
Y FUERA DE DROPS, NADA: un barrido lanzado en el inventario sigue vivo unos
segundos, y si entretanto abres un canal abriria alli el centro de
notificaciones y pulsaria botones que no son suyos.
```

## Nota 205

Junto a: `` const CLOSE_X_PATH = "M6.414 5 5 6.414l5.588 5.588L5 17.59l1.414 1.414 5.588-5.588 5.588 5.588 1.414-1.414-5.588-5.588 5.588-5.588L17.59 5l-5.588 5.588L6.414 5Z"; ``

```text
El icono X de "Cerrar" del popover de notificaciones usa EXACTAMENTE el mismo
path SVG que el boton "eliminar" de cada notificacion individual
(persistent-notification__delete). Por eso no basta con querySelector del path:
hay que (1) excluir los botones de borrado, (2) acotar la busqueda al popover y
(3) re-consultar el boton en el momento del click (no cachear un nodo que el
re-render de Twitch deja huerfano tras borrar las notificaciones).
```

## Nota 206

Junto a: `` const findCloseBtn = () => { ``

```text
El popover de notificaciones es [data-test-selector="center-window__balloon"]
(ancla estable e independiente del idioma). Su boton "Cerrar" vive en
.tw-popover-header, ANTES de la lista en el DOM y junto a un boton de
engranaje (Configuracion, otro path); acotar al header garantiza que nunca
tomemos por error el X de borrado de una .persistent-notification.
```

## Nota 207

Junto a: `` const esDeCodigo = (n) => { ``

```text
Filtramos primero las que realmente vamos a borrar, asi el cierre se agenda
tras la ultima borrada de verdad (no condicionado a que la ultima del DOM
coincida con la keyword ni tenga boton de borrado).
EL AVISO DE UN DROP DE CODIGO SE BORRA OTRA VEZ, como los demas
(pedido el 2026-10-23). Entre 1.3.20 y 1.3.31 se dejaba en la campana
porque el aviso trae el canje y borrarlo podia ser perder el codigo;
el usuario prefiere la campana limpia. Lo que queda de aquel veto es
reconocerlo: se dice en consola cuando se barre uno, para que quede
rastro de que aviso era.
```

## Nota 208

Junto a: `` const ponerEquis = function (container) { ``

```text
LA ✕ DE CADA CAMPAÑA, y el re-escondido de las que ya se descartaron con ella.
Va en una funcion porque la llaman los DOS caminos del barrido. Antes vivia
solo en el de las imagenes sin <p>, y con la casilla puesta una campaña
cerrada entra por las otras —las de «Esta recompensa ya no esta disponible»—:
la que se quedaba a la vista por un «Conectar» no traia ✕ y no habia forma de
quitarla. Reportado el 2026-12-08 con «TD2 Y8S4 Spearfall Season».
```

## Nota 209

Junto a: `` if (!hasP) { ``

```text
Per-tier tooltip + click-to-modal. Attached on the per-card
wrapper (not the campaign block) so each tier shows its own
remaining time. The wrapper is found via the per-tier
progressbar; the tier's API dropID is matched by name as a
best-effort for showing reward metadata in the modal.
```

## Nota 210

Junto a: `` case 'subs': ``

```text
EL FILTRO ⭐: LAS CAMPAÑAS QUE PIDEN SUSCRIPCION (pedido el 2026-12-17). Pasa
la tarjeta a la que le queda algun tramo pendiente que pide subs, sea de una
campaña de drops (`requiredSubs`) o de una de recompensas
(`unlockRequirements.subsGoal`): los dos caminos dejan la cifra en `subs`.

Mide lo que te QUEDA, igual que el ⚡: si el tramo de sub ya esta reclamado,
la campaña ya no te pide suscribirte y no pasa. Y, como los otros filtros de
estado, sin inventario no esconde: _isDropClaimed devuelve null y el tramo
cuenta como pendiente (nota 55, la regla de oro).

Un tramo que pide subs Y tiempo tambien pasa: lo que decide es que pida
suscripcion, no que no pida nada mas. El 2026-12-17 no habia ninguno asi en
el fixture de la API publica (19 tramos, uno solo de subs y sin minutos),
asi que la combinacion es teorica.
```

## Nota 211

Junto a: `` const deTiempo = ((entry && entry.drops) || []).filter(d => !_pideSubs(d)); ``

```text
"LO MAS BARATO" ORDENA SOLO POR TIEMPO (pedido el 2026-12-17). Un tramo que
se desbloquea con suscripciones trae `minutes` 0, asi que el resto que
calcula _remainingMinutes le salia 0 —el valor de "ya ganado, solo falta
pulsar"— y una campaña de solo subs subia del todo, por delante de lo que
de verdad se saca con un rato. Ahora la cuenta se hace sin esos tramos: una
campaña mixta se ordena por su tramo de tiempo mas barato, y la que solo
tiene pendiente lo de subs se queda sin tramos que contar, da Infinity y se
va al final, con lo que no se puede juzgar.

No se le da ningun precio a la suscripcion: no hay cambio posible entre
minutos y dinero, y cualquier cifra seria inventada. Para encontrarlas esta
el filtro ⭐ (nota 210).

Un tramo de sub ganado y sin reclamar tampoco cuenta como 0, pero no se
pierde nada: _isDropEarned exige `required` > 0 en el progreso, asi que un
tramo de solo subs nunca sale como ganado y nunca llevo 🎁.

La ⏱ de la tarjeta ('max') no cambia: el tramo de sub aporta 0 minutos y
no puede ser el mas caro.
```

## Nota 212

Junto a: `` return drops.some(d => _isDropClaimed(d) !== true && !_pideSubs(d)); ``

```text
"ALGO PENDIENTE" NO CUENTA LO QUE PIDE SUSCRIPCION (pedido el 2026-12-19).
Hasta 1.4.0 un tramo de subs sin reclamar dejaba la campaña dentro de ☑,
y una campaña a la que solo le quedaba lo de pagar —el emblema por sub de
un juego, la Great Ball de Pokemon— salia como si aun hubiera algo que
sacar viendo. Para esas esta ⭐ (nota 210), asi que ☑ ahora solo mira los
tramos que no piden suscripcion: lo que todavia se saca con tiempo.

Con los dos encendidos, que se combinan como todos (una tarjeta tiene que
pasarlos todos), quedan las campañas que tienen las dos cosas pendientes:
algo de tiempo y algo de subs. Una de solo subs sale con ⭐ a secas.

Sin inventario ☑ sigue dejando pasar todo, como antes: sin saber que esta
reclamado no se puede decir que falta.
```
