import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { randomBadge } from '../../helpers/isolatedWorkspace';
import { test } from '../fixtures';
import { HomePage } from '../pages/HomePage';
import { ProjectsPage } from '../pages/ProjectsPage';
import {
  authMigrationProject,
  checkoutRevampProject,
  portalRedesignProject
} from '../support/projects';
import { defaultWorkspace } from '../support/workspaces';

test.describe('projects section', () => {
  test('opens the projects section without pre-selecting a project from the workspace rail @quick', async ({
    page
  }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await homePage.goto();
    await homePage.expectLoaded(defaultWorkspace.name);
    await projectsPage.workspaceShell.openNav('projects');
    await projectsPage.expectNoProjectSelected();
  });

  test('pins a project into the pinned section and then unpins it', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(portalRedesignProject.id);
    await projectsPage.expectProjectOpened(portalRedesignProject.name);
    await projectsPage.expectProjectInSidebarGroup('Active Projects', portalRedesignProject.name);
    await projectsPage.expectProjectNotInSidebarGroup(
      'Pinned Projects',
      portalRedesignProject.name
    );

    try {
      await projectsPage.togglePinned();
      await projectsPage.expectProjectInSidebarGroup('Pinned Projects', portalRedesignProject.name);
      await projectsPage.expectProjectNotInSidebarGroup(
        'Active Projects',
        portalRedesignProject.name
      );
    } finally {
      if ((await projectsPage.pinProjectButton().getAttribute('aria-label')) === 'Unpin project') {
        await projectsPage.togglePinned();
      }
    }

    await projectsPage.expectProjectInSidebarGroup('Active Projects', portalRedesignProject.name);
    await projectsPage.expectProjectNotInSidebarGroup(
      'Pinned Projects',
      portalRedesignProject.name
    );
  });

  test('switches between active projects from the sidebar @quick', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(portalRedesignProject.id);
    await projectsPage.expectProjectOpened(portalRedesignProject.name);
    await projectsPage.expectProjectInSidebarGroup('Active Projects', checkoutRevampProject.name);

    await projectsPage.openProjectFromSidebar(checkoutRevampProject.name);
    await projectsPage.openProjectFromSidebar(portalRedesignProject.name);
  });

  test('switches to entities from the secondary sidebar @quick', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.openEntitiesSection();

    await expect(projectsPage.secondaryEntitiesRow()).toBeVisible();
  });

  test('shows the edit project dialog from the project page', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.openEditProjectDialog();
  });

  test('opens project Markdown templates from the project actions menu', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.openMarkdownTemplatesDialog();
  });

  test('opens project baseline creation from the project actions menu', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.secondaryBaselinesTab().click();
    await expect(projectsPage.projectBaselinesSection()).toBeVisible();
    await projectsPage.openCreateBaselineDialog();
  });

  test('opens project baseline creation from the Baselines tab add menu', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.secondaryBaselinesTab().click();
    await projectsPage.openCreateBaselineFromSidebar();
  });

  test('opens a project baseline in the project entity context', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);
    const baseline = await projectsPage.createProjectBaseline(
      authMigrationProject.id,
      `UI project ${Date.now()}`
    );

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.secondaryBaselinesTab().click();
    await projectsPage.page.getByTestId(`project-baseline-${baseline.id}`).click();

    await expect(projectsPage.page).toHaveURL(new RegExp(`baselineId=${baseline.id}`));
    await expect(projectsPage.page.getByRole('heading', { name: baseline.name })).toBeVisible();
    await expect(projectsPage.page.getByRole('button', { name: 'Export JSON' })).toBeVisible();
    await projectsPage.page.getByRole('button', { name: 'Remove', exact: true }).click();
    const deleteDialog = projectsPage.page.getByRole('alertdialog', { name: 'Remove baseline?' });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(
      projectsPage.page.getByRole('button', { name: /Back to (Project entities|baselines)/ })
    ).toHaveCount(0);
  });

  test('removes a project baseline and drops it from the sidebar', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);
    const baseline = await projectsPage.createProjectBaseline(
      authMigrationProject.id,
      `UI removable ${Date.now()}`
    );

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.secondaryBaselinesTab().click();
    await page.getByTestId(`project-baseline-${baseline.id}`).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page
      .getByRole('alertdialog', { name: 'Remove baseline?' })
      .getByRole('button', { name: 'Remove baseline' })
      .click();

    await expect(page).not.toHaveURL(/baselineId=/);
    await projectsPage.secondaryBaselinesTab().click();
    await expect(projectsPage.projectBaselinesSection()).toBeVisible();
    await expect(page.getByTestId(`project-baseline-${baseline.id}`)).toHaveCount(0);
  });

  test('opens dashboard editing from the project actions menu', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.openDashboardEditor();
  });

  test('keeps API Catalog widgets out of the project dashboard picker', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);

    await projectsPage.gotoProject(authMigrationProject.id);
    await projectsPage.expectProjectOpened(authMigrationProject.name);
    await projectsPage.openDashboardEditor();
    await page.getByRole('button', { name: 'Add widget', exact: true }).click();

    for (const name of [
      /API catalog stats/,
      /Open API change and deprecation cases/,
      /APIs with the most registered consumers/,
      /Data flows that cross a boundary/
    ]) {
      await expect(page.getByRole('button', { name })).toHaveCount(0);
    }
  });

  test('creates a new project from the sidebar action', async ({ page }) => {
    const projectsPage = new ProjectsPage(page, defaultWorkspace.slug);
    const projectName = `Sidebar Project ${Date.now()}`;

    await projectsPage.gotoProject(portalRedesignProject.id);
    await projectsPage.expectProjectOpened(portalRedesignProject.name);
    await projectsPage.openAddProjectDialog();
    await projectsPage.createProject({ name: projectName });
    await projectsPage.expectProjectOpened(projectName);
    await projectsPage.expectProjectInSidebarGroup('Active Projects', projectName);
  });

  test('restores project content filter and view mode without colliding with entity browser params', async ({
    page
  }) => {
    await page.goto(
      `/${defaultWorkspace.slug}/projects/${authMigrationProject.id}/folders/Test?tab=projects&q=auth&viewMode=timeline`
    );

    const filterInput = page.getByPlaceholder('Filter…');
    const listViewButton = page.locator('select:has(option[value="list"])');

    await filterInput.fill('migration');
    await listViewButton.selectOption('list');

    await expect(page).toHaveURL(/q=auth/);
    await expect(page).toHaveURL(/viewMode=timeline/);
    await expect(page).toHaveURL(/contentQuery=migration/);
    await expect(page).toHaveURL(/contentView=list/);

    await page.reload();
    await expect(filterInput).toHaveValue('migration');
    await expect(listViewButton).toHaveValue('list');

    await page.goBack();
    await expect(filterInput).toHaveValue('migration');
    await expect(page).not.toHaveURL(/contentView=list/);
    await expect(page).toHaveURL(/q=auth/);
    await expect(page).toHaveURL(/viewMode=timeline/);
    await expect(listViewButton).toHaveValue('grid');
  });

  test('navigates directly to project content folders, including nested folders', async ({
    page
  }) => {
    await page.goto(
      `/${defaultWorkspace.slug}/projects/${authMigrationProject.id}/folders/Test?contentQuery=migration&contentView=list`
    );

    await expect(page).toHaveURL(
      /\/projects\/DW-2\/folders\/Test\?contentQuery=migration&contentView=list/
    );
    await expect(page.getByPlaceholder('Filter…')).toHaveValue('migration');
    await expect(page.locator('select:has(option[value="list"])')).toHaveValue('list');

    await page.goto(`/${defaultWorkspace.slug}/projects/${authMigrationProject.id}/folders/Test`);

    await expect(page).toHaveURL(/\/projects\/DW-2\/folders\/Test$/);
    await expect(page.getByText(authMigrationProject.name, { exact: true })).toBeVisible();

    await page.goto(
      `/${defaultWorkspace.slug}/projects/${authMigrationProject.id}/folders/docs/guides`
    );

    await expect(page).toHaveURL(/\/projects\/DW-2\/folders\/docs\/guides$/);
    await expect(page.getByRole('heading', { name: 'docs/guides', exact: true })).toBeVisible();
  });

  test('finds and adds an entity beyond the first 200 results', async ({ page }) => {
    const applicationApi = '/api/application/v1';
    const post = async <T>(url: string, data: object) => {
      const response = await page.request.post(url, { data });
      await expect(response).toBeOK();
      return (await response.json()) as T;
    };

    // An isolated workspace keeps the bulk data away from the seeded entity counts
    const { url_slug: workspace } = await post<{ url_slug: string }>(
      `${applicationApi}/workspaces`,
      { name: `Entity paging ${randomUUID()}`, badge: randomBadge() }
    );
    const workspaceApi = `${applicationApi}/${workspace}`;
    const schema = await post<{ id: string }>(`${workspaceApi}/schemas`, {
      name: 'Paged type',
      fields: []
    });
    const names = Array.from(
      { length: 205 },
      (_, i) => `Paged entity ${String(i + 1).padStart(3, '0')}`
    );
    await post(`${workspaceApi}/data/bulk`, {
      entities: names.map((name, i) => ({
        _schemaId: schema.id,
        _name: name,
        _slug: `paged-entity-${i + 1}`
      }))
    });
    const project = await post<{ public_id: string }>(`${workspaceApi}/projects`, {
      name: 'Paging project'
    });

    const projectsPage = new ProjectsPage(page, workspace);
    await projectsPage.gotoProject(project.public_id);
    await projectsPage.expectProjectOpened('Paging project');
    await projectsPage.openEntitiesSection();
    await projectsPage.addEntityButton().click();

    const dialog = page.getByRole('alertdialog', { name: 'Add entity to project' });
    const result = (name: string) => dialog.getByRole('button', { name });
    await expect(result(names[0]!)).toBeVisible();
    await dialog.getByRole('button', { name: 'Next', exact: true }).press('Enter');
    await expect(result(names[50]!)).toBeVisible();

    const search = dialog.getByPlaceholder('Type to search entities…');
    await search.fill(names.at(-1)!);
    await expect(result(names.at(-1)!)).toBeVisible();
    await search.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(page.getByRole('main').getByText(names.at(-1)!)).toBeVisible();
  });
});
