import { createFileRoute } from "@tanstack/react-router";

const SECURITY_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy": "frame-ancestors 'self'",
};

/** Mensagem legível dentro do iframe quando o ticket expira ou o acesso é negado. */
function deniedResponse(status: number, message: string) {
  const body = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Painel de Ocupação</title></head>
<body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;font:15px/1.5 system-ui,sans-serif;color:#4a4a4c;background:#f5f6f8">
<p style="max-width:32rem;text-align:center;padding:1.5rem">${message}</p>
</body></html>`;
  return new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8" },
  });
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" },
  });
}

/** Mesmo ticket usado pelo GET, validado + papel GRF reconferido. Compartilhado pelos dois handlers. */
async function requireGrfUserFromTicket(request: Request): Promise<string | Response> {
  const { verifyOccupationPanelTicket } = await import("@/lib/grf-occupation-panel.server");
  const ticket = new URL(request.url).searchParams.get("t");
  const userId = verifyOccupationPanelTicket(ticket);
  if (!userId) {
    return jsonResponse(401, { error: "Sessão expirada. Atualize a página e tente novamente." });
  }

  const { assertGrfUser } = await import("@/lib/grf-auth.server");
  try {
    await assertGrfUser(userId);
  } catch {
    return jsonResponse(403, { error: "Seu usuário não tem acesso ao Painel de Ocupação." });
  }
  return userId;
}

/**
 * Entrega o HTML do Painel de Ocupação direto como `text/html`, para ser
 * consumido pelo `<iframe src>` em `/admin/ocupacao`, e recebe (via POST) as
 * linhas da planilha carregada dentro do painel para gravar no histórico.
 *
 * Rota sem componente: só existem os handlers GET/POST. O acesso continua
 * restrito — exige o mesmo ticket assinado (emitido apenas para usuário
 * autenticado) e revalida o papel GRF via `assertGrfUser` em cada chamada.
 */
export const Route = createFileRoute("/admin/ocupacao_/painel")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireGrfUserFromTicket(request);
        if (auth instanceof Response) {
          return deniedResponse(
            auth.status,
            auth.status === 401
              ? "Sessão expirada. Atualize a página para recarregar o painel."
              : "Seu usuário não tem acesso ao Painel de Ocupação.",
          );
        }

        const { getOccupationPanelHtmlServer } = await import("@/lib/grf-occupation-panel.server");
        return new Response(getOccupationPanelHtmlServer(), {
          status: 200,
          headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8" },
        });
      },

      /**
       * Duas operações, ambas protegidas pelo mesmo ticket:
       *   { action: "load" }  → devolve o histórico acumulado para o painel
       *   { rows: [...] }     → grava as linhas da planilha recém-carregada
       */
      POST: async ({ request }) => {
        const auth = await requireGrfUserFromTicket(request);
        if (auth instanceof Response) return auth;

        let payload: { rows?: unknown; sourceFile?: unknown; action?: unknown; from?: unknown; to?: unknown };
        try {
          payload = await request.json();
        } catch {
          return jsonResponse(400, { error: "Corpo da requisição inválido (esperado JSON)." });
        }

        const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

        if (payload.action === "load") {
          try {
            const { loadOccupationRecords, loadFleetCapacity } = await import(
              "@/lib/grf-occupation-sync.server"
            );

            // A capacidade da frota é o denominador da ocupação: se o cadastro
            // não puder ser lido, o painel ainda funciona com o retrato que já
            // vem embutido nele, então a falha aqui não derruba o histórico.
            const [records, fleetResult] = await Promise.all([
              loadOccupationRecords({
                from: isDate(payload.from) ? payload.from : null,
                to: isDate(payload.to) ? payload.to : null,
              }),
              loadFleetCapacity().catch((err) => {
                console.error("[ocupacao] falha ao ler capacidade da frota:", err);
                return null;
              }),
            ]);

            return jsonResponse(200, {
              ok: true,
              ...records,
              fleet: fleetResult?.fleet ?? null,
              fleetStats: fleetResult
                ? {
                    count: fleetResult.count,
                    withCapKg: fleetResult.withCapKg,
                    withPallets: fleetResult.withPallets,
                  }
                : null,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : "Falha ao ler o histórico do banco.";
            console.error("[ocupacao] falha ao carregar histórico:", err);
            return jsonResponse(500, { error: message });
          }
        }

        /*
         * Aba Agendamentos (só lê o histórico; grava apenas em
         * grf_occupation_schedules):
         *   { action: "agendamentos_list" }                → romaneios RKS1000 + marcação
         *   { action: "agendamentos_save", item: {...} }   → NF / agendar / placa / cancelar / desfazer
         */
        if (payload.action === "agendamentos_list" || payload.action === "agendamentos_save") {
          try {
            const { listOccupationSchedules, saveOccupationSchedule } =
              await import("@/lib/grf-occupation-schedules.server");
            if (payload.action === "agendamentos_list") {
              return jsonResponse(200, { ok: true, ...(await listOccupationSchedules()) });
            }
            const items = await saveOccupationSchedule(auth, (payload as { item?: unknown }).item);
            return jsonResponse(200, { ok: true, item: items[0] ?? null, items });
          } catch (err) {
            const declared =
              err && typeof err === "object" ? (err as { status?: unknown }).status : null;
            const status =
              typeof declared === "number" && declared >= 400 && declared < 600 ? declared : 500;
            const message =
              err instanceof Error ? err.message : "Falha ao acessar os agendamentos.";
            if (status >= 500) console.error("[ocupacao] falha nos agendamentos:", err);
            return jsonResponse(status, { error: message });
          }
        }

        if (!Array.isArray(payload.rows)) {
          return jsonResponse(400, { error: "Campo 'rows' ausente ou não é uma lista." });
        }

        const sourceFile = typeof payload.sourceFile === "string" ? payload.sourceFile.slice(0, 200) : null;

        try {
          const { syncOccupationRecords } = await import("@/lib/grf-occupation-sync.server");
          const result = await syncOccupationRecords(payload.rows as Record<string, unknown>[], sourceFile);
          return jsonResponse(200, { ok: true, ...result });
        } catch (err) {
          // A mensagem de OccupationSyncError já é escrita para o operador ler
          // no painel (ex.: "a tabela ainda não existe, rode a migration").
          const message = err instanceof Error ? err.message : "Falha ao salvar os dados no banco.";
          console.error("[ocupacao] falha ao sincronizar planilha:", err);
          return jsonResponse(500, { error: message });
        }
      },
    },
  },
});
