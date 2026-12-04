/**
 * Corrida N, punto 3 — importar contactos: columnas con nombres variados, .xlsx y .csv, sin duplicar (dos corridas del
 * mismo archivo = 0 creados la segunda), completar y actualizar, RUC desconocido y filas inválidas.
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { detectContactHeader, headerField, importContacts, importSummary, readContactsFile } from "./contacts-import";
import { FX_RUC, inviteFixture } from "./invites.fixture";

async function xlsx(rows: (string | number | null)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Contactos");
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("encabezados", () => {
  it("reconoce nombres variados, con y sin tildes ni mayúsculas", () => {
    const cases: [string, string | null][] = [
      ["RUC", "ruc"],
      ["N° RUC", "ruc"],
      ["Nro. de RUC", "ruc"],
      ["Razón Social", "razon"],
      ["EMPRESA", "razon"],
      ["Cliente", "razon"],
      ["Nombre de la empresa", "razon"],
      ["Nombre", "nombre"],
      ["CONTACTO", "nombre"],
      ["Nombres y apellidos", "nombre"],
      ["Cargo", "cargo"],
      ["Puesto", "cargo"],
      ["Correo", "email"],
      ["E-mail", "email"],
      ["EMAIL", "email"],
      ["Correo electrónico", "email"],
      ["Celular", "telefono"],
      ["Teléfono", "telefono"],
      ["Móvil", "telefono"],
      ["WhatsApp", "telefono"],
      ["Observaciones", null],
    ];
    for (const [h, f] of cases) expect([h, headerField(h)]).toEqual([h, f]);
  });
  it("la fila de encabezados puede no ser la primera", () => {
    expect(detectContactHeader([["Lista de contactos 2026"], [], ["Empresa", "Contacto", "Correo"]])!.row).toBe(2);
    expect(detectContactHeader([["Nombre", "Correo"]])).toBeNull();
  });
});

describe("importar", () => {
  it(".xlsx: crea, y la segunda corrida del mismo archivo no crea nada", async () => {
    const f = await inviteFixture();
    const file = await xlsx([
      ["RUC", "Razón social", "Nombre", "Cargo", "E-mail", "Teléfono fijo", "Celular"],
      [Number(FX_RUC.delta), "DELTA BUSES S.R.L.", "Diego Delta", "Gerente", "Diego@Delta.example", "01 222 3333", "999 111 222"],
      [FX_RUC.beta, "BETA CARGA", "Bruno Beta", "Jefe de flota", "bruno@beta.example", "", "+51 988 777 666"],
      [FX_RUC.fuera, "FUERA DEL PADRON", "X", null, "x@fuera.example", null, null],
      [null, null, "Sin empresa", null, "y@y.example", null, null],
      [FX_RUC.alfa, null, "Mal Correo", null, "no-es-correo", null, null],
      ["123", null, "RUC corto", null, null, null, "987654321"],
    ]);
    const parsed = await readContactsFile(file, "contactos.xlsx");
    expect(parsed.error).toBeNull();
    const r1 = await importContacts(f.store, parsed.rows, { userId: f.sup.id });
    expect(r1).toMatchObject({ filas: 6, creados: 2, actualizados: 0, sinCambios: 0 });
    expect(r1.desconocidas).toEqual([{ fila: 4, ruc: FX_RUC.fuera, razon: "FUERA DEL PADRON" }]);
    expect(r1.invalidas.map((x) => x.motivo)).toEqual(["sin RUC ni razón social", "correo no válido (no-es-correo)", "RUC no válido (123)"]);
    const delta = await f.store.listContacts(f.ids.delta);
    expect(delta).toHaveLength(1);
    expect(delta[0]).toMatchObject({ nombre: "Diego Delta", cargo: "Gerente", email: "diego@delta.example", telefono: "999111222", createdBy: f.sup.id });
    const r2 = await importContacts(f.store, (await readContactsFile(file, "contactos.xlsx")).rows);
    expect(r2).toMatchObject({ creados: 0, actualizados: 0, sinCambios: 2 });
    expect(await f.store.listContacts(f.ids.beta)).toHaveLength(2);
    expect(importSummary(r2)).toBe("Creados: 0 · actualizados: 0 · sin cambios: 2 · empresa desconocida: 1 · filas inválidas: 3 (de 6 filas).");
  });
  it(".csv con ; y otras columnas: completa el contacto existente (mismo nombre) sin duplicarlo; por razón social exacta", async () => {
    const f = await inviteFixture();
    const csv = [
      "Empresa;Contacto;Puesto;Correo electrónico;Móvil",
      "Beta Carga EIRL;BERTA BETA;Administradora;berta@beta.example;",
      "Gamma Logística S.A.;;;gonzalo@gamma.example;912 000 111",
      "TRANSPORTES;Nadie;;n@n.example;",
    ].join("\r\n");
    const parsed = await readContactsFile(Buffer.from(csv, "utf8"), "c.csv");
    expect(parsed.error).toBeNull();
    const r = await importContacts(f.store, parsed.rows);
    expect(r).toMatchObject({ creados: 0, actualizados: 2, sinCambios: 0 });
    expect(r.desconocidas.map((d) => d.razon)).toEqual(["TRANSPORTES"]);
    const berta = await f.store.listContacts(f.ids.beta);
    expect(berta).toHaveLength(1);
    expect(berta[0]).toMatchObject({ nombre: "Berta Beta", cargo: "Administradora", email: "berta@beta.example", telefono: "01 444 5555" });
    const gamma = await f.store.listContacts(f.ids.gamma);
    expect(gamma).toHaveLength(1);
    expect(gamma[0].telefono).toBe("912000111");
    // otra vez: nada cambia
    expect(await importContacts(f.store, parsed.rows)).toMatchObject({ creados: 0, actualizados: 0, sinCambios: 2 });
  });
  it("mismo celular = mismo contacto; filas repetidas en el archivo no duplican; --dry-run no escribe", async () => {
    const f = await inviteFixture();
    const csv = ["ruc,nombre,celular", `${FX_RUC.alfa},Ana A.,+51987654321`, `${FX_RUC.delta},Nuevo,987000111`, `${FX_RUC.delta},Nuevo,987000111`].join("\n");
    const rows = (await readContactsFile(Buffer.from(csv), "c.csv")).rows;
    const dry = await importContacts(f.store, rows, { dryRun: true });
    expect(dry).toMatchObject({ creados: 1, sinCambios: 2, dryRun: true });
    expect(await f.store.listContacts(f.ids.delta)).toHaveLength(0);
    const real = await importContacts(f.store, rows);
    expect(real).toMatchObject({ creados: 1, sinCambios: 2 });
    expect(await f.store.listContacts(f.ids.alfa)).toHaveLength(2);
    expect(await f.store.listContacts(f.ids.delta)).toHaveLength(1);
  });
  it("sin encabezados reconocibles o archivo que no es Excel: error claro", async () => {
    expect((await readContactsFile(Buffer.from("a,b\n1,2"), "x.csv")).error).toMatch(/encabezados/);
    expect((await readContactsFile(Buffer.from("hola"), "x.xlsx")).error).toMatch(/Excel/);
    expect((await readContactsFile(Buffer.from("hola"), "x.pdf")).error).toMatch(/xlsx o \.csv/);
  });
});
