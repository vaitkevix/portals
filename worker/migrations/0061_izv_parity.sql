-- Izvešana kā Kaisāmmateriāls: atcelšanas iemesls, problēmas bilde, regulāro pieteikumu sezona (mēneši). © VAITKEVIX, SIA
-- Noklusējums: 1–12 = visu gadu (esošie regulārie pieteikumi strādā kā līdz šim).
ALTER TABLE izv_task ADD COLUMN atcelts TEXT NOT NULL DEFAULT '';
ALTER TABLE izv_task ADD COLUMN prob_foto TEXT NOT NULL DEFAULT '';
ALTER TABLE izv_reg ADD COLUMN no_men INTEGER NOT NULL DEFAULT 1;
ALTER TABLE izv_reg ADD COLUMN lidz_men INTEGER NOT NULL DEFAULT 12;
