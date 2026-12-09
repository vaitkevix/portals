-- Cita darba apjoms (reizes:N / dienas:N / datums:YYYY-MM-DD); vecie darbi paliek ar ''
ALTER TABLE jobs ADD COLUMN apjoms TEXT NOT NULL DEFAULT '';
