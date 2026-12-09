import { useEffect, useState } from 'react';
import { Checkbox } from '@diagram-craft/app-components/Checkbox';
import { Dialog, KbdHints } from '@diagram-craft/app-components/Dialog';
import { FormCheckboxList } from '../../components/FormCheckboxList';
import type { MarkdownCloseImpactSummary } from './markdownDiagramSession';
import styles from './MarkdownCloseDialog.module.css';

const reasonText = {
  collaborative: 'Edited collaboratively while the diagram was open.',
  changed: 'Changed again after your diagram editing session ended.',
  'snapshot-unavailable':
    'The original diagram couldn’t be stored. Your saved changes will be kept.'
} as const;

export const MarkdownCloseDialog = ({
  open,
  summary,
  error,
  isClosing,
  onCancel,
  onCloseWithSelection
}: {
  open: boolean;
  summary: MarkdownCloseImpactSummary | null;
  error: string | null;
  isClosing: boolean;
  onCancel: () => void;
  onCloseWithSelection: (diagramIds: string[]) => void;
}) => {
  const hasCreatedDiagrams = (summary?.createdDiagramsToDelete.length ?? 0) > 0;
  const hasRevertableDiagrams = (summary?.revertableDiagrams.length ?? 0) > 0;
  const hasNonRevertableDiagrams = (summary?.nonRevertableDiagrams.length ?? 0) > 0;
  const [keptDiagramIds, setKeptDiagramIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) setKeptDiagramIds([]);
  }, [open]);

  const toggleDiagram = (diagramId: string) => {
    setKeptDiagramIds(current =>
      current.includes(diagramId)
        ? current.filter(currentId => currentId !== diagramId)
        : [...current, diagramId]
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      dismissible={!isClosing}
      title="Discard markdown changes?"
      width={520}
      footerLeft={isClosing ? undefined : <KbdHints hints={[['Esc', 'cancel']]} />}
      buttons={[
        { label: 'Cancel', type: 'cancel', onClick: onCancel, disabled: isClosing },
        {
          label: 'Close',
          type: 'default',
          disabled: isClosing,
          onClick: () =>
            onCloseWithSelection(
              summary?.revertableDiagrams
                .filter(diagram => !keptDiagramIds.includes(diagram.diagramId))
                .map(diagram => diagram.diagramId) ?? []
            )
        }
      ]}
    >
      <div className={styles.dialogBody}>
        <p className={styles.summary}>
          Your markdown edits will be discarded. Embedded diagram changes can be kept or reverted
          depending on how they were edited.
        </p>

        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}

        {hasCreatedDiagrams && summary && (
          <section className={styles.section}>
            <div className={styles.sectionTitle}>New embedded diagrams that will be removed</div>
            <ul className={styles.list}>
              {summary.createdDiagramsToDelete.map(diagram => (
                <li key={diagram.id} className={styles.listItem}>
                  <span>{diagram.name ?? diagram.id}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(hasRevertableDiagrams || hasNonRevertableDiagrams) && summary && (
          <section className={styles.section}>
            <div className={styles.sectionTitle}>Embedded diagrams</div>
            <div className={styles.sectionHelp}>
              Select which existing embedded diagrams to revert. Unselected diagrams will keep their
              current saved state.
            </div>
            <FormCheckboxList>
              {summary.revertableDiagrams.map(diagram => (
                <FormCheckboxList.Row
                  key={diagram.diagramId}
                  label={
                    <span className={styles.checkboxText}>
                      <span>{diagram.name}</span>
                      <span className={styles.reason}>Safe to revert.</span>
                    </span>
                  }
                >
                  <Checkbox
                    value={!keptDiagramIds.includes(diagram.diagramId)}
                    disabled={isClosing}
                    onChange={() => toggleDiagram(diagram.diagramId)}
                  />
                </FormCheckboxList.Row>
              ))}
              {summary.nonRevertableDiagrams.map(diagram => (
                <FormCheckboxList.Row
                  key={diagram.diagramId}
                  className={styles.checkboxRowDisabled}
                  label={
                    <span className={styles.checkboxText}>
                      <span>{diagram.name}</span>
                      <span className={styles.reason}>
                        {diagram.reason ? reasonText[diagram.reason] : ''}
                      </span>
                    </span>
                  }
                >
                  <Checkbox value={false} disabled onChange={() => undefined} />
                </FormCheckboxList.Row>
              ))}
            </FormCheckboxList>
          </section>
        )}
      </div>
    </Dialog>
  );
};
