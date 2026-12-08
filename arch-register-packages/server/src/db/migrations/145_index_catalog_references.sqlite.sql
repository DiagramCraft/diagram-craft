CREATE TABLE catalog_record_reference (
  workspace TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  field_id TEXT NOT NULL,
  target_key TEXT NOT NULL,
  PRIMARY KEY (workspace, source_record_id, field_id, target_key),
  FOREIGN KEY (workspace, source_record_id) REFERENCES catalog_record(workspace, id) ON DELETE CASCADE
);

CREATE INDEX catalog_record_reference_target_idx
  ON catalog_record_reference(workspace, target_key, source_record_id, field_id);
