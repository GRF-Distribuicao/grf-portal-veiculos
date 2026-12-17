// Monta o registro de veículo que vai para o Sankhya (parte 2), sem acesso a
// rede ou banco (testado em tests/sankhya-cadastro.test.mjs).
//
// Regras combinadas com a GRF:
// - O portal prevalece. O complemento da aba Integração (migração 28) só
//   preenche rodado, carroceria e anos quando o portal está vazio. Cidade
//   (CODCID) e combustível (migração 30) vêm só do complemento, porque o
//   portal não tem os códigos do Sankhya.
// - Campos vindos do portal: placa, marca/modelo, renavam, chassi, anos,
//   rodado, carroceria, parceiro, PESOMAX (lotação), TARA, ANTT (RNTRC), cor e
//   número do motor.
// - Campos fixos, iguais nos veículos já cadastrados no Sankhya (conferidos
//   com o modo inspecionar): ATIVO, EMPPARC, TIPOVEICULO, VIATRANSP, AFERICAO,
//   TIPOAFERICAO, EMITEEXPED.
// - CODCID e COMBUSTIVEL são obrigatórios (o Sankhya recusou o cadastro sem
//   CODCID). PROPRIO, TIPOPROP e CATEGORIA não são enviados.
// - Complementares (opcionais; se o portal não tiver, não vão e viram aviso):
//   AD_VALALTURA, AD_VALLARGURA, AD_VALCOMPRIMENTO (medidas da carroceria em
//   metros, conferidas no GRN4981), AD_PALETE (pallets) e CODPARCPROPANTT
//   (parceiro ANTT = o mesmo código do transportador, conferido no PUV7F20).

export interface VeiculoPortal {
  plate: string | null;
  brand_model: string | null;
  renavam: string | null;
  chassis: string | null;
  manufacture_year: number | null;
  model_year: number | null;
  sankhya_tipo_rodado: string | null;
  sankhya_tipo_carroceria: string | null;
  sankhya_codparc: number | null;
  tare_kg: number | string | null;
  lotacao_kg: number | string | null;
  rntrc: string | null;
  color: string | null;
  engine_number: string | null;
  sankhya_codcid: number | null;
  sankhya_combustivel: string | null;
  body_height_m: number | string | null;
  body_width_m: number | string | null;
  body_length_m: number | string | null;
  pallets: number | string | null;
}

export interface ComplementoSankhya {
  tipo_rodado: string | null;
  tipo_carroceria: string | null;
  ano_fabricacao: number | null;
  ano_modelo: number | null;
  codcid: number | null;
  combustivel: string | null;
}

export const CAMPOS_FIXOS: Readonly<Record<string, string>> = {
  ATIVO: "S",
  EMPPARC: "P",
  TIPOVEICULO: "1",
  VIATRANSP: "R",
  AFERICAO: "N",
  TIPOAFERICAO: "K",
  EMITEEXPED: "S",
};

function vazio(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "number") return !Number.isFinite(v) || v <= 0;
  return String(v).trim() === "";
}

/** Portal + complemento: o complemento só entra onde o portal está vazio. */
export function juntarComplemento(
  portal: VeiculoPortal,
  comp: ComplementoSankhya | null,
): { dados: VeiculoPortal; doComplemento: string[] } {
  const dados: VeiculoPortal = { ...portal };
  const doComplemento: string[] = [];
  if (!comp) return { dados, doComplemento };
  const pares: [keyof VeiculoPortal, keyof ComplementoSankhya][] = [
    ["sankhya_tipo_rodado", "tipo_rodado"],
    ["sankhya_tipo_carroceria", "tipo_carroceria"],
    ["manufacture_year", "ano_fabricacao"],
    ["model_year", "ano_modelo"],
    ["sankhya_codcid", "codcid"],
    ["sankhya_combustivel", "combustivel"],
  ];
  for (const [p, c] of pares) {
    if (vazio(portal[p]) && !vazio(comp[c])) {
      (dados as unknown as Record<string, unknown>)[p] = comp[c];
      doComplemento.push(p);
    }
  }
  return { dados, doComplemento };
}

/** "03-Cavalo Mecânico" -> "03" (o Sankhya guarda só o código). */
export function codigoDaLista(valor: string | null): string | null {
  const m = /^(\d{2})-/.exec(String(valor ?? "").trim());
  return m ? m[1] : null;
}

function inteiroPositivo(v: unknown): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

/** Número positivo com ponto decimal, sem zeros à direita ("2.60" -> "2.6"). */
function decimalPositivo(v: unknown): string | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).trim().replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  return String(n);
}

function texto(v: unknown): string {
  return String(v ?? "").trim().replace(/\s+/g, " ");
}

/**
 * Campos do registro do Sankhya. `faltando` não vazio = não envia.
 * `avisos` = campos opcionais que ficaram de fora.
 */
export function montarCadastro(d: VeiculoPortal): {
  campos: Record<string, string>;
  faltando: string[];
  avisos: string[];
} {
  const campos: Record<string, string> = {};
  const faltando: string[] = [];
  const avisos: string[] = [];

  const placa = String(d.plate ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (/^[A-Z0-9]{7}$/.test(placa)) campos.PLACA = placa;
  else faltando.push("Placa");

  const marca = texto(d.brand_model).toUpperCase();
  if (marca) campos.MARCAMODELO = marca;
  else faltando.push("Marca/modelo");

  const renavam = texto(d.renavam);
  if (/^\d{9,11}$/.test(renavam)) campos.RENAVAM = renavam;
  else faltando.push("Renavam");

  const chassi = texto(d.chassis).toUpperCase().replace(/\s/g, "");
  if (/^[A-Z0-9]{5,30}$/.test(chassi)) campos.CHASSIS = chassi;
  else faltando.push("Chassi");

  const anoFab = inteiroPositivo(d.manufacture_year);
  const anoMod = inteiroPositivo(d.model_year);
  if (anoFab && anoFab >= 1950 && anoFab <= 2100) campos.ANOFABRIC = String(anoFab);
  else faltando.push("Ano de fabricação");
  if (anoMod && anoMod >= 1950 && anoMod <= 2100) campos.ANOMOD = String(anoMod);
  else faltando.push("Ano do modelo");
  if (anoFab && anoMod && anoMod < anoFab) faltando.push("Ano do modelo menor que o de fabricação");

  const rodado = codigoDaLista(d.sankhya_tipo_rodado);
  if (rodado) campos.TIPOROD = rodado;
  else faltando.push("Tipo de rodado");

  const carroceria = codigoDaLista(d.sankhya_tipo_carroceria);
  if (carroceria) campos.TIPOCAR = carroceria;
  else faltando.push("Tipo de carroceria");

  const codparc = inteiroPositivo(d.sankhya_codparc);
  if (codparc) campos.CODPARC = String(codparc);
  else faltando.push("Parceiro (código da transportadora)");

  const lotacao = inteiroPositivo(d.lotacao_kg);
  if (lotacao) campos.PESOMAX = String(lotacao);
  else faltando.push("Lotação");

  const tara = inteiroPositivo(d.tare_kg);
  if (tara) campos.TARA = String(tara);
  else faltando.push("Tara");

  const antt = texto(d.rntrc).replace(/\D/g, "");
  if (antt) campos.ANTT = antt;
  else avisos.push("ANTT (RNTRC) vazio no portal");

  const cor = texto(d.color).toUpperCase();
  if (cor) campos.COR = cor;

  const motor = texto(d.engine_number).toUpperCase();
  if (motor) campos.NUMMOTOR = motor;

  const codcid = inteiroPositivo(d.sankhya_codcid);
  if (codcid) campos.CODCID = String(codcid);
  else faltando.push("Cidade do veículo");

  const combustivel = texto(d.sankhya_combustivel).toUpperCase();
  if (/^[A-Z0-9]{1,3}$/.test(combustivel)) campos.COMBUSTIVEL = combustivel;
  else faltando.push("Combustível");

  // Complementares: opcionais.
  const medidas: [string, unknown, string][] = [
    ["AD_VALALTURA", d.body_height_m, "Altura"],
    ["AD_VALLARGURA", d.body_width_m, "Largura"],
    ["AD_VALCOMPRIMENTO", d.body_length_m, "Comprimento"],
  ];
  for (const [campo, valor, nome] of medidas) {
    const m = decimalPositivo(valor);
    if (m) campos[campo] = m;
    else avisos.push(`${nome} vazia no portal`);
  }
  const pallets = inteiroPositivo(d.pallets);
  if (pallets) campos.AD_PALETE = String(pallets);
  else avisos.push("Pallets vazio no portal");
  if (codparc) campos.CODPARCPROPANTT = String(codparc);

  Object.assign(campos, CAMPOS_FIXOS);
  return { campos, faltando, avisos };
}

/** Campos que o modo "completar" pode preencher num veículo já cadastrado. */
export const CAMPOS_COMPLEMENTARES = [
  "AD_VALALTURA",
  "AD_VALLARGURA",
  "AD_VALCOMPRIMENTO",
  "AD_PALETE",
  "CODPARCPROPANTT",
] as const;

/**
 * Do que o portal tem, só os complementares que estão VAZIOS no Sankhya.
 * Nunca sobrescreve um valor que já existe lá.
 */
export function complementaresVazios(
  campos: Record<string, string>,
  gravados: Record<string, string | null>,
): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const k of CAMPOS_COMPLEMENTARES) {
    const v = campos[k];
    const g = gravados[k];
    if (v && (g === null || g === undefined || String(g).trim() === "")) saida[k] = v;
  }
  return saida;
}

/** Campos enviados que o Sankhya gravou diferente (conferência depois do envio). */
export function divergencias(
  enviados: Record<string, string>,
  gravados: Record<string, string | null>,
): { campo: string; enviado: string; gravado: string | null }[] {
  const norm = (v: string | null) => String(v ?? "").trim().toUpperCase();
  return Object.entries(enviados)
    .filter(([k, v]) => {
      const g = gravados[k];
      const num = /^\d+(\.\d+)?$/;
      if (num.test(v) && g != null && num.test(String(g).trim())) {
        return Number(v) !== Number(g);
      }
      return norm(v) !== norm(g ?? null);
    })
    .map(([campo, enviado]) => ({ campo, enviado, gravado: gravados[campo] ?? null }));
}
