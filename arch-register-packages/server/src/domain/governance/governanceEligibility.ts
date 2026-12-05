import {
  PermissionChecker,
  type WorkspaceAuthorizationContext,
  type TeamRole
} from '@arch-register/permissions';
import { isWorkspaceCapability } from './governanceCapability';
import type { GovernanceAssignmentDbResult } from './db/governanceDatabase';

const checker = new PermissionChecker();

export type EligibilityResult =
  | { eligible: true; authorizationPath: string }
  | { eligible: false; authorizationPath?: undefined };

/**
 * Matches the authenticated user (`authCtx.userId`) against an assignment target and returns the
 * authorization path that made them eligible. It does not enforce decision policy or write
 * anything: the calling operation enforces policy and stores the actor and path in the event
 * (per #2124).
 *
 * Eligibility is evaluated at decision time — not cached from when the assignment was created.
 */
export const resolveAssignmentEligibility = (
  authCtx: WorkspaceAuthorizationContext,
  assignment: GovernanceAssignmentDbResult
): EligibilityResult => {
  switch (assignment.target_type) {
    case 'user': {
      if (assignment.target_user_id === authCtx.userId) {
        return { eligible: true, authorizationPath: 'assigned_user' };
      }
      return { eligible: false };
    }
    case 'team': {
      if (!assignment.target_team_id) return { eligible: false };
      const team = authCtx.teams.some(item => item.id === assignment.target_team_id);
      const member = authCtx.teamIds.has(assignment.target_team_id);
      return team && member
        ? { eligible: true, authorizationPath: `team:${assignment.target_team_id}` }
        : { eligible: false };
    }
    case 'team_role': {
      if (!assignment.target_team_id || !assignment.target_team_role) return { eligible: false };
      const roles = authCtx.teamRolesByTeam.get(assignment.target_team_id);
      if (roles?.has(assignment.target_team_role as TeamRole)) {
        return {
          eligible: true,
          authorizationPath: `team_role:${assignment.target_team_id}:${assignment.target_team_role}`
        };
      }
      return { eligible: false };
    }
    case 'capability': {
      const capability = assignment.target_capability;
      if (!isWorkspaceCapability(capability)) return { eligible: false };
      if (checker.hasWorkspaceCapability(authCtx, capability)) {
        return { eligible: true, authorizationPath: `capability:${assignment.target_capability}` };
      }
      return { eligible: false };
    }
    default:
      return { eligible: false };
  }
};

export const isEligibleForAssignment = (
  authCtx: WorkspaceAuthorizationContext,
  assignment: GovernanceAssignmentDbResult
): boolean => resolveAssignmentEligibility(authCtx, assignment).eligible;
