# Protyres – cotizador de llantas (piloto)

Bot de WhatsApp para el vendedor de Protyres. Lee las cuatro fuentes que hoy consultan a mano, las normaliza en una
sola tabla, y a partir de un pedido (texto del vendedor, mensaje reenviado del cliente o correo de licitación) arma
la cotización en PDF y el correo listo para enviar.

| fuente | archivo | qué aporta |
|---|---|---|
| Stock propio (Odoo) | `STOCK PROTYRES ddmmaaaa From Odoo.pdf` | código, descripción, marca, modelo, cantidad disponible, reserva |
| Lista propia (gerente de ventas) | `SourceOwnProviderListaPrecios.pdf` | precio de lista **sin IGV** (el pie del PDF dice "incluyen", el cliente confirmó que no), descuento máximo (20 %), tipo |
| Proveedor Steel | `SourceProviderSteelLista-precios-….xls` (en realidad HTML) | precio sin IGV, stock, aplicación |
| Proveedor JCH | `SourceProviderJch dd-mm.xlsx` | precio (col. "LIMA PREMIUN"), stock por almacén (Arriola + Frutales + Lurín) |

Cómo se arma el precio de venta:

* **Ítem propio** (está en la lista propia): precio de lista menos el descuento que indique el vendedor (`dscto 10%`),
  nunca más del máximo de la lista. Se muestra el stock de Odoo (la fila de la lista y la del stock se unen por el
  código Odoo, p.ej. P0360, o por marca + modelo + medida cuando la lista no trae código).
* **Ítem de proveedor** (Steel, JCH o un mensaje reenviado): costo sin IGV + margen (`pricing.provider.marginPct`,
  15 % por defecto; el vendedor lo cambia por cotización con `margen 10%`). Sale en la cotización como "a pedido".
* **Ítem sin precio en ninguna lista** (parches, aros…): el vendedor escribe `precio 3 4.50` y entra como precio manual.
* **Precio manual en el pedido**: `precio 259` (`precio: 259`, `precio 259.50`, `precio US$ 259`, `precio $259`,
  `precio 259 usd`) en la línea de la llanta (o como segmento justo después de ella) es su precio unitario sin IGV:
  la opción elegida sale a ese precio ("precio manual"); sin opciones en las listas entra como ítem manual con la
  descripción escrita. `precio 1 300` después lo cambia. `a 259` no cuenta. Un mensaje con `precio N` sin cantidad
  ni cliente ni campos (`Marca medida precio 259`) sigue leyéndose como precio de proveedor.

```
vendedor  →  "Fenixway 295/80R22.5 Valor 87 x4 para Transportes ABC, juan@abc.com, dscto 10%"
bot       →  1. Fenixway 295/80R22.5 VALOR 87 x4
               a) 🏭 STOCK · stock 34 · Fenixway Valor 87 295/80R22.5 18PR   US$ 315.25 (lista US$ 350.28 −10%)
               b) 🚚 Steel · stock 8 · …                                       US$ 220.58 (costo … Steel)
vendedor  →  "ok"            (o "1b", "quitar 2", "precio 3 4.50", "dscto 15", "con igv")
bot       →  1) texto para el cliente (se reenvía tal cual)  2) PDF sin leyenda  3) resumen y vista previa del correo
vendedor  →  "enviar"        (o "correo otro@x.com", "cancelar")
bot       →  "Enviado ✔"
```

Al armar la cotización (y cada vez que se rearma) llegan **dos mensajes para reenviar al cliente tal cual** y luego uno
para el vendedor:

1. Un texto escrito para el cliente, sin comandos ni emojis:
   ```
   Estimados señores MOVIL BUS S.A.C.
   Atención: Sr. Jonathan Matta
   Adjunto la cotización OCTUBRE 2026 - 032:
   • 8 × Fenixway Flama 77 315/80R22.5 20PR – US$ 254.00 c/u
   Total: US$ 2,032.00 + IGV
   Forma de pago: Factura crédito, 45 días · Entrega: 48 hrs post OC · Validez: 7 días
   Quedo atento a cualquier consulta.
   Frank Melek Rodríguez Mirano · 360 by Professional Tyres · 955 344 340
   ```
   (`inc. IGV` cuando los precios van con IGV; Prosegur agrega `Unidad: … · UB …`; el asesor sale de `salespeople`).
2. El PDF, sin leyenda. Prosegur: además su Excel, también sin leyenda.
3. El resumen para el vendedor, con la vista previa del correo debajo:
   ```
   *OCTUBRE 2026 - 032* · MOVIL BUS S.A.C.
   8 × Flama 77 @ US$ 254.00 (precio manual) · 4 × FG01 @ US$ 255.00
   Pago factura 45 días · Total US$ 3,052.00 (sin IGV) · Fotos 2/2

   Reenvía al cliente el texto y el PDF. O responde *enviar* (correo), *agregar …*, *precio 2 250*, *cancelar*.
   ```
   Si faltan fotos, va una línea más después del total: `sin foto: … → mándame la imagen con el texto *foto Marca Modelo*`.
   Prosegur: las mismas líneas de resumen (sin fotos) seguidas de su revisión corta. Sin correo del cliente: el resumen y
   la pregunta `¿A qué correo lo envío?`.

Cada cotización nueva empieza con `🆕 Cotización nueva · CLIENTE`. Si llega otro pedido mientras hay una cotización
abierta (eligiendo opciones o con el PDF ya enviado al vendedor), el bot no empieza otra en silencio:

- **Otro cliente** → empieza la nueva de inmediato y lo dice: `Cerré la 032 (MOVIL BUS) y empiezo una nueva.`
  (Prosegur: otra unidad cuenta como otro cliente).
- **El mismo cliente** (o ninguno escrito) → pregunta `Tienes la cotización 032 (MOVIL BUS S.A.C.) abierta. ¿Es un
  *cambio* en esa, una llanta para *agregar*, o una cotización *nueva*?` y espera:
  - `cambiar` → si las llantas del mensaje son las de la cotización (marca + modelo + medida), aplica lo distinto:
    cantidad (como `cantidad N`), `precio N` y condiciones (pago, plazo, entrega, atención, dirección, correo, con/sin
    IGV); si trae otra llanta dice que no puede y ofrece `agregar` / `nueva`.
  - `agregar` → las llantas del mensaje entran a la cotización abierta (como `agregar …`).
  - `nueva` → cotización nueva. `cancelar` cancela todo.
- **Memoria del cliente** al empezar una cotización: el mismo cliente (razón social o nombre, sin importar mayúsculas,
  tildes ni "S.A.C.") cotizado por el mismo vendedor en los últimos 30 días con un **precio escrito a mano** para la
  misma llanta (marca + modelo + medida) → ese precio se pone de nuevo: `💲 precio 254 como en la 031 a este cliente
  (escribe precio 1 248 para volver a lista)`. Pago, plazo, entrega, atención, dirección y correo de la última
  cotización a ese cliente se reutilizan si el pedido no los trae: `📒 plazo 45 días y atención Sr. Jonathan Matta,
  como en la 031 (MOVIL BUS S.A.C.)`. Lo escrito en el pedido siempre gana.

Pedidos con varias líneas (correos de licitación con tabla, mensajes reenviados) se entienden igual: una línea por
ítem, cantidades sumadas cuando se repiten, código de referencia del cliente en la cotización. Lo que el bot no entiende
(una parte del mensaje entre comas o en su propia línea que no es llanta, cliente ni `clave: valor`) lo lista en el
"Entendí:" como `⚠️ No entendí: «…»`, con cómo escribirlo (`atención: Nombre`, `295/80R22.5`…), antes de armar el PDF.

La cotización sale en el formato de 360° Tyres (bandas negro/amarillo, número "OCTUBRE 2026 - 016", cajas de datos,
tabla ITEM / MEDIDA / MARCA / MODELO / APLICACIÓN / ORIGEN / CANTIDAD / PRECIO UNIT. / PRECIO TOTAL, firma del asesor).
Las imágenes están en `config/branding/` (sacadas de sus cotizaciones actuales). Datos por cotización que el vendedor
puede escribir en el pedido o después: `atención: Sra. X`, `dirección: Lima`, `pago: factura crédito`, `plazo: 45 días`,
`entrega: 48 hrs post OC`, `validez: 5 días`, `tc 3.4`, `con igv` / `sin igv`. El asesor comercial y su firma se eligen
por el número de WhatsApp que escribe (`salespeople` en `config/pilot.json`).

Para cargar precios: el vendedor **reenvía** al bot el mensaje / PDF / Excel / foto de la lista; si el nombre del
archivo coincide con una regla de `config/providers.json` no pregunta nada, si no pregunta de qué proveedor es.

## Cómo está armado

```
src/lib/tyre/          parser de medidas (camión, agrícola, industrial, montacargas, moto) + marcas + atributos (PR, índice, posición)
src/lib/ingest/        lectores: Excel/CSV/HTML (tabular.ts), PDF genérico (pdf.ts), PDFs de Protyres (protyres-pdf.ts),
                       texto de WhatsApp (whatsapp-text.ts), reglas por archivo (sources.ts → config/providers.json)
src/lib/llm/           extracción con Claude (listas difíciles, fotos, PDFs escaneados) y lectura de pedidos
src/lib/quote/         pedido → líneas (request.ts) → candidatos (match.ts) → precio (pricing.ts) → PDF (pdf.tsx) → correo (email.ts)
src/lib/whatsapp/      cliente Graph API, parser del webhook, lógica de conversación (handler.ts)
src/lib/store/         almacenamiento: JSON local (data/store.json) o Postgres/Supabase (pg-store.ts)
src/lib/drive/         lectura de la carpeta compartida de Google Drive
src/app/api/           rutas Next.js: /api/whatsapp/webhook, /api/ingest/refresh, /api/health
src/cli/               terminal: ingest, prices, quote, wa:simulate
config/pilot.json      empresa, IGV, descuento máximo, margen proveedores, textos de la cotización, vendedor
config/providers.json  qué archivo es de qué proveedor y cómo leerlo (columnas, IGV incluido, moneda)
clientdata/            los archivos reales del cliente (no se versionan)
samples/               listas sintéticas para las pruebas
```

Sin ninguna cuenta externa todo funciona en modo local: parseo por reglas (sin LLM), el correo se escribe en `out/`
en vez de enviarse, y la conversación se simula en la terminal.

## Probar en 2 minutos

```bash
npm install
npm test                                            # 149 pruebas (incluyen los archivos reales si están en clientdata/)

npm run ingest -- clientdata/*                      # carga stock, lista propia, Steel y JCH (reconoce cada archivo por nombre)
npm run prices                                      # qué hay cargado
npm run prices -- 295/80R22.5                       # stock propio, lista propia y proveedores para una medida
npm run prices -- --find "parche vipal"             # búsqueda por texto

npm run quote -- "Fenixway 295/80R22.5 Valor 87 x4 para Transportes ABC, juan@abc.com, dscto 10%"
npm run quote -- --file pedido.txt --pick "1a 2b" --remove 3 --price "4=890"   # correo de licitación pegado en un .txt
#   → out/COT-0001.pdf y out/COT-0001.email.txt

npm run wa:simulate                                 # chatear con el bot sin WhatsApp
```

### Pruebas contra Postgres (`npm run test:pg`)

`npm test` usa los stores JSON. `npm run test:pg` corre `src/test-pg/*.pg.test.ts` contra un Postgres de verdad:

- Crea una base aparte `protyres_pgtest_<hora>_<azar>` en el mismo servidor de `DATABASE_URL` (por el mismo pooler,
  puerto 6543), le aplica todas las migraciones y la **elimina al terminar**; las que quedaron de una corrida cortada se
  borran solas a las 3 h. Con `PGTEST_URL` usa esa base (un Postgres local) y no crea ni borra nada. **Nunca toca los
  datos reales**: las pruebas no ven `DATABASE_URL` y el simulador solo acepta una base `protyres_pgtest_…`.
- Usa los stores con su `connect()` de producción (mismo pool y opciones, `pg-options.ts`) y compara cada escritura con
  el store JSON (mismas entradas, mismas salidas); prueba concurrencia (más operaciones que el pool, varias instancias),
  transacciones que fallan a la mitad, el bot completo (`BotHandler`) y el guion de Frank (`portal:simulate --pg-test`)
  sobre la base sembrada desde copias de `data/` (solo lectura).
- Tarda unos 10 min (el guion de Frank, ~5). Sin `data/portal-store.json` el guion se salta.

### Comandos que escriben en la base: `--produccion` y `--base-temporal`

Todo comando de terminal que **escribe** en la base dice antes a cuál apunta (`Escribe en: Postgres <host>/<base>
(PRODUCCIÓN)` o `JSON local (...)`) y **se niega a escribir en producción** salvo que reciba `--produccion`:

```
npm run portal:limpiar-stock -- --aplicar --filas-stock 23 --filas-basura 3 --produccion
```

- Producción = el host de `DATABASE_URL` está en `config/db.json` (`produccionHosts`, hoy `*.supabase.com` y
  `*.supabase.co`) o en `PRODUCTION_DB_HOSTS` (separados por coma; manda sobre el archivo). Las bases temporales de
  `test:pg` (`protyres_pgtest_*`) no cuentan.
- Lo exigen: `ingest`, `db:migrate`, `photos` (salvo `--stats`, `--find`, `--dry`), `quote` (salvo `--list`),
  `wa:simulate`, `portal:simulate --db`, `portal:cerrar-sesiones --usuario`, `portal:clear-demo`, `portal:seed-demo`,
  `portal:seed-users`, `portal:import-mtc`, `portal:import-ruc`, `portal:import-sunat`, `portal:import-suppliers`,
  `portal:import-ventas`, `portal:import-contactos`, `portal:recalc-match`, `portal:recalc-score`,
  `portal:recalc-sector`, `portal:sector-sugerir` (sin `--dry-run`) y `portal:limpiar-stock --aplicar`. Leer y las vistas previas (`--dry-run`, `--dry`, sin
  `--aplicar`) no lo necesitan.
- Para ensayar un comando sin tocar ninguna base: `--base-temporal <carpeta>` (cualquier comando) usa un store JSON en
  esa carpeta y no usa `DATABASE_URL`, aunque esté en `.env`. Nunca hace falta vaciar variables de entorno.

### Sector del cliente (`portal:sector-sugerir`, corrida U)

El **sector** de una empresa es su rubro (Cisterna / combustibles, Minería, Construcción, Avícola, Agroindustria, Carga
general, Pasajeros, Courier y distribución, Residuos y servicios, Otro; lista en `config/portal.json` → `sector`). No es
"Carga o pasajeros" (el sector del padrón MTC). El **sugerido** sale de reglas de la misma config (respuesta del sondeo >
palabras de la razón social > clase de vehículo del padrón > padrón de pasajeros) y se ve como "sugerido" con su motivo
hasta que alguien lo **confirma** en la ficha (un toque) o por el bot (`sector ZBUSS minería`, escrito o por voz). Sin
evidencia queda "Sin clasificar". Filtro "Sector" en Prospectos y Match Venta; columna "Sector" en la exportación del
centro de compra.

```
npm run portal:sector-sugerir -- --dry-run                         recuento por sector (no escribe)
npm run portal:sector-sugerir -- --dry-run --base-temporal <dir>    ensayo sobre <dir>/portal-store.json
npm run portal:sector-sugerir -- --produccion                       guarda el sugerido (tras db:migrate)
```

### Clientes con ventas que no están en el portal (`portal:import-ruc --desde-ventas`)

```
npm run portal:import-ruc -- --desde-ventas --crear-manuales --dry-run       vista previa (solo lee)
npm run portal:import-ruc -- --desde-ventas --crear-manuales --como "Nombre" --produccion
npm run portal:import-sunat -- --produccion                                   después: domicilio, estado y locales
```

Toma los RUC de cliente de las ventas reales (sin demo ni anuladas; las boletas con DNI no), deja fuera los que ya están
en el portal, importa del padrón MTC (`data/mtc/`) los que estén ahí con su flota, y con `--crear-manuales` crea a mano
los demás: RUC y razón social (la más usada en sus ventas), sin flota, sin sector ni departamento y sin dueño. Con
`--ventas <reporte.xlsx>` los RUC salen del reporte de Odoo en vez de la base. Se puede repetir: no duplica.

Cuando el cliente mande una lista nueva: copiarla a `clientdata/` y `npm run ingest -- "clientdata/<archivo>"`. Si el
nombre no coincide con ninguna regla: `--provider "Nombre" --kind provider|own|stock`.

## Configuración

`config/pilot.json`

| clave | qué es |
|---|---|
| `company.*` | razón social, nombre comercial, `signatureName`, RUC, dirección, `logoPath`, `headerImagePath`, `footerImagePath` |
| `pricing.taxPct` / `taxLabel` | IGV 18 % |
| `pricing.own.pricesIncludeTax` | la lista propia trae IGV (true) |
| `pricing.own.maxDiscountPct` / `defaultDiscountPct` | descuento máximo y por defecto (si la lista trae "Descuento máximo", manda la lista) |
| `pricing.provider.marginPct` / `pricesIncludeTax` | margen sobre costo de proveedor; si sus listas traen IGV |
| `pricing.provider.marginBase` | `"cost"` (precio = costo × (1 + m)) o `"price"` (precio = costo / (1 − m), el margen es % del precio de venta) |
| `pricing.showPricesWithTax` | cómo se muestran los unitarios en la cotización (el total es el mismo) |
| `pricing.currency` / `exchangeRates` | moneda de la cotización y tipo de cambio para listas en soles |
| `pricing.quoteValidityDays` / `stalePriceDays` | validez; a partir de cuántos días un precio de proveedor se marca como viejo |
| `quote.numberFormat` / `counterStart` | "{MES} {YYYY} - {NNN}" y desde qué número sigue la numeración |
| `quote.validityDays` / `deliveryTerm` / `paymentType` / `paymentTerm` / `exchangeRate` | valores por defecto de las cajas de la cotización |
| `quote.brandOrigin` | marca → ORIGEN ("CHINA PREMIUM", "INDIA"…) |
| `salespeople` | número de WhatsApp → nombre, cargo, dirección, celular, correo; `default` para la terminal |

`config/providers.json` – reglas por nombre de archivo (`match` es una expresión regular) y opciones por proveedor:
`kind` (own / stock / provider), `priceIncludesTax`, `maxDiscountPct`, `currency`, `columns` (letra o encabezado;
`stock` acepta varias columnas separadas por coma, se suman), `aliases` (otros nombres que el bot acepta, p.ej.
"J.CH. Comercial" para JCH).
Con varias columnas de stock (JCH: `"stock": "G,H,I"`) también se guarda el desglose por almacén con el nombre del encabezado (`prices.stock_by_warehouse`) y el chat lo muestra junto al stock: `stock 78 (Arriola 8 · Frutales 20 · Lurín 50)`; la cotización/PDF no lo muestra.

`config/customers.json` – clientes con reglas propias (hoy Prosegur): `aliases` (cómo lo escribe el vendedor),
`company` (lo que sale en la cotización), `email` (vacío = el del pedido o el de la última cotización), `defaults`
(pago, plazo, entrega, validez, con/sin IGV cuando el vendedor no los escribe), `required` (lo que el bot pide antes
de mostrar opciones: `unit`, `ub`, `requester`) y `excel` (plantilla del cliente, patrón del nombre del archivo
`Cotizacion {N} {Unidad} - UB {UB}` — tokens: `{N}` `{NNNN}` `{YY}` `{YYYY}` `{MES}` `{NUMERO}` `{CLIENTE}` `{UNIDAD}`
`{Unidad}` `{UB}` `{DDMMYY}` `{PROVEEDOR}` — y los datos del proveedor). El nombre del PDF sale de
`quote.pdfFileName` en `config/pilot.json` (`Cotizacion {YY} - {NNNN}` → "Cotizacion 26 - 0456.pdf"). La plantilla de Prosegur está en
`config/templates/prosegur-cotizacion.xlsx` (su "Formato Proveedores" oficial, FCRP 31/07/2023).

Variables de entorno: copiar `.env.example` a `.env`. Nada es obligatorio para el modo local.

## Fase B – cuentas (todas gratis para el piloto)

1. **Anthropic** – https://console.anthropic.com → API key → `ANTHROPIC_API_KEY`. Activa la lectura con LLM: fotos de
   llantas y capturas de pantalla, PDFs escaneados, pedidos escritos de cualquier forma. Modelo por defecto: Haiku 4.5.
2. **Meta for Developers** – https://developers.facebook.com
   1. Crear app → tipo *Business* → añadir producto **WhatsApp**.
   2. *API Setup*: **Phone number ID** → `WHATSAPP_PHONE_NUMBER_ID`, **token** → `WHATSAPP_TOKEN` (temporal 24 h; el
      permanente se genera en Meta Business Suite → Usuarios del sistema, permisos `whatsapp_business_messaging` y
      `whatsapp_business_management`).
   3. Añadir el número del vendedor en *To* (número de prueba: hasta 5 destinatarios) y confirmar el código.
   4. *App settings → Basic* → **App secret** → `WHATSAPP_APP_SECRET`. Inventar un `WHATSAPP_VERIFY_TOKEN`.
   5. Con la app desplegada (o con `ngrok http 3000` en local): *WhatsApp → Configuration → Webhook* → URL
      `https://<app>/api/whatsapp/webhook`, verify token = el inventado → *Verify and save* → suscribirse a **messages**.
   6. `WHATSAPP_ALLOWED_NUMBERS=51999000111,51988000222` para que solo esos números usen el bot.
   7. `ADMIN_NUMBERS=18605180534` (dígitos, separados por coma): los únicos que pueden registrar un proveedor nuevo
      por WhatsApp (`proveedor nuevo: NOMBRE`) o borrarlo (`borrar proveedor NOMBRE`). Vacío = nadie.
3. **Resend** – https://resend.com → API key → `RESEND_API_KEY`. `EMAIL_FROM` de un dominio verificado (para probar
   sirve `onboarding@resend.dev`, solo entrega a tu propio correo). `EMAIL_REDIRECT_TO=tu@correo` desvía todos los
   envíos a ti durante las pruebas. Las invitaciones de calendario de las citas exigen un `EMAIL_FROM` de dominio
   verificado que no sea `@360tyres.pe` (ver *La cita en el calendario de Outlook*).
4. **Google Drive** – https://console.cloud.google.com → proyecto → habilitar **Google Drive API** → cuenta de
   servicio → clave JSON → `secrets/service-account.json` (`GOOGLE_SERVICE_ACCOUNT_FILE`). El cliente comparte su
   carpeta (solo lectura) con el correo de la cuenta de servicio; el ID de la carpeta va en `GOOGLE_DRIVE_FOLDER_ID`.
5. **Supabase** – https://supabase.com → proyecto → cadena de conexión → `DATABASE_URL` → `npm run db:migrate` (o `npm run db:push`).
   Sin `DATABASE_URL` se usa `data/store.json` (bien en local; en Vercel el disco no persiste). `db:migrate` es
   idempotente: correrlo después de cada actualización (la v14 crea `quote_files` —los archivos enviados de cada
   cotización— y agrega `sync_marks.provider`; la v15 crea `contract_prices` —los precios de contrato cambiados
   desde WhatsApp—; la v16 crea `messages` —el registro de mensajes de `historial`—) **antes** de desplegar.
   > **No uses `npm run db:push`** desde que existe el portal comercial: drizzle no conoce las tablas del portal
   > (`companies`, `fleet_vehicles`, `sales`, `users`, …) y propondría borrarlas. Usa siempre `npm run db:migrate`.
6. **Despliegue** – Vercel (`vercel`) o Railway. Variables = las de `.env`. `curl https://<app>/api/health` debe
   mostrar `whatsapp: true`. Para refrescar Drive cada hora: cron que llame `GET /api/ingest/refresh` con
   `Authorization: Bearer $CRON_SECRET`.

## Comandos del bot

| mensaje | qué hace |
|---|---|
| pedido en texto libre / correo pegado / mensaje reenviado | una línea por ítem, hasta 5 opciones por línea |
| `ok` | cotiza con la opción *a* de cada línea |
| `1b 3c` · `2` (una sola línea) | elige opciones |
| `quitar 2` · `cantidad 2 6` · `precio 3 4.50` | quita una línea, cambia cantidad, pone precio manual |
| con **un solo ítem**: `cantidad 8` · `x8` · `8 unidades` · `precio 254` · `a 254` · `quitar` · `aplicación MIXT DEL` · `foto` | lo mismo sin el número del ítem (eligiendo opciones o con el PDF armado); con 2 o más ítems el bot pregunta `¿De qué ítem? (ej. cantidad 2 8)`. `a x2, b x8` sigue eligiendo opciones |
| `agregar 11R22.5 Fenixway x2` (`añadir`, `agrega`, `+ …`; varias líneas valen) | agrega llantas a la cotización en curso: eligiendo opciones, aparecen como ítems nuevos (la misma llanta suma a su cantidad); con el PDF ya armado, entran con su primera opción (o el `precio N` escrito) y llegan PDF y resumen de nuevo. Prosegur: los ítems de contrato (`agregar 4 v89`) van a precio de contrato |
| `precio 259` en la línea del pedido (`Fenixway Flama 77 315/80R22.5 x4 precio 259, cliente: …`) | precio manual de esa línea desde el inicio (como `precio 1 259`); `precio 1 300` lo cambia |
| `dscto 15` · `con igv` / `sin igv` · `correo x@y.com` | descuento, presentación, destinatario |
| después de cada cambio (`cantidad`, `precio`, `quitar`, `agregar`, `dscto`, `margen`, `pago`/`plazo`/`entrega`, `aplicación`, `con/sin igv`) | el bot responde con el estado de la cotización en 4–6 líneas: cliente · atención, un ítem por línea (`1. Fenixway FLAMA 77 315/80R22.5 x8 @ US$ 254.00 (precio manual)`), `Pago · Plazo · Entrega` y `Total … sin IGV`. Eligiendo opciones reemplaza a las opciones (salvo `dscto`/`margen`, que cambian sus precios, y `agregar`, que muestra las opciones de la llanta nueva); `opciones` las vuelve a mostrar. Con el PDF armado va antes de la vista del correo |
| `margen 10` (en el pedido: `margen 10%`, `10% de margen`, `mg 10%`) | margen de esta cotización sobre el costo de proveedor (reemplaza `pricing.provider.marginPct`; solo ítems de proveedor) |
| (aviso) `Plazo 30 días por defecto (escribe plazo: 45 días para cambiarlo).` | última línea del primer mensaje de opciones cuando el pedido no dice plazo ni pago y no hay uno recordado del cliente (una vez por cotización) |
| `atención: Sra. X` · `dirección: Lima` · `pago: letras 30 días` · `plazo: 45 días` · `entrega: 48 hrs post OC` · `validez: 5 días` · `tc 3.4` | datos de las cajas de la cotización |
| `unidad: Ayacucho` · `ub: 1830` (o `UB 1830` en la línea de la llanta) · `solicitante: Johann Castañeda` | unidad atendida, UB y solicitante (Prosegur) |
| `número 451` (`numero`, `nro`, `n°`) · `número 451 confirmar` · `nombre: TEXTO` | fija el número ("OCTUBRE 2026 - 451", el siguiente del vendedor será 452); si ya existe pide confirmar; `nombre:` pone el número tal cual sin tocar el contador. En una cotización ya mostrada la renumera (solo borradores) |
| `archivo: Nombre` · `archivo excel: Nombre` | nombre del PDF (por defecto "Cotizacion 26 - 0456.pdf") y del Excel del cliente ("Cotizacion 456 Ayacucho - UB 1830.xlsx") |
| `enviar` | manda el correo con el PDF (y el Excel de Prosegur); los archivos enviados quedan guardados |
| `cotizaciones` · `cotizaciones Prosegur` | tus últimas 10 / las últimas 10 de esa empresa (número · fecha · total · estado · ítems), en cualquier momento |
| `reenviar 451` · `archivos 451` · `pdf 451` (o el número completo) | te reenvía los archivos guardados (o los genera de nuevo), sin leyenda, y después el resumen en un mensaje aparte |
| mensaje reenviado / PDF / Excel / foto de lista | carga de precios: solo de proveedores conocidos (JCH, Steel, Protyres o los ya cargados); una cotización no se carga |
| `proveedor nuevo: NOMBRE` · `borrar proveedor NOMBRE` | solo administradores (`ADMIN_NUMBERS`) |
| `historial 51955344340` · `historial` (tu número) · `historial 51955344340 50` | solo administradores: los últimos 30 (o N, máx. 100) mensajes de ese número, el más reciente al final, hora de Lima: `30/10 17:16 ← precio 1 254` · `30/10 17:16 → (PDF: Cotizacion 26 - 0031.pdf)` |
| `contrato prosegur` · `contrato prosegur v99 125.50` (admin) | precios de contrato de Prosegur: ver (cualquiera) / cambiar (administradores); ver "Prosegur (contrato)" |
| `precios 11R22.5` · `stock 295/80R22.5` | todas las opciones para una medida |
| otro pedido con una cotización abierta | otro cliente: empieza una nueva (`Cerré la 032 …`); el mismo cliente: pregunta y se responde `cambiar` · `agregar` · `nueva` |
| `proveedores` · `ayuda` · `cancelar` | |

### Prosegur (cliente con formato propio)

- El pedido empieza con `prosegur` (o dice "para Prosegur"): el bot pone PROSEGUR SA y sus condiciones (FACTURA,
  30 días, 48 HRS POST OC, validez 7 días, sin IGV) salvo lo que el vendedor escriba, y pide **unidad**, **UB** y
  **solicitante** si faltan (`ok` sigue sin ellos). `prosegur` solo → guía de 3 líneas.
- Llegan dos documentos (tras `ok` si hubo opciones; con ítems de contrato, de inmediato): el PDF 360° (MEDIDA
  "215/75R17.5 18PR UB 1830"; una sola foto por marca+modelo aunque haya varias UBs) y el Excel "Formato Proveedores"
  lleno (`Cotizacion 451 Ayacucho - UB 1830.xlsx`, precios sin IGV, máximo 11 ítems). `enviar` adjunta ambos al correo.
- La próxima cotización a Prosegur reutiliza solicitante, atención, UB y correo de la última de **esa unidad** (sin
  unidad, de la última a Prosegur); se cambian igual.
- Ejemplo y verificación visual del Excel: `npx tsx --tsconfig tsconfig.cli.json scripts/prosegur-sample.ts out`
  (necesita LibreOffice `soffice` y `pdftoppm` para el PNG).

### Prosegur (contrato)

Prosegur compra solo 3 modelos, con precio fijo de contrato (2 años, sin IGV), todos 215/75R17.5 18PR:
**v99** Fenixway Valor 99 (MIXT, US$ 123.17), **v89** Fenixway Valor 89 (POST, US$ 126.42) y **f77** Fenixway Flama 77
(US$ 116.34; su aplicación la pregunta el bot la primera vez y la guarda). Están en `config/customers.json` →
`contract`; lo que se cambia por WhatsApp queda en la tabla `contract_prices` y gana sobre el archivo.

El vendedor manda **un mensaje de 3 líneas** y recibe el PDF 360°, el Excel y un resumen corto; responde `enviar`:

```
prosegur ayacucho 1830
2 v99
4 v89
```

- Primera línea: `prosegur <unidad> <UB>` (`prosegur ayacucho ub 1830`, `coti para prosegur ayacucho`). Todo en una
  línea también vale: `prosegur ayacucho 1830, 2 v99, 4 v89`.
- Una llanta por línea, código o nombre y cantidad en cualquier orden: `2 v99`, `v99 x2`, `v99 2`, `dos v89`,
  `quiero 2 valor 99`, `2 mixtas`, `4 posteriores`, `215/75R17.5 18PR Fenixway Valor 99 x2`. Sin cantidad = 1.
  `ub 1845` en la línea = UB de esa llanta. "mixta" / "posterior" son pistas: la aplicación la fija el contrato.
- Sin opciones: los ítems de contrato van directo a su precio. Si el pedido trae otras llantas (otra medida o marca),
  solo esas muestran opciones de las listas; las de contrato salen ya elegidas (`📑 contrato · US$ 123.17`).
- Cada llanta en un mensaje aparte (`2 v99`, luego `4 v89`) también sirve: se agrega a la cotización que acaba de
  llegar (llegan de nuevo PDF y Excel).
- Solicitante, atención y correo salen de la última cotización de esa unidad. Unidad nueva: el bot pide el solicitante
  una vez (basta escribir el nombre). Sin `atención:`, la atención es el solicitante.
- Correcciones antes de `enviar`: `precio 2 130`, `cantidad 1 3`, `quitar 2`, `aplicación 2 MIXT`, `atención: Sr. …`,
  `correo x@y.com`, `número 453`, `cancelar`.
- `prosegur` solo → guía de 3 líneas. `prosegur ayacucho 1830` solo → el bot espera las llantas en el siguiente mensaje.
- `contrato prosegur` (cualquiera) → los ítems vigentes con su precio. Solo administradores (`ADMIN_NUMBERS`):
  - `contrato prosegur v99 125.50` → nuevo precio sin IGV
  - `contrato prosegur f77 aplicación POST` → aplicación
  - `contrato prosegur nuevo: f66 = Fenixway Flama 66 215/75R17.5 18PR POST 118.00` → ítem nuevo (se escribe `f66` o
    `flama 66`)
  - `contrato prosegur borrar f66` → quita un ítem agregado; en un ítem de `customers.json` borra lo cambiado por
    WhatsApp y vuelve a lo del archivo (para quitarlo del todo, editar el archivo)

  Valen para las cotizaciones siguientes (la que ya está armada no cambia). Requiere `npm run db:migrate` (tabla
  `contract_prices`); sin ella el contrato del archivo funciona, pero los cambios por WhatsApp fallan.
- Conversación de ejemplo con el bot real y un WhatsApp simulado (para mostrársela al vendedor):
  `npx tsx --tsconfig tsconfig.cli.json scripts/prosegur-chat.ts out/ejemplo-prosegur-chat.txt`.

## Portal comercial

Prospección y seguimiento sobre el padrón MTC (`/portal`; se entra con el enlace que manda el bot al escribir *portal*).
Tablas: `npm run db:migrate` (no `db:push`). Sin `DATABASE_URL`, o con `PORTAL_STORE=json`, usa `data/portal-store.json`.

| comando | qué hace |
|---|---|
| `npm run portal:import-mtc` | Importa el padrón (`data/mtc/*.csv`): empresas con 10+ unidades vigentes y su flota (llantas MTC + medida probable). Idempotente; deja la flota de cada empresa importada igual a la del padrón vigente. Las empresas que bajan del umbral no se borran. `-- --dry-run` solo calcula; `-- --json` fuerza el store JSON; `-- --min 20` cambia el umbral. También siembra los usuarios. |
| `npm run portal:seed-demo` | Ventas de demostración (marcadas DEMO) para ver la participación. Repetible. |
| `npm run portal:clear-demo` | Borra solo las ventas demo. |

Variables (ver `.env.example`):

- `PORTAL_SESSION_SECRET` (obligatoria): firma los enlaces de acceso y las sesiones (`openssl rand -base64 32`).
- `PORTAL_BASE_URL`: URL pública para los enlaces; vacía = `https://$VERCEL_PROJECT_PRODUCTION_URL` o `http://localhost:3000`.
- `PORTAL_SUPERVISOR_NUMBER`, `PORTAL_ADMIN_NUMBER`: WhatsApp (solo dígitos) del supervisor y del admin en la siembra de usuarios.
- `PORTAL_STORE=json`: fuerza el store JSON aunque haya `DATABASE_URL`; `PORTAL_STORE_PATH` cambia su archivo.
- `PORTAL_CONFIG`: otra ruta para `config/portal.json`.

Subir ventas (supervisor/admin): .xlsx de hasta 4 MB (Vercel corta los cuerpos de más de 4,5 MB); el mismo archivo no se
carga dos veces. `.vercelignore` evita que `vercel deploy` suba el padrón y los datos de clientes de `data/`.

### Glosario: etapa y centro de compra (corrida U)

Cada empresa lleva dos etiquetas con nombre propio, en Prospectos, Match Venta, la ficha, el Pipeline y el bot (`estado`,
`empresa`, `match`, `sin paso`). Se derivan de lo registrado (`src/lib/portal/companies/etapa.ts`, `centro/avance.ts`):
no se guardan ni cambian ningún dato.

**Etapa** (la principal, junto al nombre): dónde está la empresa en el proceso.

| etapa | color | cuándo |
|---|---|---|
| Sin asignar | gris | no tiene dueño |
| Asignada · sin agendar | ámbar | tiene dueño y ninguna llamada, WhatsApp, correo ni visita pendiente ni hecha |
| Agendada | azul | tiene una acción pendiente (llamada, WhatsApp, correo, visita o tarea) o una cita programada |
| Contactada | azul | ya se le llamó, escribió o visitó (aunque tenga otra acción pendiente) |
| Visita realizada · Cotización enviada · Negociación | verde | lo registrado (visita, cotización) o la etapa de la oportunidad abierta, la más alta |
| Cerrado ganado | verde | una orden de compra o la oportunidad más reciente ganada |
| Cerrado perdido | gris | la oportunidad más reciente se cerró como perdida |

**Centro de compra** (secundaria, color neutro, siempre con su nombre delante): *Centro de compra: por ubicar* →
*oficina visitada* → *ubicado* → *decisor identificado*. "Por ubicar" no quiere decir que falte la dirección: falta saber
dónde están las unidades y las llantas (la dirección fiscal muchas veces es solo la oficina). El filtro se llama "Centro de
compra" en Prospectos y Match Venta (`?av=`, los ids `sin_ubicar`… no cambian).

### Pedido para Patricia, proveedores y contador de stock (corrida H)

- **Excel de pedido** (`oc <empresa> <n° OC>`): el detalle se agrupa por producto (varias líneas de la cotización del
  mismo producto y precio = una línea); el precio con IGV es `=+K*1.18` con el precio sin IGV en la columna K, como lo
  escribe el vendedor. El bloque "PRODUCTOS DE TERCEROS" se repite **por producto**, también para el stock propio
  (`STOCK 360PT` · `PATRICIA` · `-` · precio 0 · `contado` · `SAN LUIS STOCK`: `config/portal.json` → `orders.ownStock`).
  Si un producto no sale ni del stock ni de la lista de un solo proveedor, el bot pregunta de dónde sale (*propio* o el
  proveedor, con sugerencias por marca) antes de armar el Excel. Las condiciones de pago y entrega se preguntan por
  proveedor y se recuerdan; las observaciones del despacho (pie de cada bloque) se preguntan una vez y se recuerdan por
  cliente y sucursal. Más de 7 líneas: se insertan filas con el formato de la plantilla.
- **Prosegur (cotizaciones por sucursal con UB)**: un Excel por sucursal (`Nov26- Prosegur - Venta 009 Juliaca UBs
  1231-1812….xlsx`, patrón en `orders.branchFileName`); varias sucursales en una OC = escribir los números de sus
  cotizaciones (*471 475*) y mandar cada Excel en un correo aparte. Memoria por sucursal (entrega, agencia, contacto con
  DNI, flete, enllante, marcado) y número de venta. Antes de armar el pedido se contrasta con la cotización (y con la OC
  si llegó en Excel): producto, cantidad, precio y UB; si algo no coincide, se muestra y se pregunta.
- **Lista de proveedores**: `npm run portal:import-suppliers [-- --file x.xlsx | --dry-run | --list]` importa el Excel de
  contactos (por defecto `data/referencia-360tyres/Contactos_de_Proveedores.xlsx`, nunca en git) a la tabla `suppliers`.
  Repetible (conserva las condiciones recordadas). Empareja con los proveedores del cotizador por nombre o por
  `orders.supplierProviders`.
- **Contador de stock**: es un **contador de apoyo; la referencia del inventario sigue siendo Odoo**. Al generar un
  pedido con stock propio se guardan descuentos aparte (la cantidad cargada no cambia): disponible = cargado − pedidos
  desde la última carga. Las opciones del cotizador y `stock <medida>` lo muestran (`stock 4 (12 cargadas − 8 en
  pedidos)`; sin pedidos, el texto de siempre; el orden y la opción por defecto no cambian). Pedir más de lo disponible
  avisa y sigue solo con *sí*. Rehacer la misma OC reemplaza su descuento; `anular oc <n°>` lo devuelve; una carga nueva
  de stock del mismo origen lo pone en cero. Supervisor / admin: `descuentos` en el bot o `npm run portal:stock`.

### La cita en el calendario de Outlook (corrida J)

El vendedor usa Outlook clásico de escritorio con el calendario "Solo este PC": nada de afuera (ni un enlace web ni la
API de Microsoft) puede escribir ahí, y WhatsApp no deja mandar `text/calendar` (el `.ics` le llegaba como "txt"). Por eso
`cita …` manda una **invitación de calendario por correo** (iTIP, RFC 5546): Outlook la muestra con **Aceptar** y la
guarda en el calendario local. El chat dice "Te envié la invitación a tu correo; ábrela en Outlook y pulsa Aceptar" y el
`.ics` sigue llegando por WhatsApp, solo de respaldo.

- **Crear**: `METHOD:REQUEST` con `ORGANIZER` = el remitente del bot (`EMAIL_FROM`) y un `ATTENDEE` por usuario invitado
  (`RSVP=FALSE`: Aceptar no manda respuesta). **Reprogramar** (`Reprogramar` al repetir una cita): mismo `UID`, `SEQUENCE`
  mayor y otra vez `REQUEST`: Outlook mueve la cita en vez de duplicarla. **Cancelar**: `cita cancelar ZBUSS [día hora]`
  → `METHOD:CANCEL`, `STATUS:CANCELLED`, mismo `UID`: Outlook ofrece "Quitar del calendario". El organizador tiene que
  ser siempre la misma dirección: si cambia `EMAIL_FROM`, las citas ya aceptadas no se actualizan (habría que borrarlas a
  mano).
- **Invitados**: el vendedor de la cita y, con "con danyer", el jefe técnico, si tienen correo en `users`. Nunca contactos
  de la empresa ni direcciones de afuera.
- **Correo de los usuarios**: columna `users.email` (migración aditiva). Se siembra con `npm run portal:seed-users` desde
  `config/portal.json` (`users[].email`) o, para quien sale de `salespeople` (Frank), desde `config/pilot.json`. Volver a
  sembrar sin correo no borra el que ya está. Danyer no tiene correo en la configuración: añadir `"email"` a su entrada.
- **Enlaces opcionales** (apagados por defecto, por usuario: `"calendarLinks": true` en su entrada de `users`, columna
  `users.calendar_links`): "Agregar a Outlook web" y "Agregar a Google Calendar", para quien tenga calendario en la nube.
  Ninguno de los dos formatos tiene documentación oficial publicada; ver `src/lib/portal/calendar/links.ts`.
- **Si el correo no está configurado o falla**: una línea en el mensaje ("No te envié la invitación por correo…" / "No
  pude enviarte la invitación…") y queda el archivo; la cita nunca falla por el correo. El motivo va al registro y a la
  actividad de la cita (`data.invitacion`).

**Qué hace falta en producción (Vercel)** para que salga:

1. Un dominio propio verificado en Resend (registros SPF/DKIM que da Resend), **que no sea `360tyres.pe`**: su SPF es
   estricto y el correo sería rechazado. Sirve un subdominio dedicado (p. ej. `mail.<dominio>`), el mismo que se use
   para los correos de cotización y de encuesta.
2. `RESEND_API_KEY` (la misma de siempre) y `EMAIL_FROM="Nombre <citas@ese-dominio>"`. Sin `EMAIL_FROM`, o con el de
   ejemplo (`@example.com`), el de pruebas (`onboarding@resend.dev`) o uno `@360tyres.pe`, la invitación queda apagada.
3. `EMAIL_REDIRECT_TO` vacío (si está puesto, todas las invitaciones van a esa dirección: modo prueba).
4. `npm run db:migrate` (columnas nuevas) y `npm run portal:seed-users` (correos).

Transporte (`config/portal.json` → `appointments.invite.transport`): `smtp` (por defecto) manda el correo armado aquí
por el SMTP de Resend (`smtp.resend.com:465`, usuario `resend`, la clave de la API), el único camino de Resend que deja
poner la parte `text/calendar; method=REQUEST` inline, que es la que Outlook reconoce como reunión. `api` usa la API JSON
de Resend, que solo acepta adjuntos: el `.ics` va adjunto con `contentType: text/calendar; method=REQUEST`, que Outlook
muestra como archivo para abrir (menos directo); queda como alternativa si el SMTP no saliera desde el servidor.
`appointments.invite.enabled: false` la apaga. En el simulador las invitaciones quedan como `.eml` en `out/simulacion/`.

**Alternativa futura (Microsoft 365)**: si la empresa pasara a Microsoft 365 con buzones en la nube (Exchange Online), el
bot podría escribir directo en el calendario con Microsoft Graph: una app registrada en Microsoft Entra ID con el permiso
de aplicación `Calendars.ReadWrite` (con consentimiento de un administrador y, mejor, limitado a los buzones de los
vendedores con una directiva de acceso de aplicación), y `POST /users/{correo}/events` / `PATCH` / `DELETE` sobre el evento
guardado por cita (haría falta guardar el id del evento). No sirve para calendarios "Solo este PC".

### La Agenda en el calendario de cada vendedor (corrida S)

En **Avisos → Calendario** cada usuario elige cómo le llega la Agenda (`calendario` en sus preferencias):

- **Suscripción (recomendada)**: una dirección privada `https://<portal>/api/calendario/<token>.ics` (también como
  `webcal://`) que cualquier calendario suscribe una vez y luego pide solo. Contiene sus visitas y, si eligió "Todo lo que
  tenga hora", sus llamadas y tareas con hora; las tareas sin hora como eventos de día completo solo si lo activa. Ventana:
  30 días atrás y 90 adelante. Cada evento lleva título ("Visita · PRISMA", "Llamar · ZBUSS"), dirección del centro de
  compra (o el lugar de la cita), persona, teléfono, motivo y enlace a la ficha, y aviso (10 min; visitas, 60). Mismo UID
  que la invitación por correo (`cita-<cita>-<RUC>@portal.360tyres` / `na-<tarea>@portal.360tyres`): reprogramar mueve el
  evento. Lo hecho o cancelado desaparece del calendario en el siguiente refresco. Zona `America/Lima` declarada
  (VTIMEZONE + `DTSTART;TZID=America/Lima`). Pide refresco cada hora (`REFRESH-INTERVAL`, `X-PUBLISHED-TTL`), pero cada
  proveedor decide: Outlook web cada 3 a 6 h (a veces más de 24 h), Google hasta un día, iPhone según su ajuste.
  El token (32 bytes, base64url) es un HMAC con `PORTAL_SESSION_SECRET`; en `calendar_feeds` solo va su sha256. Se
  regenera desde Avisos (la dirección anterior deja de servir) y `cerrar portal` lo anula. Respuestas con caché privada de
  5 minutos y límite de intentos (`publicInputs.rateLimits.calendarFeed`, por IP y por token); token desconocido = 404.
- **Invitaciones por correo** (lo de siempre, por defecto): la de la cita y, con "Todo lo que tenga hora", también una
  invitación corta por cada llamada o tarea con hora (aviso 10 min antes), actualizada al reprogramar (mismo UID,
  `SEQUENCE` mayor) y cancelada al completarla, reemplazarla o cancelarla (registro en `reminder_sends`, sin duplicados).
- **Ninguno**.

Suscripción e invitaciones son **excluyentes**: son dos calendarios distintos y el UID solo se compara dentro de uno, así
que el mismo evento se vería dos veces. Al pasar a la suscripción se cancelan las invitaciones de llamadas que tenía; las
visitas ya aceptadas hay que borrarlas a mano (la pantalla lo dice).

**Paso futuro: conexión directa con Google Calendar API o Microsoft Graph** (no se construyó; no hace falta para el
piloto). Daría actualización inmediata (sin esperar el refresco del proveedor) y permitiría leer la disponibilidad del
vendedor para proponer horas. Exigiría:

1. Registrar la aplicación en cada proveedor (Google Cloud con la pantalla de consentimiento OAuth y **verificación** de
   Google para el permiso de calendario, que es sensible; Microsoft Entra ID con los permisos `Calendars.ReadWrite`) y
   mantener esos registros (dominios, políticas de privacidad, revisiones).
2. **Consentimiento de cada usuario** (OAuth) o, en Microsoft 365, de un administrador del inquilino.
3. **Guardar credenciales de forma segura**: tokens de acceso y de renovación cifrados en la base, rotación y revocación
   (y el id de cada evento creado, para moverlo o borrarlo).
4. Para Outlook, **buzones en la nube** (Exchange Online / Microsoft 365 u Outlook.com): no sirve para un calendario local
   de Outlook de escritorio ("Solo este PC"), que es el caso del vendedor del piloto; para él siguen la suscripción a un
   calendario de Internet o las invitaciones.

### Reparto de cartera y empresas sin contactar (corrida U)

**Reparto de cartera** (`/portal/reparto`, supervisor y administrador; en "Más" y en el Tablero): capacidad por vendedor
(por defecto 20, editable; `config/portal.json` → `cartera`), **Proponer cartera** (solo empresas sin dueño, sin las de
baja o no habidas en SUNAT, primero Match Venta y flota, agrupadas por zona, sin pasar la capacidad; una línea de
explicación por empresa), aprobar (quitar, cambiar, agregar y confirmar: nada se asigna sin confirmar; el vendedor recibe
"Juan te asignó 12 empresas") y **deshacer** un reparto entero durante 24 horas si sus empresas no tuvieron actividad. En
Prospectos y Match Venta, el supervisor marca varias y va a "Asignar a… / Liberar" (con recuento; solo las sin dueño se
asignan: reasignar sigue siendo manual). **Sin contactar**: empresa con dueño sin ninguna acción registrada ni agendada
(7 días desde la asignación; 30 sin actividad si ya se contactó; a los 60 se sugiere liberarla, nunca sola): grupo en la
Agenda con "Agendar varias", bot `sin contactar`, Tablero, correo semanal del supervisor y aviso semanal al vendedor
(se apaga en Avisos). Tabla nueva `cartera_repartos` (`npm run db:migrate`).

### Resumen diario (cron)

`vercel.json` programa `GET /api/cron/daily` a las **8:00 de Lima** (`0 13 * * *`: los crons de Vercel van en UTC; Lima es
UTC−5 todo el año). El plan Hobby solo permite crons **una vez al día** (y la hora exacta puede variar dentro de esa hora),
así que todo lo diario corre en esa llamada (`src/lib/portal/notify/jobs.ts`: resumen diario y encuestas).

- Exige `CRON_SECRET` (Vercel lo manda como `Authorization: Bearer …`): sin la variable responde 500, con otro valor 401.
- A cada vendedor y supervisor activo le manda por WhatsApp sus citas de hoy, acciones vencidas y de hoy, y las
  cotizaciones que piden seguimiento; al supervisor, además, una línea por vendedor. Si no hay nada, no escribe. No
  manda dos veces el mismo día al mismo usuario.
- WhatsApp no deja mandar mensajes libres si pasaron 24 h desde el último mensaje del usuario (error 131047; no se usan
  plantillas): el resumen queda como aviso pendiente y el bot se lo muestra, en un mensaje aparte, la próxima vez que
  el usuario escriba (cualquier mensaje; la respuesta del cotizador no cambia). Si Meta acepta el envío y lo rechaza
  después (llega como estado al webhook), no se detecta.
- Probar sin enviar nada (devuelve los textos): `curl -H "Authorization: Bearer $CRON_SECRET" "http://localhost:3000/api/cron/daily?dry=1"`.
- En el simulador: línea `@cron` en el guion (o `@cron ventana` para simular el rechazo por la ventana de 24 h).

### Crédito

Bloque "Crédito" de la ficha: estado (`sin evaluar` → `en evaluación` → `aprobado` / `observado` / `rechazado`; la
máquina de transiciones está documentada en `src/lib/portal/credit/states.ts`), calificación, línea y plazo, fuente,
fecha y autor de la consulta, PDF del reporte (hasta 4 MB; lo descarga solo el dueño o supervisor) y notas, con
historial (`company_credit`, `company_credit_history`; `npm run db:migrate`). Al cotizar a una empresa sin evaluar o
rechazada, el mensaje de enlace del portal y el comando `oc` suman un aviso (los mensajes del cotizador no cambian).

La consulta al buró es hoy **manual** (`CREDIT_BUREAU_PROVIDER=manual`, por defecto): alguien consulta la central de
riesgo y adjunta el PDF. `equifax` es solo un esqueleto (`src/lib/portal/credit/provider.ts`) que responde
"Equifax/Infocorp no configurado" y no hace llamadas. Para implementarlo hará falta, y no está en el repo:

- el contrato con Equifax/Infocorp y sus credenciales (para el ambiente de pruebas y el de producción);
- la documentación oficial de su API o servicio (cómo se autentica, qué se consulta por RUC, qué devuelve): no se
  asumió ningún endpoint ni formato;
- acceso a un ambiente de pruebas para validar antes de consultar empresas reales;
- los términos de uso de los datos (Ley 29733 de protección de datos personales y lo que diga el contrato: finalidad,
  conservación del reporte, consentimiento cuando aplique);
- quién está autorizado a consultar (roles del portal) y si cada consulta tiene costo.

### Encuesta de satisfacción

Página pública `/encuesta/<token>` (sin sesión, fuera de `/portal`, `noindex`, sirve sin JavaScript): 5 preguntas
(recomendación 0–10, qué valora más —hasta 3—, satisfacción con la última entrega 1–5, qué mejorar, si autoriza citarla
como referencia). El token es aleatorio de 32 bytes y en la base solo va su sha256 (`surveys`, `survey_answers`;
`npm run db:migrate`); se responde una sola vez y el enlace vence a los `surveys.expiresDays` días (`config/portal.json`).
Resultados en la ficha (sección "Encuestas", con NPS = % promotores 9–10 − % detractores 0–6) y en el tablero.

- **Manual**: botón "Enviar encuesta" en la ficha (dueño o supervisor), con vista previa antes de confirmar. Con contacto
  con correo y Resend configurado se envía el correo; si no, muestra el enlace y el texto para reenviarlo por WhatsApp.
- **Automática** (trabajo `encuestas` del cron diario), solo con `SURVEY_AUTO=1` (apagada por defecto: sin ella, o con
  `?dry=1`, solo informa qué empresas serían). Elige empresas cliente cuya última venta real (las demo no cuentan) fue
  hace `surveys.afterSaleDays` días (con `windowDays` de tolerancia) y sin encuesta en los últimos `cooldownMonths` meses;
  correr el cron dos veces no crea dos encuestas. Envía el correo si hay contacto con correo y Resend tiene remitente
  verificado (`RESEND_API_KEY` + `EMAIL_FROM` propio, no `@example.com` ni `@resend.dev`; respeta `EMAIL_REDIRECT_TO`).
  Si no, deja una tarea al vendedor dueño (actividad y próxima acción de su oportunidad si no tenía una) y le manda el
  enlace por WhatsApp para que lo reenvíe.

### Ranking de flotas por atractivo (corrida G)

Puntaje **estimado** de 0 a 100 por empresa para decidir a quién llamar primero; el nivel orienta, no decide. Vive en
Prospectos (orden por defecto "Atractivo", filtro por nivel, distintivo y una línea de explicación), en la ficha ("Por
qué este nivel"), en Hoy ("Tus 20 mejores flotas para trabajar") y en el bot (`mejores`, por voz "¿cuáles son mis
mejores flotas?", y `más`). Código: `src/lib/portal/scoring/`.

**Los pesos son una hipótesis inicial, no un modelo validado.** Están en `config/portal.json`, clave `scoring` (si no
está, rigen los valores por defecto de `src/lib/portal/scoring/config.ts`):

| factor | peso | cómo se calcula |
|---|---|---|
| Potencial | 30 | llantas en piso en escala logarítmica: `log(1+llantas)/log(1+potencial.llantasRef)` (3.000 = 1) |
| Encaje | 25 | unidades cuya medida probable está en el catálogo / unidades: stock propio de al menos `encaje.minStock` (4) = 1, lista o stock propio sin stock suficiente = 0,7, solo proveedores = 0,4, fuera = 0 |
| Espacio por ganar | 20 | 1 si no es cliente; si lo es, 1 − vendidos en 12 meses / consumo anual estimado (llantas en piso × `espacio.consumoAnualPorLlanta`, 0,5: no había un supuesto previo en el repo) |
| Familiaridad | 10 | unidades de marcas preferidas / unidades (Scania, Hino, Shacman/Shaanqi, Sinotruk/Howo/Sitrak/CNHTC) |
| Cercanía | 10 | Lima y Callao 1; otros departamentos según `cercania.departamentos` (los no listados, `cercania.otros` = 0,25) |
| Antigüedad | 5 | lineal entre `antiguedad.mejor` (5 años = 1) y `antiguedad.peor` (20 años = 0): una flota más nueva vale más; para premiar la vieja, invertir los números |

- Si falta un dato (sin llantas, sin medida inferida, sin departamento, sin año), ese factor vale 0 y la explicación lo dice.
- Cliente = tiene ventas reales o está marcada como cliente (p. ej. al registrar una OC). Las ventas demo no cuentan:
  con solo ventas demo se trata como prospecto.
- Niveles por percentil del puntaje: A el 10% superior, B el 30% siguiente, C el resto (`niveles.a`, `niveles.b`).
- Frenos (no restan puntos, limitan el nivel): crédito `observado` o `rechazado` → C como máximo; oportunidad perdida
  en los últimos `frenos.perdidaDias` (90) días → baja un nivel.
- Se guarda por empresa `score`, `nivel` y `score_detalle` (aporte de cada factor y frenos); la explicación se arma al
  mostrarla. Tablas nuevas: `score_runs` (cortes y duración de cada cálculo), `ranking_validations`, `user_notices`.

| comando | qué hace |
|---|---|
| `npm run portal:recalc-score` | Recalcula todo, muestra la distribución por nivel, las 10 primeras y cuánto tardó (`-- --top 20`, `-- --json`). Idempotente. |
| `npm run score:validation-report` | Coincidencia de nivel entre el vendedor y el sistema, dónde difiere más y las notas (`-- --dias 30`). |

Se recalcula solo al terminar `portal:import-mtc`, al confirmar una subida de ventas (todo) y cuando cambia el estado de
crédito de una empresa (esa sola, con los cortes del último cálculo completo). Tras cambiar los pesos, correr
`portal:recalc-score`.

**Validación con el vendedor** (`/portal/validar-ranking`, vendedor, supervisor y admin): 20 empresas (mezcla de niveles,
primero las que ya tiene asignadas o a las que les vendió) en orden aleatorio y sin puntaje ni nivel; el vendedor marca
A, B, C o "No la conozco" con una nota opcional. `score:validation-report` y el bloque del Tablero (admin) muestran la
coincidencia; con eso se ajustan los pesos. El bot avisa una sola vez a cada usuario que puede hacerla.

**Decisión pendiente del supervisor — reparto por zona.** "Tus mejores flotas" no reparte por zona: muestra a cada
vendedor las de mayor puntaje sin dueño y las suyas sin actividad en 30 días; las de otro vendedor nunca aparecen en la
lista de nadie más, y el primero que se asigna una empresa se la queda. Con más de un vendedor activo, el supervisor debe
decidir si se reparte por departamento, por sector o por cartera antes de que compitan por las mismas empresas A.

## Rendimiento del portal

- **Región**: `vercel.json` fija `"regions": ["pdx1"]` (Oregón), junto a la base de Supabase (`us-west-2`). En la región
  por defecto (`iad1`) cada consulta cruzaba el país (~120 ms). La región real sale en la cabecera `x-vercel-id`.
- **Medir en el servidor**: `PORTAL_PERF=1` escribe una línea `[perf]` por petición (ruta, total, consultas, cuántas en
  serie, tiempo en la base; sin datos personales) y añade `Server-Timing: proxy;dur=…` (lo que cuesta `src/proxy.ts`).
  `PORTAL_PERF=2` además lista cada consulta (el comienzo del SQL, nunca los parámetros). Ver `src/lib/perf/request-perf.ts`.
- **Solo lectura**: `PORTAL_SOLO_LECTURA=1` rechaza toda escritura a la base antes de enviarla (`src/lib/store/pg-options.ts`).
- **Sesión de medición** (solo fuera de la producción de Vercel y con `PORTAL_SOLO_LECTURA=1`): `PORTAL_PERF_TOKEN` (32+
  caracteres; la cookie `portal_session` con ese valor vale como sesión) y `PORTAL_PERF_USER` (id de un usuario activo).
  Se ponen solo en una vista previa (`vercel deploy --env …`) o en un servidor local, nunca en las variables del proyecto
  (`src/lib/portal/auth/perf-session.ts`).
- **Tabla por sección**: `npm run perf:portal -- --url https://… [--vueltas N] [--empresa ID] [--secciones /portal,/portal/hoy]
  [--salida f.json]`: carga completa y navegación (RSC), primera vuelta en frío y mediana / p95 en caliente, KB y región.
  La sesión sale de `PERF_COOKIE` o `PORTAL_PERF_TOKEN`; para una vista previa protegida, `VERCEL_OIDC_TOKEN` (de
  `vercel env pull --environment development`) o `PERF_BYPASS`. Solo hace GET.
- **Presupuesto de consultas**: `src/test-pg/presupuesto.pg.test.ts` (en `npm run test:pg`) falla si pintar el contenido
  principal de una sección hace más consultas, o más en serie, que su presupuesto.
- **Caché de datos que cambian poco**: `src/lib/portal/cache/versioned.ts` (padrón, puntajes, Match, catálogos), invalidada
  por versión en la base. `PORTAL_CACHE=0` la apaga (cada petición vuelve a leer).
- **Arranque en frío**: las pantallas no importan al cargar exceljs, unpdf, @react-pdf/renderer, google-auth-library,
  el SDK de Anthropic ni sharp: se cargan en el punto de uso (`src/lib/lazy-modules.ts` o `import()`). Lo vigila
  `src/lib/perf/import-graph.test.ts`; si falla, muestra la cadena de imports que lo trajo.
- **Menú**: la sección tocada se marca en el mismo toque y una barrita indica que está cargando (`Nav.tsx`). Los enlaces
  usan la precarga por defecto de Next: en páginas dinámicas solo trae la estructura hasta el `loading.tsx` de la sección,
  sin las consultas de la página (no usar `prefetch={true}` en páginas pesadas).

## Límites conocidos del piloto

- Sin LLM: las fotos de llantas y las capturas de pantalla no se leen (se usa solo el texto del mensaje), y los
  modelos en mensajes de WhatsApp se recortan por reglas. Con `ANTHROPIC_API_KEY` mejora mucho.
- El stock de Odoo es el del último PDF cargado; conectar Odoo en vivo es fase 2.
- Ítems que no son llantas (parches, aros, cámaras) solo se cotizan si están en la lista propia / stock, o con precio manual.
- Audios no se procesan.
- Número de prueba de Meta: máximo 5 números; el token temporal caduca a las 24 h (usar el de usuario del sistema).

## Fotos y datos del cliente

- **Fotos de producto**: Steel publica foto y ficha técnica por producto; se guardan al ingerir (`photoUrl` / `sheetUrl`) y se reutilizan por marca+modelo aunque el ítem cotizado venga del stock o de otro proveedor. El PDF las muestra en una franja debajo de los ítems (foto + "MARCA MODELO"), todo en una sola página: con fotos la tabla rellena menos filas vacías y las fotos se reducen a lo que quepa; solo si ya no cabe nada pasan a una página anexa.
  - `foto 1b` / `foto 2` → el bot manda la foto (y la ficha) de una opción o de un ítem de la cotización.
  - Enviar una imagen con el texto `foto Fenixway Valor 87` → queda guardada para ese modelo (tabla `photos`).
  - `foto buscar 2` → búsqueda en internet (Google Custom Search: `GOOGLE_CSE_KEY` + `GOOGLE_CSE_ID`); el bot propone y el vendedor responde `foto ok` / `foto otra` / `foto no`. Nunca se usa una foto de internet sin aprobación.
  - `PHOTOS_DISABLED=1` evita descargar imágenes al renderizar (tests).
- **Biblioteca de fotos propia** (`npm run photos`): descarga las fotos de los proveedores y las guarda reducidas (600 px JPEG) en la tabla `photos`, para no depender de que el proveedor mantenga el enlace. Fuentes en `config/photo-sources.json`: JCH (WooCommerce, SKU = código de su lista) y Steel (URLs de su lista). `--dry --limit 20` para previsualizar; `--woocommerce URL --provider Nombre` para cualquier otra tienda WooCommerce; `--stats` para contar. Sin IA: el emparejamiento es por código y, si no, por marca/modelo del nombre.
  - **Webs detrás de Cloudflare** (JCH): rechazan descargas directas (HTTP 403 a curl/Node) y su verificación «eres humano» se queda en bucle con Playwright normal. El importador abre entonces una ventana de Google Chrome con `patchright` (Playwright parcheado para no delatarse; dependencia de desarrollo; usa el Chrome instalado y un perfil propio en `.cache/chrome-profile`) y descarga catálogo e imágenes desde dentro de la página. `"browser": true` en la fuente abre Chrome desde el inicio; sin esa marca se intenta primero la descarga directa y se abre Chrome solo si la web la bloquea. `--headless` oculta la ventana, `--no-browser` nunca la abre, `PHOTOS_CHROME_PATH` elige otro Chrome/Chromium. Si Cloudflare muestra la casilla «Verificar que eres humano», se marca a mano en la ventana y el importador sigue solo.
- **Memoria de clientes** (ver también "Cada cotización nueva…" arriba): al cotizar de nuevo al mismo cliente (correo o razón social) el bot reutiliza atención, dirección y condiciones de la última cotización y lo avisa; se cambian con `atención: …`, `dirección: …`, `pago: …`, `plazo: …`, `entrega: …`.
- Antes de `enviar`, el bot avisa si faltan *atención* o *dirección* y muestra las condiciones vigentes.
- **Registro de mensajes**: todo lo que entra y sale del bot queda en la tabla `messages` (número, entrada/salida, tipo,
  texto o pie de foto, nombre del archivo —nunca el archivo—, cotización). `historial <número>` (administradores) lo
  muestra; un fallo al registrar nunca corta la conversación.
