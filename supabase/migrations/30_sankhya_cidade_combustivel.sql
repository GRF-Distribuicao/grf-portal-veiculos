-- Cidade e combustível do veículo para o cadastro no Sankhya.
--
-- O primeiro envio de teste foi recusado pelo Sankhya porque a cidade do
-- veículo (TGFVEI.CODCID) é obrigatória. A GRF decidiu completar a cidade e o
-- combustível no "Completar dados" da aba Integração.
--
-- - sankhya_cidade: cópia da lista de cidades do Sankhya (entidade Cidade),
--   preenchida pela função sankhya-veiculos (modo atualizar_cidades), que só
--   LÊ o Sankhya. Serve para a GRF buscar a cidade pelo nome, com a UF.
-- - sankhya_combustivel: as opções de combustível que a aba oferece (código do
--   Sankhya + descrição). Começa vazia: os códigos só entram depois que a GRF
--   confirmar cada um (o Sankhya grava um código, não o nome).
-- - sankhya_vehicle_complement ganha codcid e combustivel.
--
-- O portal continua intocável: nada aqui é gravado em vehicles nem em
-- vehicle_registrations. Só service_role acessa.
--
-- Para voltar: supabase/rollback/R14_voltar_migracao_30_cidade_combustivel.sql

create table if not exists public.sankhya_cidade (
  codcid integer primary key,
  nome text not null,
  uf text,
  codmunfis text,
  updated_at timestamptz not null default now()
);

alter table public.sankhya_cidade enable row level security;
revoke all on table public.sankhya_cidade from public, anon, authenticated;
grant select, insert, update, delete on table public.sankhya_cidade to service_role;

create table if not exists public.sankhya_combustivel (
  codigo text primary key check (codigo ~ '^[A-Z0-9]{1,3}$'),
  descricao text not null,
  ordem integer not null default 0
);

alter table public.sankhya_combustivel enable row level security;
revoke all on table public.sankhya_combustivel from public, anon, authenticated;
grant select, insert, update, delete on table public.sankhya_combustivel to service_role;

alter table public.sankhya_vehicle_complement
  add column if not exists codcid integer check (codcid is null or codcid > 0),
  add column if not exists combustivel text check (combustivel is null or combustivel ~ '^[A-Z0-9]{1,3}$');
