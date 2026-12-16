-- Remove os dados completados para o Sankhya (migração 28). Não toca em
-- veículos, cadastros, fila, disponibilidade nem ocupação.
drop table if exists public.sankhya_vehicle_complement;
