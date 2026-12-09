import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { SEED_SCHEMA_IDS } from '@arch-register/server/db/seedData/constants';
import { randomBadge } from '../../helpers/isolatedWorkspace';
import { test } from '../fixtures';
import { DataModelPage } from '../pages/DataModelPage';
import { HomePage } from '../pages/HomePage';
import { SettingsPage } from '../pages/SettingsPage';
import { defaultWorkspace } from '../support/workspaces';

test.describe('settings section', () => {
  test('shows workspace settings @quick', async ({ page }) => {
    const settingsPage = new SettingsPage(page, defaultWorkspace.slug);

    await settingsPage.goto();
    await settingsPage.expectLoaded();
  });

  test('disables the public catalog with a stale selection', async ({ page }) => {
    const applicationApi = '/api/application/v1';
    const workspaceResponse = await page.request.post(`${applicationApi}/workspaces`, {
      data: { name: `Public catalog settings ${randomUUID()}`, badge: randomBadge() }
    });
    await expect(workspaceResponse).toBeOK();
    const { url_slug: workspace } = (await workspaceResponse.json()) as { url_slug: string };
    const workspaceApi = `${applicationApi}/${workspace}`;
    const configUrl = `${workspaceApi}/config/public-catalog`;
    const markdown = await page.request.post(`${workspaceApi}/content/markdown`, {
      data: { name: 'Temporary guide' }
    });
    await expect(markdown).toBeOK();
    const { id, path } = (await markdown.json()) as { id: string; path: string };
    await expect(
      await page.request.put(configUrl, {
        data: {
          enabled: true,
          pages: [{ nodeId: id, scope: 'workspace', publicPath: 'temporary-guide' }]
        }
      })
    ).toBeOK();
    await expect(
      await page.request.delete(`${workspaceApi}/content/files`, { params: { path } })
    ).toBeOK();

    const settingsPage = new SettingsPage(page, workspace);
    await settingsPage.goto('public-catalog');
    const enabled = page
      .getByText('Enable public catalog', { exact: true })
      .locator('../..')
      .getByRole('checkbox');
    const title = page.getByText('Title', { exact: true }).locator('../..').getByRole('textbox');
    const stalePageError = page.getByText('This Markdown page is no longer available.', {
      exact: false
    });
    const save = page.getByRole('button', { name: 'Save changes', exact: true });
    const preview = page.getByRole('button', { name: 'Preview catalog' });
    const saveCatalog = async () => {
      const response = page.waitForResponse(
        candidate => candidate.url().endsWith(configUrl) && candidate.request().method() === 'PUT'
      );
      await save.click();
      const saved = await response;
      expect(saved.ok(), await saved.text()).toBe(true);
    };

    await expect(enabled).toBeChecked();
    await expect(stalePageError).toBeVisible();
    await title.fill('Saved catalog draft');
    await expect(save).toBeDisabled();
    await enabled.uncheck();
    await expect(preview).toBeDisabled();
    await saveCatalog();

    await page.reload();
    await expect(enabled).not.toBeChecked();
    await expect(title).toHaveValue('Saved catalog draft');
    await expect(stalePageError).toBeVisible();
    await expect(preview).toBeDisabled();
    await enabled.check();
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Wiki page 1 actions' }).click();
    await page.getByRole('menuitem', { name: 'Remove', exact: true }).click();
    await expect(preview).toBeEnabled();
    await saveCatalog();
    await expect(enabled).toBeChecked();
  });

  test('runs an entity query from the query console', async ({ page }) => {
    const settingsPage = new SettingsPage(page, defaultWorkspace.slug);

    await settingsPage.goto('query-console');
    await expect(page.getByRole('heading', { name: 'Query Console', exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Query text', exact: true }).fill('schema:Component');
    await page.getByRole('button', { name: 'Run query', exact: true }).click();

    await expect(page.getByText(/record\(s\) returned/)).toBeVisible();
    await expect(page.locator('pre')).toContainText('"_uid"');
  });

  test('keeps the integration source key editable until saved', async ({ page }) => {
    const settingsPage = new SettingsPage(page, defaultWorkspace.slug);
    const sourceKey = `e2e-source-${randomUUID()}`;
    const displayName = `Integration ${sourceKey}`;
    const updatedName = `${displayName} updated`;

    await settingsPage.goto('integration-sync');
    await page.getByRole('button', { name: 'Add Source', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    const keyInput = dialog.getByRole('textbox', { name: 'Source key', exact: true });
    const nameInput = dialog.getByRole('textbox', { name: 'Display name', exact: true });
    const saveButton = dialog.getByRole('button', { name: 'Save source', exact: true });
    await nameInput.fill(displayName);
    await dialog.getByRole('textbox', { name: 'Type', exact: true }).fill('test');
    await expect(saveButton).toBeDisabled();
    await keyInput.pressSequentially(`${sourceKey}x`);
    await expect(keyInput).toHaveValue(`${sourceKey}x`);
    await keyInput.press('Backspace');
    await expect(keyInput).toHaveValue(sourceKey);
    await expect(dialog).toHaveAccessibleName('Add integration source');
    await saveButton.click();

    const row = page.getByRole('row').filter({ has: page.getByText(sourceKey, { exact: true }) });
    await expect(dialog).toBeHidden();
    await expect(row.getByText(displayName, { exact: true })).toBeVisible();
    await row.getByRole('button', { name: `Actions for ${displayName}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(dialog).toHaveAccessibleName('Configure integration source');
    await expect(keyInput).toHaveValue(sourceKey);
    await expect(keyInput).toHaveJSProperty('readOnly', true);
    await nameInput.fill(updatedName);
    await saveButton.click();

    await expect(dialog).toBeHidden();
    await expect(row.getByText(updatedName, { exact: true })).toBeVisible();
  });

  test('shows reconciliation actions after deleting a managed entity', async ({ page }) => {
    const workspace = defaultWorkspace.slug;
    const settingsPage = new SettingsPage(page, workspace);
    const applicationApi = `/api/application/v1/${workspace}`;
    const integrationApi = `/api/integrations/v1/${workspace}`;
    const source = 'e2e-integration-deletion';
    const externalKey = `catalog-deletion-ui-${randomUUID()}`;
    const configure = await page.request.put(
      `${applicationApi}/config/integration-sources/${source}`,
      { data: { displayName: source, type: 'test', status: 'active' } }
    );
    await expect(configure).toBeOK();
    const start = await page.request.post(`${integrationApi}/sync-sources/${source}/runs`, {
      data: { externalRunId: externalKey, coverage: 'partial' }
    });
    await expect(start).toBeOK();
    const run = (await start.json()) as { id: string };
    const sync = await page.request.put(
      `${integrationApi}/entities/byExternalKey/${source}/${externalKey}`,
      {
        data: {
          _schemaId: SEED_SCHEMA_IDS.technology,
          _name: externalKey,
          syncContext: { runId: run.id }
        }
      }
    );
    await expect(sync).toBeOK();
    const { entity } = (await sync.json()) as { entity: { _uid: string } };

    await settingsPage.goto('integration-sync');
    await expect(page.getByText(source, { exact: true }).last()).toBeVisible();
    await page.getByRole('tab', { name: /Managed records needing attention/ }).click();
    await expect(page.getByText(externalKey, { exact: true })).toHaveCount(0);

    await page.getByText('General', { exact: true }).first().click();
    await expect(page.getByText('Workspace name', { exact: true })).toBeVisible();
    const deleted = await page.request.delete(`${applicationApi}/data/${entity._uid}`);
    await expect(deleted).toBeOK();

    await page.getByText('Integration sync', { exact: true }).click();
    await page.getByRole('tab', { name: /Managed records needing attention/ }).click();
    const row = page.getByRole('row').filter({ hasText: externalKey });
    await expect(row.getByText('orphaned', { exact: false })).toBeVisible();
    await row.getByRole('button', { name: `Actions for ${externalKey}` }).click();
    await expect(page.getByRole('menuitem', { name: 'Relink', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Stop managing', exact: true })).toBeVisible();
  });

  test('opens the data model from workspace home through workspace settings', async ({ page }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);
    const dataModelPage = new DataModelPage(page, defaultWorkspace.slug);

    await homePage.goto();
    await homePage.expectLoaded(defaultWorkspace.name);
    await homePage.workspaceShell.topBar.hamburgerButton().click();
    await page.getByRole('menuitem', { name: 'Workspace settings', exact: true }).click();
    await page.getByText('Entity Schema', { exact: true }).click();
    await dataModelPage.expectLoaded();
  });

  test('separates application access from capability bindings', async ({ page }) => {
    const settingsPage = new SettingsPage(page, defaultWorkspace.slug);

    await settingsPage.goto('applications-capabilities');
    await page.getByText('Strategy & Capability Modelling', { exact: true }).click();
    await expect(page.getByRole('tab', { name: 'General', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Access', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Binding', exact: true })).toHaveCount(0);

    // The API specification binding is edited from its own capability entry.
    await page.getByText('API specification', { exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Binding', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Access', exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'General', exact: true })).toHaveCount(0);
    await expect(page.getByText('API entity schema', { exact: true })).toBeVisible();

    await page.getByText('API & Integration Catalog', { exact: true }).click();
    await page.getByRole('tab', { name: 'Access', exact: true }).click();
    // The field label is a sibling of the control, not a <label>, so scope to the field row
    await expect(
      page
        .getByText('All workspace members', { exact: true })
        .locator('../..')
        .getByRole('checkbox')
    ).toBeVisible();
  });

  test('adds, edits and deletes an application', async ({ page }) => {
    const settingsPage = new SettingsPage(page, defaultWorkspace.slug);
    const name = `E2E Application ${Date.now()}`;
    const renamed = `${name} renamed`;

    await settingsPage.goto('applications-capabilities');
    await page.getByTitle('Add application', { exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByRole('button', { name: 'Add application', exact: true }).click();

    // The new application is selected and shows its General tab.
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'General', exact: true }).click();
    await page
      .getByText('Name', { exact: true })
      .locator('../..')
      .getByRole('textbox')
      .fill(renamed);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Application actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete application', exact: true }).click();
    await expect(page.getByText('Delete application?', { exact: true })).toBeVisible();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
  });

  test('offers applications in workspace export', async ({ page }) => {
    const settingsPage = new SettingsPage(page, defaultWorkspace.slug);

    await settingsPage.goto('export-import');
    await expect(page.getByRole('checkbox', { name: /Applications/ })).toBeVisible();
  });
});
