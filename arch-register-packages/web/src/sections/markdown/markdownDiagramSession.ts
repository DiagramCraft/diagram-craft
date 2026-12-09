export type DiagramSessionRecord = { id: string; path: string; name?: string };

type MarkdownDiagramSessionMetadata = {
  diagramId: string;
  path: string;
  name: string;
  lastSavedContentHash?: string;
  lastSavedRevision?: string;
  sawCollaborators: boolean;
};

type MarkdownDiagramRollbackRecord = MarkdownDiagramSessionMetadata & {
  originalContent: string;
  originalContentHash: string;
};

type MarkdownDiagramSessionRecord = MarkdownDiagramRollbackRecord | MarkdownDiagramSessionMetadata;

export type MarkdownCloseDiagramReason =
  | 'collaborative'
  | 'changed'
  | 'unverified'
  | 'snapshot-unavailable';

export type MarkdownCloseDiagramImpact = {
  diagramId: string;
  path: string;
  name: string;
};

export type MarkdownCloseImpactSummary = {
  createdDiagramsToDelete: DiagramSessionRecord[];
  revertableDiagrams: (MarkdownCloseDiagramImpact & { expectedRevision: string })[];
  nonRevertableDiagrams: (MarkdownCloseDiagramImpact & { reason: MarkdownCloseDiagramReason })[];
};

type StoredSession = {
  createdDiagrams: DiagramSessionRecord[];
  rollbackRecords: MarkdownDiagramRollbackRecord[];
};

// Earlier sessions stored only the rollback record array.
type StoredSessions = Record<string, StoredSession | MarkdownDiagramRollbackRecord[]>;

const STORAGE_KEY = 'markdown-diagram-session-v1';
const unavailableSnapshots = new Map<string, Map<string, MarkdownDiagramSessionMetadata>>();

const getStorage = () => {
  if (typeof window === 'undefined') return undefined;
  return window.sessionStorage;
};

const readAllSessions = (): StoredSessions => {
  try {
    const raw = getStorage()?.getItem(STORAGE_KEY);
    if (!raw) return {};
    return (JSON.parse(raw) as StoredSessions | null) ?? {};
  } catch {
    return {};
  }
};

const writeAllSessions = (allSessions: StoredSessions) => {
  const storage = getStorage();
  if (!storage) return false;
  storage.setItem(STORAGE_KEY, JSON.stringify(allSessions));
  return true;
};

const readSession = (entry: StoredSessions[string] | undefined): StoredSession =>
  Array.isArray(entry)
    ? { createdDiagrams: [], rollbackRecords: entry }
    : (entry ?? { createdDiagrams: [], rollbackRecords: [] });

export const getMarkdownDiagramSession = (sessionId: string) => {
  const { createdDiagrams, rollbackRecords } = readSession(readAllSessions()[sessionId]);
  const records: MarkdownDiagramSessionRecord[] = [
    ...rollbackRecords,
    ...(unavailableSnapshots.get(sessionId)?.values() ?? [])
  ];
  return { createdDiagrams, records };
};

const updateSession = (sessionId: string, update: (session: StoredSession) => StoredSession) => {
  const allSessions = readAllSessions();
  const session = readSession(allSessions[sessionId]);
  const updated = update(session);
  if (updated === session) return true;
  allSessions[sessionId] = updated;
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

export const rememberCreatedMarkdownDiagram = (sessionId: string, record: DiagramSessionRecord) => {
  updateSession(sessionId, session => {
    if (session.createdDiagrams.some(existing => existing.id === record.id)) return session;
    return { ...session, createdDiagrams: [...session.createdDiagrams, record] };
  });
};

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

  const metadata = { diagramId, path, name, sawCollaborators: false };
  try {
    const stored = updateSession(sessionId, session => {
      if (session.rollbackRecords.some(existing => existing.diagramId === diagramId)) {
        return session;
      }

      const snapshot = {
        ...metadata,
        originalContent,
        originalContentHash: hashDiagramContent(originalContent)
      };
      return { ...session, rollbackRecords: [...session.rollbackRecords, snapshot] };
    });
    if (stored) return;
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

  updateSession(sessionId, session => {
    const index = session.rollbackRecords.findIndex(record => record.diagramId === diagramId);
    if (index === -1) return session;

    const record = session.rollbackRecords[index]!;
    const rollbackRecords = [...session.rollbackRecords];
    rollbackRecords[index] = { ...record, ...updatedMetadata(record) };
    return { ...session, rollbackRecords };
  });
};

export const removeMarkdownDiagramRollbackRecord = (sessionId: string, diagramId: string) => {
  updateSession(sessionId, session => {
    const rollbackRecords = session.rollbackRecords.filter(
      record => record.diagramId !== diagramId
    );
    return rollbackRecords.length === session.rollbackRecords.length
      ? session
      : { ...session, rollbackRecords };
  });
};

export const removeCreatedMarkdownDiagram = (sessionId: string, diagramId: string) => {
  updateSession(sessionId, session => ({
    createdDiagrams: session.createdDiagrams.filter(record => record.id !== diagramId),
    rollbackRecords: session.rollbackRecords.filter(record => record.diagramId !== diagramId)
  }));
  const session = unavailableSnapshots.get(sessionId);
  if (session?.delete(diagramId) && !session.size) unavailableSnapshots.delete(sessionId);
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

  const revertableDiagrams: MarkdownCloseImpactSummary['revertableDiagrams'] = [];
  const nonRevertableDiagrams: MarkdownCloseImpactSummary['nonRevertableDiagrams'] = [];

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

    if (!record.lastSavedRevision) {
      nonRevertableDiagrams.push({ ...baseImpact, reason: 'unverified' });
      continue;
    }

    const currentHash = currentContentHashes[record.diagramId];
    if (currentHash !== record.lastSavedContentHash) {
      nonRevertableDiagrams.push({ ...baseImpact, reason: 'changed' });
      continue;
    }

    revertableDiagrams.push({ ...baseImpact, expectedRevision: record.lastSavedRevision });
  }

  return {
    createdDiagramsToDelete: createdDiagrams.filter(record =>
      createdDiagramIdsToDelete.has(record.id)
    ),
    revertableDiagrams,
    nonRevertableDiagrams
  };
};
