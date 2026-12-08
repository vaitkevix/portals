-- Mājas lieta: VZD atvērto datu kadastra apzīmējumu kandidāti (atrasti pēc adreses) — apstiprināt / noraidīt
CREATE TABLE IF NOT EXISTS ml_vzd (
  anorm TEXT NOT NULL,
  part TEXT NOT NULL DEFAULT '',
  bnr TEXT NOT NULL,
  statuss TEXT NOT NULL DEFAULT 'kand',
  info TEXT NOT NULL DEFAULT '{}',
  atrasts TEXT NOT NULL DEFAULT '',
  kas TEXT NOT NULL DEFAULT '',
  laiks TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (anorm, part, bnr)
);
