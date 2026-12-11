/**
 * Corrida M — el sitio oficial de la Consulta Vehicular de SUNARP, SOLO como enlace para que una persona consulte (pide un
 * captcha en cada consulta: no se automatiza, no se resuelve ni se elude). Ningún código hace peticiones a él:
 * vehiculo/sin-sunarp.test.ts lo vigila. Módulo sin dependencias: lo usa también el botón del navegador.
 */
export const SUNARP_CONSULTA_URL = "https://consultavehicular.sunarp.gob.pe/";
