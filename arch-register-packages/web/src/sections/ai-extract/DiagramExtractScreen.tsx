import { TbCheck, TbWand, TbX, TbPlus } from 'react-icons/tb';
import styles from './ExtractScreen.module.css';
import local from './DiagramExtractScreen.module.css';
import { Table } from '../../components/table/Table';
import type { useDiagramExtractController } from './useDiagramExtractController';
import { LOW_CONFIDENCE } from './diagramExtractReviewState';

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Scanning, review and done phases of the image flow; the input phase lives in ExtractScreen. */
export const DiagramExtractPhases = ({
  c
}: {
  c: ReturnType<typeof useDiagramExtractController>;
}) => {
  return (
    <>
      {c.phase === 'scanning' && (
        <div className={styles.scanning}>
          <div className={styles.scanPulse}>
            <TbWand size={22} />
          </div>
          <div className={styles.scanTitle}>
            {c.kind === 'spreadsheet' ? 'Analysing workbook…' : 'Analysing diagram…'}
          </div>
          <div className={styles.scanSub}>
            {c.kind === 'spreadsheet'
              ? 'Detecting entities and relations in the selected sheets'
              : 'Detecting components and connections'}
          </div>
        </div>
      )}

      {c.phase === 'review' && (
        <div className={styles.reviewPhase}>
          <div className={styles.reviewBar}>
            <div className={styles.reviewBarL}>
              <b>{c.nodes.length}</b> {c.kind === 'spreadsheet' ? 'entities' : 'components'}{' '}
              &middot; <b>{c.edges.length}</b> connections &middot;{' '}
              <span className={styles.sumAdd}>
                <b>{c.createCount}</b> entities and <b>{c.relationCount}</b> relations to add
              </span>
            </div>
          </div>
          {c.unmappedTypes.length > 0 && (
            <div className={local.warn}>
              Types not in your schemas: {c.unmappedTypes.join(', ')}. Choose a type per row or
              reject them.
            </div>
          )}
          {c.hasDuplicates && (
            <div className={local.warn}>
              Two new entities share a name. Rename or link one before adding.
            </div>
          )}
          {c.error && <div className={local.error}>{c.error}</div>}

          <div className={`${local.split} ${c.previewUrl ? '' : local.splitSingle}`}>
            {c.previewUrl && (
              <div className={local.imagePane}>
                <img className={local.image} src={c.previewUrl} alt="Diagram" />
              </div>
            )}
            <div className={local.listPane}>
              <div className={local.sectionTitle}>Entities</div>
              <Table.Root scroll stickyHeader wrapClassName={styles.tableWrap}>
                <Table.Head>
                  <Table.Row>
                    <Table.HeaderCell />
                    <Table.HeaderCell>Name</Table.HeaderCell>
                    <Table.HeaderCell>Type</Table.HeaderCell>
                    <Table.HeaderCell>Existing</Table.HeaderCell>
                    <Table.HeaderCell>Confidence</Table.HeaderCell>
                  </Table.Row>
                </Table.Head>
                <Table.Body>
                  {c.nodes.map(n => (
                    <Table.Row
                      key={n.tempId}
                      muted={!n.accepted}
                      className={n.confidence < LOW_CONFIDENCE ? local.lowConf : undefined}
                    >
                      <Table.CheckboxCell
                        aria-label={`Include ${n.name}`}
                        checked={n.accepted}
                        onChange={() => c.patchNode(n.tempId, { accepted: !n.accepted })}
                      />
                      <Table.Cell title={n.evidence}>
                        <input
                          className={`${styles.cellInput} ${styles.cellInputName}`}
                          value={n.name}
                          onChange={e => c.patchNode(n.tempId, { name: e.target.value })}
                        />
                      </Table.Cell>
                      <Table.Cell>
                        <select
                          className={`${styles.cellInput} ${local.select} ${n.accepted && n.mode !== 'link' && !n.schemaId ? local.needsValue : ''}`}
                          value={n.schemaId}
                          disabled={n.mode === 'link'}
                          onChange={e => c.patchNode(n.tempId, { schemaId: e.target.value })}
                        >
                          <option value="">Choose type…</option>
                          {c.schemas.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </Table.Cell>
                      <Table.Cell>
                        {n.match ? (
                          <button
                            type="button"
                            className={local.linkBtn}
                            onClick={() =>
                              c.patchNode(n.tempId, {
                                mode: n.mode === 'link' ? 'create' : 'link'
                              })
                            }
                          >
                            {n.mode === 'link'
                              ? `Linked to ${n.match.name} (undo)`
                              : `Link to ${n.match.name} (${pct(n.match.score)})`}
                          </button>
                        ) : (
                          <span className={styles.typeTag}>New</span>
                        )}
                      </Table.Cell>
                      <Table.Cell>{pct(n.confidence)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>

              <div className={local.sectionTitle}>Relations</div>
              <Table.Root scroll stickyHeader wrapClassName={styles.tableWrap}>
                <Table.Head>
                  <Table.Row>
                    <Table.HeaderCell />
                    <Table.HeaderCell>From</Table.HeaderCell>
                    <Table.HeaderCell>To</Table.HeaderCell>
                    <Table.HeaderCell>Relation type</Table.HeaderCell>
                    <Table.HeaderCell>Confidence</Table.HeaderCell>
                  </Table.Row>
                </Table.Head>
                <Table.Body>
                  {c.edges.map(e => (
                    <Table.Row
                      key={e.id}
                      muted={!e.accepted}
                      className={e.confidence < LOW_CONFIDENCE ? local.lowConf : undefined}
                    >
                      <Table.CheckboxCell
                        aria-label="Include relation"
                        checked={e.accepted}
                        onChange={() => c.patchEdge(e.id, { accepted: !e.accepted })}
                      />
                      <Table.Cell title={e.evidence}>
                        {e.direction === 'backward'
                          ? c.nodeLabel(e.targetTempId)
                          : c.nodeLabel(e.sourceTempId)}
                      </Table.Cell>
                      <Table.Cell>
                        {e.direction === 'backward'
                          ? c.nodeLabel(e.sourceTempId)
                          : c.nodeLabel(e.targetTempId)}
                        {(e.direction === 'both' || e.direction === 'none') && (
                          <span className={local.hint}> (direction unclear)</span>
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        <select
                          className={`${styles.cellInput} ${local.select} ${e.accepted && !e.relationSchemaId ? local.needsValue : ''}`}
                          value={e.relationSchemaId}
                          onChange={ev => c.patchEdge(e.id, { relationSchemaId: ev.target.value })}
                        >
                          <option value="">Choose type…</option>
                          {c.relationSchemas.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </Table.Cell>
                      <Table.Cell>{pct(e.confidence)}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
            </div>
          </div>

          <div className={styles.reviewFoot}>
            <button type="button" className={styles.ghostBtn} onClick={() => c.setPhase('input')}>
              Back
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={(c.createCount === 0 && c.relationCount === 0) || c.hasDuplicates}
              onClick={c.commit}
            >
              <TbCheck size={12} /> Add {c.createCount} entities, {c.relationCount} relations
            </button>
          </div>
        </div>
      )}

      {c.phase === 'done' && (
        <div className={styles.donePhase}>
          <div className={styles.doneCheck}>
            <TbCheck size={24} />
          </div>
          <div className={styles.doneTitle}>
            Added {c.summary.entities} entities and {c.summary.relations} relations
          </div>
          {c.summary.failed > 0 && (
            <div className={styles.doneSub}>
              <TbX size={11} /> {c.summary.failed} relations could not be created (for example the
              relation type does not allow these entity types).
            </div>
          )}
          <div className={styles.doneActions}>
            <button type="button" className={styles.primaryBtn} onClick={c.viewEntities}>
              View in Entities
            </button>
            <button type="button" className={styles.ghostBtn} onClick={c.reset}>
              <TbPlus size={12} /> Extract another
            </button>
          </div>
        </div>
      )}
    </>
  );
};
