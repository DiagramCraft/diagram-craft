import { readFile } from 'node:fs/promises';
import { expect, type Locator } from '@playwright/test';
import type { EntityRecord } from '@arch-register/api-types/entityContract';
import { test } from '../fixtures';
import { EntitiesPage } from '../pages/EntitiesPage';
import {
  authApiEntity,
  customerApiEntity,
  frontendAppEntity,
  notificationsApiEntity,
  seededApiEntityCount
} from '../support/entities';
import { authMigrationProject, portalRedesignProject } from '../support/projects';
import { apiSchema, componentSchema } from '../support/schemas';
import { defaultWorkspace } from '../support/workspaces';

test.describe('entities section', () => {
  test('shows entity browser @quick', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await expect(page.getByText('Architecture', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Governance', { exact: true }).first()).toBeVisible();
    await expect(entitiesPage.homeTab()).toBeVisible();
    await entitiesPage.baselinesTab().click();
    await expect(entitiesPage.workspaceBaselinesSection()).toBeVisible();
  });

  test('opens workspace baseline creation from the entity actions menu', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await expect(page.getByText('Architecture', { exact: true }).first()).toBeVisible();
    await entitiesPage.filterByType(apiSchema.name);
    await entitiesPage.openCreateBaselineDialog();
    await expect(page.getByText('Current filters and search', { exact: true })).toBeVisible();
  });

  test('opens a workspace baseline in the entity context', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    const baseline = await entitiesPage.createWorkspaceBaseline(`UI workspace ${Date.now()}`);

    await entitiesPage.goto();
    await entitiesPage.baselinesTab().click();
    await entitiesPage.page.getByTestId(`workspace-baseline-${baseline.id}`).click();

    await expect(entitiesPage.page).toHaveURL(new RegExp(`baselineId=${baseline.id}`));
    await expect(entitiesPage.page.getByRole('heading', { name: baseline.name })).toBeVisible();
    await expect(entitiesPage.page.getByRole('button', { name: 'Export JSON' })).toBeVisible();
    await entitiesPage.page.getByRole('button', { name: 'Remove', exact: true }).click();
    const deleteDialog = entitiesPage.page.getByRole('alertdialog', { name: 'Remove baseline?' });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(entitiesPage.page.getByRole('tab', { name: 'Entities' })).toBeVisible();
    await expect(entitiesPage.page.getByRole('tab', { name: 'Relations' })).toBeVisible();
    await expect(entitiesPage.page.getByRole('tab', { name: 'Compare' })).toBeVisible();
    await entitiesPage.page.getByRole('tab', { name: 'Compare' }).click();
    await expect(
      entitiesPage.page.getByText('Compare with current state', { exact: true })
    ).toBeVisible();
    await expect(
      entitiesPage.page.getByRole('button', { name: /Back to (Entities|baselines)/ })
    ).toHaveCount(0);
  });

  test('filters entities by type in the sidebar @quick', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await entitiesPage.filterByType(apiSchema.name);
    await entitiesPage.expectFilteredResultCount(seededApiEntityCount);
  });

  test('combines, restores, and clears multiple sidebar facets', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await entitiesPage.typeFilter(apiSchema.name).click();
    await entitiesPage.typeFilter(componentSchema.name).click();

    await expect(entitiesPage.facetCheckbox(apiSchema.name)).toBeChecked();
    await expect(entitiesPage.facetCheckbox(componentSchema.name)).toBeChecked();
    await expect
      .poll(async () => Number(await entitiesPage.browserCount().textContent()))
      .toBeGreaterThan(seededApiEntityCount);

    const readFilters = () => {
      const parsed: unknown = JSON.parse(new URL(page.url()).searchParams.get('filters') ?? '[]');
      return (typeof parsed === 'string' ? JSON.parse(parsed) : parsed) as Array<{
        fieldId: string;
        op: string;
        value?: unknown;
      }>;
    };
    const selectedTypes = readFilters().filter(
      (condition: { fieldId: string }) => condition.fieldId === '_schemaId'
    );
    expect(selectedTypes).toHaveLength(2);

    await page.reload();
    await expect(entitiesPage.facetCheckbox(apiSchema.name)).toBeChecked();
    await expect(entitiesPage.facetCheckbox(componentSchema.name)).toBeChecked();

    await page.getByTestId('entity-status-filter-Production').click();
    const combinedFilters = readFilters();
    expect(combinedFilters.filter(condition => condition.fieldId === '_schemaId')).toHaveLength(2);
    expect(combinedFilters).toContainEqual({
      fieldId: '_lifecycle',
      op: 'equals',
      value: expect.any(String)
    });

    await entitiesPage.typeFilter(apiSchema.name).click();
    await expect(entitiesPage.facetCheckbox(apiSchema.name)).not.toBeChecked();
    await expect(entitiesPage.facetCheckbox(componentSchema.name)).toBeChecked();

    await page.getByTestId('entity-filter-all').click();
    await expect(entitiesPage.browserTitle()).toHaveText('All entities');
    await expect(entitiesPage.facetCheckbox(componentSchema.name)).not.toBeChecked();
  });

  test('opens an entity detail from the browser @quick', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.openEntity(authApiEntity.name);
    await entitiesPage.expectEntityDetailLoaded(authApiEntity.name);
  });

  test('enters entity edit mode without saving', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.openEntity(authApiEntity.name);
    await entitiesPage.startEditingEntity();
  });

  test('shows seeded risk affected entities in the risk editor', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.openEntity('Unauthorized Production Access');
    await entitiesPage.startEditingEntity();
    await expect(page.getByText('Affects', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('Identity Platform', { exact: true })).toBeVisible();
    await expect(page.getByText('Auth Service', { exact: true })).toBeVisible();
  });

  test('opens entity actions and detail dialogs', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.openEntity(authApiEntity.name);
    await entitiesPage.openEntityJsonDialog();
    await page.getByRole('button', { name: 'Close' }).click();
    await entitiesPage.openCollectionsDialog();
  });

  test('shows the entity browser in table view', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.switchView('table');
    await expect(page).toHaveURL(/viewMode=table/);
    await entitiesPage.expectLoaded();
  });

  test('shows the entity browser in cards view', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.switchView('cards');
    await expect(page).toHaveURL(/viewMode=cards/);
    await entitiesPage.expectLoaded();
  });

  test('shows the entity browser in tree view', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.switchView('tree');
    await expect(page).toHaveURL(/viewMode=tree/);
    await entitiesPage.expectLoaded();
  });

  test('shows filtered entities as graph roots and loads linked entities', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto({ viewMode: 'graph', q: frontendAppEntity.name });
    await expect(page).toHaveURL(/viewMode=graph/);
    await expect(entitiesPage.graphRootNodes()).toHaveCount(1);
    await expect.poll(async () => entitiesPage.graphNodes().count()).toBeGreaterThan(1);
  });

  test('filters an explore column by schema and persists the selection', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto({ viewMode: 'relation-columns', q: frontendAppEntity.name });
    await expect(page).toHaveURL(/viewMode=relation-columns/);

    const outgoingColumn = entitiesPage.exploreColumn(1);
    await expect(entitiesPage.exploreColumnMenu(1)).toBeVisible();
    await entitiesPage.selectExploreColumnSchema(1, apiSchema.name);
    await expect(outgoingColumn).toContainText(apiSchema.name);
    await expect(outgoingColumn.getByText('Auth Service', { exact: true })).toHaveCount(0);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('viewConfigs') ?? '')
      .toContain('columnSchemaIds');

    const parsedViewConfigs: unknown = JSON.parse(
      new URL(page.url()).searchParams.get('viewConfigs') ?? '{}'
    );
    const viewConfigs = (
      typeof parsedViewConfigs === 'string' ? JSON.parse(parsedViewConfigs) : parsedViewConfigs
    ) as {
      'relation-columns'?: { columnSchemaIds?: Record<string, string> };
    };
    expect(viewConfigs).toMatchObject({
      'relation-columns': { columnSchemaIds: { '1': apiSchema.id } }
    });

    await page.reload();
    await entitiesPage.expectExploreColumnSchema(1, apiSchema.name);
    await expect(
      entitiesPage.exploreColumn(1).getByText('Auth Service', { exact: true })
    ).toHaveCount(0);
  });

  test('opens Timeline snapshot and project change markers with the keyboard', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    const projectChangeNote = 'Add refresh-token rotation ahead of legacy decommission';

    await entitiesPage.goto({ viewMode: 'timeline', q: authApiEntity.name });

    const lastTimelineControl = page.getByRole('button', { name: 'Hide horizon bands' });
    const snapshot = page.getByRole('button', { name: /^Autosave snapshot 1 for Auth API, / });
    const projectChange = page.getByRole('button', {
      name: `Planned project change for ${authApiEntity.name} in ${authMigrationProject.name}, 2026-08-01, ${projectChangeNote}`,
      exact: true
    });
    const snapshotPanel = page.getByRole('button', { name: 'Open record in Entities' });
    const projectDrawer = page.getByRole('button', { name: 'Open in project plan' });
    const closeButton = page.getByRole('button', { name: 'Close drawer' });

    const checkSnapshotPanel = async () => {
      await expect(snapshotPanel).toBeVisible();
      await expect(page.getByText('Captured', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(closeButton).toBeHidden();
    };
    const checkProjectDrawer = async () => {
      await expect(projectDrawer).toBeVisible();
      await expect(page.getByText(projectChangeNote, { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(closeButton).toBeHidden();
    };

    await expect(projectChange).toBeVisible();
    await lastTimelineControl.focus();
    await page.keyboard.press('Tab');
    await expect(snapshot).toBeFocused();
    await expect(snapshot).toHaveCSS('outline-style', 'solid');
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.press(key);
      await checkSnapshotPanel();
    }

    await page.keyboard.press('Tab');
    await expect(projectChange).toBeFocused();
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.press(key);
      await checkProjectDrawer();
    }

    await snapshot.click();
    await checkSnapshotPanel();
    await projectChange.click();
    await checkProjectDrawer();

    await page.getByRole('button', { name: 'Hide project lanes' }).click();
    await lastTimelineControl.focus();
    await page.keyboard.press('Tab');
    await expect(projectChange).toBeFocused();
    await page.keyboard.press('Enter');
    await checkProjectDrawer();

    await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('project');
    await lastTimelineControl.focus();
    await page.keyboard.press('Tab');
    await expect(projectChange).toBeFocused();
    await page.keyboard.press('Space');
    await checkProjectDrawer();
  });

  test('persists the Parent + Entity + Project roadmap mode and horizon toggle', async ({
    page
  }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto({ viewMode: 'timeline' });
    await expect(page.getByText('Group', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hide horizon bands' })).toBeVisible();
    const groupSelect = page.getByText('Group', { exact: true }).locator('..').locator('select');
    await groupSelect.selectOption('owner');
    await expect(page.getByText('Horizon', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hide horizon bands' })).toBeVisible();
    await groupSelect.selectOption('capability');

    await expect(page.getByText('Horizon', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hide horizon bands' })).toBeVisible();
    await expect(page).toHaveURL(/viewConfigs=.*capability/);

    await page.getByRole('button', { name: 'Hide horizon bands' }).click();
    await expect(page.getByRole('button', { name: 'Show horizon bands' })).toBeVisible();

    await page.reload();
    await entitiesPage.expectLoaded();
    await expect(
      page.getByText('Group', { exact: true }).locator('..').locator('select')
    ).toHaveValue('capability');
    await expect(page.getByRole('button', { name: 'Show horizon bands' })).toBeVisible();
  });

  test('retries failed timeline batches while keeping loaded project groups visible', async ({
    page
  }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    const entitiesPath = `/api/application/v1/${defaultWorkspace.slug}/data`;
    await page.route(
      url => url.pathname === entitiesPath,
      async route => {
        const response = await route.fetch();
        const { items } = (await response.json()) as { items: EntityRecord[] };
        const frontend = items.find(entity => entity._uid === frontendAppEntity.id);
        const auth = items.find(entity => entity._uid === authApiEntity.id);
        if (!frontend || !auth)
          throw new Error('Expected seeded entities for both timeline batches');

        // Fill the first batch with IDs that sort before Auth API so only its request can fail.
        const filler = Array.from({ length: 199 }, (_, index) => ({
          ...frontend,
          _uid: `${frontend._uid}-timeline-${index}`,
          _publicId: `TIMELINE-${index}`
        }));
        const entities = [frontend, ...filler, auth];
        await route.fulfill({ json: { items: entities, total: entities.length } });
      }
    );

    const releaseFailure = Promise.withResolvers<void>();
    const releaseRecovery = Promise.withResolvers<void>();
    const successfulBatches: string[][] = [];
    const authBatches: string[][] = [];
    await page.route(
      url => url.pathname === `${entitiesPath}/views/timeline`,
      async route => {
        const { ids } = route.request().postDataJSON() as { ids: string[] };
        if (!ids.includes(authApiEntity.id)) {
          successfulBatches.push(ids);
          await route.continue();
          return;
        }

        authBatches.push(ids);
        if (authBatches.length === 1) {
          await releaseFailure.promise;
          await route.fulfill({
            status: 400,
            json: { defined: false, code: 'BAD_REQUEST', status: 400, message: 'Batch failed' }
          });
          return;
        }

        await releaseRecovery.promise;
        await route.continue();
      }
    );

    const loading = page.getByText('Loading timeline events…', { exact: true });
    const error = page
      .getByRole('alert')
      .filter({ hasText: 'Some timeline events could not be loaded.' });
    const retry = page.getByRole('button', { name: 'Retry failed batches' });
    const loadedGroup = page.getByTitle(portalRedesignProject.name, { exact: true });
    const missingGroup = page.getByTitle(authMigrationProject.name, { exact: true });

    try {
      await entitiesPage.goto({ viewMode: 'timeline' });
      await page.getByRole('combobox', { name: 'Group' }).selectOption('project');
      await expect(loadedGroup).toBeVisible();
      await expect(loading).toBeVisible();
      await expect(missingGroup).toHaveCount(0);

      releaseFailure.resolve();
      await expect(error).toBeVisible();
      await expect(loading).toHaveCount(0);
      await expect(loadedGroup).toBeVisible();
      await expect(missingGroup).toHaveCount(0);

      await retry.click();
      await expect(loading).toBeVisible();
      await expect(loadedGroup).toBeVisible();

      releaseRecovery.resolve();
      await expect(missingGroup).toBeVisible();
      await expect(loadedGroup).toBeVisible();
      await expect(loading).toHaveCount(0);
      await expect(error).toHaveCount(0);
      await expect(retry).toHaveCount(0);
      expect(successfulBatches.map(ids => ids.length)).toEqual([200]);
      expect(authBatches).toEqual([[authApiEntity.id], [authApiEntity.id]]);
    } finally {
      releaseFailure.resolve();
      releaseRecovery.resolve();
    }
  });

  test('aligns the timeline today line, bar, and marker with calendar headers', async ({
    page
  }) => {
    const entityName = 'Fraud Detection Service';
    const lifecycleDate = '_targetLifecycleDate';
    await page.clock.setFixedTime(new Date(2026, 0, 1));
    await page.route(/\/api\/(?:application\/v1\/)?[^/]+\/data(?:\?|$)/, async route => {
      const response = await route.fetch();
      const result = (await response.json()) as { items: EntityRecord[]; total: number };
      await route.fulfill({
        response,
        json: {
          ...result,
          items: result.items.map(entity =>
            entity._name === entityName ? { ...entity, [lifecycleDate]: '2026-01-01' } : entity
          )
        }
      });
    });

    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    await entitiesPage.goto({ viewMode: 'timeline', q: entityName });
    await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('owner');
    const start = page.getByRole('combobox', { name: 'Start', exact: true });
    const end = page.getByRole('combobox', { name: 'End', exact: true });
    const todayLine = page.getByTestId('entity-timeline-today');
    const bar = page.getByTitle(`${entityName} · Jan 1, 2026 → ongoing`, { exact: true });
    const marker = page.getByTitle(`${entityName} · target: Jan 1, 2026`, { exact: true });

    for (const [zoom, label] of [
      ['Month', "Jan '26"],
      ['Quarter', "Q1 '26"],
      ['Year', '2026']
    ] as const) {
      await page.getByTitle(zoom, { exact: true }).click();
      const header = page.getByText(label, { exact: true });
      const expectAligned = async (item: Locator, center = false) => {
        await expect
          .poll(async () => {
            const headerBox = await header.boundingBox();
            const itemBox = await item.boundingBox();
            if (!headerBox || !itemBox) return Infinity;
            return Math.abs(itemBox.x + (center ? itemBox.width / 2 : 0) - headerBox.x);
          })
          .toBeLessThan(0.5);
      };

      await end.selectOption('');
      await start.selectOption(lifecycleDate);
      await expectAligned(todayLine);
      await expectAligned(bar);

      await start.selectOption('');
      await end.selectOption(lifecycleDate);
      await expectAligned(marker, true);
    }
  });

  test('restores entity tabs through reload and browser history', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.openEntity(authApiEntity.name);
    // The "Topology" tab lives inside the "Context" sidebar section — its tab
    // bar (and the Topology trigger) only renders once that section is active.
    await page.getByText('Context', { exact: true }).click();
    await page.getByRole('tab', { name: 'Topology' }).click();
    await expect(page).toHaveURL(/tab=topology/);

    await page.reload();
    await expect(page.getByRole('tab', { name: 'Topology' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    await page.goBack();
    await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });

  test('browses normalized OpenAPI operations and keeps API filters shareable', async ({
    page
  }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await entitiesPage.seedApiSpecification(authApiEntity.id, {
      openapi: '3.1.0',
      info: { title: 'Auth API', version: 'v1' },
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            summary: 'List pets',
            responses: { '200': { description: 'ok' } }
          }
        }
      }
    });
    await entitiesPage.goto();
    await entitiesPage.openApiCatalog(authApiEntity.name);

    await expect(page.getByText('OpenAPI catalog')).toBeVisible();
    await expect(page.getByText('listPets')).toBeVisible();
    await page.getByPlaceholder('Search identifier, summary, path or channel').fill('listPets');
    await expect(page).toHaveURL(/apiQ=listPets/);

    await page.reload();
    await expect(page.getByText('listPets')).toBeVisible();
    await expect(page.getByRole('button', { name: 'View raw source' })).toHaveCount(0);
    await page.locator('summary').filter({ hasText: 'listPets' }).click();
    await page.getByRole('button', { name: 'View source' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Raw API source' })).toBeVisible();
  });

  test('browses normalized AsyncAPI messages', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    await entitiesPage.goto();
    await entitiesPage.seedApiSpecification(notificationsApiEntity.id, {
      asyncapi: '2.6.0',
      info: { title: 'Notifications', version: '1.0.0' },
      channels: {
        'orders.created': {
          publish: {
            message: { payload: { type: 'object' } }
          }
        }
      }
    });
    await entitiesPage.openApiCatalog(notificationsApiEntity.name);

    await expect(page.getByText('AsyncAPI catalog')).toBeVisible();
    await expect(page.getByText('orders.created', { exact: true })).toBeVisible();
    await expect(page.locator('summary').getByText('PUBLISH', { exact: true })).toBeVisible();
  });

  test('selects API sources and historical versions without conflating them', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);
    await entitiesPage.goto();

    const sourceARevision1 = await entitiesPage.seedApiSpecification(
      authApiEntity.id,
      {
        openapi: '3.1.0',
        info: { title: 'Auth API v1', version: '1.0.0' },
        paths: {
          '/source-a-v1': {
            get: {
              operationId: 'sourceAV1',
              responses: { '200': { description: 'ok' } }
            }
          }
        }
      },
      'source-a-v1'
    );
    await entitiesPage.seedApiSpecificationRevision(
      authApiEntity.id,
      sourceARevision1.artifactId,
      {
        openapi: '3.1.0',
        info: { title: 'Auth API v2', version: '2.0.0' },
        paths: {
          '/source-a-v2': {
            get: {
              operationId: 'sourceAV2',
              responses: { '200': { description: 'ok' } }
            }
          }
        }
      },
      'source-a-v2'
    );
    await entitiesPage.seedApiSpecification(
      authApiEntity.id,
      {
        openapi: '3.1.0',
        info: { title: 'Auth API alternate', version: '1.0.0' },
        paths: {
          '/source-b-v1': {
            get: {
              operationId: 'sourceBV1',
              responses: { '200': { description: 'ok' } }
            }
          }
        }
      },
      'source-b-v1'
    );

    await entitiesPage.goto();
    await entitiesPage.openApiCatalog(authApiEntity.name);

    await expect(
      page.getByRole('region', { name: 'API specification sources and versions' })
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /source-a-v1/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /source-a-v2/ })).toHaveCount(2);
    await expect(page.getByRole('button', { name: /source-b-v1/ })).toHaveCount(2);
    await expect(page.getByText('Select an API source')).toBeVisible();
    await expect(page.getByText('sourceAV1')).toHaveCount(0);
    await expect(page.getByText('sourceBV1')).toHaveCount(0);

    await page.getByRole('button', { name: /Historical .*source-a-v1/ }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `apiArtifactId=${sourceARevision1.artifactId}.*apiRevisionId=${sourceARevision1.revisionId}`
      )
    );
    await expect(page.getByText('Historical · source-a-v1', { exact: false })).toBeVisible();
    await expect(page.getByText('sourceAV1')).toBeVisible();
    await expect(page.getByText('sourceAV2')).toHaveCount(0);
    await expect(page.getByText('sourceBV1')).toHaveCount(0);

    await page.reload();
    await expect(page.getByText('sourceAV1')).toBeVisible();
    await expect(page.getByText('Historical · source-a-v1', { exact: false })).toBeVisible();
  });

  test('restores entity filters through reload and browser history', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.filterByType(apiSchema.name);
    await page.reload();
    await entitiesPage.expectFilteredResultCount(seededApiEntityCount);

    await page.goBack();
    await expect(entitiesPage.browserTitle()).toHaveText('All entities');
  });

  test('exports filtered entities to CSV', async ({ page }, testInfo) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await entitiesPage.filterByType(apiSchema.name);

    const [download] = await Promise.all([page.waitForEvent('download'), entitiesPage.exportCsv()]);
    const downloadPath = testInfo.outputPath('entities-export.csv');
    await download.saveAs(downloadPath);

    const csv = await readFile(downloadPath, 'utf8');
    expect(csv).toContain(customerApiEntity.name);
    expect(csv).toContain(authApiEntity.name);
    expect(csv).not.toContain(`${frontendAppEntity.id};`);
  });

  test('opens the new entity dialog', async ({ page }) => {
    const entitiesPage = new EntitiesPage(page, defaultWorkspace.slug);

    await entitiesPage.goto();
    await entitiesPage.expectLoaded();
    await entitiesPage.openNewEntityDialog();
  });

  test('restores entity content filter and view mode through reload and browser history', async ({
    page
  }) => {
    await page.goto(
      `/${defaultWorkspace.slug}/entities/${authApiEntity.publicId}/folders/security`
    );

    const filterInput = page.getByPlaceholder('Filter…');
    const listViewButton = page.locator('select:has(option[value="list"])');

    await expect(page.getByRole('heading', { name: 'Security' })).toBeVisible();

    await filterInput.fill('Threat');
    await expect(page).toHaveURL(/contentQuery=Threat/);

    await listViewButton.selectOption('list');
    await expect(page).toHaveURL(/contentView=list/);
    await expect(page.getByText('Threat Model')).toBeVisible();
    await expect(page.getByText('Name', { exact: true })).toBeVisible();

    await page.reload();
    await expect(filterInput).toHaveValue('Threat');
    await expect(page.getByText('Threat Model')).toBeVisible();
    await expect(page.getByText('Name', { exact: true })).toBeVisible();

    await page.goBack();
    await expect(filterInput).toHaveValue('Threat');
    await expect(page).not.toHaveURL(/contentView=list/);
    await expect(page.getByText('Name', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Threat Model')).toBeVisible();
  });

  test('navigates directly to nested entity content folders', async ({ page }) => {
    await page.goto(
      `/${defaultWorkspace.slug}/entities/${authApiEntity.publicId}/folders/security/guides`
    );

    await expect(page).toHaveURL(/\/entities\/API-2\/folders\/security\/guides$/);
    await expect(page.getByRole('heading', { name: 'security/guides', exact: true })).toBeVisible();
  });
});
