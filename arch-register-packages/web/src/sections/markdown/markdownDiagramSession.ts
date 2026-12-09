export type DiagramSessionRecord = { id: string; path: string; name?: string };

type MarkdownDiagramSessionMetadata = {
  diagramId: string;
  path: string;
  name: string;
  lastSavedContentHash?: string;
  sawCollaborators: boolean;
};

type MarkdownDiagramRollbackRecord = MarkdownDiagramSessionMetadata & {
  originalContent: string;
  originalContentHash: string;
};

type MarkdownDiagramSessionRecord = MarkdownDiagramRollbackRecord | MarkdownDiagramSessionMetadata;

export type MarkdownCloseDiagramReason = 'collaborative' | 'changed' | 'snapshot-unavailable';

export type MarkdownCloseDiagramImpact = {
  diagramId: string;
  path: string;
  name: string;
  reason?: MarkdownCloseDiagramReason;
};

export type MarkdownCloseImpactSummary = {
  createdDiagramsToDelete: DiagramSessionRecord[];
  revertableDiagrams: MarkdownCloseDiagramImpact[];
  nonRevertableDiagrams: MarkdownCloseDiagramImpact[];
};

const STORAGE_KEY = 'markdown-diagram-session-v1';
const unavailableSnapshots = new Map<string, Map<string, MarkdownDiagramSessionMetadata>>();

const getStorage = () => {
  if (typeof window === 'undefined') return undefined;
  return window.sessionStorage;
};

const readAllSessions = (): Record<string, MarkdownDiagramRollbackRecord[]> => {
  try {
    const raw = getStorage()?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, MarkdownDiagramRollbackRecord[]>;
    return parsed;
  } catch {
    return {};
  }
};

const writeAllSessions = (allSessions: Record<string, MarkdownDiagramRollbackRecord[]>) => {
  const storage = getStorage();
  if (!storage) return false;
  storage.setItem(STORAGE_KEY, JSON.stringify(allSessions));
  return true;
};

const writeSessionRecords = (sessionId: string, records: MarkdownDiagramRollbackRecord[]) => {
  const allSessions = readAllSessions();
  allSessions[sessionId] = records;
  return writeAllSessions(allSessions);
};

export const hashDiagramContent = (content: string): string => {
  let hash = 2166136261;

  for (let i = 0; i < content.length; i++) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(16);
};

const getMarkdownDiagramRollbackRecords = (sessionId: string): MarkdownDiagramRollbackRecord[] => {
  const allSessions = readAllSessions();
  return allSessions[sessionId] ?? [];
};

export const getMarkdownDiagramSessionRecords = (
  sessionId: string
): MarkdownDiagramSessionRecord[] => [
  ...getMarkdownDiagramRollbackRecords(sessionId),
  ...(unavailableSnapshots.get(sessionId)?.values() ?? [])
];

export const rememberMarkdownDiagramOriginal = (
  sessionId: string,
  {
    diagramId,
    path,
    name,
    originalContent
  }: {
    diagramId: string;
    path: string;
    name: string;
    originalContent: string;
  }
) => {
  if (unavailableSnapshots.get(sessionId)?.has(diagramId)) return;
  const records = getMarkdownDiagramRollbackRecords(sessionId);
  if (records.some(existing => existing.diagramId === diagramId)) return;

  const metadata = { diagramId, path, name, sawCollaborators: false };
  const snapshot = {
    ...metadata,
    originalContent,
    originalContentHash: hashDiagramContent(originalContent)
  };
  try {
    if (writeSessionRecords(sessionId, [...records, snapshot])) return;
  } catch {
    // A snapshot can exceed the remaining quota or storage can be blocked.
  }

  const session =
    unavailableSnapshots.get(sessionId) ?? new Map<string, MarkdownDiagramSessionMetadata>();
  session.set(diagramId, metadata);
  unavailableSnapshots.set(sessionId, session);
};

export const updateMarkdownDiagramSessionRecord = (
  sessionId: string,
  diagramId: string,
  update: Partial<Omit<MarkdownDiagramSessionMetadata, 'diagramId'>>
) => {
  const updatedMetadata = (record: MarkdownDiagramSessionMetadata) => ({
    ...update,
    sawCollaborators: record.sawCollaborators || (update.sawCollaborators ?? false)
  });

  const session = unavailableSnapshots.get(sessionId);
  const unavailable = session?.get(diagramId);
  if (session && unavailable) {
    session.set(diagramId, { ...unavailable, ...updatedMetadata(unavailable) });
    return;
  }

  const records = getMarkdownDiagramRollbackRecords(sessionId);
  if (!records.some(record => record.diagramId === diagramId)) return;
  writeSessionRecords(
    sessionId,
    records.map(record =>
      record.diagramId === diagramId ? { ...record, ...updatedMetadata(record) } : record
    )
  );
};

export const removeMarkdownDiagramSessionRecord = (sessionId: string, diagramId: string) => {
  const session = unavailableSnapshots.get(sessionId);
  if (session?.delete(diagramId)) {
    if (!session.size) unavailableSnapshots.delete(sessionId);
    return;
  }

  const records = getMarkdownDiagramRollbackRecords(sessionId);
  const remaining = records.filter(record => record.diagramId !== diagramId);
  if (remaining.length !== records.length) writeSessionRecords(sessionId, remaining);
};

export const clearMarkdownDiagramSession = (sessionId: string) => {
  const allSessions = readAllSessions();
  if (Object.hasOwn(allSessions, sessionId)) {
    delete allSessions[sessionId];
    writeAllSessions(allSessions);
  }
  unavailableSnapshots.delete(sessionId);
};

export const buildMarkdownCloseImpactSummary = ({
  createdDiagrams,
  records,
  savedBody,
  currentContentHashes
}: {
  createdDiagrams: DiagramSessionRecord[];
  records: MarkdownDiagramSessionRecord[];
  savedBody: string;
  currentContentHashes: Record<string, string | undefined>;
}): MarkdownCloseImpactSummary => {
  const createdDiagramIdsToDelete = new Set(
    createdDiagrams.filter(record => !savedBody.includes(record.id)).map(record => record.id)
  );

  const revertableDiagrams: MarkdownCloseDiagramImpact[] = [];
  const nonRevertableDiagrams: MarkdownCloseDiagramImpact[] = [];

  for (const record of records) {
    if (!record.lastSavedContentHash) continue;
    if (createdDiagramIdsToDelete.has(record.diagramId)) continue;

    const baseImpact = {
      diagramId: record.diagramId,
      path: record.path,
      name: record.name
    };

    if (!('originalContent' in record)) {
      nonRevertableDiagrams.push({ ...baseImpact, reason: 'snapshot-unavailable' });
      continue;
    }

    if (record.sawCollaborators) {
      nonRevertableDiagrams.push({ ...baseImpact, reason: 'collaborative' });
      continue;
    }

    const currentHash = currentContentHashes[record.diagramId];
    if (currentHash !== record.lastSavedContentHash) {
      nonRevertableDiagrams.push({ ...baseImpact, reason: 'changed' });
      continue;
    }

    revertableDiagrams.push(baseImpact);
  }

  return {
    createdDiagramsToDelete: createdDiagrams.filter(record =>
      createdDiagramIdsToDelete.has(record.id)
    ),
    revertableDiagrams,
    nonRevertableDiagrams
  };
};
