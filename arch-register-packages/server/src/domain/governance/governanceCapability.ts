import { workspaceCapabilitySchema } from '@arch-register/api-types/common';
import type { WorkspaceCapability } from '@arch-register/permissions';

/**
 * Whether a stored capability name is a known workspace capability. Assignment rows written
 * before target validation may contain arbitrary names; those must never be treated as eligible.
 */
export const isWorkspaceCapability = (
  value: string | null | undefined
): value is WorkspaceCapability =>
  value != null && workspaceCapabilitySchema.safeParse(value).success;
