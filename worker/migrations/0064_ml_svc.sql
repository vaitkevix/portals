-- Pakalpojumu dati labo tikai Mājas lietā; lietotnē objekts redzams tikai ar aizpildītiem laukiem.
-- Vienreizēja pārnešana: sniegam lietotne rādīja «Traktors» pēc noklusējuma — ierakstām to, lai objekti nepazūd. Neko nedzēš.
INSERT OR IGNORE INTO sniegs_obj (anorm, aktivs, dati) SELECT anorm, 1, '{"tehnika":"Traktors"}' FROM obj_info WHERE sniegs = 1;
UPDATE sniegs_obj SET dati = json_set(CASE WHEN json_valid(dati) THEN dati ELSE '{}' END, '$.tehnika', 'Traktors')
  WHERE COALESCE(json_extract(CASE WHEN json_valid(dati) THEN dati ELSE '{}' END, '$.tehnika'), '') = '' AND anorm IN (SELECT anorm FROM obj_info WHERE sniegs = 1);
