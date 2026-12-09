import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useWorkspaceContext } from '../../layouts/WorkspaceContext';
import { orpcClient } from '../../lib/orpcClient';
import { createExtractedEntities, createExtractedRelation } from '../../lib/extractOperations';
import { invalidateEntityQueries } from '../../queries/entities';
import { invalidateRelationEndpoints } from '../../queries/relations';
import {
  duplicateNames,
  edgesToCreate,
  nodesToCreate,
  orientEdge,
  resolveEndpointIds,
  toDiagramRows,
  updateEdgeRow,
  updateNodeRow,
  type DiagramEdgeRow,
  type DiagramExtractPhase,
  type DiagramNodeRow
} from './diagramExtractReviewState';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
type ImageMime = (typeof MIME_TYPES)[number];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type SheetInfo = { name: string; rowCount: number; columns: string[]; truncated: boolean };

export const isSpreadsheetFile = (file: Pick<File, 'name' | 'type'>) =>
  file.type === XLSX_MIME || file.name.toLowerCase().endsWith('.xlsx');

const toBase64 = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

export const useDiagramExtractController = () => {
  const { workspaceSlug, schemas, relationSchemas } = useWorkspaceContext();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<DiagramExtractPhase>('input');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [nodes, setNodes] = useState<DiagramNodeRow[]>([]);
  const [edges, setEdges] = useState<DiagramEdgeRow[]>([]);
  const [unmappedTypes, setUnmappedTypes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<SheetInfo[]>([]);
  const [selectedSheets, setSelectedSheets] = useState<string[]>([]);
  const [inspecting, setInspecting] = useState(false);
  const [summary, setSummary] = useState<{ entities: number; relations: number; failed: number }>({
    entities: 0,
    relations: 0,
    failed: 0
  });
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl]
  );

  const kind: 'image' | 'spreadsheet' = file && isSpreadsheetFile(file) ? 'spreadsheet' : 'image';

  const selectFile = useCallback(
    async (next: File) => {
      if (next.size > MAX_IMAGE_BYTES) {
        setError('The file is larger than 10 MB.');
        return;
      }
      if (isSpreadsheetFile(next)) {
        setError(null);
        setFile(next);
        setPreviewUrl(null);
        setSheets([]);
        setSelectedSheets([]);
        setInspecting(true);
        try {
          const result = await orpcClient.ai.inspectSpreadsheet({
            params: { workspace: workspaceSlug },
            body: { file: toBase64(await next.arrayBuffer()) }
          });
          const withData = result.sheets.filter(s => s.rowCount > 0);
          setSheets(withData);
          setSelectedSheets(withData.map(s => s.name));
          if (withData.length === 0) setError('The workbook has no sheets with data.');
        } catch {
          setFile(null);
          setError('The workbook could not be read. Make sure it is a valid .xlsx file.');
        } finally {
          setInspecting(false);
        }
        return;
      }
      if (!(MIME_TYPES as readonly string[]).includes(next.type)) {
        setError('Only PNG, JPEG, WebP images and .xlsx workbooks are supported.');
        return;
      }
      setError(null);
      setSheets([]);
      setSelectedSheets([]);
      setFile(next);
      setPreviewUrl(URL.createObjectURL(next));
    },
    [workspaceSlug]
  );

  const toggleSheet = useCallback(
    (name: string) =>
      setSelectedSheets(cur => (cur.includes(name) ? cur.filter(n => n !== name) : [...cur, name])),
    []
  );

  const runExtract = useCallback(async () => {
    if (!file) return;
    setPhase('scanning');
    setError(null);
    try {
      const data = toBase64(await file.arrayBuffer());
      const result = isSpreadsheetFile(file)
        ? await orpcClient.ai.extractSpreadsheet({
            params: { workspace: workspaceSlug },
            body: { file: data, sheets: selectedSheets }
          })
        : await orpcClient.ai.extractDiagram({
            params: { workspace: workspaceSlug },
            body: { image: data, mimeType: file.type as ImageMime }
          });
      const rows = toDiagramRows(result);
      setNodes(rows.nodes);
      setEdges(rows.edges);
      setUnmappedTypes(result.unmappedTypes);
      if (rows.nodes.length === 0) {
        setError(
          isSpreadsheetFile(file)
            ? 'No entities were found in the selected sheets.'
            : 'No components were found in the image. Try a clearer or higher-resolution one.'
        );
        setPhase('input');
        return;
      }
      setPhase('review');
    } catch {
      setError(
        isSpreadsheetFile(file)
          ? 'The AI could not analyse the workbook. Check the AI settings and try again.'
          : 'The AI could not analyse the image. Check the AI settings and try again.'
      );
      setPhase('input');
    }
  }, [file, selectedSheets, workspaceSlug]);

  const patchNode = useCallback(
    (tempId: string, patch: Partial<DiagramNodeRow>) =>
      setNodes(cur => updateNodeRow(cur, tempId, r => ({ ...r, ...patch }))),
    []
  );
  const patchEdge = useCallback(
    (id: string, patch: Partial<DiagramEdgeRow>) =>
      setEdges(cur => updateEdgeRow(cur, id, r => ({ ...r, ...patch }))),
    []
  );

  const toCreate = useMemo(() => nodesToCreate(nodes), [nodes]);
  const relationsToCreate = useMemo(() => edgesToCreate(nodes, edges), [nodes, edges]);
  const duplicates = useMemo(() => duplicateNames(nodes), [nodes]);

  const commit = useCallback(async () => {
    setError(null);
    try {
      const created =
        toCreate.length > 0
          ? await createExtractedEntities(
              workspaceSlug,
              toCreate.map(n => ({ name: n.name.trim(), schemaId: n.schemaId, fields: {} })),
              file && isSpreadsheetFile(file)
                ? {
                    source: 'ai-spreadsheet-import',
                    file: file.name,
                    importedAt: new Date().toISOString()
                  }
                : {
                    source: 'ai-diagram-import',
                    image: file?.name ?? '',
                    importedAt: new Date().toISOString()
                  }
            )
          : [];
      const ids = resolveEndpointIds(
        nodes.map(n => ({ ...n, name: n.name.trim() })),
        created.map(c => ({ id: c._uid, name: c._name }))
      );
      let relations = 0;
      let failed = 0;
      for (const e of relationsToCreate) {
        const { outTempId, inTempId } = orientEdge(e);
        const outEntityId = ids.get(outTempId);
        const inEntityId = ids.get(inTempId);
        if (!outEntityId || !inEntityId) {
          failed++;
          continue;
        }
        try {
          await createExtractedRelation(workspaceSlug, {
            schemaId: e.relationSchemaId,
            inEntityId,
            outEntityId
          });
          relations++;
        } catch {
          failed++;
        }
      }
      await invalidateEntityQueries(queryClient, workspaceSlug);
      await invalidateRelationEndpoints(queryClient, workspaceSlug, [...ids.values()]);
      setSummary({ entities: created.length, relations, failed });
      setPhase('done');
    } catch {
      setError('Failed to create entities. Nothing was saved; please try again.');
    }
  }, [file, nodes, queryClient, relationsToCreate, toCreate, workspaceSlug]);

  const reset = useCallback(() => {
    setFile(null);
    setPreviewUrl(null);
    setSheets([]);
    setSelectedSheets([]);
    setNodes([]);
    setEdges([]);
    setUnmappedTypes([]);
    setError(null);
    setPhase('input');
  }, []);

  const viewEntities = useCallback(
    () => navigate({ to: '/$workspaceSlug/entities', params: { workspaceSlug } }),
    [navigate, workspaceSlug]
  );

  return {
    phase,
    setPhase,
    file,
    kind,
    sheets,
    selectedSheets,
    toggleSheet,
    inspecting,
    previewUrl,
    fileRef,
    selectFile,
    runExtract,
    nodes,
    edges,
    unmappedTypes,
    error,
    summary,
    patchNode,
    patchEdge,
    commit,
    reset,
    viewEntities,
    schemas,
    relationSchemas,
    createCount: toCreate.length,
    relationCount: relationsToCreate.length,
    hasDuplicates: duplicates.size > 0,
    nodeLabel: (tempId: string) => nodes.find(n => n.tempId === tempId)?.name ?? tempId
  };
};
