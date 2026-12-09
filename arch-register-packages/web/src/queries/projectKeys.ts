/** Use the workspace URL slug and the caller's project ID (public ID or internal UUID) as supplied. */
export const projectKeys = {
  all: ['projects'] as const,
  lists: () => [...projectKeys.all, 'list'] as const,
  list: (workspaceSlug: string) => [...projectKeys.lists(), workspaceSlug] as const,
  details: () => [...projectKeys.all, 'detail'] as const,
  workspaceDetails: (workspaceSlug: string) => [...projectKeys.details(), workspaceSlug] as const,
  detail: (workspaceSlug: string, projectId: string) =>
    [...projectKeys.workspaceDetails(workspaceSlug), projectId] as const
};

/**
 * Use the workspace URL slug. Entity project lists use the internal entity UUID.
 * Other keys use the supplied project or entity ID verbatim.
 */
export const projectEntityKeys = {
  workspaceProjects: (workspaceSlug: string) => ['project-entities', workspaceSlug] as const,
  projectEntities: (workspaceSlug: string, projectId: string) =>
    [...projectEntityKeys.workspaceProjects(workspaceSlug), projectId] as const,
  workspaceEntityProjects: (workspaceSlug: string) => ['entity-projects', workspaceSlug] as const,
  entityProjects: (workspaceSlug: string, entityUid: string) =>
    [...projectEntityKeys.workspaceEntityProjects(workspaceSlug), entityUid] as const,
  workspaceEntityDiagramFiles: (workspaceSlug: string) =>
    ['entity-diagram-files', workspaceSlug] as const,
  entityDiagramFiles: (workspaceSlug: string, entityId: string) =>
    [...projectEntityKeys.workspaceEntityDiagramFiles(workspaceSlug), entityId] as const
};
