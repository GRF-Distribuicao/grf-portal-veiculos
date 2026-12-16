/**
 * Regras da fila de cadastro no Sankhya (migração 26), sem acesso a banco, para
 * a tela e o servidor usarem a mesma régua.
 *
 * Candidato = veículo com cadastro COMPLETO e ainda sem marca de Sankhya. Só
 * recebe o "OK para cadastrar" quem tem os campos que o cadastro de veículo do
 * Sankhya pede (lista do relatório de veículos do Sankhya; confirmar no
 * primeiro envio de teste).
 */

export type SankhyaQueueStatus = "AGUARDANDO_ENVIO" | "CADASTRADO" | "JA_EXISTIA" | "ERRO";

export interface SankhyaCandidateFields {
  plate: string | null;
  brand_model: string | null;
  sankhya_codparc: number | null;
  sankhya_tipo_rodado: string | null;
  sankhya_tipo_carroceria: string | null;
  renavam: string | null;
  chassis: string | null;
  manufacture_year: number | null;
  model_year: number | null;
  tare_kg: number | null;
  lotacao_kg: number | null;
}

const REQUIRED: { key: keyof SankhyaCandidateFields; label: string }[] = [
  { key: "plate", label: "Placa" },
  { key: "brand_model", label: "Marca/modelo" },
  { key: "sankhya_codparc", label: "Parceiro (código da transportadora)" },
  { key: "sankhya_tipo_rodado", label: "Tipo de rodado" },
  { key: "sankhya_tipo_carroceria", label: "Tipo de carroceria" },
  { key: "renavam", label: "Renavam" },
  { key: "chassis", label: "Chassi" },
  { key: "manufacture_year", label: "Ano de fabricação" },
  { key: "model_year", label: "Ano do modelo" },
  { key: "tare_kg", label: "Tara" },
  { key: "lotacao_kg", label: "Lotação" },
];

function filled(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  return String(value).trim().length > 0;
}

/** Campos que faltam para o Sankhya; vazio = pode receber o OK. */
export function missingSankhyaFields(row: SankhyaCandidateFields): string[] {
  return REQUIRED.filter(({ key }) => !filled(row[key])).map(({ label }) => label);
}

export type SankhyaFilter = "PRONTOS" | "FALTAM_DADOS" | "COM_OK";

/** Em qual filtro da aba Integração o veículo aparece. */
export function sankhyaFilterOf(
  missing: string[],
  queueStatus: SankhyaQueueStatus | null,
): SankhyaFilter {
  if (queueStatus) return "COM_OK";
  return missing.length ? "FALTAM_DADOS" : "PRONTOS";
}

export const SANKHYA_QUEUE_LABEL: Record<SankhyaQueueStatus, string> = {
  AGUARDANDO_ENVIO: "OK dado · aguardando envio",
  CADASTRADO: "Cadastrado no Sankhya",
  JA_EXISTIA: "Já existia no Sankhya",
  ERRO: "Erro no envio",
};
