-- Kaisāmmateriāls = Izvešanas iespējas: vēsture, steidzams + termiņš, dzēšana (ieraksts paliek, statuss «Atcelts» + dzests). © VAITKEVIX, SIA
ALTER TABLE kais_task ADD COLUMN vesture TEXT NOT NULL DEFAULT '';
ALTER TABLE kais_task ADD COLUMN steidzami INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kais_task ADD COLUMN termins TEXT NOT NULL DEFAULT '';
ALTER TABLE kais_task ADD COLUMN dzests TEXT NOT NULL DEFAULT '';
