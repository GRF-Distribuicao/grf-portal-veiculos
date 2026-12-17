// Exportação da base de Performance de Roteirização (só leitura).
//
// POST com o header x-sync-token (mesmo segredo SANKHYA_SYNC_TOKEN). Corpo:
//   { "de": "2026-11-01", "ate": "2026-11-30" }
// Devolve:
// - registros: as linhas de grf_occupation_records do período, com as mesmas
//   colunas que o painel de ocupação recebe (data_movimento entre de e ate);
// - frota: a capacidade cadastrada no portal, no mesmo formato que o painel
//   usa (loadFleetCapacity em src/lib/grf-occupation-sync.server.ts).
// Serve para gerar a planilha de análise com as MESMAS regras do painel.
//
// Não grava nada em lugar nenhum: só faz SELECT.
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DIAS = 93;

function positivo(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function tratar(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ erro: "Use POST" }, 405);
  const esperado = Deno.env.get("SANKHYA_SYNC_TOKEN") ?? "";
  const token = req.headers.get("x-sync-token") ?? "";
  if (!esperado || token !== esperado) return json({ erro: "Token inválido" }, 401);

  const corpo = await req.json().catch(() => ({}));
  const de = String(corpo.de ?? "");
  const ate = String(corpo.ate ?? "");
  if (!DATA.test(de) || !DATA.test(ate) || de > ate) {
    return json({ erro: "Informe de e ate no formato AAAA-MM-DD (de <= ate)." }, 400);
  }
  const dias = (Date.parse(ate) - Date.parse(de)) / 86_400_000;
  if (!Number.isFinite(dias) || dias > MAX_DIAS) {
    return json({ erro: `Período máximo de ${MAX_DIAS} dias.` }, 400);
  }

  const registros = await sql`
    select rota, id_romaneio, placa, transportadora, data_movimento, id_romaneio_transb,
           placa_transb, transp_transbordo, notas_fiscais, entregas, ponto_apoio, volumes,
           itens, valor, peso_bruto, peso_maximo, perc_ocup_peso, volume_m3, volume_maximo,
           perc_ocup_volume, pallets_inf, pallets_maximo, perc_ocup_pallets
      from public.grf_occupation_records
     where data_movimento between ${de} and ${ate}
     order by data_movimento, id_romaneio`;

  const veiculos = await sql`
    select v.plate, v.lotacao_kg, v.max_capacity_kg, v.pallets, v.brand_model, v.vehicle_type,
           v.transporter_name, c.name as empresa
      from public.vehicles v
      left join public.transporter_vehicle_links l on l.vehicle_id = v.id and l.active
      left join public.transporter_companies c on c.id = l.transporter_company_id
     order by v.plate`;
  const frota: Record<string, unknown> = {};
  for (const r of veiculos as any[]) {
    const placa = String(r.plate ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (placa.length < 6) continue;
    frota[placa] = {
      capKg: positivo(r.lotacao_kg) ?? positivo(r.max_capacity_kg),
      capPaletes: positivo(r.pallets),
      modelo: typeof r.brand_model === "string" && r.brand_model.trim() ? r.brand_model.trim() : null,
      tipoVeic: typeof r.vehicle_type === "string" ? r.vehicle_type : null,
      transportadora: typeof r.transporter_name === "string" ? r.transporter_name : null,
      empresa: r.empresa ?? null,
    };
  }

  return json({ de, ate, total: registros.length, registros, frota });
}

Deno.serve((req) => tratar(req).catch((e) => json({ erro: e instanceof Error ? e.message : String(e) }, 500)));
