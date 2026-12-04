import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import vm from "node:vm";
import test from "node:test";

// RKS = agendamento (placa fictícia). Entra no faturamento e no peso, mas fica
// fora da ocupação da distribuição. Na carreta de transbordo, que é real, os
// paletes das linhas RKS continuam contando.
const panelBase64 = (
  await readFile(new URL("../src/assets/ocupacao/painel.b64.txt", import.meta.url), "utf8")
).trim();
const html = gunzipSync(Buffer.from(panelBase64, "base64")).toString("utf8");

function grab(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `função ${name} não encontrada`);
  let depth = 0;
  for (let p = html.indexOf("{", start); ; p++) {
    if (html[p] === "{") depth++;
    else if (html[p] === "}" && --depth === 0) return html.slice(start, p + 1);
  }
}
const ctx = { FLEET_DB: {}, FLEET_CAP: {}, TARGET_OCC: 0.85, Math, String, isNaN, Set, Map };
vm.createContext(ctx);
vm.runInContext(
  ["plateKey", "fleetLookup", "normModeloFiltro", "filterLabels", "isRksPlate", "sum", "mean", "groupBy",
    "weightedUtilization", "enrichRecord", "buildTransbTrips"].map(grab).join("\n"),
  ctx,
);
ctx.FLEET_DB = {
  VAN0001: { capKg: 1000, capPaletes: 2, modelo: "VAN", tipoVeic: null },
  CAR0001: { capKg: 26000, capPaletes: 28, modelo: "CARRETA", tipoVeic: "CARRETA" },
};
const base = { paletesWMS: null, placaTransb: null, idRomaneioTransb: null, data: "2026-12-02" };
const rec = (r) => ctx.enrichRecord({ ...base, ...r }, "dist");
const util = (rows) => ctx.weightedUtilization(rows, "pesoBruto", "capKg", true);

test("RKS com PesoMaximo do relatório não vira carro vazio na média", () => {
  const van = rec({ placa: "VAN0001", pesoBruto: 900, valor: 5000 });
  const rks = rec({ placa: "RKS1000", pesoBruto: 300, pesoMaximoOrigem: 700, valor: 2000 });
  assert.equal(rks.capKg, null);
  assert.equal(rks.ocupPeso, null);
  assert.equal(rks.kgOciosos, null);
  assert.equal(rks.sobrecarga, false);
  // Só a van conta: 900 / 1000.
  assert.equal(util([van, rks]), 0.9);
  assert.equal(ctx.sum([van, rks].map((r) => r.kgOciosos)), 100);
});

test("RKS continua no peso e no faturamento", () => {
  const rks = rec({ placa: "RKS2000", pesoBruto: 300, pesoMaximoOrigem: 700, valor: 2000, entregas: 1 });
  assert.equal(rks.pesoBruto, 300);
  assert.equal(rks.valor, 2000);
  assert.equal(rks.entregas, 1);
});

test("paletes RKS dentro de carreta real continuam no transbordo", () => {
  const legs = [
    rec({ placa: "VAN0001", pesoBruto: 500, paletesWMS: 10, placaTransb: "CAR0001", idRomaneioTransb: 9, pontoApoio: "PA X" }),
    rec({ placa: "RKS1000", pesoBruto: 300, paletesWMS: 4, placaTransb: "CAR0001", idRomaneioTransb: 9, pontoApoio: "PA X" }),
  ];
  const [trip] = ctx.buildTransbTrips(legs);
  assert.equal(trip.palTotal, 14);
  assert.equal(trip.ocupPal, 14 / 28);
});
