/* eslint-disable @typescript-eslint/no-explicit-any -- cliente admin do Supabase sem tipos gerados para estas tabelas, como no resto do projeto */
// Agendamentos do Painel de Performance — módulo SERVER-ONLY.
//
// Chamado pela rota POST /admin/ocupacao/painel, que já valida o ticket HMAC
// e reconfere o papel GRF antes de importar este módulo (mesmo padrão de
// grf-occupation-sync.server.ts). Nunca importar no navegador.
//
// Fluxo combinado com a operação do RJ (romaneios com a placa RKS1000 e data
// de movimento a partir de 21/12/2026; adaptado da aba do portal de SP):
//   1. Aguardando NF ............ sem linha na tabela. Não conta dias.
//   2. Aguardando agendamento ... status AGUARDANDO: a NF chegou e o
//                                 "aguardando há" conta a partir da data de
//                                 recebimento da NF.
//   3. Agendado sem placa ....... status AGENDADO sem placa_real (a
//                                 roteirização só define a placa na véspera).
//   4. Agendado ................. status AGENDADO com placa_real.
//   5. Cancelado ................ status CANCELADO, com motivo. Guarda o que já
//                                 tinha sido lançado, para o Desfazer voltar.
// "Desfazer" volta um passo de cada vez (planUndo).
//
// Só lê grf_occupation_records; nunca grava nela. A marcação fica em
// grf_occupation_schedules (migration 31). Por isso nenhum número das
// outras abas do painel muda: elas continuam lendo só o histórico da planilha.

/** Placa que o WMS do RJ usa para carga faturada sem agendamento. */
export const SCHEDULE_PLATE = "RKS1000";

/** Primeiro dia de movimento acompanhado pela aba (combinado com a operação). */
export const SCHEDULE_START_DATE = "2026-12-21";

/*
 * Exclusões EXPLÍCITAS do Painel de Performance do RJ (mesmas listas do painel:
 * EXCLUDED_PLATES, EXCLUDED_ROUTES e EXCLUDED_SUPPORTS). O que o painel tira da
 * análise também não entra na aba. Pontos de apoio fora do padrão (por exemplo
 * "CD - TRES RIOS") NÃO são excluídos aqui, para nenhum romaneio a agendar
 * ficar escondido (combinado com a operação).
 */
const EXCLUDED_PLATES = new Set(["pcegrf0", "placace"]);
const EXCLUDED_ROUTES = new Set(["pedidos-cobranca", "goiania - ce"]);
const EXCLUDED_SUPPORTS = new Set(["carga atacado grf"]);

/** Máximo de romaneios num mesmo lançamento de data da NF. */
export const MAX_NF_BATCH = 200;

/** Quantos dias para a frente a data do agendamento pode ir (evita ano digitado errado). */
const MAX_DAYS_AHEAD = 365;

const MAX_OBSERVATION_LENGTH = 500;
const MIN_CANCEL_REASON_LENGTH = 3;

const SCHEDULES_TABLE = "grf_occupation_schedules";
const RECORDS_TABLE = "grf_occupation_records";
const READ_PAGE_SIZE = 1000;
const MAX_ROWS = 20000;

const RECORD_COLUMNS =
  "id_romaneio, rota, placa, transportadora, data_movimento, ponto_apoio, entregas, notas_fiscais, peso_bruto, valor, pallets_inf, id_romaneio_transb, placa_transb";
const SCHEDULE_COLUMNS =
  "id_romaneio, status, data_recebimento_nf, placa_real, data_agendamento, hora_agendamento, observacao, motivo_cancelamento, updated_by_name, created_at, updated_at";

const CONFLICT_MESSAGE =
  "Outro usuário alterou este romaneio ao mesmo tempo. Clique em Atualizar e confira antes de salvar de novo.";

/* ---------------------------------------------------------------------------
 * Tipos
 * ------------------------------------------------------------------------ */

export type ScheduleAction = "NF" | "AGENDAR" | "EMPLACAR" | "CANCELAR" | "DESFAZER";
export type ScheduleStatus = "AGUARDANDO" | "AGENDADO" | "CANCELADO";
/** Etapa do romaneio na aba, derivada da marcação. */
export type ScheduleStage =
  "AGUARDANDO_NF" | "AGUARDANDO" | "AGENDADO_SEM_PLACA" | "AGENDADO" | "CANCELADO";

const ACTIONS: readonly string[] = ["NF", "AGENDAR", "EMPLACAR", "CANCELAR", "DESFAZER"];

export interface ScheduleRequest {
  action: ScheduleAction;
  /** NF aceita vários romaneios; as outras ações, exatamente um. */
  idRomaneios: number[];
  dataRecebimentoNf: string | null;
  placaReal: string | null;
  dataAgendamento: string | null;
  horaAgendamento: string | null;
  observacao: string | null;
  motivo: string | null;
  /**
   * Versão (updated_at) de cada romaneio que a tela tinha ao abrir o
   * formulário; null = sem marcação. Se mudou desde então, a gravação é
   * recusada (outra pessoa alterou). Ausente = não confere (painel antigo).
   */
  expected: Map<number, string | null> | null;
}

export interface ScheduleMark {
  status: ScheduleStatus;
  dataRecebimentoNf: string | null;
  placaReal: string | null;
  dataAgendamento: string | null;
  horaAgendamento: string | null;
  observacao: string | null;
  motivoCancelamento: string | null;
  updatedByName: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ScheduleItem {
  idRomaneio: number;
  dataMovimento: string;
  rota: string | null;
  pontoApoio: string | null;
  transportadora: string | null;
  entregas: number | null;
  notasFiscais: number | null;
  pesoBruto: number | null;
  valor: number | null;
  palletsInf: number | null;
  idRomaneioTransb: number | null;
  placaTransb: string | null;
  schedule: ScheduleMark | null;
}

export interface ScheduleListResult {
  plate: string;
  startDate: string;
  today: string;
  items: ScheduleItem[];
  truncated: boolean;
}

/** Erro com mensagem pronta para o operador ler no painel. */
export class OccupationScheduleError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/* ---------------------------------------------------------------------------
 * Regras puras (testadas em tests/occupation-schedules.test.mjs)
 * ------------------------------------------------------------------------ */

/** "2026-12-10" válido de calendário (rejeita 2026-02-30). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Data de hoje no horário de São Paulo, no formato AAAA-MM-DD. */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function formatDateBr(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** " abc-1d23 " → "ABC1D23". */
export function normalizePlate(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** Placa brasileira: antiga (ABC1234) ou Mercosul (ABC1D23). */
export function isValidPlate(plate: string): boolean {
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate);
}

/**
 * RKS1000 a RKS6000 são as placas fictícias do WMS do RJ (estão até no cadastro
 * de veículos). Placas reais com o prefixo RKS (ex.: RKS9Z99) são aceitas.
 */
export function isFictitiousPlate(plate: string): boolean {
  return /^RKS[1-6]000$/.test(plate);
}

/** Mesma normalização do painel (normalizeHeader): sem acento, minúscula, espaços únicos. */
export function panelKey(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** O painel exclui este romaneio da análise (placa genérica, rota ou ponto de apoio)? */
export function isExcludedRecord(record: {
  placa?: unknown;
  rota?: unknown;
  ponto_apoio?: unknown;
}): boolean {
  return (
    EXCLUDED_PLATES.has(panelKey(record.placa)) ||
    EXCLUDED_ROUTES.has(panelKey(record.rota)) ||
    EXCLUDED_SUPPORTS.has(panelKey(record.ponto_apoio))
  );
}

function plateProblem(plate: string): string | null {
  if (!plate) return "Informe a placa real do veículo.";
  if (!isValidPlate(plate)) return `Placa "${plate}" inválida. Use o formato ABC1234 ou ABC1D23.`;
  if (isFictitiousPlate(plate))
    return `${plate} é placa fictícia do WMS. Informe a placa real do veículo.`;
  return null;
}

function cleanText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text.length > 0 ? text : null;
}

function parseId(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!/^\d{1,15}$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Valida o pedido vindo do painel, sem consultar o banco. */
export function parseScheduleRequest(raw: unknown): Parsed<ScheduleRequest> {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Pedido inválido." };
  const input = raw as Record<string, unknown>;

  const action = input["action"];
  if (typeof action !== "string" || !ACTIONS.includes(action)) {
    return { ok: false, error: "Ação inválida." };
  }

  const request: ScheduleRequest = {
    action: action as ScheduleAction,
    idRomaneios: [],
    dataRecebimentoNf: null,
    placaReal: null,
    dataAgendamento: null,
    horaAgendamento: null,
    observacao: null,
    motivo: null,
    expected: null,
  };

  const expectedRaw = input["expected"];
  if (expectedRaw !== undefined && expectedRaw !== null) {
    if (typeof expectedRaw !== "object" || Array.isArray(expectedRaw))
      return { ok: false, error: "Pedido inválido." };
    const entries = Object.entries(expectedRaw as Record<string, unknown>);
    if (entries.length > MAX_NF_BATCH) return { ok: false, error: "Pedido inválido." };
    const expected = new Map<number, string | null>();
    for (const [key, value] of entries) {
      const id = parseId(key);
      if (id === null || (value !== null && typeof value !== "string"))
        return { ok: false, error: "Pedido inválido." };
      expected.set(id, value as string | null);
    }
    request.expected = expected;
  }

  if (action === "NF" && Array.isArray(input["idRomaneios"])) {
    const list = input["idRomaneios"] as unknown[];
    if (list.length === 0) return { ok: false, error: "Selecione pelo menos um romaneio." };
    if (list.length > MAX_NF_BATCH) {
      return { ok: false, error: `Selecione no máximo ${MAX_NF_BATCH} romaneios por vez.` };
    }
    const ids = new Set<number>();
    for (const value of list) {
      const id = parseId(value);
      if (id === null) return { ok: false, error: "Romaneio inválido." };
      ids.add(id);
    }
    request.idRomaneios = [...ids];
  } else {
    const id = parseId(input["idRomaneio"]);
    if (id === null) return { ok: false, error: "Romaneio inválido." };
    request.idRomaneios = [id];
  }

  if (action === "DESFAZER") return { ok: true, value: request };

  if (action === "CANCELAR") {
    // "observacao" é como o painel da primeira versão mandava o motivo.
    const motivo = cleanText(input["motivo"]) ?? cleanText(input["observacao"]);
    if (!motivo || motivo.length < MIN_CANCEL_REASON_LENGTH) {
      return { ok: false, error: "Para cancelar, escreva o motivo." };
    }
    if (motivo.length > MAX_OBSERVATION_LENGTH) {
      return { ok: false, error: `O motivo passa de ${MAX_OBSERVATION_LENGTH} caracteres.` };
    }
    request.motivo = motivo;
    return { ok: true, value: request };
  }

  if (action === "EMPLACAR") {
    const placa = normalizePlate(input["placaReal"]);
    const problem = plateProblem(placa);
    if (problem) return { ok: false, error: problem };
    request.placaReal = placa;
    return { ok: true, value: request };
  }

  // NF e AGENDAR: a data de recebimento da NF é obrigatória.
  const nf = input["dataRecebimentoNf"];
  if (!isIsoDate(nf)) return { ok: false, error: "Informe a data de recebimento da NF." };
  request.dataRecebimentoNf = nf;
  if (action === "NF") return { ok: true, value: request };

  // AGENDAR: data obrigatória; hora, placa e observação opcionais.
  const dataAgendamento = input["dataAgendamento"];
  if (!isIsoDate(dataAgendamento)) return { ok: false, error: "Informe a data do agendamento." };
  request.dataAgendamento = dataAgendamento;

  const horaRaw = cleanText(input["horaAgendamento"]);
  if (horaRaw) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(horaRaw);
    if (!match) return { ok: false, error: "Hora inválida. Use o formato HH:MM." };
    request.horaAgendamento = `${match[1]}:${match[2]}`;
  }

  const placa = normalizePlate(input["placaReal"]);
  if (placa) {
    const problem = plateProblem(placa);
    if (problem) return { ok: false, error: problem };
    request.placaReal = placa;
  }

  const observacao = cleanText(input["observacao"]);
  if (observacao && observacao.length > MAX_OBSERVATION_LENGTH) {
    return { ok: false, error: `A observação passa de ${MAX_OBSERVATION_LENGTH} caracteres.` };
  }
  request.observacao = observacao;

  return { ok: true, value: request };
}

export interface RecordForCheck {
  placa: string | null;
  data_movimento: string;
  rota?: string | null;
  ponto_apoio?: string | null;
}

/**
 * Confere o pedido contra o romaneio gravado (datas e placa de agendamento).
 * Devolve a mensagem de erro, ou null se estiver ok.
 */
export function checkRequestAgainstRecord(
  request: ScheduleRequest,
  record: RecordForCheck | null,
  today: string,
  id: number = request.idRomaneios[0] ?? 0,
): string | null {
  if (!record) return `Romaneio ${id} não encontrado no histórico.`;
  if (
    normalizePlate(record.placa) !== SCHEDULE_PLATE ||
    record.data_movimento < SCHEDULE_START_DATE ||
    isExcludedRecord(record)
  ) {
    return `Romaneio ${id} não está na lista de agendamentos.`;
  }
  const nf = request.dataRecebimentoNf;
  if ((request.action === "NF" || request.action === "AGENDAR") && nf) {
    if (nf < record.data_movimento) {
      return `Romaneio ${id}: a data de recebimento da NF não pode ser anterior ao faturamento (${formatDateBr(record.data_movimento)}).`;
    }
    if (nf > today) return "A data de recebimento da NF não pode ser no futuro.";
  }
  if (request.action === "AGENDAR" && request.dataAgendamento) {
    if (request.dataAgendamento < record.data_movimento) {
      return "A data do agendamento não pode ser anterior à data de movimento do romaneio.";
    }
    if (nf && request.dataAgendamento < nf) {
      return "A data do agendamento não pode ser anterior ao recebimento da NF.";
    }
    if (request.dataAgendamento > addDaysIso(today, MAX_DAYS_AHEAD)) {
      return "Data do agendamento muito distante. Confira o ano.";
    }
  }
  return null;
}

/**
 * A marcação mudou desde que a tela a leu? Compara o updated_at atual com o
 * que a tela mandou (null = não havia marcação).
 */
export function isStale(current: string | null, expected: string | null): boolean {
  if (current === null || expected === null) return current !== expected;
  if (current === expected) return false;
  const a = Date.parse(current);
  const b = Date.parse(expected);
  return !(Number.isFinite(a) && a === b);
}

type MarkState = Pick<
  ScheduleMark,
  "status" | "dataRecebimentoNf" | "placaReal" | "dataAgendamento"
>;

/** Em que etapa o romaneio está, pela marcação (sem marcação = aguardando NF). */
export function stageOf(mark: MarkState | null): ScheduleStage {
  if (!mark) return "AGUARDANDO_NF";
  if (mark.status === "CANCELADO") return "CANCELADO";
  if (mark.status === "AGUARDANDO") return "AGUARDANDO";
  return mark.placaReal ? "AGENDADO" : "AGENDADO_SEM_PLACA";
}

/** A ação faz sentido na etapa atual? Devolve a mensagem de erro, ou null. */
export function checkTransition(
  action: ScheduleAction,
  current: MarkState | null,
  id: number,
): string | null {
  const status = current ? current.status : null;
  if (action === "NF") {
    if (status === "AGENDADO")
      return `Romaneio ${id} já está agendado. Para corrigir a data da NF, use Editar.`;
    if (status === "CANCELADO")
      return `Romaneio ${id} está cancelado. Use Desfazer antes de lançar a NF.`;
    return null;
  }
  if (action === "AGENDAR") {
    if (status === "CANCELADO")
      return `Romaneio ${id} está cancelado. Use Desfazer antes de agendar.`;
    return null;
  }
  if (action === "EMPLACAR") {
    if (status !== "AGENDADO") return `Romaneio ${id} não está agendado. Clique em Atualizar.`;
    return null;
  }
  if (action === "DESFAZER") {
    if (!current) return `Romaneio ${id} não tem nada para desfazer. Clique em Atualizar.`;
    return null;
  }
  return null; // CANCELAR vale em qualquer etapa
}

export interface UndoPlan {
  /** Etapa em que o romaneio fica depois do Desfazer. */
  stage: ScheduleStage;
  /** Colunas a alterar; null = apagar a linha (volta para Aguardando NF). */
  changes: Record<string, unknown> | null;
}

/** Desfazer volta um passo: tira a placa, depois o agendamento, depois a NF. */
export function planUndo(mark: MarkState): UndoPlan {
  if (mark.status === "CANCELADO") {
    if (mark.dataAgendamento) {
      return {
        stage: mark.placaReal ? "AGENDADO" : "AGENDADO_SEM_PLACA",
        changes: { status: "AGENDADO", motivo_cancelamento: null },
      };
    }
    if (mark.dataRecebimentoNf) {
      return { stage: "AGUARDANDO", changes: { status: "AGUARDANDO", motivo_cancelamento: null } };
    }
    return { stage: "AGUARDANDO_NF", changes: null };
  }
  if (mark.status === "AGENDADO") {
    if (mark.placaReal) return { stage: "AGENDADO_SEM_PLACA", changes: { placa_real: null } };
    if (mark.dataRecebimentoNf) {
      return {
        stage: "AGUARDANDO",
        changes: { status: "AGUARDANDO", data_agendamento: null, hora_agendamento: null },
      };
    }
    return { stage: "AGUARDANDO_NF", changes: null };
  }
  return { stage: "AGUARDANDO_NF", changes: null };
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function toMark(row: Record<string, unknown>): ScheduleMark {
  const status = row["status"];
  const hora =
    typeof row["hora_agendamento"] === "string"
      ? (row["hora_agendamento"] as string).slice(0, 5)
      : null;
  return {
    status:
      status === "CANCELADO" ? "CANCELADO" : status === "AGUARDANDO" ? "AGUARDANDO" : "AGENDADO",
    dataRecebimentoNf: textOrNull(row["data_recebimento_nf"]),
    placaReal: textOrNull(row["placa_real"]),
    dataAgendamento: textOrNull(row["data_agendamento"]),
    horaAgendamento: hora,
    observacao: textOrNull(row["observacao"]),
    motivoCancelamento: textOrNull(row["motivo_cancelamento"]),
    updatedByName: textOrNull(row["updated_by_name"]),
    createdAt: textOrNull(row["created_at"]),
    updatedAt: textOrNull(row["updated_at"]),
  };
}

function toItem(row: Record<string, unknown>, mark: ScheduleMark | null): ScheduleItem {
  return {
    idRomaneio: Number(row["id_romaneio"]),
    dataMovimento: String(row["data_movimento"]),
    rota: textOrNull(row["rota"]),
    pontoApoio: textOrNull(row["ponto_apoio"]),
    transportadora: textOrNull(row["transportadora"]),
    entregas: toNumberOrNull(row["entregas"]),
    notasFiscais: toNumberOrNull(row["notas_fiscais"]),
    pesoBruto: toNumberOrNull(row["peso_bruto"]),
    valor: toNumberOrNull(row["valor"]),
    palletsInf: toNumberOrNull(row["pallets_inf"]),
    idRomaneioTransb: toNumberOrNull(row["id_romaneio_transb"]),
    placaTransb: textOrNull(row["placa_transb"]),
    schedule: mark,
  };
}

/* ---------------------------------------------------------------------------
 * Banco
 * ------------------------------------------------------------------------ */

export function describeDbError(error: { message?: string; code?: string }): string {
  const code = error.code ?? "";
  const message = error.message ?? "erro desconhecido";
  // Coluna nova ausente vem antes de "tabela ausente": as duas mensagens dizem "does not exist".
  const columnMissing =
    code === "42703" ||
    code === "PGRST204" ||
    /column .* does not exist|could not find the .* column/i.test(message);
  if (columnMissing && /data_recebimento_nf|motivo_cancelamento/.test(message)) {
    return (
      "O banco ainda não tem as colunas novas dos agendamentos. " +
      "Rode supabase/migrations/33_grf_occupation_schedules_nf.sql e atualize a página."
    );
  }
  const tableMissing =
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|could not find the table/i.test(message);
  if (tableMissing && message.includes(SCHEDULES_TABLE)) {
    return (
      "A tabela de agendamentos ainda não foi criada no banco. " +
      "Rode supabase/migrations/32_grf_occupation_schedules.sql e atualize a página."
    );
  }
  if (tableMissing) return `Tabela não encontrada no banco (${message}).`;
  if (code === "42501" || /permission denied/i.test(message)) {
    return `Sem permissão para acessar os agendamentos (${message}).`;
  }
  // 23505 (linha já existe) e 23514 (regra da tabela) aqui só acontecem quando
  // outra pessoa gravou o mesmo romaneio entre a leitura e a gravação.
  if (code === "23505") return CONFLICT_MESSAGE;
  if (code === "23514") return `${CONFLICT_MESSAGE} (${message})`;
  return `O banco recusou a operação: ${message}`;
}

function dbError(error: { message?: string; code?: string }): OccupationScheduleError {
  const conflict = error.code === "23505" || error.code === "23514";
  return new OccupationScheduleError(describeDbError(error), conflict ? 409 : 500);
}

async function getDb(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

/** Lê os romaneios da placa de agendamento a partir da data combinada, com a marcação de cada um. */
export async function listOccupationSchedules(now: Date = new Date()): Promise<ScheduleListResult> {
  const db = await getDb();

  const records: Record<string, unknown>[] = [];
  let truncated = false;
  for (let offset = 0; offset < MAX_ROWS; offset += READ_PAGE_SIZE) {
    const { data, error } = await db
      .from(RECORDS_TABLE)
      .select(RECORD_COLUMNS)
      .ilike("placa", SCHEDULE_PLATE)
      .gte("data_movimento", SCHEDULE_START_DATE)
      .order("data_movimento", { ascending: true })
      .order("id_romaneio", { ascending: true })
      .range(offset, offset + READ_PAGE_SIZE - 1);
    if (error) throw dbError(error);
    const page = Array.isArray(data) ? data : [];
    records.push(...page);
    if (page.length < READ_PAGE_SIZE) break;
    if (records.length >= MAX_ROWS) {
      truncated = true;
      break;
    }
  }

  const marks = new Map<number, ScheduleMark>();
  for (let offset = 0; offset < MAX_ROWS; offset += READ_PAGE_SIZE) {
    const { data, error } = await db
      .from(SCHEDULES_TABLE)
      .select(SCHEDULE_COLUMNS)
      .order("id_romaneio", { ascending: true })
      .range(offset, offset + READ_PAGE_SIZE - 1);
    if (error) throw dbError(error);
    const page = Array.isArray(data) ? data : [];
    for (const row of page) marks.set(Number(row["id_romaneio"]), toMark(row));
    if (page.length < READ_PAGE_SIZE) break;
  }

  return {
    plate: SCHEDULE_PLATE,
    startDate: SCHEDULE_START_DATE,
    today: todayInSaoPaulo(now),
    items: records
      .filter((row) => !isExcludedRecord(row))
      .map((row) => toItem(row, marks.get(Number(row["id_romaneio"])) ?? null)),
    truncated,
  };
}

async function resolveUserName(db: any, userId: string): Promise<string> {
  try {
    const { data } = await db.auth.admin.getUserById(userId);
    const user = data?.user;
    const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
    const name =
      cleanText(metadata["full_name"]) ?? cleanText(metadata["name"]) ?? cleanText(user?.email);
    return name ?? "Usuário GRF";
  } catch {
    return "Usuário GRF";
  }
}

/**
 * Grava a mudança de um romaneio só se ninguém o alterou depois da leitura
 * (confere updated_at). values = null apaga a linha.
 */
async function writeMark(
  db: any,
  id: number,
  currentRow: Record<string, unknown> | null,
  values: Record<string, unknown> | null,
  who: Record<string, unknown>,
): Promise<ScheduleMark | null> {
  if (!currentRow) {
    if (values === null) return null;
    const { data, error } = await db
      .from(SCHEDULES_TABLE)
      .insert({ id_romaneio: id, ...values, ...who })
      .select(SCHEDULE_COLUMNS)
      .single();
    if (error) throw dbError(error);
    return toMark(data);
  }

  const stamp = currentRow["updated_at"];
  if (values === null) {
    const { data, error } = await db
      .from(SCHEDULES_TABLE)
      .delete()
      .eq("id_romaneio", id)
      .eq("updated_at", stamp)
      .select("id_romaneio");
    if (error) throw dbError(error);
    if (!Array.isArray(data) || data.length === 0)
      throw new OccupationScheduleError(CONFLICT_MESSAGE, 409);
    return null;
  }

  const { data, error } = await db
    .from(SCHEDULES_TABLE)
    .update({ ...values, ...who })
    .eq("id_romaneio", id)
    .eq("updated_at", stamp)
    .select(SCHEDULE_COLUMNS)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new OccupationScheduleError(CONFLICT_MESSAGE, 409);
  return toMark(data);
}

/** Grava (ou desfaz) a marcação e devolve como os romaneios ficaram. */
export async function saveOccupationSchedule(
  userId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ScheduleItem[]> {
  const parsed = parseScheduleRequest(raw);
  if (!parsed.ok) throw new OccupationScheduleError(parsed.error, 400);
  const request = parsed.value;
  const ids = request.idRomaneios;
  const today = todayInSaoPaulo(now);

  const db = await getDb();

  const { data: recordRows, error: recordError } = await db
    .from(RECORDS_TABLE)
    .select(RECORD_COLUMNS)
    .in("id_romaneio", ids);
  if (recordError) throw dbError(recordError);
  const records = new Map<number, Record<string, unknown>>();
  for (const row of Array.isArray(recordRows) ? recordRows : [])
    records.set(Number(row["id_romaneio"]), row);

  const { data: markRows, error: markError } = await db
    .from(SCHEDULES_TABLE)
    .select(SCHEDULE_COLUMNS)
    .in("id_romaneio", ids);
  if (markError) throw dbError(markError);
  const currentRows = new Map<number, Record<string, unknown>>();
  for (const row of Array.isArray(markRows) ? markRows : [])
    currentRows.set(Number(row["id_romaneio"]), row);

  for (const id of ids) {
    const record = records.get(id) ?? null;
    const currentRow = currentRows.get(id) ?? null;
    if (request.expected && request.expected.has(id)) {
      const current = currentRow ? textOrNull(currentRow["updated_at"]) : null;
      if (isStale(current, request.expected.get(id) ?? null)) {
        throw new OccupationScheduleError(CONFLICT_MESSAGE, 409);
      }
    }
    const problem =
      checkRequestAgainstRecord(request, record as RecordForCheck | null, today, id) ??
      checkTransition(request.action, currentRow ? toMark(currentRow) : null, id);
    if (problem) throw new OccupationScheduleError(problem, 400);
  }

  const who = {
    updated_by: userId,
    updated_by_name: await resolveUserName(db, userId),
    updated_at: now.toISOString(),
  };

  if (request.action === "NF") {
    // Um único upsert: grava todos ou nenhum. Se outra pessoa agendou ou
    // cancelou um deles no meio tempo, as regras da tabela recusam (23514).
    const rows = ids.map((id) => ({
      id_romaneio: id,
      status: "AGUARDANDO",
      data_recebimento_nf: request.dataRecebimentoNf,
      ...who,
    }));
    const { data, error } = await db
      .from(SCHEDULES_TABLE)
      .upsert(rows, { onConflict: "id_romaneio" })
      .select(SCHEDULE_COLUMNS);
    if (error) throw dbError(error);
    const saved = new Map<number, ScheduleMark>();
    for (const row of Array.isArray(data) ? data : [])
      saved.set(Number(row["id_romaneio"]), toMark(row));
    return ids.map((id) =>
      toItem(records.get(id) as Record<string, unknown>, saved.get(id) ?? null),
    );
  }

  const id = ids[0] as number;
  const currentRow = currentRows.get(id) ?? null;
  let values: Record<string, unknown> | null;
  if (request.action === "AGENDAR") {
    values = {
      status: "AGENDADO",
      data_recebimento_nf: request.dataRecebimentoNf,
      data_agendamento: request.dataAgendamento,
      hora_agendamento: request.horaAgendamento,
      placa_real: request.placaReal,
      observacao: request.observacao,
      motivo_cancelamento: null,
    };
  } else if (request.action === "EMPLACAR") {
    values = { placa_real: request.placaReal };
  } else if (request.action === "CANCELAR") {
    values = { status: "CANCELADO", motivo_cancelamento: request.motivo };
  } else {
    values = planUndo(toMark(currentRow as Record<string, unknown>)).changes;
  }

  const mark = await writeMark(db, id, currentRow, values, who);
  return [toItem(records.get(id) as Record<string, unknown>, mark)];
}
