## Scope

- These instructions apply to the entire repository unless a deeper `AGENTS.md` overrides them.
- Coding agents must never create commits or push to any remote, including when resolving merge conflicts. Leave the
  changes uncommitted for the user to review and publish.

## Repo Overview

- This repository is a `pnpm` workspace monorepo.
- The main browser app lives in `packages/main`.
- Core diagram and rendering logic is split across `packages/model`, `packages/geometry`, `packages/canvas`,
  `packages/canvas-app`, `packages/canvas-nodes`, and `packages/canvas-edges`.
- Shared utilities live in `packages/utils` and collaboration code lives in `packages/collaboration`.
- Electron code lives in `packages/electron-app` and `packages/electron-client-api`.
- Server code lives in `packages/server-main`.
- Arch Register lives in `arch-register-packages/` for architecture entities, schemas, projects, permissions, and docs.
  Key packages are `api-types`, `server`, `web`, `permissions`, and `e2e`.
- The docs site lives in `docs-site/`: Docusaurus for Diagram Craft and Arch Register docs, TypeDoc API pages, and
  screenshot tooling.

## Feature Maps

- The repository maintains human-readable Markdown feature maps under `feature-maps/`. These maps inventory the
  user-facing capabilities of Diagram Craft and Arch Register; they complement end-user documentation and are not
  intended to list implementation details or individual tests.
- When adding, substantially changing, removing, or deprecating a user-facing capability, update the relevant feature
  map in the same change.

## Environment

- Use `pnpm` for all package management and script execution.

## Common Commands

- Run commands from the repository root unless a package-specific workflow is clearly better.
- Install dependencies: `pnpm install`
- Start client app: `pnpm client:dev`
- Build client app: `pnpm client:build`
- Start Electron development: `pnpm electron:dev`
- Start docs site: `pnpm docs:dev`
- Build docs site: `pnpm docs:build`
- Run tests: `vitest run`
- Run TypeScript checks: `tsc`
- Run full linting: `pnpm lint`
- Run specific test file `vitest run path/to/test/file.test.ts`
- Run Arch Register API tests: `pnpm --filter @arch-register/e2e test:api`
- Run Arch Register UI tests: `pnpm --filter @arch-register/e2e test:ui`
- Run Arch Register DB contract tests: `pnpm --filter @arch-register/server test:db-contract`

## Working Guidelines

- Keep changes narrow and package-local unless the task clearly spans package boundaries.
- Preserve existing TypeScript and ESM conventions.
- Prefer updating the smallest relevant package instead of introducing new shared abstractions too early.
- Check nearby `README.md`, tests, and package-level scripts before changing behavior in a package.
- Avoid broad formatting-only edits and do not modify unrelated files.
- When changing shared model or canvas behavior, inspect downstream usage in `packages/main` and related `packages/*`
  consumers.

## GitHub Issues

- Use `gh issue view <number>` to fetch issue details before acting on an issue.
- Use `gh issue create` for new issues and `gh issue edit <number>` for updates.
- Keep issue titles and descriptions concise, with enough context for someone else to reproduce or verify the work.

## Code style

- Prefer arrow functions over function declarations.
- Path aliases configured for clean imports (e.g., `@diagram-craft/model`)
- All new code should use proper TypeScript types
- **Use `??` (nullish coalescing) instead of `||` for fallback values** to avoid falsy value issues

### File Structure Conventions

- Tests co-located with source files (`.test.ts` suffix)
- Storybook stories use `.stories.tsx` suffix
- Type definitions in `types.ts` files
- **NEVER create barrel index.ts files** - Direct imports are preferred over barrel exports
- Each module should be imported directly from its specific file path

## Validation

- Validate with the most targeted command that covers the change.
- For package-local changes, prefer running that package's tests or build script first.
- Use workspace-wide checks like `pnpm lint:tsc`, `pnpm lint`, or `pnpm test` when the change affects shared code or
  cross-package contracts.
- If you cannot run a validation command, state that clearly in your handoff.

### Git Commit Guidelines for Maintainers

- Use simple, descriptive commit messages without prefixes (no "feat:", "fix:", etc.)
- **NEVER** include references to Claude or AI assistance in commit messages
- Focus on what the change does, not how it was implemented
- Keep messages concise and clear
- When creating PRs, name it with a feat/, chore/ or fix/ prefix - and with an initial lower case in the text that
  follows
- For fixes, the PR name should state the issue rather than solution, so `fix/cannot click add button` instead of `
  fix/changed add button onclick handler`
- Keep PR summary/description very short and concise. 1-2 sentences is ideal - never more than 5.

## Files To Check Early

- Root `package.json` for workspace scripts.
- `README.md` for product and architecture context.
- `arch-register-packages/README.md` before changing Arch Register API, permissions, or web code.
- `docs-site/README.md` before changing documentation structure, TypeDoc output, or screenshots.
- The nearest package `package.json` for local scripts and dependencies.
- Any package-local `README.md` files when working in specialized areas such as server, markdown, layout, or
  text-to-diagram.


## Ground rules

- Maintainers should run `pnpm format && pnpm --filter @arch-register/server openapi:generate` and `pnpm lint` before
  committing.
