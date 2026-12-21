-- 31_grf_occupation_schedules.sql
-- Aba "Agendamentos" do Painel de Performance (RJ).
--
-- Romaneios faturados com a placa de agendamento RKS1000 (data de movimento a
-- partir da data combinada) seguem as etapas:
--   sem linha ........................ Aguardando NF (não conta dias)
--   AGUARDANDO + data_recebimento_nf . Aguardando agendamento (conta da NF)
--   AGENDADO sem placa_real .......... agendado; a roteirização põe a placa na véspera
--   AGENDADO com placa_real .......... agendado e emplacado
--   CANCELADO + motivo_cancelamento .. cancelado; guarda o que já tinha sido lançado
--
-- Mesmo formato final das migrations 32 + 33 do portal de SP, numa só.
-- Tabela NOVA e própria: grf_occupation_records (histórico da planilha) não é
-- alterada e os números das outras abas do painel não mudam. Sem chave
-- estrangeira para grf_occupation_records; o servidor confere o romaneio antes
-- de gravar. Só a equipe GRF grava, pela rota do painel (service_role).
-- Nada existente é alterado.
--
-- Para voltar: supabase/rollback/R15_voltar_migracao_31_agendamentos.sql
-- (drop table public.grf_occupation_schedules; apaga só as marcações; a aba
-- mostra um aviso e as outras abas seguem iguais).

create table if not exists public.grf_occupation_schedules (
  id_romaneio bigint primary key,
  status text not null,
  data_recebimento_nf date null,
  placa_real text null,
  data_agendamento date null,
  hora_agendamento time null,
  observacao text null,
  motivo_cancelamento text null,
  updated_by uuid references auth.users(id) on delete set null,
  updated_by_name text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint grf_occupation_schedules_status_check
    check (status in ('AGUARDANDO', 'AGENDADO', 'CANCELADO')),
  -- Agendado precisa da data; a placa é opcional (vem na véspera).
  constraint grf_occupation_schedules_agendado_chk
    check (status <> 'AGENDADO' or data_agendamento is not null),
  -- Aguardando agendamento = NF recebida e nada agendado ainda.
  constraint grf_occupation_schedules_aguardando_chk
    check (status <> 'AGUARDANDO' or (data_recebimento_nf is not null and data_agendamento is null)),
  -- Placa e hora só existem com data de agendamento.
  constraint grf_occupation_schedules_agenda_chk
    check (data_agendamento is not null or (placa_real is null and hora_agendamento is null)),
  -- O agendamento não pode ser antes de a NF chegar.
  constraint grf_occupation_schedules_datas_chk
    check (data_recebimento_nf is null or data_agendamento is null or data_agendamento >= data_recebimento_nf),
  -- Cancelado precisa de motivo.
  constraint grf_occupation_schedules_cancelado_chk
    check (
      status <> 'CANCELADO'
      or length(btrim(coalesce(motivo_cancelamento, ''))) > 0
      or length(btrim(coalesce(observacao, ''))) > 0
    ),
  -- Motivo de cancelamento só em linha cancelada.
  constraint grf_occupation_schedules_motivo_chk
    check (status = 'CANCELADO' or motivo_cancelamento is null)
);

alter table public.grf_occupation_schedules enable row level security;

revoke all on table public.grf_occupation_schedules from public, anon, authenticated;
grant select, insert, update, delete on table public.grf_occupation_schedules to service_role;

comment on table public.grf_occupation_schedules is
  'Marcação de agendamento dos romaneios com a placa RKS1000 (aba Agendamentos do Painel de Performance). Sem linha = aguardando NF.';
comment on column public.grf_occupation_schedules.data_recebimento_nf is
  'Dia em que a operação recebeu a NF do faturamento; o "aguardando agendamento" conta a partir daqui.';
comment on column public.grf_occupation_schedules.motivo_cancelamento is
  'Motivo do cancelamento. Desfazer o cancelamento limpa este campo e volta à etapa anterior.';
