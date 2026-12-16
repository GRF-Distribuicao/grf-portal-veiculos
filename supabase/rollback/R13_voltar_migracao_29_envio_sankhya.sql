-- Volta a migração 29: tira o status ENVIANDO e as colunas do envio.
-- Um veículo que estiver ENVIANDO vira ERRO (confira a placa no Sankhya antes
-- de enviar de novo). Não mexe em nenhuma tabela do portal nem no Sankhya.

update public.sankhya_integration_queue
   set status = 'ERRO',
       message = 'Envio interrompido pela volta da migração 29; confira a placa no Sankhya.',
       updated_at = now()
 where status = 'ENVIANDO';

alter table public.sankhya_integration_queue
  drop constraint if exists sankhya_integration_queue_status_check;

alter table public.sankhya_integration_queue
  add constraint sankhya_integration_queue_status_check
  check (status in ('AGUARDANDO_ENVIO', 'CADASTRADO', 'JA_EXISTIA', 'ERRO'));

alter table public.sankhya_integration_queue
  drop column if exists sent_payload,
  drop column if exists sent_at;
