-- Stāvvietas: maršruta secība dienā (0 = automātiski pēc īsākā ceļa; >0 = vadītājs sakārtoja ar roku). Datus nedzēš.
ALTER TABLE stav_visit ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
