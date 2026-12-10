CREATE TABLE assessment_cycle (
  workspace TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  occurrence INTEGER NOT NULL,
  mode TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '[]',
  scope_conditions TEXT NOT NULL DEFAULT '[]',
  fields TEXT NOT NULL DEFAULT '[]',
  groups TEXT NOT NULL DEFAULT '[]',
  entity_ids TEXT NOT NULL DEFAULT '[]',
  closed_at TEXT NOT NULL,
  PRIMARY KEY (workspace, assessment_id, occurrence),
  FOREIGN KEY (assessment_id) REFERENCES assessment(id) ON DELETE CASCADE
);
