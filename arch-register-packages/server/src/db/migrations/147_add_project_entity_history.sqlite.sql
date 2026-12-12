-- @creates project_entity_history
-- Closed project membership intervals. project_entity holds the current links only.
CREATE TABLE project_entity_history (
  workspace  TEXT    NOT NULL,
  project_id TEXT    NOT NULL,
  entity_id  TEXT    NOT NULL,
  created_at TEXT        NOT NULL,
  removed_at TEXT        NOT NULL,
  FOREIGN KEY (workspace, project_id) REFERENCES project(workspace, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace, entity_id) REFERENCES catalog_record(workspace, id) ON DELETE CASCADE
);

CREATE INDEX project_entity_history_workspace_project_idx
  ON project_entity_history(workspace, project_id);
CREATE INDEX project_entity_history_workspace_entity_idx
  ON project_entity_history(workspace, entity_id);
