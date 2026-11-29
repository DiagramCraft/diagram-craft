ALTER TABLE content_node
ADD COLUMN is_folder_default INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX idx_content_node_folder_default
ON content_node (parent_id)
WHERE is_folder_default = 1;
