/**
 * Regras da fila de cadastro no Sankhya (migração 26), sem acesso a banco, para
 * a tela e o servidor usarem a mesma régua.
 *
 * Candidato = veículo com cadastro COMPLETO e ainda sem marca de Sankhya. Só
 * recebe o "OK para cadastrar" quem tem os campos que o cadastro de veículo do
 * Sankhya pede (lista do relatório de veículos do Sankhya; confirmar no
 * primeiro envio de teste).
 */

export type SankhyaQueueStatus =
  "AGUARDANDO_ENVIO" | "ENVIANDO" | "CADASTRADO" | "JA_EXISTIA" | "ERRO";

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
  /** Só do complemento (migração 30): o portal não tem os códigos do Sankhya. */
  sankhya_codcid: number | null;
  sankhya_combustivel: string | null;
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
  { key: "sankhya_codcid", label: "Cidade do veículo" },
  { key: "sankhya_combustivel", label: "Combustível" },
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
  ENVIANDO: "Enviando ao Sankhya",
  CADASTRADO: "Cadastrado no Sankhya",
  JA_EXISTIA: "Já existia no Sankhya",
  ERRO: "Erro no envio",
};

/** Listas do cadastro de veículo do Sankhya (iguais às da migração 24). */
export const SANKHYA_RODADO_OPTIONS = [
  "00-Não Aplicável",
  "01-Truck",
  "02-Toco",
  "03-Cavalo Mecânico",
  "04-Van",
  "05-Utilitário",
  "06-Outros",
] as const;

export const SANKHYA_CARROCERIA_OPTIONS = [
  "00-Não Aplicável",
  "01-Aberta",
  "02-Fechada/Baú",
  "03-Graneleira",
  "04-Porta Container",
  "05-Sider",
] as const;

/**
 * Dados que a GRF completou na aba Integração (migração 28), numa tabela só do
 * Sankhya. O portal prevalece: o complemento só preenche o que no portal está
 * vazio, e nunca é gravado no portal.
 */
export interface SankhyaComplement {
  tipo_rodado: string | null;
  tipo_carroceria: string | null;
  ano_fabricacao: number | null;
  ano_modelo: number | null;
  codcid: number | null;
  combustivel: string | null;
}

const COMPLEMENT_MAP: [keyof SankhyaCandidateFields, keyof SankhyaComplement][] = [
  ["sankhya_tipo_rodado", "tipo_rodado"],
  ["sankhya_tipo_carroceria", "tipo_carroceria"],
  ["manufacture_year", "ano_fabricacao"],
  ["model_year", "ano_modelo"],
  ["sankhya_codcid", "codcid"],
  ["sankhya_combustivel", "combustivel"],
];

/** Campos do portal completados pela tabela do Sankhya, sem sobrescrever nenhum. */
export function withSankhyaComplement(
  portal: SankhyaCandidateFields,
  complement: SankhyaComplement | null,
): { fields: SankhyaCandidateFields; fromComplement: (keyof SankhyaCandidateFields)[] } {
  const fields: SankhyaCandidateFields = { ...portal };
  const fromComplement: (keyof SankhyaCandidateFields)[] = [];
  if (!complement) return { fields, fromComplement };
  for (const [portalKey, complementKey] of COMPLEMENT_MAP) {
    const value = complement[complementKey];
    if (!filled(portal[portalKey]) && filled(value)) {
      (fields as unknown as Record<string, unknown>)[portalKey] = value;
      fromComplement.push(portalKey);
    }
  }
  return { fields, fromComplement };
}

/** Quais dos campos completáveis na aba Integração estão faltando. */
export function completableMissing(fields: SankhyaCandidateFields): (keyof SankhyaComplement)[] {
  return COMPLEMENT_MAP.filter(([portalKey]) => !filled(fields[portalKey])).map(([, key]) => key);
}
