-- Consulta diária dos veículos no Sankhya (parte 1: só consulta e marca).
--
-- A Edge Function sankhya-veiculos lê os veículos do Sankhya e grava aqui:
-- - sankhya_vehicle_snapshot: a última leitura (código, placa, parceiro, ativo);
-- - sankhya_vehicle_sync_runs: um registro por execução, com o resultado e,
--   no modo "aplicar", a lista dos veículos que ela marcou como cadastrados
--   no Sankhya (para poder desfazer).
--
-- No portal a função só altera vehicles.sankhya_registered de false para true
-- (nunca o contrário) e a fila sankhya_integration_queue (migração 26). Não
-- cadastra nada no Sankhya. Só service_role lê e grava estas tabelas.
--
-- Para voltar: supabase/rollback/R11_voltar_migracao_27_consulta_sankhya.sql

create table if not exists public.sankhya_vehicle_snapshot (
  codveiculo integer primary key,
  plate text,
  plate_key text,
  codparc integer,
  ativo text,
  read_at timestamptz not null default now()
);

create index if not exists sankhya_vehicle_snapshot_plate_key_idx
  on public.sankhya_vehicle_snapshot (plate_key);

create table if not exists public.sankhya_vehicle_sync_runs (
  id bigserial primary key,
  mode text not null check (mode in ('simular', 'aplicar')),
  origin text not null default 'manual',
  status text not null default 'executando' check (status in ('executando', 'ok', 'erro')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  read_count integer,
  found_count integer,
  marked_count integer,
  details jsonb,
  marked_vehicle_ids uuid[] not null default '{}',
  error text
);

alter table public.sankhya_vehicle_snapshot enable row level security;
alter table public.sankhya_vehicle_sync_runs enable row level security;

revoke all on table public.sankhya_vehicle_snapshot from public, anon, authenticated;
revoke all on table public.sankhya_vehicle_sync_runs from public, anon, authenticated;
revoke all on sequence public.sankhya_vehicle_sync_runs_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.sankhya_vehicle_snapshot to service_role;
grant select, insert, update, delete on table public.sankhya_vehicle_sync_runs to service_role;
grant usage, select on sequence public.sankhya_vehicle_sync_runs_id_seq to service_role;
