/** `ayuda portal` -> lista corta de comandos del portal con un ejemplo de cada uno. */
import { registerPortalCommand } from "../registry";

export const PORTAL_HELP = [
  "*Portal 360 Tyres* 🗂️",
  "",
  "• *portal* — enlace para entrar al portal (sirve varias veces; después tu teléfono queda con la sesión abierta)",
  "• *cerrar portal* — cierra el portal en todos tus teléfonos y anula tus enlaces",
  "• *empresa ZBUSS* (o el RUC) — ficha corta",
  "• *direccion ZBUSS* (o por voz: _¿dónde queda ZBUSS?_) — domicilio fiscal de SUNAT (o la dirección de operación que anotaste), locales anexos y Cómo llegar",
  "• *asignarme ZBUSS* (o el RUC; también por voz) — la empresa pasa a ti, con su ficha",
  "• *nueva empresa* (también por voz) — registra una empresa que no está en el padrón: RUC, razón social, sector y departamento",
  "• *contacto ZBUSS: Juan Pérez, jefe de flota, 987654321* — guarda un contacto",
  "• *centro ZBUSS* — dónde comprar: sus lugares (el centro de compra primero, con Cómo llegar), sus personas con su papel y lo que falta",
  "• *lugar ZBUSS* (o *lugar ZBUSS: patio, Panamericana Sur km 38, Lurín*) — agrega un lugar; también compartiendo tu ubicación 📍 justo después de nombrar la empresa",
  "• *decisor ZBUSS* — marca quién decide la compra",
  "• *sondeo ZBUSS* — cómo va el sondeo y qué falta (*falta* para responderlo una por una); o todo junto: _sondeo de ZBUSS: usan 12R22.5, compran 40 al mes…_",
  "• *tipo VIZACON revendedor* — tipo de cliente (flota, revendedor, leasing, taller, ocasional)",
  "• *modelo ZBUSS* — grupos de su flota sin modelo y qué placa consultar en SUNARP; *modelo de la placa ABC-123: Volkswagen 17.230* o _los buses Mercedes de ZBUSS son O500_ (también por voz) — guarda el modelo",
  "• *hoy* — acciones y citas pendientes",
  "• *mejores* — tus 5 mejores flotas para trabajar (estimación), para asignártelas; *más* trae otras 5",
  "• *match* (o por voz: _¿a quién le vendo mi stock?_) — tus llantas prioritarias y cuántas empresas hacen match",
  "• *match P0433* (o la medida: *match 295/80R22.5*) — las 5 empresas que mejor encajan, para asignártelas o agendar la visita; *más* trae otras 5",
  "• *prioridad P0428* / *quitar prioridad P0428* (o medida y modelo: *prioridad 295 flama 66*; también por voz) — marca o quita una llanta prioritaria",
  "• *avance match* — por llanta prioritaria: disponible, cotizado, pedido, lo que queda y las visitas",
  "• *cita ZBUSS martes 10am en su base con danyer* — agenda una cita (te llega la invitación a tu correo para Outlook)",
  "• *cita cancelar ZBUSS* — cancela su cita (y la quita de tu calendario)",
  "• *enlazar* — une la cotización recién armada a la empresa del portal (si el cliente no está, te ofrece crearlo)",
  "• *reenviada 032* — ya le reenvié la cotización 032 al cliente",
  "• *oc ZBUSS 4500123* — orden de compra (puedes adjuntar el PDF o la foto)",
  "• *estado ZBUSS* — en qué paso vas con la empresa (1 Asignada … 7 Pedido a Patricia) y qué sigue",
  "• *continuar* / *descartar* — retoma o descarta lo que dejaste en pausa (aparece en *hoy*)",
  "• *avance* — cómo vas en el mes",
  "• *prepropuesta ZBUSS* — PDF de pre-propuesta",
  "• *aprende flama = Flama 77* — enséñame un término",
  "• *ultima venta ZBUSS 295/80R22.5* (la medida es opcional; también por voz) — las 3 últimas ventas con precio, costo y margen",
  "• *cliente final F003-4050 ZBUSS* (o el RUC) — la factura de un banco (leasing) cuenta para esa empresa",
  "• *encuesta ZBUSS* — el mensaje de la encuesta de valor con el enlace de la empresa, listo para reenviar al cliente",
  "• *encuestas* — avance de la encuesta de valor: invitados, abrieron, respondieron y tasa de respuesta",
  "• *datos* (supervisor y administrador) — qué datos están cargados (stock, precios, ventas, padrones…), de qué fecha y qué falta",
  "• Reporte: escribe o manda una *nota de voz* (p. ej. _visité ZBUSS, hablé con el jefe de flota, quiere cotización de 295/80R22.5_). Si dices dónde están las unidades o quién ve las llantas, lo propongo para su centro de compra",
  "",
  "Para cotizar, escribe el pedido como siempre. *cancelar* borra lo pendiente.",
].join("\n");

registerPortalCommand("ayuda_portal", async (ctx) => {
  await ctx.reply(PORTAL_HELP);
});
