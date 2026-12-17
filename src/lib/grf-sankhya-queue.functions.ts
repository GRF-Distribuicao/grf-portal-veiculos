/* eslint-disable @typescript-eslint/no-explicit-any -- tabelas fora dos tipos gerados, como no resto do projeto */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  SANKHYA_CARROCERIA_OPTIONS,
  SANKHYA_RODADO_OPTIONS,
  completableMissing,
  missingSankhyaFields,
  sankhyaFilterOf,
  withSankhyaComplement,
  type SankhyaComplement,
  type SankhyaFilter,
  type SankhyaQueueStatus,
} from "@/lib/grf-sankhya-queue";

export interface SankhyaCandidate {
  vehicleId: string;
  plate: string;
  brandModel: string | null;
  company: string | null;
  codparc: number | null;
  tipoRodado: string | null;
  tipoCarroceria: string | null;
  anoFabricacao: number | null;
  anoModelo: number | null;
  /** Cidade do veículo no Sankhya (código e "NOME - UF"), do complemento. */
  codcid: number | null;
  cidade: string | null;
  combustivel: string | null;
  /** Cidade da placa no portal, só para facilitar a busca (não é enviada). */
  plateCity: string | null;
  /** Campos que vieram da tabela do Sankhya (completados pela GRF), não do portal. */
  fromComplement: string[];
  /** Campos que a GRF pode completar aqui (rodado, carroceria, anos). */
  completable: (keyof SankhyaComplement)[];
  registrationId: string | null;
  missing: string[];
  filter: SankhyaFilter;
  queueStatus: SankhyaQueueStatus | null;
  queueMessage: string | null;
  approvedByEmail: string | null;
  approvedAt: string | null;
}

const VEHICLE_FIELDS =
  "id, plate, brand_model, renavam, chassis, manufacture_year, model_year, tare_kg, lotacao_kg, plate_city, plate_uf, completion_status, sankhya_registered";

/**
 * Monta os candidatos SÓ LENDO: veículo, visão de integração, vínculo, último
 * cadastro (para abrir o CRLV) e o complemento do Sankhya (migração 28).
 */
async function buildCandidates(db: any, vehicles: any[], queueByVehicle: Map<string, any>) {
  const ids = vehicles.map((v) => String(v.id));
  if (!ids.length) return [] as SankhyaCandidate[];
  const [viewResult, linksResult, regsResult, complementResult] = await Promise.all([
    db
      .from("vw_integracao_veiculos")
      .select("vehicle_id, sankhya_tipo_rodado, sankhya_tipo_carroceria, sankhya_codparc")
      .in("vehicle_id", ids),
    db
      .from("transporter_vehicle_links")
      .select("vehicle_id, transporter_companies(name)")
      .eq("active", true)
      .in("vehicle_id", ids),
    db
      .from("vehicle_registrations")
      .select("id, vehicle_id, submitted_at, created_at")
      .in("vehicle_id", ids)
      .order("submitted_at", { ascending: false, nullsFirst: false }),
    db
      .from("sankhya_vehicle_complement")
      .select(
        "vehicle_id, tipo_rodado, tipo_carroceria, ano_fabricacao, ano_modelo, codcid, combustivel",
      )
      .in("vehicle_id", ids),
  ]);
  if (viewResult.error) throw viewResult.error;
  if (linksResult.error) throw linksResult.error;
  if (regsResult.error) throw regsResult.error;
  const viewById = new Map(
    ((viewResult.data ?? []) as any[]).map((r) => [String(r.vehicle_id), r]),
  );
  const companyById = new Map(
    ((linksResult.data ?? []) as any[]).map((l) => [
      String(l.vehicle_id),
      (l.transporter_companies?.name as string | undefined) ?? null,
    ]),
  );
  const regById = new Map<string, string>();
  for (const r of (regsResult.data ?? []) as any[]) {
    if (!regById.has(String(r.vehicle_id))) regById.set(String(r.vehicle_id), String(r.id));
  }
  // Sem a tabela (migração 28 ainda não aplicada), não há complemento.
  const complementById = new Map(
    ((complementResult.error ? [] : (complementResult.data ?? [])) as any[]).map((c) => [
      String(c.vehicle_id),
      c,
    ]),
  );
  // Nome das cidades escolhidas (migração 30).
  const codcids = [...complementById.values()]
    .map((c: any) => Number(c.codcid))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  const cityById = new Map<number, string>();
  if (codcids.length) {
    const { data: cities } = await db
      .from("sankhya_cidade")
      .select("codcid, nome, uf")
      .in("codcid", codcids);
    for (const c of (cities ?? []) as any[]) {
      cityById.set(Number(c.codcid), c.uf ? `${c.nome} - ${c.uf}` : String(c.nome));
    }
  }

  return vehicles
    .map((v) => {
      const id = String(v.id);
      const view: any = viewById.get(id) ?? {};
      const queue: any = queueByVehicle.get(id) ?? null;
      const complement: any = complementById.get(id) ?? null;
      const { fields, fromComplement } = withSankhyaComplement(
        {
          plate: v.plate ?? null,
          brand_model: v.brand_model ?? null,
          sankhya_codparc: view.sankhya_codparc ?? null,
          sankhya_tipo_rodado: view.sankhya_tipo_rodado ?? null,
          sankhya_tipo_carroceria: view.sankhya_tipo_carroceria ?? null,
          renavam: v.renavam ?? null,
          chassis: v.chassis ?? null,
          manufacture_year: v.manufacture_year ?? null,
          model_year: v.model_year ?? null,
          tare_kg: v.tare_kg == null ? null : Number(v.tare_kg),
          lotacao_kg: v.lotacao_kg == null ? null : Number(v.lotacao_kg),
          // O portal não tem os códigos do Sankhya: vêm só do complemento.
          sankhya_codcid: null,
          sankhya_combustivel: null,
        },
        complement
          ? {
              tipo_rodado: complement.tipo_rodado ?? null,
              tipo_carroceria: complement.tipo_carroceria ?? null,
              ano_fabricacao: complement.ano_fabricacao ?? null,
              ano_modelo: complement.ano_modelo ?? null,
              codcid: complement.codcid ?? null,
              combustivel: complement.combustivel ?? null,
            }
          : null,
      );
      const missing = missingSankhyaFields(fields);
      const queueStatus = (queue?.status as SankhyaQueueStatus | undefined) ?? null;
      const candidate: SankhyaCandidate = {
        vehicleId: id,
        plate: String(v.plate ?? ""),
        brandModel: v.brand_model ?? null,
        company: companyById.get(id) ?? null,
        codparc: fields.sankhya_codparc,
        tipoRodado: fields.sankhya_tipo_rodado,
        tipoCarroceria: fields.sankhya_tipo_carroceria,
        anoFabricacao: fields.manufacture_year,
        anoModelo: fields.model_year,
        codcid: fields.sankhya_codcid,
        cidade: fields.sankhya_codcid ? (cityById.get(fields.sankhya_codcid) ?? null) : null,
        combustivel: fields.sankhya_combustivel,
        plateCity: [v.plate_city, v.plate_uf].filter(Boolean).join(" - ") || null,
        fromComplement,
        completable: completableMissing({
          ...fields,
          // O que já foi completado continua editável na aba.
          sankhya_tipo_rodado: fromComplement.includes("sankhya_tipo_rodado")
            ? null
            : fields.sankhya_tipo_rodado,
          sankhya_tipo_carroceria: fromComplement.includes("sankhya_tipo_carroceria")
            ? null
            : fields.sankhya_tipo_carroceria,
          manufacture_year: fromComplement.includes("manufacture_year")
            ? null
            : fields.manufacture_year,
          model_year: fromComplement.includes("model_year") ? null : fields.model_year,
          sankhya_codcid: null,
          sankhya_combustivel: null,
        }),
        registrationId: regById.get(id) ?? null,
        missing,
        filter: sankhyaFilterOf(missing, queueStatus),
        queueStatus,
        queueMessage: queue?.message ?? null,
        approvedByEmail: queue?.approved_by_email ?? null,
        approvedAt: queue?.approved_at ?? null,
      };
      return candidate;
    })
    .sort((a, b) => a.plate.localeCompare(b.plate));
}

/**
 * Veículos completos ainda sem Sankhya e os que já receberam o OK (migrações
 * 26 e 28). Só leitura; nada é enviado ao Sankhya.
 */
export const listSankhyaCandidates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;

    const [vehiclesResult, queueResult] = await Promise.all([
      db
        .from("vehicles")
        .select(VEHICLE_FIELDS)
        .eq("completion_status", "COMPLETO")
        .eq("sankhya_registered", false),
      db
        .from("sankhya_integration_queue")
        .select("vehicle_id, status, message, approved_by_email, approved_at"),
    ]);
    if (vehiclesResult.error) throw vehiclesResult.error;
    // Sem a tabela (migração 26 ainda não aplicada), a fila fica vazia.
    const queueRows = (queueResult.error ? [] : (queueResult.data ?? [])) as any[];
    const queueByVehicle = new Map(queueRows.map((q) => [String(q.vehicle_id), q]));

    const vehicles = (vehiclesResult.data ?? []) as any[];
    const knownIds = new Set(vehicles.map((v) => String(v.id)));
    const extraIds = queueRows.map((q) => String(q.vehicle_id)).filter((id) => !knownIds.has(id));
    if (extraIds.length) {
      const { data: extra, error } = await db
        .from("vehicles")
        .select(VEHICLE_FIELDS)
        .in("id", extraIds);
      if (error) throw error;
      vehicles.push(...((extra ?? []) as any[]));
    }

    const list = await buildCandidates(db, vehicles, queueByVehicle);
    // Opções de combustível (migração 30): só as que a GRF confirmou.
    const { data: fuels, error: fuelsError } = await db
      .from("sankhya_combustivel")
      .select("codigo, descricao")
      .order("ordem");
    return {
      list,
      queueReady: !queueResult.error,
      fuelOptions: (fuelsError ? [] : (fuels ?? [])) as { codigo: string; descricao: string }[],
    };
  });

const vehicleSchema = z.object({ vehicleId: z.string().uuid() });

/** "OK para cadastrar": coloca o veículo na fila. Não envia nada ao Sankhya. */
export const approveSankhyaCadastro = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => vehicleSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;

    const { data: vehicle } = await db
      .from("vehicles")
      .select(VEHICLE_FIELDS)
      .eq("id", data.vehicleId)
      .maybeSingle();
    if (!vehicle) return { ok: false as const, error: "Veículo não encontrado." };
    if (vehicle.completion_status !== "COMPLETO" || vehicle.sankhya_registered) {
      return {
        ok: false as const,
        error: "Só veículo completo e ainda sem Sankhya pode receber o OK.",
      };
    }
    const [candidate] = await buildCandidates(db, [vehicle], new Map());
    if (!candidate || candidate.missing.length) {
      return {
        ok: false as const,
        error: `Faltam dados: ${(candidate?.missing ?? []).join(", ")}.`,
      };
    }

    // Não refaz o OK de quem já está sendo enviado ou já foi para o Sankhya.
    const { data: current } = await db
      .from("sankhya_integration_queue")
      .select("status")
      .eq("vehicle_id", vehicle.id)
      .maybeSingle();
    if (current && !["AGUARDANDO_ENVIO", "ERRO"].includes(current.status)) {
      return { ok: false as const, error: "Este veículo já foi enviado ao Sankhya." };
    }

    const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(context.userId!);
    const now = new Date().toISOString();
    const { error } = await db.from("sankhya_integration_queue").upsert(
      {
        vehicle_id: vehicle.id,
        plate: vehicle.plate,
        status: "AGUARDANDO_ENVIO",
        message: null,
        approved_by: context.userId,
        approved_by_email: authUser?.user?.email ?? null,
        approved_at: now,
        updated_at: now,
      },
      { onConflict: "vehicle_id" },
    );
    if (error)
      return { ok: false as const, error: "Não foi possível registrar o OK. Tente novamente." };
    return { ok: true as const };
  });

const year = z.number().int().min(1950).max(2100).nullable().optional();
const complementSchema = z.object({
  vehicleId: z.string().uuid(),
  tipoRodado: z.enum(SANKHYA_RODADO_OPTIONS).nullable().optional(),
  tipoCarroceria: z.enum(SANKHYA_CARROCERIA_OPTIONS).nullable().optional(),
  anoFabricacao: year,
  anoModelo: year,
  codcid: z.number().int().positive().nullable().optional(),
  combustivel: z
    .string()
    .regex(/^[A-Z0-9]{1,3}$/)
    .nullable()
    .optional(),
});

/**
 * Grava o que a GRF completou para o Sankhya (migração 28). Grava SÓ na
 * tabela do Sankhya: nunca em vehicles nem em vehicle_registrations.
 */
export const saveSankhyaComplement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => complementSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;

    const { data: vehicle } = await db
      .from("vehicles")
      .select("id")
      .eq("id", data.vehicleId)
      .maybeSingle();
    if (!vehicle) return { ok: false as const, error: "Veículo não encontrado." };
    // O que recebeu o OK é o que vai ser enviado: para mudar, retire o OK antes.
    const { data: queued } = await db
      .from("sankhya_integration_queue")
      .select("status")
      .eq("vehicle_id", data.vehicleId)
      .maybeSingle();
    if (queued) {
      return { ok: false as const, error: "Retire o OK antes de mudar os dados para o Sankhya." };
    }
    if (data.anoFabricacao && data.anoModelo && data.anoModelo < data.anoFabricacao) {
      return {
        ok: false as const,
        error: "O ano do modelo não pode ser menor que o de fabricação.",
      };
    }

    // Cidade e combustível só valem se existirem nas listas do Sankhya (migração 30).
    if (data.codcid) {
      const { data: city } = await db
        .from("sankhya_cidade")
        .select("codcid")
        .eq("codcid", data.codcid)
        .maybeSingle();
      if (!city) return { ok: false as const, error: "Cidade não encontrada na lista do Sankhya." };
    }
    if (data.combustivel) {
      const { data: fuel } = await db
        .from("sankhya_combustivel")
        .select("codigo")
        .eq("codigo", data.combustivel)
        .maybeSingle();
      if (!fuel) return { ok: false as const, error: "Combustível fora da lista do Sankhya." };
    }

    const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(context.userId!);
    const { error } = await db.from("sankhya_vehicle_complement").upsert(
      {
        vehicle_id: data.vehicleId,
        tipo_rodado: data.tipoRodado ?? null,
        tipo_carroceria: data.tipoCarroceria ?? null,
        ano_fabricacao: data.anoFabricacao ?? null,
        ano_modelo: data.anoModelo ?? null,
        codcid: data.codcid ?? null,
        combustivel: data.combustivel ?? null,
        filled_by: context.userId,
        filled_by_email: authUser?.user?.email ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "vehicle_id" },
    );
    if (error) return { ok: false as const, error: "Não foi possível salvar. Tente novamente." };
    return { ok: true as const };
  });

const citySearchSchema = z.object({ q: z.string().max(60) });

/** Busca cidades na cópia da lista do Sankhya (migração 30), pelo nome. Só leitura. */
export const searchSankhyaCidades = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => citySearchSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    // O Sankhya guarda os nomes em maiúsculas e sem acento.
    const term = data.q
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/[^A-Z0-9 '-]/g, "")
      .trim();
    if (term.length < 2) return { cities: [] as { codcid: number; label: string }[] };
    const { data: rows, error } = await db
      .from("sankhya_cidade")
      .select("codcid, nome, uf")
      .ilike("nome", `%${term}%`)
      .order("nome")
      .limit(30);
    if (error) return { cities: [] as { codcid: number; label: string }[] };
    return {
      cities: ((rows ?? []) as any[]).map((r) => ({
        codcid: Number(r.codcid),
        label: r.uf ? `${r.nome} - ${r.uf}` : String(r.nome),
      })),
    };
  });

/**
 * Chama a função sankhya-veiculos (modo "cadastrar") com o mesmo token da
 * rotina diária. O token fica só no servidor (variável SANKHYA_SYNC_TOKEN).
 */
async function callSankhyaCadastro(plate: string, enviar: boolean) {
  const { requireEnv } = await import("@/integrations/supabase/env");
  const [url] = requireEnv(["SUPABASE_URL"]) as [string];
  const token = process.env["SANKHYA_SYNC_TOKEN"]?.trim();
  if (!token) {
    return {
      ok: false as const,
      error: "Falta configurar a variável SANKHYA_SYNC_TOKEN no servidor (Vercel).",
    };
  }
  try {
    const resp = await fetch(`${url}/functions/v1/sankhya-veiculos`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sync-token": token },
      body: JSON.stringify({ modo: "cadastrar", placa: plate, enviar }),
      signal: AbortSignal.timeout(60_000),
    });
    const body: any = await resp.json().catch(() => null);
    if (!body) return { ok: false as const, error: `Resposta inválida (HTTP ${resp.status}).` };
    return { ok: true as const, status: resp.status, body };
  } catch {
    return {
      ok: false as const,
      error: "Sem resposta da integração. Confira o status do veículo antes de tentar de novo.",
    };
  }
}

/** Placa de um veículo que está na fila com OK (pode ser enviado). */
async function plateReadyToSend(vehicleId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const db = supabaseAdmin as any;
  const { data: queued } = await db
    .from("sankhya_integration_queue")
    .select("status, plate")
    .eq("vehicle_id", vehicleId)
    .maybeSingle();
  if (!queued || !["AGUARDANDO_ENVIO", "ERRO"].includes(queued.status)) return null;
  return String(queued.plate);
}

export interface SankhyaSendPreview {
  campos: Record<string, string>;
  avisos: string[];
  jaExiste: boolean;
}

/** Mostra o que seria enviado ao Sankhya. Não grava nada (enviar=false). */
export const previewSankhyaSend = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => vehicleSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const plate = await plateReadyToSend(data.vehicleId);
    if (!plate)
      return { ok: false as const, error: "Este veículo não está com OK para cadastrar." };
    const call = await callSankhyaCadastro(plate, false);
    if (!call.ok) return call;
    const b = call.body;
    if (!b.simulacao) {
      const faltando = Array.isArray(b.faltando) ? ` (${b.faltando.join(", ")})` : "";
      return { ok: false as const, error: `${b.erro ?? "Não foi possível simular."}${faltando}` };
    }
    const preview: SankhyaSendPreview = {
      campos: b.campos_que_seriam_enviados ?? {},
      avisos: Array.isArray(b.avisos) ? b.avisos : [],
      jaExiste: Array.isArray(b.ja_existe_no_sankhya) && b.ja_existe_no_sankhya.length > 0,
    };
    return { ok: true as const, preview };
  });

/** Envia UM veículo ao Sankhya (enviar=true). As travas ficam na função. */
export const sendSankhyaVehicle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => vehicleSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const plate = await plateReadyToSend(data.vehicleId);
    if (!plate)
      return { ok: false as const, error: "Este veículo não está com OK para cadastrar." };
    const call = await callSankhyaCadastro(plate, true);
    if (!call.ok) return call;
    const b = call.body;
    if (b.resultado === "CADASTRADO" || b.resultado === "JA_EXISTIA") {
      const divergencias = Array.isArray(b.conferencia?.divergencias)
        ? (b.conferencia.divergencias as { campo: string }[]).map((d) => d.campo)
        : [];
      return {
        ok: true as const,
        resultado: b.resultado as "CADASTRADO" | "JA_EXISTIA",
        codveiculo: Number(b.codveiculo) || null,
        divergencias,
      };
    }
    return { ok: false as const, error: String(b.erro ?? "O Sankhya não confirmou o cadastro.") };
  });

/** Retira o OK enquanto o veículo ainda não foi enviado. */
export const cancelSankhyaCadastro = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => vehicleSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const { data: removed, error } = await db
      .from("sankhya_integration_queue")
      .delete()
      .eq("vehicle_id", data.vehicleId)
      .in("status", ["AGUARDANDO_ENVIO", "ERRO"])
      .select("vehicle_id");
    if (error)
      return { ok: false as const, error: "Não foi possível retirar o OK. Tente novamente." };
    if (!removed?.length)
      return {
        ok: false as const,
        error: "Este veículo já foi enviado e não pode mais ser retirado.",
      };
    return { ok: true as const };
  });

export interface SankhyaSyncSummary {
  id: number;
  mode: "simular" | "aplicar";
  origin: string;
  status: "executando" | "ok" | "erro";
  startedAt: string;
  finishedAt: string | null;
  readCount: number | null;
  foundCount: number | null;
  markedCount: number | null;
  inactive: string[];
  notFound: string[];
  markedButMissing: string[];
  error: string | null;
}

/** Última consulta de veículos no Sankhya (migração 27). Só leitura. */
export const getSankhyaSyncStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertGrfUser } = await import("@/lib/grf-auth.server");
    await assertGrfUser(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const { data, error } = await db
      .from("sankhya_vehicle_sync_runs")
      .select(
        "id, mode, origin, status, started_at, finished_at, read_count, found_count, marked_count, details, error",
      )
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    // Sem a tabela (migração 27 ainda não aplicada) ou sem execução: nada a mostrar.
    if (error || !data) return { last: null as SankhyaSyncSummary | null };
    const plates = (list: unknown) =>
      Array.isArray(list) ? list.map((item: any) => String(item?.plate ?? "")).filter(Boolean) : [];
    const last: SankhyaSyncSummary = {
      id: Number(data.id),
      mode: data.mode,
      origin: data.origin,
      status: data.status,
      startedAt: data.started_at,
      finishedAt: data.finished_at ?? null,
      readCount: data.read_count ?? null,
      foundCount: data.found_count ?? null,
      markedCount: data.marked_count ?? null,
      inactive: plates(data.details?.inativos_no_sankhya),
      notFound: plates(data.details?.nao_encontrados),
      markedButMissing: plates(data.details?.marcados_sem_sankhya),
      error: data.error ?? null,
    };
    return { last };
  });
