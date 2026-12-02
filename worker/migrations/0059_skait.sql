-- Skaitītāju nolasīšana: dzīvokļu skaitītāju reģistrs; rādījumi — ml_skait (tā pati vēsture, ko rāda Mājas lieta)
CREATE TABLE IF NOT EXISTS skait_meter (
  id TEXT PRIMARY KEY, anorm TEXT NOT NULL, dz TEXT NOT NULL DEFAULT '', veids TEXT NOT NULL, nr TEXT NOT NULL DEFAULT '', nrk TEXT NOT NULL DEFAULT '',
  vieta TEXT NOT NULL DEFAULT '', aktivs INTEGER NOT NULL DEFAULT 1, statuss TEXT NOT NULL DEFAULT '', jauns_nr TEXT NOT NULL DEFAULT '',
  kas TEXT NOT NULL DEFAULT '', laiks TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS skait_meter_a ON skait_meter (anorm, aktivs);
CREATE INDEX IF NOT EXISTS skait_meter_n ON skait_meter (nrk);
ALTER TABLE ml_skait ADD COLUMN dz TEXT NOT NULL DEFAULT '';
ALTER TABLE ml_skait ADD COLUMN mid TEXT NOT NULL DEFAULT '';
ALTER TABLE ml_skait ADD COLUMN piezime TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS ml_skait_m ON ml_skait (mid, datums);
CREATE TABLE IF NOT EXISTS skait_noacc (mid TEXT NOT NULL, men TEXT NOT NULL, kas TEXT NOT NULL DEFAULT '', laiks TEXT NOT NULL DEFAULT '', PRIMARY KEY (mid, men));
