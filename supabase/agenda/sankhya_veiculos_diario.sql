-- Agendamento diário da consulta de veículos no Sankhya (função
-- sankhya-veiculos). NÃO é migração: rodar só depois que a simulação manual
-- tiver sido conferida pela GRF.
--
-- Antes de rodar, guarde o token no cofre do Supabase (SQL Editor), com o
-- MESMO valor do segredo SANKHYA_SYNC_TOKEN da função:
--   select vault.create_secret('<o token>', 'sankhya_sync_token');
--
-- Roda todo dia às 06:00 de Brasília (09:00 UTC) no modo "aplicar"
-- (marca no portal os veículos que já existem ativos no Sankhya; nunca
-- desmarca e não cadastra nada no Sankhya).
--
-- Para desligar:  select cron.unschedule('sankhya-veiculos-diario');

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'sankhya-veiculos-diario',
  '0 9 * * *',
  $$
  select net.http_post(
    url := 'https://yxvzbcqtcfgmsptrqsfa.supabase.co/functions/v1/sankhya-veiculos',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'sankhya_sync_token')
    ),
    body := '{"modo":"aplicar","origem":"agendada"}'::jsonb,
    timeout_milliseconds := 150000
  );
  $$
);
