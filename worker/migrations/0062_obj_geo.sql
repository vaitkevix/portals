-- Mājas lieta = vienīgais objektu koordinātu avots (obj_info.lat/lng/geo_src). Datus nedzēš.
-- geo_src: 'app' (pārņemts no lietotnes), 'osm' (Nominatim pēc ML adreses), 'apv' (apvienotajam — māju centrs), 'roka' (admins pārvilka), 'nav' (neatrasts, lat=lng=0)
ALTER TABLE obj_info ADD COLUMN lat REAL;
ALTER TABLE obj_info ADD COLUMN lng REAL;
ALTER TABLE obj_info ADD COLUMN geo_src TEXT NOT NULL DEFAULT '';
INSERT OR IGNORE INTO obj_info (anorm) SELECT anorm FROM objects;
UPDATE obj_info SET lat = (SELECT x.lat FROM sniegs_obj x WHERE x.anorm = obj_info.anorm), lng = (SELECT x.lng FROM sniegs_obj x WHERE x.anorm = obj_info.anorm), geo_src = 'app'
  WHERE lat IS NULL AND EXISTS (SELECT 1 FROM sniegs_obj x WHERE x.anorm = obj_info.anorm AND x.lat IS NOT NULL AND x.lat != 0);
UPDATE obj_info SET lat = (SELECT x.lat FROM stav_obj x WHERE x.anorm = obj_info.anorm), lng = (SELECT x.lng FROM stav_obj x WHERE x.anorm = obj_info.anorm), geo_src = 'app'
  WHERE lat IS NULL AND EXISTS (SELECT 1 FROM stav_obj x WHERE x.anorm = obj_info.anorm AND x.lat IS NOT NULL AND x.lat != 0);
