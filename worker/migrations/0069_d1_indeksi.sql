-- D1 lasīto rindu samazināšana (bezmaksas limits 5 M/dienā): indeksi biežajiem filtriem
CREATE INDEX IF NOT EXISTS izv_task_st ON izv_task (statuss);
CREATE INDEX IF NOT EXISTS kais_task_st ON kais_task (statuss);
CREATE INDEX IF NOT EXISTS stav_visit_st ON stav_visit (statuss, datums);
CREATE INDEX IF NOT EXISTS jobs_st ON jobs (statuss, datums);
CREATE INDEX IF NOT EXISTS objects_vad ON objects (vaditajs);
