-- Desfaz a consulta diária do Sankhya (migração 27).
--
-- 1) (Opcional) Desmarcar o que uma execução marcou como cadastrado no
--    Sankhya. Troque 123 pelo id da execução (sankhya_vehicle_sync_runs.id).
--    Só volta a false quem a própria execução marcou.
--
--    update public.vehicles v
--       set sankhya_registered = false
--      from public.sankhya_vehicle_sync_runs r
--     where r.id = 123 and v.id = any(r.marked_vehicle_ids);
--
-- 2) Apagar as tabelas da consulta. Não toca em veículos, cadastros,
--    disponibilidade nem ocupação.
drop table if exists public.sankhya_vehicle_sync_runs;
drop table if exists public.sankhya_vehicle_snapshot;
