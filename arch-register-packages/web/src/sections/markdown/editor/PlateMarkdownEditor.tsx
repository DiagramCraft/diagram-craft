import { useCallback, useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { Plate, PlateContent, usePlateEditor } from 'platejs/react';
import type { Value } from 'platejs';
import { deserializeMd, serializeMd } from '@platejs/markdown';
import { DndScroller } from '@platejs/dnd';
import { handleTableKeyDown } from './PlateMarkdownEditorTable';
import { FloatingToolbar } from './PlateMarkdownEditorToolbar';
import { editorPlugins } from './PlateMarkdownEditorPlugins';
import styles from './PlateMarkdownEditor.module.css';

interface PlateMarkdownEditorProps {
  value: string;
  onChange: (markdown: string) => void;
}

export const PlateMarkdownEditor = ({ value, onChange }: PlateMarkdownEditorProps) => {
  const externalValueRef = useRef(value);
  // True while an externally applied value is flushing through Plate's onChange.
  const applyingExternalValueRef = useRef(false);

  const editor = usePlateEditor({
    plugins: editorPlugins,
    value: ed => deserializeMd(ed, value)
  });

  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      handleTableKeyDown(editor, event);
    },
    [editor]
  );

  // Sync when an external change arrives (e.g. restore from revision history)
  useEffect(() => {
    if (value === externalValueRef.current) return;
    externalValueRef.current = value;
    // Plate reports setValue as an ordinary change (flushed in a microtask). Echoing it to the
    // parent would mark freshly loaded or saved content as an unsaved edit.
    applyingExternalValueRef.current = true;
    editor.tf.setValue(deserializeMd(editor, value));
    void Promise.resolve().then(() => {
      applyingExternalValueRef.current = false;
    });
  }, [value, editor]);

  const handleChange = useCallback(
    ({ value: _editorValue }: { value: Value; editor: typeof editor }) => {
      if (applyingExternalValueRef.current) return;
      const md = serializeMd(editor);
      if (md === externalValueRef.current) return;
      externalValueRef.current = md;
      onChange(md);
    },
    [editor, onChange]
  );

  return (
    <DndProvider backend={HTML5Backend}>
      <div className={styles.editor}>
        <Plate editor={editor} onValueChange={handleChange}>
          <PlateContent
            className={styles.plateContent}
            placeholder="Start writing, or type / for commands…"
            spellCheck
            onKeyDown={onKeyDown}
          />
          <FloatingToolbar />
          <DndScroller />
        </Plate>
      </div>
    </DndProvider>
  );
};
