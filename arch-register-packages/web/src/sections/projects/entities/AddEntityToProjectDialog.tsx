import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Dialog } from '@diagram-craft/app-components/Dialog';
import { TextInput } from '@diagram-craft/app-components/TextInput';
import { Select } from '@diagram-craft/app-components/Select';
import { Banner } from '../../../components/Banner';
import { Pagination } from '../../../components/Pagination';
import { useEntities } from '../../../hooks/useEntities';
import { useAddProjectEntity } from '../../../hooks/useProjects';
import { useAutoFocus } from '../../../hooks/useAutoFocus';
import { getErrorMessage } from '../../../lib/http';
import styles from './AddEntityToProjectDialog.module.css';

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;

type Props = {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  projectId: string;
  projectEntityTypes: { id: string; label: string }[];
};

export const AddEntityToProjectDialog = ({
  open,
  onClose,
  workspaceId,
  projectId,
  projectEntityTypes
}: Props) => {
  const addEntityMutation = useAddProjectEntity(workspaceId, projectId);
  const [q, setQ] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [entityType, setEntityType] = useState('');
  const [error, setError] = useState('');
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [pageIndex, setPageIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  useAutoFocus(searchRef, { enabled: open, delay: 40 });

  const {
    data: results,
    total = 0,
    isLoading,
    isError
  } = useEntities(
    workspaceId,
    {
      view: 'summary',
      q: q.trim() || undefined,
      limit: pageSize,
      offset: pageIndex * pageSize
    },
    { enabled: open }
  );

  const changeQuery = (value: string) => {
    setQ(value);
    setPageIndex(0);
  };

  // Auto-select first result
  useEffect(() => {
    if (results.length > 0 && (!selectedId || !results.find(e => e._uid === selectedId))) {
      setSelectedId(results[0]!._uid);
    }
    if (results.length === 0) setSelectedId('');
  }, [results, selectedId]);

  useEffect(() => {
    if (open) {
      setQ('');
      setSelectedId('');
      setEntityType('');
      setError('');
      setPageIndex(0);
    }
  }, [open]);

  const handleSubmit = useCallback(async () => {
    if (submittingRef.current) return;
    if (!selectedId) {
      setError('Please select an entity');
      return;
    }
    submittingRef.current = true;
    try {
      await addEntityMutation.mutateAsync({
        entity_id: selectedId,
        entity_type: entityType || null
      });
      onClose();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      submittingRef.current = false;
    }
  }, [selectedId, addEntityMutation, onClose, entityType]);

  // Moves the selection on ArrowUp/ArrowDown and returns the newly selected index
  const moveSelection = (ev: KeyboardEvent) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return undefined;
    ev.preventDefault();
    if (!results.length) return undefined;

    const idx = results.findIndex(e => e._uid === selectedId);
    const next =
      ev.key === 'ArrowDown' ? Math.min(idx + 1, results.length - 1) : Math.max(idx - 1, 0);
    setSelectedId(results[next]!._uid);
    return next;
  };

  const handleSearchKeyDown = (ev: KeyboardEvent) => {
    moveSelection(ev);
    if (ev.key === 'Enter' && selectedId) {
      ev.preventDefault();
      void handleSubmit();
    }
  };

  // Focus follows the selection, so that Enter does not reselect the previously focused row
  const handleListKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const next = moveSelection(ev);
    if (next !== undefined) ev.currentTarget.querySelectorAll('button')[next]?.focus();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add entity to project"
      width={500}
      buttons={[
        { label: 'Cancel', type: 'cancel', onClick: onClose },
        {
          label: addEntityMutation.isPending ? 'Adding...' : 'Add entity',
          type: 'default',
          disabled: addEntityMutation.isPending || !selectedId,
          onClick: () => {
            void handleSubmit();
          }
        }
      ]}
    >
      <div className={styles.aedBody}>
        {/* SEARCH */}
        <div className={styles.aedSection}>
          <div className={styles.aedLabel}>Search</div>
          <TextInput
            ref={searchRef}
            variant="search"
            value={q}
            placeholder="Type to search entities…"
            onChange={v => changeQuery(v ?? '')}
            onClear={() => changeQuery('')}
            onKeyDown={handleSearchKeyDown}
            autoComplete="off"
            style={{ width: '100%' }}
          />
        </div>

        {/* ENTITY listbox */}
        <div className={styles.aedSection}>
          <div className={styles.aedLabel}>Entity</div>
          <div key={pageIndex} className={styles.aedList} onKeyDown={handleListKeyDown}>
            {results.length === 0 ? (
              <div className={styles.aedListEmpty}>
                {isLoading
                  ? 'Searching…'
                  : isError
                    ? 'Unable to search entities.'
                    : q
                      ? 'No entities match that search.'
                      : 'No entities found.'}
              </div>
            ) : (
              results.map(e => (
                <button
                  key={e._uid}
                  type="button"
                  className={`${styles.aedItem} ${selectedId === e._uid ? styles.aedItemSelected : ''}`}
                  onClick={() => setSelectedId(e._uid)}
                >
                  <span className={styles.aedItemName}>{e._name ?? e._slug}</span>
                  <span className={styles.aedItemType}>{e._schema?.name ?? ''}</span>
                </button>
              ))
            )}
          </div>
          {total > PAGE_SIZE_OPTIONS[0]! && (
            <Pagination
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              onPageSizeChange={size => {
                setPageSize(size);
                setPageIndex(0);
              }}
              canGoPrev={pageIndex > 0}
              canGoNext={(pageIndex + 1) * pageSize < total}
              onPrev={() => setPageIndex(i => i - 1)}
              onNext={() => setPageIndex(i => i + 1)}
            />
          )}
        </div>

        {/* ROLE */}
        <div className={styles.aedSection}>
          <div className={styles.aedLabel}>Role</div>
          <Select.Root value={entityType} placeholder="None" onChange={v => setEntityType(v ?? '')}>
            <Select.Item value="">None</Select.Item>
            {projectEntityTypes.map(t => (
              <Select.Item key={t.id} value={t.id}>
                {t.label}
              </Select.Item>
            ))}
          </Select.Root>
        </div>

        {error && <Banner variant="error">{error}</Banner>}
      </div>
    </Dialog>
  );
};
