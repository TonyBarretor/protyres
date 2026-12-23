/**
 * Corrida T (parte C) — catálogo de comandos que el intérprete puede proponer (bot/interprete). Cada entrada es un comando
 * que YA existe en el router (router.ts, PortalCommandName) con: qué hace y ejemplos (contexto del modelo), qué argumentos
 * lleva, si escribe, quién puede usarlo, cómo se arma el texto del comando y cómo se dice lo que se entendió.
 *
 * Lo que el modelo devuelve nunca se ejecuta tal cual: `armarComando` construye el texto del comando con los argumentos ya
 * validados y lo pasa por el MISMO parser del router (parsePortalCommand): si no sale ese comando, se descarta. Fuera del
 * catálogo a propósito: `aprende` (enseñar es explícito), `anular`, `enlazar`, `reenviada`, `cliente final`, el grupo de
 * modelos y los cambios de visita (llevan números de documento o referencias que el modelo podría inventar).
 *
 * `escribe`: el bot confirma antes con *Sí* / *No* (paso interprete_confirmar). `confirmaSolo`: el comando ya muestra lo
 * que va a guardar con sus propios botones antes de escribir (agendar: *Sí, agendar* / *Cambiar fecha* / *No*): no se
 * pregunta dos veces.
 */
import { canSeeAll } from "../../auth/permissions";
import type { Company, PortalUser } from "../../store/types";
import { canSeeData, canSeeSalesHistory } from "../../ui/permissions";
import { shortName } from "../companies";
import type { PortalCommandName } from "../router";

export type ArgName = "empresa" | "fecha" | "medida" | "texto" | "canal" | "tipoCliente";

export const CANALES = ["llamar", "whatsapp", "correo"] as const;
export type Canal = (typeof CANALES)[number];
export const TIPOS_CLIENTE = ["flota", "revendedor", "leasing", "taller", "ocasional"] as const;
export type TipoClienteArg = (typeof TIPOS_CLIENTE)[number];

/** Argumentos ya validados (la empresa, resuelta contra el padrón). */
export interface ArgsValidos {
  empresa?: Company;
  fecha?: string;
  medida?: string;
  texto?: string;
  canal?: Canal;
  tipoCliente?: TipoClienteArg;
}

export interface CatalogEntry {
  name: PortalCommandName;
  /** Título del botón (≤ 20 caracteres de WhatsApp). */
  titulo: string;
  /** Para el modelo: qué hace. */
  descripcion: string;
  /** Para el modelo y las sugerencias por parecido: cómo lo dice un vendedor. */
  ejemplos: string[];
  requiere: ArgName[];
  opcionales?: ArgName[];
  escribe: boolean;
  confirmaSolo?: boolean;
  /** Quién lo puede usar (por defecto, todos los usuarios activos). */
  puede?: (u: PortalUser) => boolean;
  /** Texto del comando, tal como lo escribiría el vendedor. */
  armar(a: ArgsValidos): string;
  /** Lo que se entendió, para el vendedor ("ver la ficha de *ZBUSS*"). */
  decir(a: ArgsValidos): string;
}

const emp = (a: ArgsValidos) => `*${a.empresa ? shortName(a.empresa.razonSocial) : "la empresa"}*`;
const ruc = (a: ArgsValidos) => a.empresa?.ruc ?? "";
const nombre = (a: ArgsValidos) => (a.empresa ? shortName(a.empresa.razonSocial) : "");
const CANAL_VERBO: Record<Canal, string> = { llamar: "llamar", whatsapp: "WhatsApp", correo: "correo" };
const CANAL_DECIR: Record<Canal, string> = { llamar: "una llamada", whatsapp: "un WhatsApp", correo: "un correo" };

const sinArgs = (name: PortalCommandName, titulo: string, texto: string, decir: string, descripcion: string, ejemplos: string[], extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  name,
  titulo,
  descripcion,
  ejemplos,
  requiere: [],
  escribe: false,
  armar: () => texto,
  decir: () => decir,
  ...extra,
});

const conEmpresa = (name: PortalCommandName, palabra: string, titulo: string, decir: (e: string) => string, descripcion: string, ejemplos: string[], extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  name,
  titulo,
  descripcion,
  ejemplos,
  requiere: ["empresa"],
  escribe: false,
  armar: (a) => `${palabra} ${ruc(a)}`,
  decir: (a) => decir(emp(a)),
  ...extra,
});

export const CATALOGO: CatalogEntry[] = [
  sinArgs("hoy", "Agenda de hoy", "agenda", "tu agenda de hoy", "La agenda del vendedor: contactos, tareas y citas de hoy.", ["qué tengo para hoy", "mi agenda", "qué me toca hoy"]),
  sinArgs("pendientes", "Pendientes", "pendientes", "lo que tienes atrasado", "Tareas y visitas atrasadas del vendedor.", ["qué tengo atrasado", "lo vencido", "qué se me pasó"]),
  sinArgs("sin_paso", "Sin próximo paso", "sin paso", "tus empresas sin próximo paso", "Empresas del vendedor sin próxima acción agendada.", ["qué empresas no tienen nada agendado", "clientes sin siguiente paso"]),
  sinArgs("sin_contactar", "Sin contactar", "sin contactar", "tus empresas sin contactar", "Empresas asignadas sin ningún contacto todavía.", ["a quiénes no he llamado nunca", "mis empresas sin contacto"]),
  sinArgs("mejores", "Mejores flotas", "mejores", "tus mejores flotas para trabajar", "Las 5 mejores flotas para trabajar (estimación), para asignárselas.", ["a quién le debería vender", "dame buenas flotas", "qué flotas me convienen"]),
  sinArgs("avance", "Mi avance", "avance", "tu avance del mes", "Cómo va el vendedor en el mes (visitas, cotizaciones, pedidos).", ["cómo voy este mes", "mis números del mes"]),
  sinArgs("avance_match", "Avance Match", "avance match", "el avance de Match Venta", "Avance de Match Venta por llanta prioritaria.", ["cómo va el match", "cuánto he vendido de las prioritarias"]),
  sinArgs("encuestas", "Encuestas", "encuestas", "el avance de las encuestas de valor", "Avance de la encuesta de valor: invitados, abrieron, respondieron.", ["cuántos respondieron la encuesta", "cómo van las encuestas"]),
  sinArgs("avisos", "Avisos", "avisos", "el enlace para recibir los avisos en tu teléfono", "Enlace para recibir los avisos de la Agenda en el teléfono.", ["quiero que me lleguen los avisos al celular", "activar notificaciones"]),
  sinArgs("portal", "Entrar al portal", "portal", "el enlace para entrar al portal", "Enlace para entrar al portal web.", ["pásame el link del portal", "cómo entro a la página"]),
  sinArgs("ayuda_portal", "Comandos", "ayuda portal", "la lista de lo que puedo hacer", "Lista de comandos del portal con ejemplos.", ["qué puedes hacer", "qué comandos hay", "cómo te uso"]),
  sinArgs("datos", "Datos del sistema", "datos", "qué datos están cargados", "Qué datos están cargados en el sistema y de qué fecha (supervisor y administrador).", ["de cuándo es el stock", "qué datos hay cargados"], { puede: canSeeData }),
  sinArgs("descuentos", "Descuentos stock", "descuentos", "los descuentos de stock activos", "Stock comprometido por pedidos generados (supervisor y administrador).", ["qué stock está comprometido"], { puede: canSeeAll }),
  conEmpresa("empresa", "empresa", "Ver ficha", (e) => `ver la ficha de ${e}`, "Ficha corta de una empresa: flota, dueño, etapa.", ["qué sabes de ZBUSS", "muéstrame Zeta Bus", "info de transportes ABC"]),
  conEmpresa("direccion", "direccion", "Dirección", (e) => `la dirección de ${e}`, "Dirección fiscal y de operación de una empresa, con Cómo llegar.", ["dónde queda ZBUSS", "cuál es su dirección", "cómo llego a Zeta Bus"]),
  conEmpresa("estado", "estado", "Estado", (e) => `el estado de ${e}`, "Etapa de una empresa, en qué paso del proceso va y qué sigue.", ["en qué va ZBUSS", "cómo vamos con Zeta Bus", "en qué quedamos con ZBUSS"]),
  conEmpresa("centro", "centro", "Centro de compra", (e) => `el centro de compra de ${e}`, "Lugares y personas de una empresa (dónde se compra, quién decide).", ["quién compra en ZBUSS", "los lugares de Zeta Bus"]),
  conEmpresa("sondeo", "sondeo", "Sondeo", (e) => `el sondeo de ${e}`, "Cómo va el sondeo de una empresa y qué preguntas faltan.", ["qué me falta preguntarle a ZBUSS", "el sondeo de Zeta Bus"]),
  conEmpresa("modelo", "modelo", "Modelos de flota", (e) => `los modelos de la flota de ${e}`, "Grupos de la flota de una empresa sin modelo y qué placa consultar.", ["qué modelos de bus tiene ZBUSS", "los camiones de Zeta Bus"]),
  conEmpresa("encuesta", "encuesta", "Encuesta", (e) => `el mensaje de la encuesta de valor para ${e}`, "Mensaje con el enlace de la encuesta de valor de una empresa, para reenviar.", ["mándame la encuesta para ZBUSS", "el link de la encuesta de Zeta Bus"]),
  conEmpresa("prepropuesta", "prepropuesta", "Pre-propuesta", (e) => `la pre-propuesta de ${e}`, "PDF de pre-propuesta para una empresa.", ["arma la propuesta de ZBUSS", "el PDF de propuesta para Zeta Bus"]),
  {
    name: "ultima_venta",
    titulo: "Última venta",
    descripcion: "Las 3 últimas ventas a una empresa (opcional: de una medida).",
    ejemplos: ["cuánto le vendimos a ZBUSS la última vez", "su última venta", "a cuánto le vendí la 295/80R22.5 a Zeta Bus"],
    requiere: ["empresa"],
    opcionales: ["medida"],
    escribe: false,
    puede: canSeeSalesHistory,
    armar: (a) => `ultima venta ${ruc(a)}${a.medida ? ` ${a.medida}` : ""}`,
    decir: (a) => `las últimas ventas a ${emp(a)}${a.medida ? ` de ${a.medida}` : ""}`,
  },
  {
    name: "match",
    titulo: "Match Venta",
    descripcion: "Match Venta: a qué empresas ofrecerles el stock prioritario (opcional: un producto o una medida).",
    ejemplos: ["a quién le vendo mi stock", "quién usa 295/80R22.5", "a quién le ofrezco las Flama 66"],
    requiere: [],
    opcionales: ["medida"],
    escribe: false,
    armar: (a) => (a.medida ? `match ${a.medida}` : "match"),
    decir: (a) => (a.medida ? `a quién ofrecerle ${a.medida}` : "tus llantas prioritarias de Match Venta"),
  },
  conEmpresa("asignarme", "asignarme", "Asignármela", (e) => `asignarte ${e}`, "El vendedor toma una empresa (pasa a ser suya).", ["quiero trabajar ZBUSS", "pásame Zeta Bus", "me quedo con ZBUSS"], { escribe: true }),
  {
    name: "agendar",
    titulo: "Agendar",
    descripcion: "Agendar un contacto con una empresa: llamar, WhatsApp o correo, en una fecha.",
    ejemplos: ["agéndale una llamada a ZBUSS mañana a las 10", "recuérdame escribirle a Zeta Bus el viernes", "tengo que mandarle un correo a ZBUSS en 3 días"],
    requiere: ["empresa", "fecha", "canal"],
    escribe: true,
    confirmaSolo: true,
    armar: (a) => `${CANAL_VERBO[a.canal ?? "llamar"]} a ${nombre(a)} ${a.fecha ?? ""}`.trim(),
    decir: (a) => `agendar ${CANAL_DECIR[a.canal ?? "llamar"]} a ${emp(a)} ${a.fecha ?? ""}`.trim(),
  },
  {
    name: "cita",
    titulo: "Agendar cita",
    descripcion: "Agendar una cita o visita presencial con una empresa, en una fecha y hora.",
    ejemplos: ["quedé en visitar ZBUSS el martes a las 10", "ponme una reunión con Zeta Bus el jueves 3pm"],
    requiere: ["empresa", "fecha"],
    escribe: true,
    armar: (a) => `cita ${nombre(a)} ${a.fecha ?? ""}`.trim(),
    decir: (a) => `agendar una cita con ${emp(a)} ${a.fecha ?? ""}`.trim(),
  },
  sinArgs("nueva_empresa", "Empresa nueva", "nueva empresa", "registrar una empresa que no está en el padrón", "Registrar una empresa nueva (no está en el padrón).", ["quiero crear un cliente", "agrega una empresa que no aparece"], { escribe: true }),
  {
    name: "contacto",
    titulo: "Guardar contacto",
    descripcion: "Guardar un contacto de una empresa (nombre, cargo, celular, correo: tal como lo dijo el vendedor).",
    ejemplos: ["anota a Juan Pérez, jefe de flota de ZBUSS, 987654321"],
    requiere: ["empresa", "texto"],
    escribe: true,
    armar: (a) => `contacto ${nombre(a)}: ${a.texto ?? ""}`,
    decir: (a) => `guardar el contacto de ${emp(a)}: ${a.texto ?? ""}`,
  },
  conEmpresa("lugar", "lugar", "Agregar lugar", (e) => `agregar un lugar de ${e}`, "Agregar un lugar (base, patio, taller) a una empresa.", ["ZBUSS tiene otro patio", "agrega una base de Zeta Bus"], { escribe: true }),
  conEmpresa("decisor", "decisor", "Marcar decisor", (e) => `marcar quién decide la compra en ${e}`, "Marcar quién decide la compra en una empresa.", ["el que decide en ZBUSS es otro", "cambia el decisor de Zeta Bus"], { escribe: true }),
  {
    name: "sector",
    titulo: "Sector",
    descripcion: "Poner el sector (rubro) de una empresa: minería, construcción, cisterna, avícola, carga general, pasajeros…",
    ejemplos: ["ZBUSS es de minería", "Zeta Bus trabaja en construcción"],
    requiere: ["empresa", "texto"],
    escribe: true,
    armar: (a) => `sector ${ruc(a)} ${a.texto ?? ""}`,
    decir: (a) => `poner el sector de ${emp(a)} en *${a.texto ?? ""}*`,
  },
  {
    name: "tipo_cliente",
    titulo: "Tipo de cliente",
    descripcion: "Marcar el tipo de cliente de una empresa: flota, revendedor, leasing, taller u ocasional.",
    ejemplos: ["ZBUSS es revendedor", "Zeta Bus revende llantas"],
    requiere: ["empresa", "tipoCliente"],
    escribe: true,
    armar: (a) => `tipo ${ruc(a)} ${a.tipoCliente ?? ""}`,
    decir: (a) => `marcar a ${emp(a)} como *${a.tipoCliente ?? ""}*`,
  },
  {
    name: "oc",
    titulo: "Orden de compra",
    descripcion: "Registrar la orden de compra (pedido) de una empresa; el número solo si el vendedor lo dijo.",
    ejemplos: ["ZBUSS ya mandó su orden de compra", "llegó el pedido de Zeta Bus, la 4500123"],
    requiere: ["empresa"],
    opcionales: ["texto"],
    escribe: true,
    armar: (a) => `oc ${ruc(a)}${a.texto ? ` ${a.texto}` : ""}`,
    decir: (a) => `registrar la orden de compra de ${emp(a)}${a.texto ? ` (${a.texto})` : ""}`,
  },
  {
    name: "prioridad",
    titulo: "Prioridad",
    descripcion: "Marcar una llanta (código o medida y modelo) como prioritaria en Match Venta.",
    ejemplos: ["la Flama 66 es prioridad", "prioriza la P0428"],
    requiere: ["texto"],
    escribe: true,
    armar: (a) => `prioridad ${a.texto ?? ""}`,
    decir: (a) => `marcar como prioritaria *${a.texto ?? ""}*`,
  },
  {
    name: "quitar_prioridad",
    titulo: "Quitar prioridad",
    descripcion: "Quitar una llanta de las prioritarias de Match Venta.",
    ejemplos: ["la Flama 77 ya no es prioridad", "saca la P0428 de prioridades"],
    requiere: ["texto"],
    escribe: true,
    armar: (a) => `quitar prioridad ${a.texto ?? ""}`,
    decir: (a) => `quitar la prioridad a *${a.texto ?? ""}*`,
  },
  sinArgs("cerrar_portal", "Cerrar portal", "cerrar portal", "cerrar tu sesión del portal en todos tus teléfonos", "Cerrar la sesión del portal en todos los teléfonos (teléfono perdido).", ["perdí mi celular, cierra mi sesión"], { escribe: true }),
];

const BY_NAME = new Map(CATALOGO.map((c) => [c.name, c]));

export function catalogEntry(name: string): CatalogEntry | undefined {
  return BY_NAME.get(name as PortalCommandName);
}

/** Lo que este usuario puede usar. */
export function catalogFor(user: PortalUser): CatalogEntry[] {
  return CATALOGO.filter((c) => !c.puede || c.puede(user));
}
