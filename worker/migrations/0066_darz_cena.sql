-- Dārzniecība: cenu pieteikumi (pieteikums ar bildēm pirms → SIA cena → saskaņošana → izpilde). Tikai ADD.
ALTER TABLE darz_visit ADD COLUMN cena REAL NOT NULL DEFAULT 0;
ALTER TABLE darz_visit ADD COLUMN cena_st TEXT NOT NULL DEFAULT '';
ALTER TABLE darz_visit ADD COLUMN cena_lidz TEXT NOT NULL DEFAULT '';
ALTER TABLE darz_visit ADD COLUMN cena_kas TEXT NOT NULL DEFAULT '';
ALTER TABLE darz_visit ADD COLUMN cena_apst TEXT NOT NULL DEFAULT '';
ALTER TABLE darz_visit ADD COLUMN cena_piez TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS darz_visit_cena ON darz_visit (cena_st, statuss);
