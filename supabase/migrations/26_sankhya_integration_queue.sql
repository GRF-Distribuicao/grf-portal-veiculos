-- Fila de cadastro no Sankhya: o "OK para cadastrar" que a GRF dá na aba
-- Integração para um veículo completo que ainda não está no Sankhya.
--
-- Tabela própria e separada de propósito: dar o OK não mexe no cadastro do
-- veículo nem no status do protocolo. (O status PRONTO_INTEGRACAO não é usado
-- aqui porque o gatilho sync_vehicle_master_from_registration troca
-- vehicles.completion_status para EM_ANALISE.) Nenhum gatilho existente é
-- acionado e o portal continua igual para quem não usa a aba Integração.
--
-- Nesta etapa nada é enviado ao Sankhya: a fila só organiza o que a rotina de
-- cadastro (próxima etapa) vai enviar. Só a GRF lê e grava, pelas funções do
-- servidor (service_role).
--
-- Para voltar: supabase/rollback/R10_voltar_migracao_26_fila_sankhya.sql

create table if not exists public.sankhya_integration_queue (
  vehicle_id uuid primary key references public.vehicles(id) on delete cascade,
  plate text not null,
  status text not null default 'AGUARDANDO_ENVIO'
    check (status in ('AGUARDANDO_ENVIO', 'CADASTRADO', 'JA_EXISTIA', 'ERRO')),
  message text,
  codveiculo_sankhya integer,
  approved_by uuid,
  approved_by_email text,
  approved_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.sankhya_integration_queue enable row level security;

revoke all on table public.sankhya_integration_queue from public, anon, authenticated;
grant select, insert, update, delete on table public.sankhya_integration_queue to service_role;
