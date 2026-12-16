-- Cadastro de veículos no Sankhya (parte 2): a fila ganha o status ENVIANDO
-- e o registro do que foi enviado.
--
-- ENVIANDO é a trava: a função sankhya-veiculos (modo "cadastrar") só envia um
-- veículo depois de trocar o status de AGUARDANDO_ENVIO/ERRO para ENVIANDO numa
-- única instrução, então o mesmo veículo não é enviado duas vezes ao mesmo
-- tempo. sent_payload guarda exatamente os campos enviados ao Sankhya e
-- sent_at quando foram enviados (auditoria).
--
-- Só mexe na tabela da fila (migração 26). Nenhuma tabela do portal muda.
--
-- Para voltar: supabase/rollback/R13_voltar_migracao_29_envio_sankhya.sql

alter table public.sankhya_integration_queue
  drop constraint if exists sankhya_integration_queue_status_check;

alter table public.sankhya_integration_queue
  add constraint sankhya_integration_queue_status_check
  check (status in ('AGUARDANDO_ENVIO', 'ENVIANDO', 'CADASTRADO', 'JA_EXISTIA', 'ERRO'));

alter table public.sankhya_integration_queue
  add column if not exists sent_at timestamptz,
  add column if not exists sent_payload jsonb;
