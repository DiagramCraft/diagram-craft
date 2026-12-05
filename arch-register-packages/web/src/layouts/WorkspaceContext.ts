import { createContext, useContext } from 'react';
import type {
  WorkspaceTeam,
  SupportedCurrency,
  AssessmentType
} from '@arch-register/api-types/workspaceConfigContract';
import { Workspace, WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import { EntitySchema } from '@arch-register/api-types/schemaContract';
import { RelationSchema } from '@arch-register/api-types/relationSchemaContract';
import { Project } from '@arch-register/api-types/projectCrudContract';
import { WorkspaceEnum } from '@arch-register/api-types/enumContract';
import { SharedFieldGroup } from '@arch-register/api-types/fieldGroupContract';
import { Category } from '@arch-register/api-types/categoryContract';
import type { ConfigLoadStatus } from '../hooks/useWorkspaceConfig';
export type ProjectEntityType = { id: string; label: string; sort_order: number };

export type WorkspaceContextType = {
  workspace: Workspace | null;
  workspaceSlug: string;
  schemas: EntitySchema[];
  relationSchemas: RelationSchema[];
  enums: WorkspaceEnum[];
  fieldGroups?: SharedFieldGroup[];
  categories: Category[];
  projects: Project[];
  lifecycleStates: WorkspaceLifecycleState[];
  teams: WorkspaceTeam[];
  projectEntityTypes: ProjectEntityType[];
  assessmentTypes: AssessmentType[];
  currencies: { currencies: SupportedCurrency[]; default_currency: string };
  configStatus: {
    lifecycleStates: ConfigLoadStatus;
    assessmentTypes: ConfigLoadStatus;
    currencies: ConfigLoadStatus;
  };
  permissions: {
    canManageWorkspaces: boolean;
    canAdministerWorkspace?: boolean;
    canViewSchemas: boolean;
    canEditSchemas: boolean;
    canManageTeams: boolean;
    canViewAudit: boolean;
    canCreateProjects: boolean;
    canCreateEntities: boolean;
    canManageMembers: boolean;
    canManageJobs: boolean;
    canManageViews: boolean;
    canManageDashboard: boolean;
    canManageAdminViews: boolean;
  };
  availableSettingsSections: string[];
  defaultSettingsSection: string | null;
  openAddProjectDialog: () => void;
  openAddEntityDialog: (preselectedSchemaId?: string | null) => void;
};

export const WorkspaceContext = createContext<WorkspaceContextType>(null!);

export const useWorkspaceContext = () => useContext(WorkspaceContext);
