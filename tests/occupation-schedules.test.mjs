import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import vm from "node:vm";
import test from "node:test";
import {
  MAX_NF_BATCH,
  SCHEDULE_PLATE,
  SCHEDULE_START_DATE,
  addDaysIso,
  checkRequestAgainstRecord,
  checkTransition,
  describeDbError,
  isExcludedRecord,
  isFictitiousPlate,
  isStale,
  isIsoDate,
  isValidPlate,
  normalizePlate,
  parseScheduleRequest,
  planUndo,
  stageOf,
  todayInSaoPaulo,
} from "../src/lib/grf-occupation-schedules.server.ts";

/* ------------------------------------------------------------------------
 * Regras do servidor
 * --------------------------------------------------------------------- */

test("agendamentos: placa RKS1000 a partir de 21/12/2026", () => {
  assert.equal(SCHEDULE_PLATE, "RKS1000");
  assert.equal(SCHEDULE_START_DATE, "2026-12-21");
});

test("datas: valida calendário, soma dias e usa o dia de São Paulo", () => {
  assert.equal(isIsoDate("2026-12-24"), true);
  assert.equal(isIsoDate("2026-02-30"), false);
  assert.equal(isIsoDate("10/12/2026"), false);
  assert.equal(addDaysIso("2026-12-31", 1), "2027-01-01");
  assert.equal(addDaysIso("2026-12-24", -6), "2026-12-18");
  // 02:30 UTC ainda é 23:30 do dia anterior em São Paulo.
  assert.equal(todayInSaoPaulo(new Date("2026-12-25T02:30:00Z")), "2026-12-24");
  assert.equal(todayInSaoPaulo(new Date("2026-12-25T03:30:00Z")), "2026-12-25");
});

test("placas: normaliza, aceita antiga e Mercosul, recusa fictícias RKS1000 a RKS6000", () => {
  assert.equal(normalizePlate(" qqq-1a23 "), "QQQ1A23");
  assert.equal(isValidPlate("QQQ1A23"), true);
  assert.equal(isValidPlate("QQQ1234"), true);
  assert.equal(isValidPlate("FLC8A0"), false);
  assert.equal(isValidPlate("1LC8A01"), false);
  assert.equal(isFictitiousPlate("RKS1000"), true);
  assert.equal(isFictitiousPlate("RKS2000"), true);
  assert.equal(isFictitiousPlate("RKS6000"), true);
  assert.equal(isFictitiousPlate("RKS7000"), false);
  // Placas reais com prefixo RKS continuam aceitas.
  assert.equal(isFictitiousPlate("RKS9Z99"), false);
  assert.equal(isFictitiousPlate("RKS8Y88"), false);
});

const agendar = (extra = {}) => ({
  idRomaneio: 190001,
  action: "AGENDAR",
  dataRecebimentoNf: "2026-12-25",
  dataAgendamento: "2026-12-28",
  horaAgendamento: "08:30",
  placaReal: "",
  observacao: "  janela   das 8h ",
  ...extra,
});

test("agendar: NF e data obrigatórias; placa, hora e observação opcionais", () => {
  const r = parseScheduleRequest(agendar());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, {
    action: "AGENDAR",
    idRomaneios: [190001],
    dataRecebimentoNf: "2026-12-25",
    placaReal: null,
    dataAgendamento: "2026-12-28",
    horaAgendamento: "08:30",
    observacao: "janela das 8h",
    motivo: null,
    expected: null,
  });
  const comPlaca = parseScheduleRequest(agendar({ placaReal: "qqq-1a23", horaAgendamento: "", observacao: "" }));
  assert.equal(comPlaca.ok, true);
  assert.equal(comPlaca.value.placaReal, "QQQ1A23");
  assert.equal(comPlaca.value.horaAgendamento, null);
  assert.equal(comPlaca.value.observacao, null);
  assert.equal(parseScheduleRequest(agendar({ idRomaneio: "190001" })).ok, true);
});

test("agendar: recusa o que estiver faltando ou errado", () => {
  const erro = (extra) => {
    const r = parseScheduleRequest(agendar(extra));
    assert.equal(r.ok, false, JSON.stringify(extra));
    return r.error;
  };
  assert.match(erro({ dataRecebimentoNf: "" }), /recebimento da NF/);
  assert.match(erro({ dataRecebimentoNf: undefined }), /recebimento da NF/);
  assert.match(erro({ dataAgendamento: "" }), /data do agendamento/);
  assert.match(erro({ dataAgendamento: "2026-02-30" }), /data do agendamento/);
  assert.match(erro({ placaReal: "RKS1000" }), /fictícia/);
  assert.match(erro({ placaReal: "XX12" }), /inválida/);
  assert.match(erro({ horaAgendamento: "25:00" }), /Hora inválida/);
  assert.match(erro({ observacao: "x".repeat(501) }), /500/);
  assert.match(erro({ idRomaneio: "abc" }), /Romaneio inválido/);
  assert.match(erro({ idRomaneio: 0 }), /Romaneio inválido/);
  assert.match(erro({ action: "APAGAR" }), /Ação inválida/);
  assert.equal(parseScheduleRequest(null).ok, false);
});

test("NF: um ou vários romaneios, sem repetir, com data obrigatória", () => {
  const lote = parseScheduleRequest({ action: "NF", idRomaneios: [3, "2", 3], dataRecebimentoNf: "2026-12-25" });
  assert.equal(lote.ok, true);
  assert.deepEqual(lote.value.idRomaneios, [3, 2]);
  assert.equal(lote.value.dataRecebimentoNf, "2026-12-25");
  const um = parseScheduleRequest({ action: "NF", idRomaneio: 7, dataRecebimentoNf: "2026-12-25" });
  assert.deepEqual(um.value.idRomaneios, [7]);
  assert.match(parseScheduleRequest({ action: "NF", idRomaneios: [], dataRecebimentoNf: "2026-12-25" }).error, /pelo menos um/);
  const muitos = Array.from({ length: MAX_NF_BATCH + 1 }, (_, i) => i + 1);
  assert.match(parseScheduleRequest({ action: "NF", idRomaneios: muitos, dataRecebimentoNf: "2026-12-25" }).error, /no máximo/);
  assert.match(parseScheduleRequest({ action: "NF", idRomaneios: [1, "x"], dataRecebimentoNf: "2026-12-25" }).error, /Romaneio inválido/);
  assert.match(parseScheduleRequest({ action: "NF", idRomaneios: [1] }).error, /recebimento da NF/);
  // Só NF aceita lista: as outras ações exigem um romaneio.
  assert.match(parseScheduleRequest({ action: "DESFAZER", idRomaneios: [1, 2] }).error, /Romaneio inválido/);
});

test("informar placa exige placa válida; cancelar exige motivo; desfazer não precisa de nada", () => {
  const p = parseScheduleRequest({ action: "EMPLACAR", idRomaneio: 1, placaReal: "qqq-2b34" });
  assert.equal(p.ok, true);
  assert.equal(p.value.placaReal, "QQQ2B34");
  assert.match(parseScheduleRequest({ action: "EMPLACAR", idRomaneio: 1, placaReal: "" }).error, /placa real/);
  assert.match(parseScheduleRequest({ action: "EMPLACAR", idRomaneio: 1, placaReal: "RKS1000" }).error, /fictícia/);

  assert.equal(parseScheduleRequest({ idRomaneio: 1, action: "CANCELAR", motivo: " " }).ok, false);
  assert.equal(parseScheduleRequest({ idRomaneio: 1, action: "CANCELAR", motivo: "ok" }).ok, false);
  assert.match(parseScheduleRequest({ idRomaneio: 1, action: "CANCELAR", motivo: "x".repeat(501) }).error, /500/);
  const c = parseScheduleRequest({ idRomaneio: 1, action: "CANCELAR", motivo: " Pedido  cancelado ", placaReal: "QQQ1A23" });
  assert.equal(c.ok, true);
  assert.equal(c.value.motivo, "Pedido cancelado");
  assert.equal(c.value.placaReal, null);
  // O painel da primeira versão mandava o motivo em "observacao".
  assert.equal(parseScheduleRequest({ idRomaneio: 1, action: "CANCELAR", observacao: "Pedido cancelado" }).value.motivo, "Pedido cancelado");

  const d = parseScheduleRequest({ idRomaneio: 1, action: "DESFAZER" });
  assert.equal(d.ok, true);
  assert.deepEqual(d.value.idRomaneios, [1]);
});

test("versão que a tela viu: lida do pedido e comparada com a atual", () => {
  const r = parseScheduleRequest({ action: "DESFAZER", idRomaneio: 5, expected: { 5: "2026-12-31T15:00:00.123+00:00", 6: null } });
  assert.equal(r.ok, true);
  assert.equal(r.value.expected.get(5), "2026-12-31T15:00:00.123+00:00");
  assert.equal(r.value.expected.get(6), null);
  assert.equal(parseScheduleRequest({ action: "DESFAZER", idRomaneio: 5 }).value.expected, null);
  assert.equal(parseScheduleRequest({ action: "DESFAZER", idRomaneio: 5, expected: [1] }).ok, false);
  assert.equal(parseScheduleRequest({ action: "DESFAZER", idRomaneio: 5, expected: { 5: 123 } }).ok, false);
  assert.equal(parseScheduleRequest({ action: "DESFAZER", idRomaneio: 5, expected: { abc: null } }).ok, false);
  const demais = Object.fromEntries(Array.from({ length: MAX_NF_BATCH + 1 }, (_, i) => [i + 1, null]));
  assert.equal(parseScheduleRequest({ action: "DESFAZER", idRomaneio: 5, expected: demais }).ok, false);

  assert.equal(isStale(null, null), false);
  assert.equal(isStale("2026-12-31T15:00:00.123+00:00", "2026-12-31T15:00:00.123+00:00"), false);
  assert.equal(isStale("2026-12-31T15:00:00.123+00:00", "2026-12-31T12:00:00.123-03:00"), false);
  assert.equal(isStale("2026-12-31T15:00:01+00:00", "2026-12-31T15:00:00+00:00"), true);
  assert.equal(isStale("2026-12-31T15:00:00+00:00", null), true);
  assert.equal(isStale(null, "2026-12-31T15:00:00+00:00"), true);
});

test("conferência com o romaneio gravado: datas da NF e do agendamento", () => {
  const today = "2026-12-31";
  const rec = { placa: "RKS1000", data_movimento: "2026-12-24" };
  const req = parseScheduleRequest(agendar()).value;
  assert.equal(checkRequestAgainstRecord(req, rec, today), null);
  assert.equal(checkRequestAgainstRecord(req, { placa: " rks1000 ", data_movimento: "2026-12-24" }, today), null);
  assert.match(checkRequestAgainstRecord(req, null, today), /190001 não encontrado/);
  assert.match(checkRequestAgainstRecord(req, { placa: "QQQ1A23", data_movimento: "2026-12-24" }, today), /não está na lista/);
  assert.match(checkRequestAgainstRecord(req, { placa: "RKS1000", data_movimento: "2026-12-20" }, today), /não está na lista/);
  assert.equal(checkRequestAgainstRecord(req, { placa: "RKS1000", data_movimento: "2026-12-21" }, today), null);
  assert.match(checkRequestAgainstRecord(req, { ...rec, ponto_apoio: "CARGA ATACADO GRF" }, today), /não está na lista/);

  const nfAntes = parseScheduleRequest(agendar({ dataRecebimentoNf: "2026-12-23" })).value;
  assert.match(checkRequestAgainstRecord(nfAntes, rec, today), /anterior ao faturamento \(24\/12\/2026\)/);
  const nfFutura = parseScheduleRequest(agendar({ dataRecebimentoNf: "2027-01-01", dataAgendamento: "2027-01-03" })).value;
  assert.match(checkRequestAgainstRecord(nfFutura, rec, today), /futuro/);
  const agAntesNf = parseScheduleRequest(agendar({ dataRecebimentoNf: "2026-12-29", dataAgendamento: "2026-12-28" })).value;
  assert.match(checkRequestAgainstRecord(agAntesNf, rec, today), /anterior ao recebimento da NF/);
  const longe = parseScheduleRequest(agendar({ dataAgendamento: "2028-01-01" })).value;
  assert.match(checkRequestAgainstRecord(longe, rec, today), /distante/);
  // Agendamento no passado é permitido (lançado com atraso); a NF no mesmo dia do faturamento também.
  const passado = parseScheduleRequest(agendar({ dataRecebimentoNf: "2026-12-24", dataAgendamento: "2026-12-24" })).value;
  assert.equal(checkRequestAgainstRecord(passado, rec, today), null);

  const nf = parseScheduleRequest({ action: "NF", idRomaneios: [5, 6], dataRecebimentoNf: "2026-12-23" }).value;
  assert.match(checkRequestAgainstRecord(nf, rec, today, 6), /Romaneio 6: a data de recebimento da NF/);
  const desfazer = parseScheduleRequest({ idRomaneio: 190001, action: "DESFAZER" }).value;
  assert.equal(checkRequestAgainstRecord(desfazer, rec, today), null);
});

const mark = (status, extra = {}) => ({
  status,
  dataRecebimentoNf: null,
  placaReal: null,
  dataAgendamento: null,
  ...extra,
});
const aguardando = mark("AGUARDANDO", { dataRecebimentoNf: "2026-12-25" });
const semPlaca = mark("AGENDADO", { dataRecebimentoNf: "2026-12-25", dataAgendamento: "2027-01-04" });
const emplacado = { ...semPlaca, placaReal: "QQQ1A23" };
const legado = mark("AGENDADO", { dataAgendamento: "2026-12-26", placaReal: "QQQ1A23" }); // gravado pela 1ª versão

test("etapas: sem marcação = aguardando NF; placa define agendado ou sem placa", () => {
  assert.equal(stageOf(null), "AGUARDANDO_NF");
  assert.equal(stageOf(aguardando), "AGUARDANDO");
  assert.equal(stageOf(semPlaca), "AGENDADO_SEM_PLACA");
  assert.equal(stageOf(emplacado), "AGENDADO");
  assert.equal(stageOf(mark("CANCELADO")), "CANCELADO");
});

test("transições: o que cada etapa permite", () => {
  const cancelado = mark("CANCELADO");
  assert.equal(checkTransition("NF", null, 1), null);
  assert.equal(checkTransition("NF", aguardando, 1), null);
  assert.match(checkTransition("NF", semPlaca, 1), /já está agendado/);
  assert.match(checkTransition("NF", cancelado, 1), /cancelado/);
  assert.equal(checkTransition("AGENDAR", null, 1), null);
  assert.equal(checkTransition("AGENDAR", aguardando, 1), null);
  assert.equal(checkTransition("AGENDAR", emplacado, 1), null);
  assert.match(checkTransition("AGENDAR", cancelado, 1), /Desfazer/);
  assert.equal(checkTransition("EMPLACAR", semPlaca, 1), null);
  assert.equal(checkTransition("EMPLACAR", emplacado, 1), null);
  assert.match(checkTransition("EMPLACAR", aguardando, 1), /não está agendado/);
  assert.match(checkTransition("EMPLACAR", null, 1), /não está agendado/);
  for (const m of [null, aguardando, semPlaca, emplacado, cancelado]) assert.equal(checkTransition("CANCELAR", m, 1), null);
  assert.match(checkTransition("DESFAZER", null, 1), /nada para desfazer/);
  assert.equal(checkTransition("DESFAZER", aguardando, 1), null);
});

test("desfazer volta um passo: placa, depois agendamento, depois NF", () => {
  assert.deepEqual(planUndo(emplacado), { stage: "AGENDADO_SEM_PLACA", changes: { placa_real: null } });
  assert.deepEqual(planUndo(semPlaca), {
    stage: "AGUARDANDO",
    changes: { status: "AGUARDANDO", data_agendamento: null, hora_agendamento: null },
  });
  assert.deepEqual(planUndo(aguardando), { stage: "AGUARDANDO_NF", changes: null });
  // Cancelado volta para onde estava, sem perder o que já tinha sido lançado.
  assert.deepEqual(planUndo({ ...emplacado, status: "CANCELADO" }), {
    stage: "AGENDADO",
    changes: { status: "AGENDADO", motivo_cancelamento: null },
  });
  assert.equal(planUndo({ ...semPlaca, status: "CANCELADO" }).stage, "AGENDADO_SEM_PLACA");
  assert.deepEqual(planUndo({ ...aguardando, status: "CANCELADO" }), {
    stage: "AGUARDANDO",
    changes: { status: "AGUARDANDO", motivo_cancelamento: null },
  });
  assert.deepEqual(planUndo(mark("CANCELADO")), { stage: "AGUARDANDO_NF", changes: null });
  // Linha da 1ª versão (sem data da NF): tirar a placa, depois apagar.
  assert.equal(planUndo(legado).stage, "AGENDADO_SEM_PLACA");
  assert.deepEqual(planUndo({ ...legado, placaReal: null }), { stage: "AGUARDANDO_NF", changes: null });
});

test("erros do banco viram mensagens para o operador", () => {
  assert.match(
    describeDbError({ code: "42703", message: "column grf_occupation_schedules.data_recebimento_nf does not exist" }),
    /colunas novas.*33_grf_occupation_schedules_nf/,
  );
  assert.match(
    describeDbError({ code: "PGRST204", message: "Could not find the 'motivo_cancelamento' column of 'grf_occupation_schedules' in the schema cache" }),
    /colunas novas/,
  );
  assert.match(
    describeDbError({ code: "42P01", message: 'relation "public.grf_occupation_schedules" does not exist' }),
    /ainda não foi criada/,
  );
  assert.match(describeDbError({ code: "23514", message: "violates check constraint" }), /Outro usuário/);
  assert.match(describeDbError({ code: "23505", message: "duplicate key" }), /Outro usuário/);
  assert.match(describeDbError({ code: "XX000", message: "falhou" }), /recusou a operação: falhou/);
});

/* ------------------------------------------------------------------------
 * Painel: o bloco novo é separado e o resto continua igual
 * --------------------------------------------------------------------- */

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

test("painel: aba Agendamentos entra depois das quatro abas, em script separado", () => {
  const views = [...html.matchAll(/class="nav-btn[^"]*" data-view="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(views, ["overview", "distribuicao", "transbordo", "dados", "agendamentos"]);
  assert.ok(html.includes('<section class="view" id="view-agendamentos"></section>'));

  // O alerta fica só dentro da aba: o botão do menu continua só com ícone e nome.
  const navBtn = html.match(/<div class="nav-btn" data-view="agendamentos">([\s\S]*?)<\/div>/)[1];
  assert.equal(navBtn.replace(/<svg[\s\S]*?<\/svg>/, "").trim(), "Agendamentos");

  const mainEnd = html.indexOf("loadFromDatabase({ silentError: true });");
  const agStart = html.indexOf("/* ===================== AGENDAMENTOS");
  assert.ok(mainEnd > 0 && agStart > mainEnd, "bloco novo vem depois do script principal");
  assert.ok(html.slice(mainEnd, agStart).includes("</script>\n<script>"), "bloco novo é um <script> próprio");

  // As regras do painel do RJ continuam exatamente iguais (a aba só lê).
  assert.ok(html.includes("const EXCLUDED_PLATES = new Set(['pcegrf0','placace']);"));
  assert.ok(html.includes("const EXCLUDED_ROUTES = new Set(['pedidos-cobranca','goiania - ce']);"));
  assert.ok(html.includes("const EXCLUDED_SUPPORTS = new Set(['carga atacado grf']);"));
  assert.ok(html.includes("return /^RKS/i.test(String(placa||'').trim());"));
  // O bloco novo não mexe nos dados nem na navegação das outras abas.
  const agBlock = html.slice(agStart);
  for (const name of ["RAW_DIST", "RAW_TRANSB", "renderAll", "applyFilters", "splitUnifiedSheet", "syncToDatabase"]) {
    assert.equal(agBlock.includes(name), false, `bloco novo não deve usar ${name}`);
  }
  // Do menu, o bloco só escuta o clique (para carregar a lista); não escreve nele.
  assert.equal(agBlock.split("nav-btn").length - 1, 1);
  assert.ok(agBlock.includes("const btn = e.target.closest('.nav-btn');"));
});

const ctx = {
  Math,
  String,
  Number,
  Date,
  Intl,
  isNaN,
  AG_WEEKDAYS: ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"],
  AG_WEEKDAYS_SHORT: ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"],
};
vm.createContext(ctx);
vm.runInContext(
  [
    "agAddDays",
    "agDaysBetween",
    "agAgeClass",
    "agIsoInSaoPaulo",
    "agStage",
    "agUndoStage",
    "agPrevBusinessDay",
    "agPlateAlert",
    "agHistDate",
    "agClassify",
    "agNormalizePlate",
    "agPlateProblem",
    "agMatches",
    "agListFor",
    "agDayLabel",
    "agFmtDay",
    "agWeekdayShort",
    "agCountdown",
    "agPlateDue",
  ]
    .map(grab)
    .join("\n"),
  ctx,
);

// Listas criadas dentro do vm têm outro Array.prototype; compara só os valores.
const ids = (list) => Array.from(list, (i) => i.idRomaneio);
const item = (id, dataMovimento, schedule = null) => ({ idRomaneio: id, dataMovimento, rota: "SP - OSASCO", schedule });
const ag = (dataAgendamento, horaAgendamento = null, placaReal = "QQQ1A23") => ({
  status: "AGENDADO",
  dataRecebimentoNf: "2026-12-24",
  placaReal,
  dataAgendamento,
  horaAgendamento,
  updatedAt: "2026-12-25T12:00:00Z",
});
const nf = (dataRecebimentoNf) => ({ status: "AGUARDANDO", dataRecebimentoNf, updatedAt: "2026-12-25T12:00:00Z" });

test("painel: separa Aguardando (NF recebida primeiro), Agendados e Histórico", () => {
  const today = "2026-12-25";
  const g = ctx.agClassify(
    [
      item(3, "2026-12-25"),
      item(1, "2026-12-24"),
      item(9, "2026-12-24", nf("2026-12-25")),
      item(10, "2026-12-25", nf("2026-12-24")),
      item(4, "2026-12-24", ag("2026-12-26")),
      item(5, "2026-12-24", ag("2026-12-25", "14:00")),
      item(6, "2026-12-24", ag("2026-12-25", "08:30")),
      item(7, "2026-12-24", ag("2026-12-24")),
      item(11, "2026-12-24", ag("2026-12-24", null, null)),
      item(8, "2026-12-24", { status: "CANCELADO", motivoCancelamento: "x", updatedAt: "2026-12-25T01:00:00Z" }),
    ],
    today,
  );
  // NF recebida (mais antiga primeiro), depois sem NF (movimento mais antigo primeiro).
  assert.deepEqual(ids(g.aguardando), [10, 9, 1, 3]);
  // Agendado sem placa com data vencida continua em Agendados (aparece primeiro).
  assert.deepEqual(ids(g.agendados), [11, 6, 5, 4]);
  assert.deepEqual(ids(g.historico), [8, 7]);
  // Cancelado às 01:00 UTC de 25/12 = 22:00 de 24/12 em São Paulo.
  assert.equal(ctx.agHistDate(g.historico[0]), "2026-12-24");
});

test("painel: alerta de placa no dia útil anterior, no dia e depois de vencido", () => {
  // 01/01/2027 é sexta; 04/01 é segunda.
  assert.equal(ctx.agPrevBusinessDay("2027-01-04"), "2027-01-01");
  assert.equal(ctx.agPrevBusinessDay("2027-01-05"), "2027-01-04");
  assert.equal(ctx.agPrevBusinessDay("2027-01-02"), "2027-01-01");
  assert.equal(ctx.agPrevBusinessDay("2027-01-03"), "2027-01-01");
  assert.equal(ctx.agPrevBusinessDay("2027-01-01"), "2026-12-31");

  const segunda = ag("2027-01-04", null, null);
  assert.equal(ctx.agPlateAlert(segunda, "2026-12-31"), "");
  assert.equal(ctx.agPlateAlert(segunda, "2027-01-01"), "vespera");
  assert.equal(ctx.agPlateAlert(segunda, "2027-01-03"), "vespera");
  assert.equal(ctx.agPlateAlert(segunda, "2027-01-04"), "hoje");
  assert.equal(ctx.agPlateAlert(segunda, "2027-01-05"), "vencido");
  const sexta = ag("2027-01-01", null, null);
  assert.equal(ctx.agPlateAlert(sexta, "2026-12-30"), "");
  assert.equal(ctx.agPlateAlert(sexta, "2026-12-31"), "vespera");
  // Com placa, ou ainda sem agendamento, não há alerta.
  assert.equal(ctx.agPlateAlert(ag("2027-01-04"), "2027-01-04"), "");
  assert.equal(ctx.agPlateAlert(nf("2026-12-25"), "2027-01-04"), "");
  assert.equal(ctx.agPlateAlert(null, "2027-01-04"), "");
});

test("painel: cor do tempo na fila e rótulo do dia", () => {
  assert.equal(ctx.agAgeClass(0), "ag-neutral");
  assert.equal(ctx.agAgeClass(1), "ag-neutral");
  assert.equal(ctx.agAgeClass(2), "warn");
  assert.equal(ctx.agAgeClass(3), "warn");
  assert.equal(ctx.agAgeClass(4), "bad");
  assert.equal(ctx.agDaysBetween("2026-12-24", "2026-12-28"), 4);
  assert.equal(ctx.agDayLabel("2026-12-25", "2026-12-25"), "Hoje");
  assert.equal(ctx.agDayLabel("2026-12-26", "2026-12-25"), "Amanhã");
  assert.equal(ctx.agDayLabel("2027-01-01", "2026-12-25"), "Sexta");
});

test("painel: data do agendamento e prazo da placa na lista de Agendados", () => {
  const hoje = "2026-12-31"; // quinta
  assert.equal(ctx.agWeekdayShort("2027-01-06"), "qua");
  assert.equal(ctx.agWeekdayShort("2027-01-04"), "seg");
  assert.equal(ctx.agCountdown("2026-12-31", hoje), "hoje");
  assert.equal(ctx.agCountdown("2027-01-01", hoje), "amanhã");
  assert.equal(ctx.agCountdown("2027-01-06", hoje), "em 6 dias");
  assert.equal(ctx.agCountdown("2026-12-30", hoje), "vencido há 1 dia");
  assert.equal(ctx.agCountdown("2026-12-28", hoje), "vencido há 3 dias");
  // Prazo da placa = dia útil anterior ao agendamento (mesma regra do alerta).
  assert.equal(ctx.agPlateDue(ag("2027-01-06", null, null), hoje), "informar até ter 05/01");
  assert.equal(ctx.agPlateDue(ag("2027-01-04", null, null), hoje), "informar até sex 01/01");
  assert.equal(ctx.agPlateDue(ag("2027-01-01", null, null), hoje), "informar hoje");
  assert.equal(ctx.agPlateDue(ag("2027-01-04", null, null), "2027-01-02"), "prazo era sex 01/01");
  assert.equal(ctx.agPlateDue(ag("2026-12-31", null, null), hoje), "agendamento é hoje");
  assert.equal(ctx.agPlateDue(ag("2026-12-30", null, null), hoje), "agendamento vencido");
  // O texto acompanha a cor do alerta em todos os casos.
  for (const [data, dia] of [["2027-01-06", hoje], ["2027-01-04", "2027-01-01"], ["2027-01-04", "2027-01-04"], ["2027-01-04", "2027-01-06"]]) {
    const s = ag(data, null, null);
    const a = ctx.agPlateAlert(s, dia);
    const due = ctx.agPlateDue(s, dia);
    assert.ok(a === "" ? due.startsWith("informar até") : !due.startsWith("informar até"), `${data} em ${dia}: ${a} / ${due}`);
  }
  // Com placa, ou ainda sem agendamento, não há prazo.
  assert.equal(ctx.agPlateDue(ag("2027-01-06"), hoje), "");
  assert.equal(ctx.agPlateDue(nf("2026-12-29"), hoje), "");
  assert.equal(ctx.agPlateDue(null, hoje), "");
});

test("painel: busca e período do Histórico", () => {
  const today = "2026-12-25";
  const g = ctx.agClassify(
    [
      item(1, "2026-12-24", ag("2026-12-24")),
      item(2, "2026-12-24", ag("2026-12-15")),
      item(3, "2026-12-25"),
      item(4, "2026-12-24", { status: "CANCELADO", motivoCancelamento: "cliente desistiu", updatedAt: "2026-12-25T12:00:00Z" }),
    ],
    today,
  );
  const hist = ctx.agListFor("historico", g, { search: "", histFrom: "2026-12-19", histTo: today });
  assert.deepEqual(ids(hist), [4, 1]);
  assert.deepEqual(ids(ctx.agListFor("historico", g, { search: "desistiu", histFrom: "2026-12-19", histTo: today })), [4]);
  assert.equal(ctx.agListFor("aguardando", g, { search: "osasco" }).length, 1);
  assert.equal(ctx.agListFor("aguardando", g, { search: "guarulhos" }).length, 0);
  assert.equal(ctx.agMatches({ idRomaneio: 190001, schedule: { placaReal: "QQQ1A23" } }, "qqq1a23"), true);
});

test("painel e servidor aceitam e recusam as mesmas placas", () => {
  for (const raw of ["QQQ1A23", "qqq-1a23", "QQQ1234", "RKS1000", "RKS2000", "AAA1234", "XX12", "ABC12345", "1BC1234"]) {
    const plate = normalizePlate(raw);
    const serverOk = parseScheduleRequest({ action: "EMPLACAR", idRomaneio: 1, placaReal: raw }).ok;
    const panelOk = ctx.agPlateProblem(ctx.agNormalizePlate(raw)) === "";
    assert.equal(panelOk, serverOk, `placa ${JSON.stringify(raw)} (${plate})`);
  }
});

test("painel e servidor concordam na etapa e no que o Desfazer faz", () => {
  const marks = [
    null,
    aguardando,
    semPlaca,
    emplacado,
    legado,
    { ...legado, placaReal: null },
    mark("CANCELADO"),
    { ...aguardando, status: "CANCELADO" },
    { ...semPlaca, status: "CANCELADO" },
    { ...emplacado, status: "CANCELADO" },
  ];
  for (const m of marks) {
    assert.equal(ctx.agStage(m), stageOf(m), JSON.stringify(m));
    if (m) assert.equal(ctx.agUndoStage(m), planUndo(m).stage, JSON.stringify(m));
  }
});

test("RJ: só as exclusões explícitas do painel ficam fora da aba", () => {
  // Mesmas listas do painel (EXCLUDED_PLATES / EXCLUDED_ROUTES / EXCLUDED_SUPPORTS).
  assert.equal(isExcludedRecord({ placa: "RKS1000", ponto_apoio: "CARGA ATACADO GRF" }), true);
  assert.equal(isExcludedRecord({ placa: "RKS1000", ponto_apoio: " carga  atacado grf " }), true);
  assert.equal(isExcludedRecord({ placa: "RKS1000", rota: "PEDIDOS-COBRANCA" }), true);
  assert.equal(isExcludedRecord({ placa: "RKS1000", rota: "Goiânia - CE" }), true);
  assert.equal(isExcludedRecord({ placa: "PCEGRF0" }), true);
  // Ficam na aba: CD, entrega direta, PAs com carreta e pontos fora do padrão.
  for (const pa of ["CD TRES RIOS", "ENTREGA DIRETA", "PA OLARIA - VISÃO RJ", "PA BAIXADA", "CD - TRES RIOS", "BARRA MANSA"]) {
    assert.equal(isExcludedRecord({ placa: "RKS1000", rota: "PETROPOLIS", ponto_apoio: pa }), false, pa);
  }
});

test("RJ: o painel ganhou só os blocos da aba (nenhum dado embutido mudou)", () => {
  // O painel do RJ ainda traz o retrato da frota e a base de referência embutidos.
  assert.ok(html.includes("let META = { fileName: 'Base original (referência) — 03 a 07/08/2026'"));
  for (const id of ["fleet-cap-raw", "dist-data-raw", "transb-data-raw"]) {
    const m = html.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`));
    assert.ok(m && m[1].length > 2, `${id} continua com dados`);
  }
  assert.equal((html.match(/placa fictícia do WMS/g) || []).length, 1);
  assert.ok(html.includes("if(/^RKS[1-6]000$/.test(plate))"));
  assert.equal(html.includes("AAA5005"), false);
});
