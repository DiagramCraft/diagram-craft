import { describe, expect, it } from 'vitest';
import {
  buildWorkspaceAuthorizationContext,
  type AuthorizationContext
} from '@arch-register/permissions';
import { resolveAssignmentEligibility } from './governanceEligibility';
import type { GovernanceAssignmentDbResult } from './db/governanceDatabase';

const now = new Date('2026-06-01T12:00:00.000Z');

const baseAssignment: GovernanceAssignmentDbResult = {
  id: 'assignment-1',
  case_id: 'case-1',
  workspace: 'ws-1',
  action: 'approve',
  target_type: 'user',
  target_user_id: null,
  target_team_id: null,
  target_team_role: null,
  target_capability: null,
  status: 'open',
  created_at: now,
  resolved_at: null
};

const makeAuthCtx = (overrides: Partial<AuthorizationContext> = {}): AuthorizationContext => ({
  userId: 'user-1',
  globalRoles: new Set(),
  globalPermissions: new Set(),
  workspaceRole: 'editor',
  workspaceRoles: new Map(),
  teamIds: new Set(),
  teamAssignments: [],
  teamRolesByTeam: new Map(),
  teams: [],
  schemas: new Map(),
  entities: new Map(),
  grants: [],
  ...overrides
});

describe('resolveAssignmentEligibility', () => {
  it('is eligible when the assignment targets exactly this user', () => {
    const authCtx = makeAuthCtx();
    const assignment = {
      ...baseAssignment,
      target_type: 'user' as const,
      target_user_id: 'user-1'
    };

    const result = resolveAssignmentEligibility(authCtx, assignment);

    expect(result).toEqual({ eligible: true, authorizationPath: 'assigned_user' });
  });

  it('is not eligible when the assignment targets a different user', () => {
    const authCtx = makeAuthCtx();
    const assignment = {
      ...baseAssignment,
      target_type: 'user' as const,
      target_user_id: 'user-2'
    };

    expect(resolveAssignmentEligibility(authCtx, assignment).eligible).toBe(false);
  });

  describe('whole-team targets', () => {
    const team = { id: 'team-1', name: 'Team 1', type: 'team' as const };
    const teamAssignment = {
      ...baseAssignment,
      target_type: 'team' as const,
      target_team_id: 'team-1'
    };
    const buildCtx = (
      teamAssignments: { teamId: string; role: 'team_admin' | 'team_reviewer' }[],
      teams = [team]
    ) =>
      buildWorkspaceAuthorizationContext({
        userId: 'user-1',
        globalRoles: [],
        workspaceRole: 'editor',
        teamAssignments,
        teams
      });

    it('is eligible for a member of the team, with any role', () => {
      const authCtx = buildCtx([{ teamId: 'team-1', role: 'team_reviewer' }]);

      expect(resolveAssignmentEligibility(authCtx, teamAssignment)).toEqual({
        eligible: true,
        authorizationPath: 'team:team-1'
      });
    });

    it('is not eligible for a nonmember', () => {
      const authCtx = buildCtx([{ teamId: 'team-2', role: 'team_admin' }], [team]);

      expect(resolveAssignmentEligibility(authCtx, teamAssignment).eligible).toBe(false);
    });

    it('is not eligible when the team no longer exists', () => {
      const authCtx = buildCtx([{ teamId: 'team-1', role: 'team_admin' }], []);

      expect(resolveAssignmentEligibility(authCtx, teamAssignment).eligible).toBe(false);
    });

    it('is not eligible once membership has been revoked after the assignment was created', () => {
      const before = buildCtx([{ teamId: 'team-1', role: 'team_admin' }]);
      expect(resolveAssignmentEligibility(before, teamAssignment).eligible).toBe(true);

      const after = buildCtx([]);
      expect(resolveAssignmentEligibility(after, teamAssignment).eligible).toBe(false);
    });

    it('is not eligible when the assignment has no target team', () => {
      const authCtx = buildCtx([{ teamId: 'team-1', role: 'team_admin' }]);

      expect(
        resolveAssignmentEligibility(authCtx, { ...teamAssignment, target_team_id: null }).eligible
      ).toBe(false);
    });
  });

  it('is eligible when the user holds the required team role for the target team', () => {
    const authCtx = makeAuthCtx({
      teamRolesByTeam: new Map([['team-1', new Set(['team_admin'] as const)]])
    });
    const assignment = {
      ...baseAssignment,
      target_type: 'team_role' as const,
      target_team_id: 'team-1',
      target_team_role: 'team_admin'
    };

    const result = resolveAssignmentEligibility(authCtx, assignment);

    expect(result).toEqual({
      eligible: true,
      authorizationPath: 'team_role:team-1:team_admin'
    });
  });

  it('is not eligible when the user holds a different role on the target team', () => {
    const authCtx = makeAuthCtx({
      teamRolesByTeam: new Map([['team-1', new Set(['team_reviewer'] as const)]])
    });
    const assignment = {
      ...baseAssignment,
      target_type: 'team_role' as const,
      target_team_id: 'team-1',
      target_team_role: 'team_admin'
    };

    expect(resolveAssignmentEligibility(authCtx, assignment).eligible).toBe(false);
  });

  it('is not eligible when the user has no role at all on the target team', () => {
    const authCtx = makeAuthCtx();
    const assignment = {
      ...baseAssignment,
      target_type: 'team_role' as const,
      target_team_id: 'team-1',
      target_team_role: 'team_admin'
    };

    expect(resolveAssignmentEligibility(authCtx, assignment).eligible).toBe(false);
  });

  it('is eligible when the user has the required workspace capability', () => {
    const authCtx = makeAuthCtx({
      workspaceRole: 'owner',
      workspaceRoles: new Map([
        [
          'owner',
          {
            id: 'owner',
            name: 'Owner',
            description: '',
            tone: '',
            builtin: true,
            capabilities: ['ent.approve']
          }
        ]
      ])
    });
    const assignment = {
      ...baseAssignment,
      target_type: 'capability' as const,
      target_capability: 'ent.approve'
    };

    const result = resolveAssignmentEligibility(authCtx, assignment);

    expect(result).toEqual({ eligible: true, authorizationPath: 'capability:ent.approve' });
  });

  it('is not eligible for an unknown capability name', () => {
    const authCtx = makeAuthCtx({ workspaceRole: 'owner' });
    const assignment = {
      ...baseAssignment,
      target_type: 'capability' as const,
      target_capability: 'ent.aprove'
    };

    expect(resolveAssignmentEligibility(authCtx, assignment).eligible).toBe(false);
  });

  it('is not eligible when the user lacks the required workspace capability', () => {
    const authCtx = makeAuthCtx({
      workspaceRole: 'viewer',
      workspaceRoles: new Map([
        [
          'viewer',
          {
            id: 'viewer',
            name: 'Viewer',
            description: '',
            tone: '',
            builtin: true,
            capabilities: []
          }
        ]
      ])
    });
    const assignment = {
      ...baseAssignment,
      target_type: 'capability' as const,
      target_capability: 'ent.approve'
    };

    expect(resolveAssignmentEligibility(authCtx, assignment).eligible).toBe(false);
  });
});
