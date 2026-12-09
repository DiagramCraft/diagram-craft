export type DiagramSessionRecord = { id: string; path: string; name?: string };

export type MarkdownDiagramRollbackRecord = {
  diagramId: string;
  path: string;
  name: string;
  originalContent: string;
  originalContentHash: string;
  lastSavedContentHash?: string;
  lastSavedRevision?: string;
  sawCollaborators: boolean;
};

export type MarkdownCloseDiagramReason = 'collaborative' | 'changed' | 'unverified';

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

type MarkdownDiagramSession = {
  createdDiagrams: DiagramSessionRecord[];
  rollbackRecords: MarkdownDiagramRollbackRecord[];
};

// Earlier sessions stored only the rollback record array.
type StoredSessions = Record<string, MarkdownDiagramSession | MarkdownDiagramRollbackRecord[]>;

const STORAGE_KEY = 'markdown-diagram-session-v1';

const getStorage = () => {
  if (typeof window === 'undefined') return undefined;
  return window.sessionStorage;
};

const readAllSessions = (): StoredSessions => {
  const storage = getStorage();
  if (!storage) return {};

  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return (JSON.parse(raw) as StoredSessions | null) ?? {};
  } catch {
    return {};
  }
};

const writeAllSessions = (allSessions: StoredSessions) => {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(STORAGE_KEY, JSON.stringify(allSessions));
};

const readSession = (entry: StoredSessions[string] | undefined): MarkdownDiagramSession =>
  Array.isArray(entry)
    ? { createdDiagrams: [], rollbackRecords: entry }
    : (entry ?? { createdDiagrams: [], rollbackRecords: [] });

export const getMarkdownDiagramSession = (sessionId: string) =>
  readSession(readAllSessions()[sessionId]);

const updateSession = (
  sessionId: string,
  update: (session: MarkdownDiagramSession) => MarkdownDiagramSession
) => {
  const allSessions = readAllSessions();
  const session = readSession(allSessions[sessionId]);
  const updated = update(session);
  if (updated === session) return;
  allSessions[sessionId] = updated;
  writeAllSessions(allSessions);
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
  record: {
    diagramId: string;
    path: string;
    name: string;
    originalContent: string;
  }
) => {
  updateSession(sessionId, session => {
    if (session.rollbackRecords.some(existing => existing.diagramId === record.diagramId)) {
      return session;
    }

    return {
      ...session,
      rollbackRecords: [
        ...session.rollbackRecords,
        {
          ...record,
          originalContentHash: hashDiagramContent(record.originalContent),
          sawCollaborators: false
        }
      ]
    };
  });
};

export const updateMarkdownDiagramSessionRecord = (
  sessionId: string,
  diagramId: string,
  update: Partial<MarkdownDiagramRollbackRecord>
) => {
  updateSession(sessionId, session => {
    const index = session.rollbackRecords.findIndex(record => record.diagramId === diagramId);
    if (index === -1) return session;

    const record = session.rollbackRecords[index]!;
    const rollbackRecords = [...session.rollbackRecords];
    rollbackRecords[index] = {
      ...record,
      ...update,
      sawCollaborators: record.sawCollaborators || (update.sawCollaborators ?? false)
    };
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
};

export const clearMarkdownDiagramSession = (sessionId: string) => {
  const allSessions = readAllSessions();
  delete allSessions[sessionId];
  writeAllSessions(allSessions);
};

export const buildMarkdownCloseImpactSummary = ({
  createdDiagrams,
  records,
  savedBody,
  currentContentHashes
}: {
  createdDiagrams: DiagramSessionRecord[];
  records: MarkdownDiagramRollbackRecord[];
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
