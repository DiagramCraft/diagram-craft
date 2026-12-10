CREATE TABLE IF NOT EXISTS assessment_cycle (
  workspace UUID NOT NULL,
  assessment_id UUID NOT NULL,
  occurrence INTEGER NOT NULL,
  mode TEXT NOT NULL,
  scope JSONB NOT NULL DEFAULT '[]',
  scope_conditions JSONB NOT NULL DEFAULT '[]',
  fields JSONB NOT NULL DEFAULT '[]',
  groups JSONB NOT NULL DEFAULT '[]',
  entity_ids JSONB NOT NULL DEFAULT '[]',
  closed_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (workspace, assessment_id, occurrence),
  FOREIGN KEY (assessment_id) REFERENCES assessment(id) ON DELETE CASCADE
);
