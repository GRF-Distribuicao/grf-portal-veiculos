-- Dados que o Sankhya exige e o portal não tem (ou estão vazios no portal),
-- completados pela GRF na aba Integração: tipo de rodado, tipo de carroceria e
-- anos de fabricação e do modelo (lidos do CRLV anexado).
--
-- Tabela só do Sankhya, de propósito: o portal é intocável. Nada aqui é
-- gravado em vehicles nem em vehicle_registrations (gravar nos cadastros
-- aciona o gatilho sync_vehicle_master_from_registration, que reescreve o
-- veículo, inclusive o peso). Quando o portal tem o dado, vale o do portal;
-- esta tabela só preenche o que no portal está vazio. Só service_role acessa.
--
-- Para voltar: supabase/rollback/R12_voltar_migracao_28_complemento_sankhya.sql

create table if not exists public.sankhya_vehicle_complement (
  vehicle_id uuid primary key references public.vehicles(id) on delete cascade,
  tipo_rodado text check (tipo_rodado is null or tipo_rodado in
    ('00-Não Aplicável', '01-Truck', '02-Toco', '03-Cavalo Mecânico', '04-Van', '05-Utilitário', '06-Outros')),
  tipo_carroceria text check (tipo_carroceria is null or tipo_carroceria in
    ('00-Não Aplicável', '01-Aberta', '02-Fechada/Baú', '03-Graneleira', '04-Porta Container', '05-Sider')),
  ano_fabricacao integer check (ano_fabricacao is null or ano_fabricacao between 1950 and 2100),
  ano_modelo integer check (ano_modelo is null or ano_modelo between 1950 and 2100),
  filled_by uuid,
  filled_by_email text,
  updated_at timestamptz not null default now()
);

alter table public.sankhya_vehicle_complement enable row level security;

revoke all on table public.sankhya_vehicle_complement from public, anon, authenticated;
grant select, insert, update, delete on table public.sankhya_vehicle_complement to service_role;
