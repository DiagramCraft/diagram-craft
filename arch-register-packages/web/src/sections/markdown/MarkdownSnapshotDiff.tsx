import { useMemo } from 'react';
import type { DocumentMetadata, DocumentType } from '@arch-register/api-types/documentContract';
import { renderMarkdownPreview } from './preview/mdxRenderNode';
import { diffMarkdown, type DiffRow } from './diff/markdownDiff';
import { MarkdownPropertiesDiffPanel } from './MarkdownPropertiesPanel';
import styles from './MarkdownEditorScreen.module.css';

const DiffRowView = ({ row }: { row: DiffRow }) => {
  if (row.kind === 'unchanged') {
    return (
      <div className={`${styles.diffRow} ${styles.diffRowUnchanged}`}>
        <div className={styles.article}>{renderMarkdownPreview(row.nodes)}</div>
      </div>
    );
  }
  if (row.kind === 'added') {
    return (
      <div className={`${styles.diffRow} ${styles.diffRowAdded}`}>
        <div className={styles.diffRowMarker}>+</div>
        <div className={styles.article}>{renderMarkdownPreview(row.nodes)}</div>
      </div>
    );
  }
  if (row.kind === 'removed') {
    return (
      <div className={`${styles.diffRow} ${styles.diffRowRemoved}`}>
        <div className={styles.diffRowMarker}>−</div>
        <div className={styles.article}>{renderMarkdownPreview(row.nodes)}</div>
      </div>
    );
  }
  return (
    <div className={`${styles.diffRow} ${styles.diffRowModified}`}>
      <div className={styles.article} dangerouslySetInnerHTML={{ __html: row.inlineHtml }} />
    </div>
  );
};

const metadataEqual = (
  left: DocumentMetadata[string] | undefined,
  right: DocumentMetadata[string] | undefined
) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

type Snapshot = {
  body: string;
  metadata: DocumentMetadata;
  documentTypeId: string | null;
};

export const MarkdownSnapshotDiff = ({
  previous,
  next,
  documentTypes
}: {
  previous: Snapshot;
  next: Snapshot;
  documentTypes: DocumentType[];
}) => {
  const rows = useMemo(() => diffMarkdown(previous.body, next.body), [previous.body, next.body]);
  const changes = useMemo(() => {
    const keys = new Set([...Object.keys(previous.metadata), ...Object.keys(next.metadata)]);
    return [...keys]
      .sort()
      .filter(key => !metadataEqual(previous.metadata[key], next.metadata[key]))
      .map(key => ({ key, previous: previous.metadata[key], next: next.metadata[key] }));
  }, [previous.metadata, next.metadata]);
  const propertiesChanged = changes.length > 0 || previous.documentTypeId !== next.documentTypeId;

  if (rows.length === 0 && !propertiesChanged) {
    return <div className={styles.previewEmpty}>These versions are identical.</div>;
  }
  return (
    <>
      {propertiesChanged && (
        <MarkdownPropertiesDiffPanel
          documentTypes={documentTypes}
          previousDocumentTypeId={previous.documentTypeId}
          previousMetadata={previous.metadata}
          nextDocumentTypeId={next.documentTypeId}
          nextMetadata={next.metadata}
          changes={changes}
        />
      )}
      {rows.map((row, i) => (
        <DiffRowView key={i} row={row} />
      ))}
    </>
  );
};
