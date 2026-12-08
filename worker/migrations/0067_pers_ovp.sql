-- Personāls: OVP (obligātā veselības pārbaude) bilde pieņemšanā — 'gaida' = pieņemts bez bildes («Gaida OVP»), 'ok' = bilde ir, '' = vecie ieraksti. © VAITKEVIX
ALTER TABLE pers_hire ADD COLUMN ovp TEXT NOT NULL DEFAULT '';
