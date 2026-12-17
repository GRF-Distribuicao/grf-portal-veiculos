// Consulta diária dos veículos no Sankhya (parte 1: só consulta e marca) e
// cadastro de um veículo por vez (parte 2, modo "cadastrar").
//
// POST com o header x-sync-token (segredo SANKHYA_SYNC_TOKEN). Corpo:
//   { "modo": "ping" | "simular" | "aplicar", "origem": "manual" | "agendada" }
//   { "modo": "inspecionar", "placa": "ABC1D23" }
//   { "modo": "inspecionar_cidade", "codcid": 3335 }
//   { "modo": "atualizar_cidades" }
//   { "modo": "valores_combustivel" }
// - ping:    testa se o Sankhya responde e se os segredos existem.
// - inspecionar: só leitura. Devolve todos os campos do registro de UM veículo
//            que já existe no Sankhya (procurado pela placa na última leitura
//            diária), para conhecer os nomes e o formato dos campos. Não grava
//            nada em lugar nenhum (nem no Sankhya, nem no portal, nem no log).
// - inspecionar_cidade: só leitura. Devolve todos os campos de UMA cidade do
//            Sankhya pelo código (CODCID), para conhecer o cadastro de cidades.
//            Não grava nada.
// - atualizar_cidades: LÊ as cidades do Sankhya e copia para a tabela do
//            portal sankhya_cidade (busca da cidade na aba Integração). Não
//            grava nada no Sankhya e não mexe em veículos.
// - valores_combustivel: só leitura. Lista os códigos de combustível já
//            usados nos veículos do Sankhya, com placas de exemplo e o
//            combustível que o portal tem para elas. Não grava nada.
//   { "modo": "completar", "placa": "ABC1D23", "enviar": false | true }
// - completar: para um veículo que o PORTAL já cadastrou no Sankhya (fila
//            CADASTRADO), preenche lá só os campos complementares (medidas,
//            pallets e parceiro ANTT) que estiverem VAZIOS no Sankhya. Nunca
//            sobrescreve um valor existente e não muda nada no portal.
//            enviar=false (padrão) só mostra o que seria preenchido.
//   { "modo": "cadastrar", "placa": "ABC1D23", "enviar": false | true }
// - cadastrar: UM veículo que recebeu o OK na aba Integração.
//            enviar=false (padrão): só mostra o que seria enviado e confere a
//            placa no Sankhya. Não grava nada.
//            enviar=true: trava a fila (ENVIANDO), confere de novo a placa no
//            Sankhya, cadastra (CRUDServiceProvider.saveRecord), relê o que
//            ficou gravado e, só no portal, marca sankhya_registered = true.
//            Nunca grava em vehicle_registrations nem em outro campo de
//            vehicles. O código do Sankhya fica só na fila.
// - simular: lê os veículos do Sankhya, grava a leitura e o resultado, e NÃO
//            muda nenhum veículo do portal (padrão).
// - aplicar: igual, e marca sankhya_registered = true nos veículos do portal
//            cuja placa existe ATIVA no Sankhya. Nunca desmarca.
// Só os modos cadastrar e completar (com enviar=true) gravam no Sankhya.
//
// Segredos: SANKHYA_USER, SANKHYA_PASS, SANKHYA_SYNC_TOKEN (e opcional
// SANKHYA_URL). Separados dos da Central de Devoluções.
import postgres from "npm:postgres@3.4.5";
import { matchVehicles, plateKey, type PortalVehicle, type SankhyaVehicle } from "./matching.ts";
import {
  complementaresVazios, CAMPOS_COMPLEMENTARES, divergencias, juntarComplemento, montarCadastro, type VeiculoPortal,
} from "./cadastro.ts";

const BASE_URL = Deno.env.get("SANKHYA_URL") ?? "http://sankhya.grfdistribuicao.com.br:60022";
const LIMITE_MS = 140_000;
const ENTIDADE = "Veiculo";
const CAMPOS = "CODVEICULO,PLACA,CODPARC,ATIVO";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

// ---------- Sankhya (mesmo jeito da Central de Devoluções, só leitura) ----------
async function sankhya(servico: string, body: unknown, sessao?: string) {
  let url = `${BASE_URL}/mge/service.sbr?serviceName=${servico}&outputType=json`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sessao) {
    url += `&mgeSession=${sessao}`;
    headers.Cookie = `JSESSIONID=${sessao}`;
  }
  const resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const bytes = new Uint8Array(await resp.arrayBuffer());
  let texto: string;
  try { texto = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { texto = new TextDecoder("windows-1252").decode(bytes); }
  try { return JSON.parse(texto); }
  catch { throw new Error(`Resposta inválida do Sankhya (${resp.status}): ${texto.slice(0, 300)}`); }
}

async function login(): Promise<string> {
  const user = Deno.env.get("SANKHYA_USER");
  const pass = Deno.env.get("SANKHYA_PASS");
  if (!user || !pass) throw new Error("Cadastre os segredos SANKHYA_USER e SANKHYA_PASS na Edge Function.");
  const j = await sankhya("MobileLoginSP.login", {
    serviceName: "MobileLoginSP.login",
    requestBody: { NOMUSU: { $: user }, INTERNO: { $: pass }, KEEPCONNECTED: { $: "S" } },
  });
  if (j.status !== "1") throw new Error("Login no Sankhya falhou: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 300)));
  return j.responseBody.jsessionid.$;
}

async function logout(sessao: string) {
  try { await sankhya("MobileLoginSP.logout", { serviceName: "MobileLoginSP.logout", status: "1" }, sessao); } catch { /* ignora */ }
}

async function carregarPagina(sessao: string, pagina: number) {
  const j = await sankhya("CRUDServiceProvider.loadRecords", {
    serviceName: "CRUDServiceProvider.loadRecords",
    requestBody: {
      dataSet: {
        rootEntity: ENTIDADE,
        includePresentationFields: "N",
        offsetPage: String(pagina),
        orderByExpression: "this.CODVEICULO",
        criteria: { expression: { $: "1 = 1" } },
        entity: { fieldset: { list: CAMPOS } },
      },
    },
  }, sessao);
  if (j.status !== "1") throw new Error("Erro na consulta de veículos no Sankhya: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 300)));
  const ents = j.responseBody?.entities;
  if (!ents || !ents.entity) return { linhas: [] as Record<string, string>[], temMais: false };
  let meta = ents.metadata.fields.field;
  if (!Array.isArray(meta)) meta = [meta];
  const nomes: string[] = meta.map((f: any) => f.name);
  let lista = ents.entity;
  if (!Array.isArray(lista)) lista = [lista];
  const linhas = lista.map((e: any) => {
    const o: Record<string, string> = {};
    nomes.forEach((n, i) => {
      const v = e["f" + i];
      o[n] = v && v.$ !== undefined ? String(v.$) : "";
    });
    return o;
  });
  return { linhas, temMais: String(ents.hasMoreResult) === "true" };
}

async function lerVeiculosSankhya(inicio: number): Promise<SankhyaVehicle[]> {
  const sessao = await login();
  try {
    const todos: SankhyaVehicle[] = [];
    for (let pagina = 0; ; pagina++) {
      if (Date.now() - inicio > LIMITE_MS) throw new Error(`Tempo esgotado lendo o Sankhya (página ${pagina}).`);
      const { linhas, temMais } = await carregarPagina(sessao, pagina);
      for (const l of linhas) {
        const cod = Number.parseInt(l.CODVEICULO, 10);
        if (!Number.isFinite(cod)) continue;
        const parc = Number.parseInt(l.CODPARC, 10);
        todos.push({ codveiculo: cod, plate: l.PLACA ?? "", codparc: Number.isFinite(parc) ? parc : null, ativo: l.ATIVO ?? "" });
      }
      if (!temMais || !linhas.length) break;
    }
    return todos;
  } finally {
    await logout(sessao);
  }
}

// ---------- Inspecionar (só leitura, um veículo) ----------
// Lê todos os campos ("*") de um único registro, pelo CODVEICULO. Nada é gravado.
async function inspecionar(placaInformada: unknown) {
  const chave = plateKey(String(placaInformada ?? ""));
  if (!/^[A-Z0-9]{7}$/.test(chave)) return json({ erro: "Informe a placa com 7 letras/números." }, 400);

  // Procura na última leitura diária (tabela do portal, só leitura).
  const achados = await sql`select codveiculo, plate, ativo from public.sankhya_vehicle_snapshot
    where plate_key = ${chave} order by codveiculo`;
  if (!achados.length) return json({ erro: `Placa ${chave} não está na última leitura do Sankhya.` }, 404);
  const codveiculo = Number(achados[0].codveiculo);
  if (!Number.isSafeInteger(codveiculo)) return json({ erro: "CODVEICULO inválido na leitura." }, 500);

  const sessao = await login();
  try {
    const j = await sankhya("CRUDServiceProvider.loadRecords", {
      serviceName: "CRUDServiceProvider.loadRecords",
      requestBody: {
        dataSet: {
          rootEntity: ENTIDADE,
          includePresentationFields: "N",
          offsetPage: "0",
          criteria: { expression: { $: `this.CODVEICULO = ${codveiculo}` } },
          entity: { fieldset: { list: "*" } },
        },
      },
    }, sessao);
    if (j.status !== "1") {
      return json({ erro: "O Sankhya recusou a leitura: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 300)) }, 502);
    }
    const ents = j.responseBody?.entities;
    if (!ents || !ents.entity) return json({ erro: `O Sankhya não devolveu o veículo ${codveiculo}.` }, 404);
    let meta = ents.metadata.fields.field;
    if (!Array.isArray(meta)) meta = [meta];
    const nomes: string[] = meta.map((f: any) => f.name);
    const e = Array.isArray(ents.entity) ? ents.entity[0] : ents.entity;
    const campos: Record<string, string | null> = {};
    nomes.forEach((n, i) => {
      const v = e["f" + i];
      campos[n] = v && v.$ !== undefined ? String(v.$) : null;
    });
    return json({
      placa: chave,
      codveiculo,
      registros_com_essa_placa: achados.length,
      total_de_campos: nomes.length,
      campos,
    });
  } finally {
    await logout(sessao);
  }
}

// ---------- Inspecionar cidade (só leitura, uma cidade) ----------
// Lê todos os campos ("*") de uma única cidade, pelo CODCID. Nada é gravado.
async function inspecionarCidade(codigoInformado: unknown) {
  const codcid = Number(codigoInformado);
  if (!Number.isSafeInteger(codcid) || codcid <= 0) return json({ erro: "Informe o codcid (número inteiro)." }, 400);

  const sessao = await login();
  try {
    const j = await sankhya("CRUDServiceProvider.loadRecords", {
      serviceName: "CRUDServiceProvider.loadRecords",
      requestBody: {
        dataSet: {
          rootEntity: "Cidade",
          includePresentationFields: "S",
          offsetPage: "0",
          criteria: { expression: { $: `this.CODCID = ${codcid}` } },
          entity: { fieldset: { list: "*" } },
        },
      },
    }, sessao);
    if (j.status !== "1") {
      return json({ erro: "O Sankhya recusou a leitura: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 300)) }, 502);
    }
    const ents = j.responseBody?.entities;
    if (!ents || !ents.entity) return json({ erro: `O Sankhya não devolveu a cidade ${codcid}.` }, 404);
    let meta = ents.metadata.fields.field;
    if (!Array.isArray(meta)) meta = [meta];
    const nomes: string[] = meta.map((f: any) => f.name);
    const e = Array.isArray(ents.entity) ? ents.entity[0] : ents.entity;
    const campos: Record<string, string | null> = {};
    nomes.forEach((n, i) => {
      const v = e["f" + i];
      campos[n] = v && v.$ !== undefined ? String(v.$) : null;
    });
    return json({ codcid, total_de_campos: nomes.length, campos });
  } finally {
    await logout(sessao);
  }
}

// ---------- Leitura paginada genérica (só leitura) ----------
async function carregarTodos(sessao: string, entidade: string, campos: string, ordem: string, inicio: number) {
  const todos: Record<string, string>[] = [];
  for (let pagina = 0; ; pagina++) {
    if (Date.now() - inicio > LIMITE_MS) throw new Error(`Tempo esgotado lendo ${entidade} no Sankhya (página ${pagina}).`);
    const j = await sankhya("CRUDServiceProvider.loadRecords", {
      serviceName: "CRUDServiceProvider.loadRecords",
      requestBody: {
        dataSet: {
          rootEntity: entidade,
          includePresentationFields: "N",
          offsetPage: String(pagina),
          orderByExpression: ordem,
          criteria: { expression: { $: "1 = 1" } },
          entity: { fieldset: { list: campos } },
        },
      },
    }, sessao);
    if (j.status !== "1") throw new Error(`Erro lendo ${entidade} no Sankhya: ` + (j.statusMessage ?? JSON.stringify(j).slice(0, 300)));
    const ents = j.responseBody?.entities;
    if (!ents || !ents.entity) break;
    let meta = ents.metadata.fields.field;
    if (!Array.isArray(meta)) meta = [meta];
    const nomes: string[] = meta.map((f: any) => f.name);
    const lista = Array.isArray(ents.entity) ? ents.entity : [ents.entity];
    for (const e of lista) {
      const o: Record<string, string> = {};
      nomes.forEach((n, i) => { const v = e["f" + i]; o[n] = v && v.$ !== undefined ? String(v.$) : ""; });
      todos.push(o);
    }
    if (String(ents.hasMoreResult) !== "true" || !lista.length) break;
  }
  return todos;
}

// ---------- Atualizar cidades (lê o Sankhya, grava só sankhya_cidade) ----------
async function atualizarCidades() {
  const inicio = Date.now();
  const sessao = await login();
  let linhas: Record<string, string>[];
  try {
    linhas = await carregarTodos(sessao, "Cidade", "CODCID,NOMECID,UFNOMECID,CODMUNFIS", "this.CODCID", inicio);
  } finally {
    await logout(sessao);
  }
  const cidades = linhas
    .map((l) => {
      const codcid = Number.parseInt(l.CODCID, 10);
      const uf = /\s-\s([A-Z]{2})\s*$/.exec(String(l.UFNOMECID ?? ""))?.[1] ?? null;
      return { codcid, nome: String(l.NOMECID ?? "").trim(), uf, codmunfis: String(l.CODMUNFIS ?? "").trim() || null };
    })
    .filter((c) => Number.isSafeInteger(c.codcid) && c.codcid > 0 && c.nome);
  if (!cidades.length) return json({ erro: "O Sankhya não devolveu nenhuma cidade; nada foi alterado." }, 502);
  // Só insere/atualiza; nunca apaga (o complemento pode apontar para uma cidade).
  await sql.begin(async (tx: any) => {
    for (let i = 0; i < cidades.length; i += 500) {
      await tx`insert into public.sankhya_cidade ${tx(cidades.slice(i, i + 500), "codcid", "nome", "uf", "codmunfis")}
        on conflict (codcid) do update set nome = excluded.nome, uf = excluded.uf,
          codmunfis = excluded.codmunfis, updated_at = now()`;
    }
  });
  return json({ cidades_lidas: linhas.length, cidades_gravadas: cidades.length, sem_uf: cidades.filter((c) => !c.uf).length, ms: Date.now() - inicio });
}

// ---------- Valores de combustível em uso (só leitura) ----------
async function valoresCombustivel() {
  const inicio = Date.now();
  const sessao = await login();
  let linhas: Record<string, string>[];
  try {
    linhas = await carregarTodos(sessao, ENTIDADE, "CODVEICULO,PLACA,COMBUSTIVEL,ATIVO", "this.CODVEICULO", inicio);
  } finally {
    await logout(sessao);
  }
  const portal = await sql`select plate, fuel from public.vehicles where fuel is not null and trim(fuel) <> ''`;
  const fuelByPlate = new Map<string, string>(portal.map((r: any) => [plateKey(r.plate), String(r.fuel).trim().toUpperCase()]));
  const porCodigo = new Map<string, { veiculos: number; ativos: number; exemplos: string[]; combustivel_no_portal: Record<string, number> }>();
  for (const l of linhas) {
    const codigo = String(l.COMBUSTIVEL ?? "").trim() || "(vazio)";
    const g = porCodigo.get(codigo) ?? { veiculos: 0, ativos: 0, exemplos: [], combustivel_no_portal: {} };
    g.veiculos++;
    if (String(l.ATIVO ?? "").trim().toUpperCase() === "S") g.ativos++;
    const chave = plateKey(l.PLACA);
    const noPortal = fuelByPlate.get(chave);
    if (noPortal) {
      g.combustivel_no_portal[noPortal] = (g.combustivel_no_portal[noPortal] ?? 0) + 1;
      if (g.exemplos.length < 5) g.exemplos.push(`${chave} (portal: ${noPortal})`);
    }
    porCodigo.set(codigo, g);
  }
  return json({
    veiculos_lidos: linhas.length,
    codigos: Object.fromEntries([...porCodigo.entries()].sort((a, b) => b[1].veiculos - a[1].veiculos)),
    ms: Date.now() - inicio,
  });
}

// ---------- Cadastrar (parte 2: um veículo por vez) ----------
const TRAVA_VENCIDA_MIN = 10; // igual ao intervalo da trava no SQL abaixo

// Procura a placa no Sankhya agora (ativos e inativos), além da leitura diária.
type PlacaSankhya = { codveiculo: number; ativo: string };
async function placaNoSankhya(sessao: string, chave: string): Promise<PlacaSankhya[]> {
  // chave já validada como 7 letras/números: seguro dentro da expressão.
  const comHifen = `${chave.slice(0, 3)}-${chave.slice(3)}`;
  const j = await sankhya("CRUDServiceProvider.loadRecords", {
    serviceName: "CRUDServiceProvider.loadRecords",
    requestBody: {
      dataSet: {
        rootEntity: ENTIDADE,
        includePresentationFields: "N",
        offsetPage: "0",
        criteria: { expression: { $: `this.PLACA IN ('${chave}', '${comHifen}')` } },
        entity: { fieldset: { list: CAMPOS } },
      },
    },
  }, sessao);
  if (j.status !== "1") throw new Error("Erro ao conferir a placa no Sankhya: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 300)));
  const ents = j.responseBody?.entities;
  if (!ents || !ents.entity) return [];
  let meta = ents.metadata.fields.field;
  if (!Array.isArray(meta)) meta = [meta];
  const nomes: string[] = meta.map((f: any) => f.name);
  const lista = Array.isArray(ents.entity) ? ents.entity : [ents.entity];
  return lista.map((e: any) => {
    const o: Record<string, string> = {};
    nomes.forEach((n, i) => { const v = e["f" + i]; o[n] = v && v.$ !== undefined ? String(v.$) : ""; });
    return { codveiculo: Number.parseInt(o.CODVEICULO, 10), ativo: String(o.ATIVO ?? "").trim().toUpperCase() };
  });
}

async function lerRegistro(sessao: string, codveiculo: number, lista: string) {
  const j = await sankhya("CRUDServiceProvider.loadRecords", {
    serviceName: "CRUDServiceProvider.loadRecords",
    requestBody: {
      dataSet: {
        rootEntity: ENTIDADE,
        includePresentationFields: "N",
        offsetPage: "0",
        criteria: { expression: { $: `this.CODVEICULO = ${codveiculo}` } },
        entity: { fieldset: { list: lista } },
      },
    },
  }, sessao);
  if (j.status !== "1") return null;
  const ents = j.responseBody?.entities;
  if (!ents || !ents.entity) return null;
  let meta = ents.metadata.fields.field;
  if (!Array.isArray(meta)) meta = [meta];
  const nomes: string[] = meta.map((f: any) => f.name);
  const e = Array.isArray(ents.entity) ? ents.entity[0] : ents.entity;
  const o: Record<string, string | null> = {};
  nomes.forEach((n, i) => { const v = e["f" + i]; o[n] = v && v.$ !== undefined ? String(v.$) : null; });
  return o;
}

async function salvarNoSankhya(sessao: string, campos: Record<string, string>) {
  const localFields: Record<string, { $: string }> = {};
  for (const [k, v] of Object.entries(campos)) localFields[k] = { $: v };
  const j = await sankhya("CRUDServiceProvider.saveRecord", {
    serviceName: "CRUDServiceProvider.saveRecord",
    requestBody: {
      dataSet: {
        rootEntity: ENTIDADE,
        includePresentationFields: "N",
        dataRow: { localFields },
        entity: { fieldset: { list: "CODVEICULO,PLACA" } },
      },
    },
  }, sessao);
  if (j.status !== "1") throw new Error("O Sankhya recusou o cadastro: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 500)));
  const ents = j.responseBody?.entities;
  const e = ents?.entity ? (Array.isArray(ents.entity) ? ents.entity[0] : ents.entity) : null;
  let meta = ents?.metadata?.fields?.field ?? [];
  if (!Array.isArray(meta)) meta = [meta];
  const idx = meta.findIndex((f: any) => f.name === "CODVEICULO");
  const bruto = e && idx >= 0 ? e["f" + idx]?.$ : undefined;
  const cod = Number.parseInt(String(bruto ?? ""), 10);
  return Number.isSafeInteger(cod) && cod > 0 ? cod : null;
}

async function cadastrar(placaInformada: unknown, enviar: boolean) {
  const chave = plateKey(String(placaInformada ?? ""));
  if (!/^[A-Z0-9]{7}$/.test(chave)) return json({ erro: "Informe a placa com 7 letras/números." }, 400);

  // 1) Portal: SÓ LEITURA. Veículo, visão de integração, complemento e fila.
  const linhas = await sql`
    select v.id, v.plate, v.brand_model, v.renavam, v.chassis, v.manufacture_year, v.model_year,
           v.tare_kg, v.lotacao_kg, v.rntrc, v.color, v.engine_number,
           v.body_height_m, v.body_width_m, v.body_length_m, v.pallets,
           v.completion_status, v.sankhya_registered,
           vi.sankhya_tipo_rodado, vi.sankhya_tipo_carroceria, vi.sankhya_codparc,
           c.tipo_rodado, c.tipo_carroceria, c.ano_fabricacao, c.ano_modelo, c.codcid, c.combustivel,
           q.status as fila_status, q.updated_at as fila_atualizada
      from public.vehicles v
      join public.sankhya_integration_queue q on q.vehicle_id = v.id
      left join public.vw_integracao_veiculos vi on vi.vehicle_id = v.id
      left join public.sankhya_vehicle_complement c on c.vehicle_id = v.id
     where upper(regexp_replace(v.plate, '[^A-Za-z0-9]', '', 'g')) = ${chave}`;
  if (!linhas.length) return json({ erro: `Placa ${chave} não está na fila (sem OK na aba Integração).` }, 404);
  if (linhas.length > 1) return json({ erro: `Placa ${chave} aparece mais de uma vez no portal; nada foi enviado.` }, 409);
  const r: any = linhas[0];
  const vehicleId: string = r.id;

  if (r.completion_status !== "COMPLETO") return json({ erro: "O veículo não está COMPLETO no portal; nada foi enviado." }, 409);
  if (r.sankhya_registered === true) return json({ erro: "O portal já marca este veículo como cadastrado no Sankhya; nada foi enviado." }, 409);
  const travaVencida = r.fila_status === "ENVIANDO" &&
    Date.now() - new Date(r.fila_atualizada).getTime() > TRAVA_VENCIDA_MIN * 60_000;
  if (!["AGUARDANDO_ENVIO", "ERRO"].includes(r.fila_status) && !travaVencida) {
    return json({ erro: `Na fila com status ${r.fila_status}; nada foi enviado.` }, 409);
  }

  const portal: VeiculoPortal = {
    plate: r.plate, brand_model: r.brand_model, renavam: r.renavam, chassis: r.chassis,
    manufacture_year: r.manufacture_year, model_year: r.model_year,
    sankhya_tipo_rodado: r.sankhya_tipo_rodado, sankhya_tipo_carroceria: r.sankhya_tipo_carroceria,
    sankhya_codparc: r.sankhya_codparc, tare_kg: r.tare_kg, lotacao_kg: r.lotacao_kg,
    rntrc: r.rntrc, color: r.color, engine_number: r.engine_number,
    // O portal não tem os códigos do Sankhya: cidade e combustível vêm só do complemento.
    sankhya_codcid: null, sankhya_combustivel: null,
    body_height_m: r.body_height_m, body_width_m: r.body_width_m, body_length_m: r.body_length_m,
    pallets: r.pallets,
  };
  const complemento = r.tipo_rodado || r.tipo_carroceria || r.ano_fabricacao || r.ano_modelo || r.codcid || r.combustivel
    ? {
        tipo_rodado: r.tipo_rodado, tipo_carroceria: r.tipo_carroceria, ano_fabricacao: r.ano_fabricacao,
        ano_modelo: r.ano_modelo, codcid: r.codcid, combustivel: r.combustivel,
      }
    : null;
  const { dados, doComplemento } = juntarComplemento(portal, complemento);
  const { campos, faltando, avisos } = montarCadastro(dados);
  if (faltando.length) return json({ placa: chave, erro: "Faltam dados; nada foi enviado.", faltando, campos }, 422);

  // 2) Leitura diária (portal) + Sankhya agora.
  const naLeitura = await sql`select codveiculo, ativo from public.sankhya_vehicle_snapshot where plate_key = ${chave}`;
  const sessao = await login();
  try {
    let noSankhya = await placaNoSankhya(sessao, chave);

    if (!enviar) {
      return json({
        simulacao: true, placa: chave, nada_foi_gravado: true,
        ja_existe_no_sankhya: noSankhya, na_leitura_diaria: naLeitura,
        campos_que_seriam_enviados: campos, vindos_do_complemento: doComplemento, avisos,
      });
    }

    // 3) Trava: só um envio por veículo.
    const travado = await sql`update public.sankhya_integration_queue
         set status = 'ENVIANDO', message = null, updated_at = now()
       where vehicle_id = ${vehicleId}
         and (status in ('AGUARDANDO_ENVIO', 'ERRO')
              or (status = 'ENVIANDO' and updated_at < now() - interval '10 minutes'))
       returning vehicle_id`;
    if (!travado.length) return json({ erro: "Outro envio deste veículo está em andamento; nada foi enviado." }, 409);

    const erroNaFila = async (msg: string) => {
      await sql`update public.sankhya_integration_queue set status = 'ERRO', message = ${msg}, updated_at = now()
        where vehicle_id = ${vehicleId} and status = 'ENVIANDO'`;
    };

    try {
      // 4) Confere de novo, já com a trava.
      noSankhya = await placaNoSankhya(sessao, chave);
      const ativo = noSankhya.find((s) => s.ativo === "S" && Number.isSafeInteger(s.codveiculo));
      if (ativo) {
        // Mesma regra da consulta diária: placa idêntica ativa no Sankhya -> true.
        await sql.begin(async (tx: any) => {
          await tx`update public.vehicles set sankhya_registered = true
            where id = ${vehicleId} and sankhya_registered = false`;
          await tx`update public.sankhya_integration_queue
            set status = 'JA_EXISTIA', codveiculo_sankhya = ${ativo.codveiculo},
                message = ${"Placa já cadastrada no Sankhya; nada foi enviado."}, updated_at = now()
            where vehicle_id = ${vehicleId}`;
        });
        return json({ placa: chave, resultado: "JA_EXISTIA", codveiculo: ativo.codveiculo, nada_foi_enviado: true });
      }
      if (noSankhya.length || naLeitura.length) {
        const msg = "A placa existe no Sankhya (inativa ou na leitura diária); confira lá antes de enviar.";
        await erroNaFila(msg);
        return json({ placa: chave, resultado: "ERRO", erro: msg, no_sankhya: noSankhya, na_leitura_diaria: naLeitura }, 409);
      }

      // 5) Cadastra.
      let codveiculo = await salvarNoSankhya(sessao, campos);
      if (!codveiculo) {
        const depois = await placaNoSankhya(sessao, chave);
        codveiculo = depois.find((s) => Number.isSafeInteger(s.codveiculo))?.codveiculo ?? null;
      }
      if (!codveiculo) throw new Error("O Sankhya respondeu OK, mas o veículo não foi encontrado depois; confira lá.");

      // 6) Relê o que ficou gravado.
      const gravado = await lerRegistro(sessao, codveiculo, Object.keys(campos).join(","));
      const diferencas = gravado ? divergencias(campos, gravado) : null;

      // 7) Portal: só a marca true. Fila: CADASTRADO + o que foi enviado.
      const msg = diferencas && diferencas.length
        ? `Cadastrado; conferir no Sankhya: ${diferencas.map((d) => d.campo).join(", ")}.`
        : "Cadastrado pelo portal.";
      await sql.begin(async (tx: any) => {
        await tx`update public.vehicles set sankhya_registered = true
          where id = ${vehicleId} and sankhya_registered = false`;
        await tx`update public.sankhya_integration_queue
          set status = 'CADASTRADO', codveiculo_sankhya = ${codveiculo}, message = ${msg},
              sent_at = now(), sent_payload = ${sql.json(campos)}, updated_at = now()
          where vehicle_id = ${vehicleId}`;
      });
      return json({
        placa: chave, resultado: "CADASTRADO", codveiculo, campos_enviados: campos,
        conferencia: gravado ? { divergencias: diferencas } : "não foi possível reler o registro",
        vindos_do_complemento: doComplemento, avisos,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await erroNaFila(msg.slice(0, 500));
      return json({ placa: chave, resultado: "ERRO", erro: msg }, 502);
    }
  } finally {
    await logout(sessao);
  }
}

// ---------- Completar (campos complementares de um veículo já cadastrado) ----------
async function completar(placaInformada: unknown, enviar: boolean) {
  const chave = plateKey(String(placaInformada ?? ""));
  if (!/^[A-Z0-9]{7}$/.test(chave)) return json({ erro: "Informe a placa com 7 letras/números." }, 400);

  // Portal: SÓ LEITURA. Só veículo que o PORTAL cadastrou (fila CADASTRADO).
  const linhas = await sql`
    select v.id, v.plate, v.body_height_m, v.body_width_m, v.body_length_m, v.pallets,
           vi.sankhya_codparc, q.status as fila_status, q.codveiculo_sankhya
      from public.vehicles v
      join public.sankhya_integration_queue q on q.vehicle_id = v.id
      left join public.vw_integracao_veiculos vi on vi.vehicle_id = v.id
     where upper(regexp_replace(v.plate, '[^A-Za-z0-9]', '', 'g')) = ${chave}`;
  if (linhas.length !== 1) return json({ erro: `Placa ${chave} não encontrada (uma vez) na fila; nada foi enviado.` }, 404);
  const r: any = linhas[0];
  const codveiculo = Number(r.codveiculo_sankhya);
  if (r.fila_status !== "CADASTRADO" || !Number.isSafeInteger(codveiculo) || codveiculo <= 0) {
    return json({ erro: "Só completa veículo cadastrado pelo portal (fila CADASTRADO); nada foi enviado." }, 409);
  }

  // Só os complementares do portal (os demais campos não são usados aqui).
  const { campos } = montarCadastro({
    plate: r.plate, brand_model: null, renavam: null, chassis: null, manufacture_year: null, model_year: null,
    sankhya_tipo_rodado: null, sankhya_tipo_carroceria: null, sankhya_codparc: r.sankhya_codparc,
    tare_kg: null, lotacao_kg: null, rntrc: null, color: null, engine_number: null,
    sankhya_codcid: null, sankhya_combustivel: null,
    body_height_m: r.body_height_m, body_width_m: r.body_width_m, body_length_m: r.body_length_m, pallets: r.pallets,
  });

  const sessao = await login();
  try {
    const lista = ["CODVEICULO", "PLACA", ...CAMPOS_COMPLEMENTARES].join(",");
    const antes = await lerRegistro(sessao, codveiculo, lista);
    if (!antes) return json({ erro: `O Sankhya não devolveu o veículo ${codveiculo}; nada foi enviado.` }, 502);
    if (plateKey(antes.PLACA) !== chave) {
      return json({ erro: `O código ${codveiculo} no Sankhya não é da placa ${chave}; nada foi enviado.` }, 409);
    }
    const aEnviar = complementaresVazios(campos, antes);
    const noSankhya = Object.fromEntries(CAMPOS_COMPLEMENTARES.map((k) => [k, antes[k] ?? null]));
    if (!Object.keys(aEnviar).length) {
      return json({ placa: chave, codveiculo, nada_a_completar: true, no_sankhya: noSankhya });
    }
    if (!enviar) {
      return json({ simulacao: true, placa: chave, codveiculo, nada_foi_gravado: true, no_sankhya: noSankhya, seriam_preenchidos: aEnviar });
    }

    // Atualiza SÓ os campos vazios, pela chave CODVEICULO.
    const localFields: Record<string, { $: string }> = {};
    for (const [k, v] of Object.entries(aEnviar)) localFields[k] = { $: v };
    const j = await sankhya("CRUDServiceProvider.saveRecord", {
      serviceName: "CRUDServiceProvider.saveRecord",
      requestBody: {
        dataSet: {
          rootEntity: ENTIDADE,
          includePresentationFields: "N",
          dataRow: { localFields, key: { CODVEICULO: { $: String(codveiculo) } } },
          entity: { fieldset: { list: "CODVEICULO,PLACA" } },
        },
      },
    }, sessao);
    if (j.status !== "1") {
      return json({ placa: chave, resultado: "ERRO", erro: "O Sankhya recusou: " + (j.statusMessage ?? JSON.stringify(j).slice(0, 500)) }, 502);
    }
    const depois = await lerRegistro(sessao, codveiculo, lista);
    const diferencas = depois ? divergencias(aEnviar, depois) : null;
    // Portal: nada muda em vehicles. Fila: só o registro do que foi completado.
    await sql`update public.sankhya_integration_queue
      set sent_payload = coalesce(sent_payload, '{}'::jsonb) || ${sql.json(aEnviar)},
          message = ${`Completado pelo portal: ${Object.keys(aEnviar).join(", ")}.`}, updated_at = now()
      where vehicle_id = ${r.id} and status = 'CADASTRADO'`;
    return json({
      placa: chave, resultado: "COMPLETADO", codveiculo, preenchidos: aEnviar,
      conferencia: depois ? { divergencias: diferencas } : "não foi possível reler o registro",
    });
  } finally {
    await logout(sessao);
  }
}

// ---------- Execução ----------
async function executar(modo: "simular" | "aplicar", origem: string) {
  const emCurso = await sql`select id from public.sankhya_vehicle_sync_runs
    where status = 'executando' and started_at > now() - interval '5 minutes'`;
  if (emCurso.length) return json({ erro: "Já existe uma consulta em andamento", id: emCurso[0].id }, 409);

  const [run] = await sql`insert into public.sankhya_vehicle_sync_runs (mode, origin)
    values (${modo}, ${origem}) returning id`;
  const inicio = Date.now();
  try {
    const sankhyaRows = await lerVeiculosSankhya(inicio);
    if (!sankhyaRows.length) throw new Error("O Sankhya não devolveu nenhum veículo; nada foi alterado.");

    const portalRows = await sql`
      select v.id, v.plate, v.sankhya_registered, c.sankhya_codparc
        from public.vehicles v
        left join public.transporter_vehicle_links l on l.vehicle_id = v.id and l.active
        left join public.transporter_companies c on c.id = l.transporter_company_id`;
    const portal: PortalVehicle[] = portalRows.map((r: any) => ({
      id: r.id, plate: r.plate, sankhyaRegistered: r.sankhya_registered === true, codparc: r.sankhya_codparc ?? null,
    }));
    const resultado = matchVehicles(portal, sankhyaRows);

    let marcados: string[] = [];
    await sql.begin(async (tx: any) => {
      await tx`delete from public.sankhya_vehicle_snapshot`;
      const linhas = sankhyaRows.map((s) => ({
        codveiculo: s.codveiculo, plate: s.plate, plate_key: plateKey(s.plate), codparc: s.codparc, ativo: s.ativo,
      }));
      for (let i = 0; i < linhas.length; i += 500) {
        await tx`insert into public.sankhya_vehicle_snapshot ${tx(linhas.slice(i, i + 500))}
          on conflict (codveiculo) do nothing`;
      }

      if (modo === "aplicar" && resultado.toMark.length) {
        const ids = resultado.toMark.map((m) => m.vehicleId);
        // Só de false para true; nunca o contrário. Não mexe em transporter_name,
        // então o gatilho trg_sync_vehicle_transporter_company não dispara.
        const atualizados = await tx`update public.vehicles set sankhya_registered = true
          where id = any(${ids}::uuid[]) and sankhya_registered = false returning id`;
        marcados = atualizados.map((r: any) => r.id);
        for (const m of resultado.toMark) {
          await tx`update public.sankhya_integration_queue
            set status = 'JA_EXISTIA', codveiculo_sankhya = ${m.codveiculo},
                message = ${"Placa já cadastrada no Sankhya (consulta diária)."}, updated_at = now()
            where vehicle_id = ${m.vehicleId}`;
        }
      }
    });

    const details = {
      ja_existem: resultado.toMark,
      inativos_no_sankhya: resultado.inactive,
      nao_encontrados: resultado.notFound,
      marcados_sem_sankhya: resultado.markedButMissing,
    };
    await sql`update public.sankhya_vehicle_sync_runs set status = 'ok', finished_at = now(),
      read_count = ${sankhyaRows.length}, found_count = ${resultado.toMark.length},
      marked_count = ${marcados.length}, marked_vehicle_ids = ${marcados}::uuid[],
      details = ${sql.json(details)} where id = ${run.id}`;

    return json({
      execucao: run.id, modo, lidos_no_sankhya: sankhyaRows.length,
      ja_existem: resultado.toMark.length, marcados: marcados.length,
      inativos_no_sankhya: resultado.inactive.length, nao_encontrados: resultado.notFound.length,
      marcados_sem_sankhya: resultado.markedButMissing.length, ms: Date.now() - inicio,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await sql`update public.sankhya_vehicle_sync_runs set status = 'erro', finished_at = now(), error = ${msg}
      where id = ${run.id}`;
    return json({ execucao: run.id, erro: msg }, 500);
  }
}

async function tratar(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ erro: "Use POST" }, 405);
  const esperado = Deno.env.get("SANKHYA_SYNC_TOKEN") ?? "";
  const token = req.headers.get("x-sync-token") ?? "";
  if (!esperado || token !== esperado) return json({ erro: "Token inválido" }, 401);

  const corpo = await req.json().catch(() => ({}));
  const origem = corpo.origem === "agendada" ? "agendada" : "manual";
  if (corpo.modo === "ping") {
    const t0 = Date.now();
    try {
      const r = await fetch(`${BASE_URL}/mge/`, { signal: AbortSignal.timeout(20_000) });
      await r.body?.cancel();
      return json({ sankhya_acessivel: true, http: r.status, ms: Date.now() - t0,
        segredos: !!Deno.env.get("SANKHYA_USER") && !!Deno.env.get("SANKHYA_PASS") });
    } catch (e) {
      return json({ sankhya_acessivel: false, erro: String(e), ms: Date.now() - t0 }, 502);
    }
  }
  if (corpo.modo === "inspecionar") return inspecionar(corpo.placa);
  if (corpo.modo === "inspecionar_cidade") return inspecionarCidade(corpo.codcid);
  if (corpo.modo === "atualizar_cidades") return atualizarCidades();
  if (corpo.modo === "valores_combustivel") return valoresCombustivel();
  if (corpo.modo === "cadastrar") return cadastrar(corpo.placa, corpo.enviar === true);
  if (corpo.modo === "completar") return completar(corpo.placa, corpo.enviar === true);
  return executar(corpo.modo === "aplicar" ? "aplicar" : "simular", origem);
}

Deno.serve((req) => tratar(req).catch((e) => json({ erro: e instanceof Error ? e.message : String(e) }, 500)));
