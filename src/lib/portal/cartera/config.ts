/**
 * Corrida U — reparto de cartera y alerta de clientes sin contacto. Valores de config/portal.json → `cartera`.
 * Sin dependencias del resto del portal (lo importa config.ts).
 *
 *  - capacidadPorDefecto (20): tope de empresas asignadas por vendedor si el supervisor no fijó otro en "Reparto de
 *    cartera" (se guarda en portal_settings `cartera:capacidad`). capacidadSenior (50): solo la referencia que se muestra.
 *  - maxPorReparto (50): empresas que se pueden proponer de una vez. maxPorOperacion (50): marcadas en la selección
 *    múltiple de Prospectos y Match Venta por operación ("Asignar a…" / "Liberar").
 *  - horasDeshacer (24): un reparto confirmado se puede deshacer entero en ese plazo si sus empresas no tuvieron actividad.
 *  - sinContacto: días desde la asignación sin ningún contacto (7), días sin actividad de las ya contactadas (30) y días
 *    tras los que se SUGIERE liberar (60; nunca se libera sola).
 *  - excluirSunat: estados y condiciones del padrón de SUNAT que no entran en una propuesta (comparan por el inicio del
 *    texto, sin tildes ni mayúsculas, como sunat.estadosAlerta).
 */
import { z } from "zod";

export const SinContactoSchema = z.object({
  diasDesdeAsignacion: z.number().int().min(1).default(7),
  diasSinActividad: z.number().int().min(1).default(30),
  diasSugerirLiberar: z.number().int().min(1).default(60),
});
export type SinContactoConfig = z.infer<typeof SinContactoSchema>;

export const CarteraSchema = z.looseObject({
  capacidadPorDefecto: z.number().int().min(1).max(1000).default(20),
  capacidadSenior: z.number().int().min(1).max(1000).default(50),
  maxPorReparto: z.number().int().min(1).max(200).default(50),
  maxPorOperacion: z.number().int().min(1).max(200).default(50),
  horasDeshacer: z.number().int().min(1).max(24 * 14).default(24),
  sinContacto: SinContactoSchema.prefault({}),
  excluirSunat: z
    .object({
      estados: z.array(z.string()).default(["BAJA"]),
      condiciones: z.array(z.string()).default(["NO HABIDO"]),
    })
    .prefault({}),
});
export type CarteraConfig = z.infer<typeof CarteraSchema>;

export function defaultCarteraConfig(over: Record<string, unknown> = {}): CarteraConfig {
  return CarteraSchema.parse(over);
}
