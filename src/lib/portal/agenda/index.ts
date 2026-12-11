/**
 * Corrida M — próxima acción con tipo y Agenda. API pública:
 *   config.ts      ProximaAccionSchema, tipoLabel, resultadosDe, isPaso…  (settings.ts: agendaConfig())
 *   fechas.ts      dueAtFor, atajoDay, inDays, inferTipo
 *   schedule.ts    scheduleNextAction, scheduleFromText, claimForSchedule, createVisitAppointment, intentoDe
 *   complete.ts    completeNextAction, proponerSiguiente, sugerenciaIntentos, soltarEmpresa, perderOportunidad, materialize
 *   reschedule.ts  noFui, reprogramarVisita, posponer (CalendarHook: bot/commands/cita.ts calendarHookFor)
 *   select.ts      selectAgenda (puro), derivedRefOf
 *   links.ts       parsePhonePe, telHref, waHref, mailtoHref, contactLink
 *   load.ts        loadAgenda
 *   plan.ts        proposeContactPlan (Planificar con tipo: tope diario para contactos, zonas para visitas)
 *   sync.ts        espejo en la oportunidad y citas movidas/canceladas por el bot
 */
export * from "./config";
export * from "./settings";
export * from "./fechas";
export * from "./schedule";
export * from "./complete";
export * from "./reschedule";
export * from "./select";
export * from "./links";
export * from "./load";
export * from "./plan";
export { setMirror, clearMirror, closeVisitRowsForAppointment, followAppointmentMove, cancelRowsForAppointment } from "./sync";
