-- Remove a fila de cadastro no Sankhya (migração 26). Não toca em veículos,
-- cadastros, disponibilidade nem ocupação. A aba Integração volta a mostrar a
-- fila vazia.
drop table if exists public.sankhya_integration_queue;
