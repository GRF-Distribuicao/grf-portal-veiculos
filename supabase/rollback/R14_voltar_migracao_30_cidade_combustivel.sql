-- Volta a migração 30: tira cidade e combustível do complemento e apaga a cópia
-- das cidades e as opções de combustível. Não mexe em nenhuma tabela do portal
-- nem no Sankhya.

alter table public.sankhya_vehicle_complement
  drop column if exists combustivel,
  drop column if exists codcid;

drop table if exists public.sankhya_combustivel;
drop table if exists public.sankhya_cidade;
