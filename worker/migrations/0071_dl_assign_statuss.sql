-- Darba laiks: darbinieka–objekta piesaistes statuss (gaida / apstiprinats / nestrada), kas un kad apstiprināja.
-- Visas esošās piesaistes paliek apstiprinātas (DEFAULT), lai nekas nesalūst. Tikai «apstiprinats» dod START, atgādinājumus, tabeli.
ALTER TABLE dl_assign ADD COLUMN statuss TEXT NOT NULL DEFAULT 'apstiprinats';
ALTER TABLE dl_assign ADD COLUMN apst_kas TEXT NOT NULL DEFAULT '';
ALTER TABLE dl_assign ADD COLUMN apst_laiks TEXT NOT NULL DEFAULT '';
ALTER TABLE dl_assign ADD COLUMN avots TEXT NOT NULL DEFAULT '';
ALTER TABLE dl_assign ADD COLUMN izveidots TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS dl_assign_st ON dl_assign (statuss);
-- Darbinieka tabeles numurs un uzņēmums (no Excel importa; personas kodu NEglabā)
ALTER TABLE dl_worker ADD COLUMN tab_nr TEXT NOT NULL DEFAULT '';
ALTER TABLE dl_worker ADD COLUMN uznemums TEXT NOT NULL DEFAULT '';
