// Consulta diária dos veículos no Sankhya (parte 1: só consulta e marca).
//
// POST com o header x-sync-token (segredo SANKHYA_SYNC_TOKEN). Corpo:
//   { "modo": "ping" | "simular" | "aplicar", "origem": "manual" | "agendada" }
//   { "modo": "inspecionar", "placa": "ABC1D23" }
// - ping:    testa se o Sankhya responde e se os segredos existem.
// - inspecionar: só leitura. Devolve todos os campos do registro de UM veículo
//            que já existe no Sankhya (procurado pela placa na última leitura
//            diária), para conhecer os nomes e o formato dos campos. Não grava
//            nada em lugar nenhum (nem no Sankhya, nem no portal, nem no log).
// - simular: lê os veículos do Sankhya, grava a leitura e o resultado, e NÃO
//            muda nenhum veículo do portal (padrão).
// - aplicar: igual, e marca sankhya_registered = true nos veículos do portal
//            cuja placa existe ATIVA no Sankhya. Nunca desmarca.
// Não cadastra nada no Sankhya: só lê a entidade de veículos.
//
// Segredos: SANKHYA_USER, SANKHYA_PASS, SANKHYA_SYNC_TOKEN (e opcional
// SANKHYA_URL). Separados dos da Central de Devoluções.
import postgres from "npm:postgres@3.4.5";
import { matchVehicles, plateKey, type PortalVehicle, type SankhyaVehicle } from "./matching.ts";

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
  return executar(corpo.modo === "aplicar" ? "aplicar" : "simular", origem);
}

Deno.serve((req) => tratar(req).catch((e) => json({ erro: e instanceof Error ? e.message : String(e) }, 500)));
