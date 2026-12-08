-- SH | Zāles pļaušana: sākuma laiks (stundas nav jāievada), kavētie (sākotnējais datums), brigādes diena (cilvēki, «pļaujam?» pēc lietus). © VAITKEVIX
ALTER TABLE pl_visit ADD COLUMN sakums TEXT NOT NULL DEFAULT '';
ALTER TABLE pl_visit ADD COLUMN kavets TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS pl_day (datums TEXT NOT NULL, brigade TEXT NOT NULL DEFAULT '', cilveki INTEGER NOT NULL DEFAULT 0, plauj INTEGER NOT NULL DEFAULT 1,
  kas TEXT NOT NULL DEFAULT '', laiks TEXT NOT NULL DEFAULT '', PRIMARY KEY (datums, brigade));
