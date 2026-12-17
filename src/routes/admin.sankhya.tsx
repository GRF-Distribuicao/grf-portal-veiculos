import { createFileRoute, Link } from "@tanstack/react-router";
import { Plug, Info, Download, CheckCircle2, AlertTriangle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { exportSankhyaQueue } from "@/lib/grf-sankhya-export.functions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { listRegistrations } from "@/lib/grf.functions";
import { StatusBadge } from "@/components/grf/status-badge";
import { prettyPlate } from "@/lib/grf-domain";
import { Button } from "@/components/ui/button";
import {
  approveSankhyaCadastro,
  saveSankhyaComplement,
  searchSankhyaCidades,
  previewSankhyaSend,
  sendSankhyaVehicle,
  cancelSankhyaCadastro,
  getSankhyaSyncStatus,
  listSankhyaCandidates,
  type SankhyaCandidate,
} from "@/lib/grf-sankhya-queue.functions";
import {
  SANKHYA_CARROCERIA_OPTIONS,
  SANKHYA_QUEUE_LABEL,
  SANKHYA_RODADO_OPTIONS,
  type SankhyaFilter,
} from "@/lib/grf-sankhya-queue";

export const Route = createFileRoute("/admin/sankhya")({
  head: () => ({
    meta: [
      { title: "Integração Sankhya – Área GRF" },
      {
        name: "description",
        content: "Prévia da futura integração dos cadastros aprovados da GRF com o ERP Sankhya.",
      },
      { property: "og:title", content: "Integração Sankhya – Área GRF" },
      { property: "og:description", content: "Mock visual da integração com o ERP Sankhya." },
    ],
  }),
  component: SankhyaPage,
});

function SankhyaPage() {
  const exportQueue = useServerFn(exportSankhyaQueue);
  const [exporting, setExporting] = useState(false);
  async function downloadExcel() {
    setExporting(true);
    try {
      const rows = await exportQueue();
      if (!rows.length) {
        toast.info("Nenhum cadastro na fila para exportar.");
        return;
      }
      const { buildSankhyaWorkbook } = await import("@/lib/grf-sankhya-export");
      const { writeFile } = await import("xlsx");
      writeFile(buildSankhyaWorkbook(rows), `cadastros-sankhya-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success(`${rows.length} cadastro(s) exportado(s).`);
    } catch {
      toast.error("Não foi possível gerar o Excel. Tente novamente.");
    } finally {
      setExporting(false);
    }
  }
  const list = useServerFn(listRegistrations);
  const { data } = useQuery({
    queryKey: ["sankhya-queue"],
    queryFn: () => list({ data: { status: "PRONTO_INTEGRACAO" } }),
  });

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-md bg-secondary text-secondary-foreground">
          <Plug className="size-5" />
        </span>
        <div>
          <h1 className="text-2xl font-bold">Integração Sankhya</h1>
          <p className="text-sm text-muted-foreground">Pré-visualização — conexão real na próxima etapa.</p>
        </div>
      </div>

      <div className="mt-6 flex gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
        <Info className="mt-0.5 size-4 shrink-0" />
        <p>
          <strong>Mock visual.</strong> Nenhum dado é enviado ao Sankhya nesta fase. Os campos{" "}
          <code className="rounded bg-surface px-1">CODVEICULO_SANKHYA</code>,{" "}
          <code className="rounded bg-surface px-1">STATUS_INTEGRACAO</code> e{" "}
          <code className="rounded bg-surface px-1">MENSAGEM_INTEGRACAO</code> já existem no banco e
          serão preenchidos quando a integração for ativada.
        </p>
      </div>

      <SankhyaCandidatesSection />

      <section className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Fila: prontos para integração</h2>
          <Button variant="outline" size="sm" onClick={downloadExcel} disabled={exporting}>
            <Download className="mr-2 size-4" />
            {exporting ? "Gerando Excel…" : "Exportar para Excel"}
          </Button>
        </div>
        <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
          {(data?.list.length ?? 0) === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">
              Nenhum cadastro na fila. Aprove um cadastro e marque como “Pronto para integração”.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {data?.list.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <p className="font-display font-bold">{prettyPlate(r.plate)}</p>
                    <p className="text-xs text-muted-foreground">{r.protocol}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusBadge status={r.status} />
                    <Button asChild size="sm" variant="outline">
                      <Link to="/admin/$id" params={{ id: r.id }}>
                        Abrir
                      </Link>
                    </Button>
                    <Button size="sm" disabled>
                      Enviar ao Sankhya
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <SankhyaSyncSection />
    </main>
  );
}

const FILTERS: { id: SankhyaFilter; label: string }[] = [
  { id: "PRONTOS", label: "Completos sem Sankhya" },
  { id: "FALTAM_DADOS", label: "Faltam dados" },
  { id: "COM_OK", label: "Com OK para cadastrar" },
];

/**
 * Veículos completos que ainda não estão no Sankhya (migração 26). A GRF
 * confere e dá o "OK para cadastrar"; nada é enviado ao Sankhya nesta etapa e
 * o cadastro do veículo não muda.
 */
function SankhyaCandidatesSection() {
  const list = useServerFn(listSankhyaCandidates);
  const approve = useServerFn(approveSankhyaCadastro);
  const cancel = useServerFn(cancelSankhyaCadastro);
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<SankhyaFilter>("PRONTOS");
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [sendingFor, setSendingFor] = useState<string | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["sankhya-candidates"],
    queryFn: () => list(),
  });

  const all = data?.list ?? [];
  const fuelLabel = (code: string | null) =>
    code ? (data?.fuelOptions.find((f) => f.codigo === code)?.descricao ?? code) : "—";
  const shown = all.filter((c) => c.filter === filter);
  const count = (id: SankhyaFilter) => all.filter((c) => c.filter === id).length;

  async function act(candidate: SankhyaCandidate, action: "approve" | "cancel") {
    setBusy(candidate.vehicleId);
    try {
      const result =
        action === "approve"
          ? await approve({ data: { vehicleId: candidate.vehicleId } })
          : await cancel({ data: { vehicleId: candidate.vehicleId } });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(
        action === "approve"
          ? `${prettyPlate(candidate.plate)} com OK para cadastrar no Sankhya.`
          : `OK retirado de ${prettyPlate(candidate.plate)}.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["sankhya-candidates"] });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="text-lg font-bold">Cadastro no Sankhya</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Veículos com cadastro completo que ainda não estão no Sankhya. Confira e dê o OK; depois use
        "Enviar ao Sankhya" para conferir os campos e enviar, um veículo por vez. Nada disso altera
        o cadastro do veículo no portal.
      </p>
      {data && !data.queueReady && (
        <p className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
          A fila ainda não foi criada no banco (migração 26). A lista abaixo é só leitura até lá.
        </p>
      )}
      <div
        className="mt-4 flex flex-wrap gap-2"
        role="tablist"
        aria-label="Filtro da fila do Sankhya"
      >
        {FILTERS.map((f) => (
          <Button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            size="sm"
            variant={filter === f.id ? "default" : "outline"}
            onClick={() => setFilter(f.id)}
          >
            {f.label} ({count(f.id)})
          </Button>
        ))}
      </div>
      <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
        {isLoading ? (
          <p className="p-6 text-sm text-muted-foreground">Carregando…</p>
        ) : shown.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">Nenhum veículo neste filtro.</p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((c) => (
              <li
                key={c.vehicleId}
                className="flex flex-wrap items-start justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <p className="font-display font-bold">{prettyPlate(c.plate)}</p>
                  <p className="text-xs text-muted-foreground">
                    {[c.brandModel, c.company, c.codparc ? `Parceiro ${c.codparc}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Rodado: {c.tipoRodado ?? "—"} · Carroceria: {c.tipoCarroceria ?? "—"} · Anos:{" "}
                    {c.anoFabricacao ?? "—"}/{c.anoModelo ?? "—"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Cidade: {c.cidade ?? (c.codcid ? `código ${c.codcid}` : "—")} · Combustível:{" "}
                    {fuelLabel(c.combustivel)}
                  </p>
                  {c.fromComplement.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Completado pela GRF só para o Sankhya (o portal não muda).
                    </p>
                  )}
                  {c.missing.length > 0 && !c.queueStatus && (
                    <p className="mt-1 flex items-start gap-1 text-xs font-semibold text-destructive">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                      Faltam: {c.missing.join(", ")}
                    </p>
                  )}
                  {c.queueStatus && (
                    <p className="mt-1 flex items-start gap-1 text-xs font-semibold">
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
                      {SANKHYA_QUEUE_LABEL[c.queueStatus]}
                      {c.approvedByEmail ? ` · OK por ${c.approvedByEmail}` : ""}
                      {c.queueMessage ? ` · ${c.queueMessage}` : ""}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {!c.queueStatus && c.completable.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing(editing === c.vehicleId ? null : c.vehicleId)}
                    >
                      {editing === c.vehicleId ? "Fechar" : "Completar dados"}
                    </Button>
                  )}
                  {c.filter === "PRONTOS" && (
                    <Button
                      size="sm"
                      disabled={busy === c.vehicleId || !data?.queueReady}
                      onClick={() => void act(c, "approve")}
                    >
                      OK para cadastrar
                    </Button>
                  )}
                  {c.queueStatus === "AGUARDANDO_ENVIO" || c.queueStatus === "ERRO" ? (
                    <Button
                      size="sm"
                      disabled={busy === c.vehicleId}
                      onClick={() => setSendingFor(sendingFor === c.vehicleId ? null : c.vehicleId)}
                    >
                      {sendingFor === c.vehicleId ? "Fechar" : "Enviar ao Sankhya"}
                    </Button>
                  ) : null}
                  {c.queueStatus === "AGUARDANDO_ENVIO" || c.queueStatus === "ERRO" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === c.vehicleId}
                      onClick={() => void act(c, "cancel")}
                    >
                      Retirar OK
                    </Button>
                  ) : null}
                </div>
                {sendingFor === c.vehicleId && (
                  <SendPanel
                    candidate={c}
                    onDone={async () => {
                      setSendingFor(null);
                      await queryClient.invalidateQueries({ queryKey: ["sankhya-candidates"] });
                    }}
                  />
                )}
                {editing === c.vehicleId && (
                  <ComplementForm
                    candidate={c}
                    fuelOptions={data?.fuelOptions ?? []}
                    onSaved={async () => {
                      setEditing(null);
                      await queryClient.invalidateQueries({ queryKey: ["sankhya-candidates"] });
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

/**
 * Resultado da última consulta de veículos no Sankhya (função
 * sankhya-veiculos, migração 27). Só leitura: a consulta roda pela função.
 */
function SankhyaSyncSection() {
  const status = useServerFn(getSankhyaSyncStatus);
  const { data } = useQuery({ queryKey: ["sankhya-sync-status"], queryFn: () => status() });
  const last = data?.last ?? null;

  const cards = [
    {
      t: "Consulta de veículos no Sankhya",
      v: last
        ? last.mode === "aplicar"
          ? "Ativa (marca no portal)"
          : "Simulação (não marca)"
        : "Ainda não executada",
    },
    {
      t: "Última consulta",
      v: last
        ? `${formatDateTime(last.finishedAt ?? last.startedAt)} · ${last.status === "ok" ? "concluída" : last.status === "erro" ? "com erro" : "em andamento"}`
        : "Nunca",
    },
    {
      t: "Resultado",
      v:
        last && last.status === "ok"
          ? `${last.readCount ?? 0} lidos · ${last.foundCount ?? 0} já existiam · ${last.markedCount ?? 0} marcados`
          : "—",
    },
  ];

  return (
    <section className="mt-8">
      <div className="grid gap-4 sm:grid-cols-3">
        {cards.map((c) => (
          <div key={c.t} className="rounded-lg border border-border bg-card p-4">
            <p className="text-xs font-semibold text-muted-foreground">{c.t}</p>
            <p className="mt-1 font-semibold">{c.v}</p>
          </div>
        ))}
      </div>
      {last?.status === "erro" && last.error && (
        <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
          Erro: {last.error}
        </p>
      )}
      {last?.status === "ok" && (
        <div className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-lg border border-border bg-card p-4">
            <p className="font-semibold">Não encontrados no Sankhya ({last.notFound.length})</p>
            <p className="mt-1 text-muted-foreground">
              {last.notFound.map(prettyPlate).join(", ") || "Nenhum"}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <p className="font-semibold">Inativos no Sankhya ({last.inactive.length})</p>
            <p className="mt-1 text-muted-foreground">
              {last.inactive.map(prettyPlate).join(", ") || "Nenhum"}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <p className="font-semibold">
              Marcados no portal, sem placa no Sankhya ({last.markedButMissing.length})
            </p>
            <p className="mt-1 text-muted-foreground">
              {last.markedButMissing.map(prettyPlate).join(", ") || "Nenhum"}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Completa, SÓ para o Sankhya, o que falta no portal (migração 28). Grava numa
 * tabela própria: o cadastro, o veículo e a aprovação no portal não mudam.
 */
function ComplementForm({
  candidate,
  fuelOptions,
  onSaved,
}: {
  candidate: SankhyaCandidate;
  fuelOptions: { codigo: string; descricao: string }[];
  onSaved: () => Promise<void>;
}) {
  const save = useServerFn(saveSankhyaComplement);
  const searchCities = useServerFn(searchSankhyaCidades);
  const own = (field: string, value: string | number | null) =>
    candidate.fromComplement.includes(field) && value != null ? String(value) : "";
  const [rodado, setRodado] = useState(own("sankhya_tipo_rodado", candidate.tipoRodado));
  const [carroceria, setCarroceria] = useState(
    own("sankhya_tipo_carroceria", candidate.tipoCarroceria),
  );
  const [anoFab, setAnoFab] = useState(own("manufacture_year", candidate.anoFabricacao));
  const [anoMod, setAnoMod] = useState(own("model_year", candidate.anoModelo));
  // Cidade: escolha manual na lista do Sankhya; a cidade da placa no portal só
  // preenche a busca para facilitar.
  const [codcid, setCodcid] = useState<number | null>(
    candidate.fromComplement.includes("sankhya_codcid") ? candidate.codcid : null,
  );
  const [cityLabel, setCityLabel] = useState(candidate.cidade ?? "");
  const [cityQuery, setCityQuery] = useState(
    candidate.cidade ?? candidate.plateCity?.split(" - ")[0] ?? "",
  );
  const [cityResults, setCityResults] = useState<{ codcid: number; label: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const [combustivel, setCombustivel] = useState(own("sankhya_combustivel", candidate.combustivel));
  const [saving, setSaving] = useState(false);
  const show = (key: string) => candidate.completable.includes(key as never);
  const id = candidate.vehicleId;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const result = await save({
        data: {
          vehicleId: id,
          tipoRodado: (rodado || null) as (typeof SANKHYA_RODADO_OPTIONS)[number] | null,
          tipoCarroceria: (carroceria || null) as
            (typeof SANKHYA_CARROCERIA_OPTIONS)[number] | null,
          anoFabricacao: anoFab ? Number(anoFab) : null,
          anoModelo: anoMod ? Number(anoMod) : null,
          codcid,
          combustivel: combustivel || null,
        },
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Dados do Sankhya salvos para ${prettyPlate(candidate.plate)}.`);
      await onSaved();
    } finally {
      setSaving(false);
    }
  }

  async function findCities() {
    setSearching(true);
    try {
      const result = await searchCities({ data: { q: cityQuery } });
      setCityResults(result.cities);
      if (!result.cities.length) toast.error("Nenhuma cidade encontrada na lista do Sankhya.");
    } finally {
      setSearching(false);
    }
  }

  const fieldClass = "mt-1 w-full rounded-md border border-border bg-background px-2 py-2 text-sm";
  return (
    <form
      onSubmit={submit}
      className="w-full rounded-md border border-border bg-surface p-3 text-sm"
    >
      <p className="text-xs text-muted-foreground">
        Só para o Sankhya: estes dados ficam numa tabela da integração e não alteram o portal.
        {candidate.registrationId && (
          <>
            {" "}
            Confira os anos e a cidade no CRLV:{" "}
            <Link to="/admin/$id" params={{ id: candidate.registrationId }} className="underline">
              abrir o cadastro e os anexos
            </Link>
            .
          </>
        )}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-4">
        {show("tipo_rodado") && (
          <label className="text-xs font-semibold">
            Tipo de rodado
            <select
              className={fieldClass}
              value={rodado}
              onChange={(e) => setRodado(e.target.value)}
            >
              <option value="">Selecione</option>
              {SANKHYA_RODADO_OPTIONS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
        )}
        {show("tipo_carroceria") && (
          <label className="text-xs font-semibold">
            Tipo de carroceria
            <select
              className={fieldClass}
              value={carroceria}
              onChange={(e) => setCarroceria(e.target.value)}
            >
              <option value="">Selecione</option>
              {SANKHYA_CARROCERIA_OPTIONS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
        )}
        {show("ano_fabricacao") && (
          <label className="text-xs font-semibold">
            Ano de fabricação
            <input
              className={fieldClass}
              inputMode="numeric"
              maxLength={4}
              value={anoFab}
              onChange={(e) => setAnoFab(e.target.value.replace(/\D/g, ""))}
            />
          </label>
        )}
        {show("ano_modelo") && (
          <label className="text-xs font-semibold">
            Ano do modelo
            <input
              className={fieldClass}
              inputMode="numeric"
              maxLength={4}
              value={anoMod}
              onChange={(e) => setAnoMod(e.target.value.replace(/\D/g, ""))}
            />
          </label>
        )}
        {show("combustivel") && (
          <label className="text-xs font-semibold">
            Combustível
            <select
              className={fieldClass}
              value={combustivel}
              onChange={(e) => setCombustivel(e.target.value)}
            >
              <option value="">Selecione</option>
              {fuelOptions.map((f) => (
                <option key={f.codigo} value={f.codigo}>
                  {f.descricao}
                </option>
              ))}
            </select>
            {fuelOptions.length === 0 && (
              <span className="mt-1 block font-normal text-muted-foreground">
                Opções ainda não liberadas.
              </span>
            )}
          </label>
        )}
      </div>
      {show("codcid") && (
        <div className="mt-3 text-xs">
          <p className="font-semibold">Cidade do veículo (CRLV){codcid ? `: ${cityLabel}` : ""}</p>
          <div className="mt-1 flex gap-2">
            <input
              className={fieldClass + " mt-0"}
              placeholder="Digite o nome da cidade"
              value={cityQuery}
              onChange={(e) => setCityQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void findCities();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={searching || cityQuery.trim().length < 2}
              onClick={() => void findCities()}
            >
              Buscar
            </Button>
          </div>
          {cityResults.length > 0 && (
            <ul className="mt-2 max-h-48 overflow-auto rounded-md border border-border bg-background">
              {cityResults.map((city) => (
                <li key={city.codcid}>
                  <button
                    type="button"
                    className={
                      "w-full px-2 py-1.5 text-left hover:bg-muted" +
                      (codcid === city.codcid ? " font-semibold" : "")
                    }
                    onClick={() => {
                      setCodcid(city.codcid);
                      setCityLabel(city.label);
                      setCityResults([]);
                    }}
                  >
                    {city.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="mt-3 flex justify-end">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Salvando…" : "Salvar para o Sankhya"}
        </Button>
      </div>
    </form>
  );
}

const SEND_LABELS: Record<string, string> = {
  PLACA: "Placa",
  MARCAMODELO: "Marca/modelo",
  RENAVAM: "Renavam",
  CHASSIS: "Chassi",
  ANOFABRIC: "Ano de fabricação",
  ANOMOD: "Ano do modelo",
  TIPOROD: "Tipo de rodado",
  TIPOCAR: "Tipo de carroceria",
  CODPARC: "Parceiro",
  PESOMAX: "Lotação (kg)",
  TARA: "Tara (kg)",
  ANTT: "ANTT (RNTRC)",
  COR: "Cor",
  NUMMOTOR: "Nº do motor",
  CODCID: "Cidade (código)",
  COMBUSTIVEL: "Combustível",
  AD_VALALTURA: "Altura (m)",
  AD_VALLARGURA: "Largura (m)",
  AD_VALCOMPRIMENTO: "Comprimento (m)",
  AD_PALETE: "Pallets",
  CODPARCPROPANTT: "Parceiro ANTT",
};

/**
 * Envio ao Sankhya, um veículo por vez: primeiro mostra o que seria enviado
 * (simulação, nada é gravado) e só envia depois da confirmação.
 */
function SendPanel({
  candidate,
  onDone,
}: {
  candidate: SankhyaCandidate;
  onDone: () => Promise<void>;
}) {
  const preview = useServerFn(previewSankhyaSend);
  const send = useServerFn(sendSankhyaVehicle);
  const [sending, setSending] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["sankhya-send-preview", candidate.vehicleId],
    queryFn: () => preview({ data: { vehicleId: candidate.vehicleId } }),
    staleTime: 0,
    gcTime: 0,
  });

  async function confirm() {
    setSending(true);
    try {
      const result = await send({ data: { vehicleId: candidate.vehicleId } });
      if (!result.ok) {
        toast.error(result.error);
        await onDone();
        return;
      }
      const plate = prettyPlate(candidate.plate);
      if (result.resultado === "JA_EXISTIA") {
        toast.success(
          `${plate} já existia no Sankhya (código ${result.codveiculo}); nada foi enviado.`,
        );
      } else if (result.divergencias.length) {
        toast.warning(
          `${plate} cadastrado (código ${result.codveiculo}). Conferir no Sankhya: ${result.divergencias.join(", ")}.`,
        );
      } else {
        toast.success(`${plate} cadastrado no Sankhya (código ${result.codveiculo}).`);
      }
      await onDone();
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="w-full rounded-md border border-border bg-surface p-3 text-sm">
      {isLoading ? (
        <p className="text-muted-foreground">Conferindo no Sankhya o que seria enviado…</p>
      ) : !data?.ok ? (
        <p className="font-semibold text-destructive">
          {data?.error ?? "Não foi possível simular."}
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Confira antes de enviar. Nada foi gravado ainda. No portal, só a marca de cadastrado no
            Sankhya muda depois do envio.
          </p>
          {data.preview.jaExiste && (
            <p className="mt-2 font-semibold">
              A placa já existe no Sankhya: o envio só marca o veículo como cadastrado.
            </p>
          )}
          <dl className="mt-3 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
            {Object.entries(data.preview.campos)
              .filter(([k]) => SEND_LABELS[k])
              .map(([k, v]) => (
                <div
                  key={k}
                  className="flex justify-between gap-2 border-b border-border/50 py-0.5"
                >
                  <dt className="text-muted-foreground">{SEND_LABELS[k]}</dt>
                  <dd className="font-semibold">{v}</dd>
                </div>
              ))}
          </dl>
          {data.preview.avisos.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              Não vão por falta no portal: {data.preview.avisos.join(", ")}.
            </p>
          )}
          <div className="mt-3 flex justify-end">
            <Button size="sm" disabled={sending} onClick={() => void confirm()}>
              {sending ? "Enviando…" : "Confirmar envio ao Sankhya"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
