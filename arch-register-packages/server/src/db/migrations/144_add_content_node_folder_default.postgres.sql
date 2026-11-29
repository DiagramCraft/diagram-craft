ALTER TABLE content_node
ADD COLUMN is_folder_default BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX idx_content_node_folder_default
ON content_node (parent_id)
WHERE is_folder_default;
