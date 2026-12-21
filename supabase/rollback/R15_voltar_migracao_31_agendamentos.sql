-- Volta a migration 31: apaga só as marcações da aba Agendamentos.
-- A aba passa a mostrar um aviso e as outras abas do painel seguem iguais.
-- grf_occupation_records (histórico) e as demais tabelas não são tocadas.

drop table if exists public.grf_occupation_schedules;
