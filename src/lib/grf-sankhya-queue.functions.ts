/* eslint-disable @typescript-eslint/no-explicit-any -- tabelas fora dos tipos gerados, como no resto do projeto */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  missingSankhyaFields,
  sankhyaFilterOf,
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
  missing: string[];
  filter: SankhyaFilter;
  queueStatus: SankhyaQueueStatus | null;
  queueMessage: string | null;
  approvedByEmail: string | null;
  approvedAt: string | null;
}

/**
 * Veículos completos ainda sem Sankhya e os que já receberam o OK (migração
 * 26). Só leitura; nada é enviado ao Sankhya.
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
        .select(
          "id, plate, brand_model, renavam, chassis, manufacture_year, model_year, tare_kg, lotacao_kg",
        )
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
        .select(
          "id, plate, brand_model, renavam, chassis, manufacture_year, model_year, tare_kg, lotacao_kg",
        )
        .in("id", extraIds);
      if (error) throw error;
      vehicles.push(...((extra ?? []) as any[]));
    }

    const ids = vehicles.map((v) => String(v.id));
    const [viewResult, linksResult] = ids.length
      ? await Promise.all([
          db
            .from("vw_integracao_veiculos")
            .select("vehicle_id, sankhya_tipo_rodado, sankhya_tipo_carroceria, sankhya_codparc")
            .in("vehicle_id", ids),
          db
            .from("transporter_vehicle_links")
            .select("vehicle_id, transporter_companies(name)")
            .eq("active", true)
            .in("vehicle_id", ids),
        ])
      : [
          { data: [], error: null },
          { data: [], error: null },
        ];
    if (viewResult.error) throw viewResult.error;
    if (linksResult.error) throw linksResult.error;
    const viewById = new Map(
      ((viewResult.data ?? []) as any[]).map((r) => [String(r.vehicle_id), r]),
    );
    const companyById = new Map(
      ((linksResult.data ?? []) as any[]).map((l) => [
        String(l.vehicle_id),
        (l.transporter_companies?.name as string | undefined) ?? null,
      ]),
    );

    const list: SankhyaCandidate[] = vehicles
      .map((v) => {
        const id = String(v.id);
        const view: any = viewById.get(id) ?? {};
        const queue: any = queueByVehicle.get(id) ?? null;
        const missing = missingSankhyaFields({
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
        });
        const queueStatus = (queue?.status as SankhyaQueueStatus | undefined) ?? null;
        return {
          vehicleId: id,
          plate: String(v.plate ?? ""),
          brandModel: v.brand_model ?? null,
          company: companyById.get(id) ?? null,
          codparc: view.sankhya_codparc ?? null,
          tipoRodado: view.sankhya_tipo_rodado ?? null,
          tipoCarroceria: view.sankhya_tipo_carroceria ?? null,
          missing,
          filter: sankhyaFilterOf(missing, queueStatus),
          queueStatus,
          queueMessage: queue?.message ?? null,
          approvedByEmail: queue?.approved_by_email ?? null,
          approvedAt: queue?.approved_at ?? null,
        };
      })
      .sort((a, b) => a.plate.localeCompare(b.plate));

    return { list, queueReady: !queueResult.error };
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

    const [{ data: vehicle }, { data: view }] = await Promise.all([
      db
        .from("vehicles")
        .select(
          "id, plate, brand_model, renavam, chassis, manufacture_year, model_year, tare_kg, lotacao_kg, completion_status, sankhya_registered",
        )
        .eq("id", data.vehicleId)
        .maybeSingle(),
      db
        .from("vw_integracao_veiculos")
        .select("sankhya_tipo_rodado, sankhya_tipo_carroceria, sankhya_codparc")
        .eq("vehicle_id", data.vehicleId)
        .maybeSingle(),
    ]);
    if (!vehicle) return { ok: false as const, error: "Veículo não encontrado." };
    if (vehicle.completion_status !== "COMPLETO" || vehicle.sankhya_registered) {
      return {
        ok: false as const,
        error: "Só veículo completo e ainda sem Sankhya pode receber o OK.",
      };
    }
    const missing = missingSankhyaFields({
      plate: vehicle.plate,
      brand_model: vehicle.brand_model,
      sankhya_codparc: view?.sankhya_codparc ?? null,
      sankhya_tipo_rodado: view?.sankhya_tipo_rodado ?? null,
      sankhya_tipo_carroceria: view?.sankhya_tipo_carroceria ?? null,
      renavam: vehicle.renavam,
      chassis: vehicle.chassis,
      manufacture_year: vehicle.manufacture_year,
      model_year: vehicle.model_year,
      tare_kg: vehicle.tare_kg == null ? null : Number(vehicle.tare_kg),
      lotacao_kg: vehicle.lotacao_kg == null ? null : Number(vehicle.lotacao_kg),
    });
    if (missing.length) {
      return { ok: false as const, error: `Faltam dados: ${missing.join(", ")}.` };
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
