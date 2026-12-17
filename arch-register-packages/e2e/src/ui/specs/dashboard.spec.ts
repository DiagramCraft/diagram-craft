import { expect } from '@playwright/test';
import { randomBadge } from '../../helpers/isolatedWorkspace';
import { test } from '../fixtures';
import { HomePage } from '../pages/HomePage';
import { workspaceEntitiesRoute } from '../support/routes';
import { defaultWorkspace } from '../support/workspaces';

test.describe('dashboard section', () => {
  test('seeded risk coverage widget stays scoped after a schema rename and can be rebound', async ({
    page
  }) => {
    const applicationApi = '/api/application/v1';
    const created = await page.request.post(`${applicationApi}/workspaces`, {
      data: { name: `Risk coverage ${Date.now()}`, badge: randomBadge() }
    });
    await expect(created).toBeOK();
    const { id: workspaceId, url_slug: workspace } = (await created.json()) as {
      id: string;
      url_slug: string;
    };
    const workspaceApi = `${applicationApi}/${workspace}`;

    try {
      const createSchema = async (name: string) => {
        const response = await page.request.post(`${workspaceApi}/schemas`, {
          data: { name, key_prefix: randomBadge() }
        });
        await expect(response).toBeOK();
        return (await response.json()) as { id: string };
      };
      const risk = await createSchema('Risk');
      const control = await createSchema('Control');
      const riskName = 'Sample risk';
      const controlName = 'Unrelated control';
      for (const [schema, name] of [
        [risk, riskName],
        [control, controlName]
      ] as const) {
        await expect(
          await page.request.post(`${workspaceApi}/data`, {
            data: { _schemaId: schema.id, _name: name }
          })
        ).toBeOK();
      }

      const dashboardUrl = `/${workspace}/apps/risk-compliance/controls?tab=coverage`;
      const widgetTitle = 'Coverage by risk (weakest first)';
      const riskWidget = page.getByText(widgetTitle, { exact: true }).locator('../../..');
      await page.goto(dashboardUrl);
      await expect(riskWidget.getByText(riskName, { exact: true })).toBeVisible();
      await expect(riskWidget.getByText(controlName, { exact: true })).toHaveCount(0);

      await expect(
        await page.request.put(`${workspaceApi}/schemas/${risk.id}`, {
          data: { name: 'Renamed Risk' }
        })
      ).toBeOK();
      await page.reload();
      await expect(riskWidget.getByText("Schema 'Risk' not found")).toBeVisible();
      await expect(riskWidget.getByRole('row')).toHaveCount(0);

      const homePage = new HomePage(page, workspace);
      await homePage.enterEditMode();
      await page.getByRole('button', { name: 'Edit widget' }).click();
      const tabsDialog = page.getByRole('alertdialog', { name: 'Tabs' });
      await tabsDialog.getByRole('textbox', { name: 'Tab label' }).nth(1).click();
      await tabsDialog
        .getByText(widgetTitle, { exact: true })
        .locator('../../..')
        .getByRole('button', { name: 'Edit widget' })
        .click();

      const configDialog = page.getByRole('alertdialog', { name: 'Entity browser' });
      await expect(configDialog.getByText("Schema 'Risk' not found")).toBeVisible();
      await expect(configDialog.getByRole('row')).toHaveCount(0);
      await configDialog.getByRole('combobox', { name: 'Entity type' }).click();
      await page.getByRole('option', { name: 'Renamed Risk', exact: true }).click();
      await expect(configDialog.getByText(riskName, { exact: true })).toBeVisible();
      await expect(configDialog.getByText(controlName, { exact: true })).toHaveCount(0);
      await configDialog.getByRole('button', { name: 'Save', exact: true }).click();
      await tabsDialog.getByRole('button', { name: 'Save', exact: true }).click();
      const savedDashboard = page.waitForResponse(
        response =>
          response.url().includes(`${workspaceApi}/dashboards/`) &&
          response.request().method() === 'PATCH'
      );
      await homePage.saveDashboard();
      const saved = await savedDashboard;
      expect(saved.ok(), await saved.text()).toBe(true);
      await homePage.expectEditModeAvailable();

      await page.reload();
      await expect(riskWidget.getByText(riskName, { exact: true })).toBeVisible();
      await expect(riskWidget.getByText(controlName, { exact: true })).toHaveCount(0);
    } finally {
      await expect(
        await page.request.delete(`${applicationApi}/workspaces/${workspaceId}`)
      ).toBeOK();
    }
  });

  test('admin can enter edit mode, add a widget, and see it persist on reload @quick', async ({
    page
  }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);

    await homePage.goto();
    await homePage.expectLoaded(defaultWorkspace.name);
    await homePage.expectEditModeAvailable();

    await homePage.enterEditMode();
    await homePage.addWidgetButton().click();
    await page.getByRole('button', { name: 'Lifecycle chart' }).click();
    await expect(page.getByText('Lifecycle').first()).toBeVisible();

    await homePage.saveDashboard();
    await expect(homePage.editDashboardButton()).toBeVisible();

    await page.reload();
    await homePage.expectLoaded(defaultWorkspace.name);
  });

  test('lifecycle buckets fit and remain usable in a narrow widget', async ({ page }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);

    await homePage.goto();
    await homePage.enterEditMode();
    await homePage.addWidgetButton().click();
    await page.getByRole('button', { name: 'Lifecycle chart' }).click();

    const experimentalName = /^Experimental \d+ \d+\.\d%$/;
    const frame = page
      .locator('[data-frame="true"]')
      .filter({ has: page.getByRole('button', { name: experimentalName }) })
      .last();
    const buckets = frame.getByRole('button');
    const experimental = frame.getByRole('button', { name: experimentalName });
    await expect(experimental).toBeVisible();

    // Set the content width directly so the column threshold does not depend on the dashboard grid.
    await frame.evaluate(element => {
      Object.assign(element.style, { boxSizing: 'content-box', inlineSize: '240px', flex: 'none' });
    });
    const narrowLayout = await buckets.evaluateAll(cards => {
      const bounds = cards[0]!.parentElement!.getBoundingClientRect();
      return {
        rows: new Set(cards.map(card => card.getBoundingClientRect().top)).size,
        contentFits: cards.every(card =>
          [card, ...card.querySelectorAll('span')].every(element => {
            const rect = element.getBoundingClientRect();
            return rect.left >= bounds.left && rect.right <= bounds.right;
          })
        )
      };
    });
    expect(narrowLayout).toEqual({ rows: await buckets.count(), contentFits: true });

    await frame.evaluate(element => {
      element.style.inlineSize = '302px';
    });
    const firstTwoTops = await buckets.evaluateAll(cards =>
      cards.slice(0, 2).map(card => card.getBoundingClientRect().top)
    );
    expect(firstTwoTops[1]).toBe(firstTwoTops[0]);

    await frame.evaluate(element => {
      element.style.inlineSize = '240px';
      element.style.blockSize = '100px';
    });
    await frame.scrollIntoViewIfNeeded();
    const unassigned = frame.getByRole('button', { name: /^Unassigned\b/ });
    await expect(unassigned).not.toBeInViewport();
    await frame.evaluate(element => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(unassigned).toBeInViewport({ ratio: 1 });
    await unassigned.press('Enter');
    await expect(page).toHaveURL(url => {
      const filters = JSON.stringify([{ fieldId: '_lifecycle', op: 'empty', value: '' }]);
      return (
        url.pathname === workspaceEntitiesRoute(defaultWorkspace.slug) &&
        url.searchParams.get('filters') === JSON.stringify(filters)
      );
    });
    await expect(page.getByRole('heading', { name: 'Filtered entities' })).toBeVisible();
  });

  test('seeded retention assignments load in the entity browser settings', async ({ page }) => {
    await page.goto(`/${defaultWorkspace.slug}/apps/risk-compliance/retention`);

    const publishedRow = page.getByRole('row').filter({ hasText: 'Customer Credentials' });
    await expect(publishedRow).toContainText('Three-Year Operational');
    const publishedCells = await publishedRow.getByRole('cell').allTextContents();

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Edit widget' }).click();

    const dialog = page.getByRole('alertdialog', { name: 'Entity browser' });
    const previewRow = dialog.getByRole('row').filter({ hasText: 'Customer Credentials' });
    await expect(previewRow.getByRole('cell')).toHaveText(publishedCells);
  });

  test('seeded asset coverage loads in the entity browser settings', async ({ page }) => {
    await page.goto(`/${defaultWorkspace.slug}/apps/risk-compliance/controls`);
    await page.getByRole('tab', { name: 'Coverage' }).click();

    const title = 'Coverage by information asset (fewest controls first)';
    const publishedRow = page.getByRole('row').filter({ hasText: 'Customer Credentials' });
    await expect(publishedRow.getByRole('cell')).toHaveText(['Customer Credentials', '1', '0']);

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Edit widget' }).click();
    const tabsDialog = page.getByRole('alertdialog', { name: 'Tabs' });
    await tabsDialog.locator('input[aria-label="Tab label"][value="Coverage"]').click();
    await tabsDialog
      .locator('.react-grid-item')
      .filter({ hasText: title })
      .getByRole('button', { name: 'Edit widget' })
      .click();

    const dialog = page.getByRole('alertdialog', { name: 'Entity browser' });
    const previewRow = dialog.getByRole('row').filter({ hasText: 'Customer Credentials' });
    await expect(previewRow.getByRole('cell')).toHaveText(['Customer Credentials', '1', '0']);
  });

  test('admin can add and retitle widgets on a workspace dashboard', async ({ page }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);
    const dashboardName = `Widget titles ${Date.now()}`;
    let dashboardCreated = false;

    try {
      await homePage.goto();
      await homePage.expectLoaded(defaultWorkspace.name);
      await homePage.createDashboard(dashboardName);
      dashboardCreated = true;
      await expect(homePage.dashboardRow(dashboardName)).toBeVisible();
      await homePage.switchDashboard(dashboardName);
      await homePage.enterEditMode();

      const widgets = [
        { pickerName: /^Stale entity report/, title: 'Pilot stale report' },
        { pickerName: /^Lifecycle chart/, title: 'Pilot lifecycle' },
        { pickerName: /^Markdown/, title: 'Pilot notes' }
      ];

      for (const widget of widgets) {
        await homePage.addWidgetButton().click();
        await page.getByRole('button', { name: widget.pickerName }).click();
        await page.getByRole('button', { name: 'Edit widget' }).last().click();

        const dialog = page.getByRole('alertdialog');
        await dialog.getByRole('tab', { name: 'Appearance' }).click();
        await dialog.getByRole('tabpanel').getByRole('textbox').first().fill(widget.title);
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        // The widget header renders its title in uppercase
        await expect(page.getByText(new RegExp(`^${widget.title}$`, 'i'))).toBeVisible();
      }

      await homePage.saveDashboard();
      await page.reload();
      await homePage.expectLoaded(defaultWorkspace.name);
      await expect(page.getByText(/Unsupported dashboard widget/)).toHaveCount(0);

      await homePage.enterEditMode();
      const editWidgetButtons = page.getByRole('button', { name: 'Edit widget' });
      const firstPilotWidgetIndex = (await editWidgetButtons.count()) - widgets.length;
      for (const [index, widget] of widgets.entries()) {
        await editWidgetButtons.nth(firstPilotWidgetIndex + index).click();
        const dialog = page.getByRole('alertdialog');
        await dialog.getByRole('tab', { name: 'Appearance' }).click();
        await expect(dialog.getByRole('tabpanel').getByRole('textbox').first()).toHaveValue(
          widget.title
        );
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      }
      await homePage.cancelDashboardButton().click();
    } finally {
      if (dashboardCreated && !page.isClosed()) {
        await homePage.goto();
        await homePage.deleteDashboard(dashboardName);
      }
    }
  });

  test('cancelling edit mode discards unsaved layout changes', async ({ page }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);

    await homePage.goto();
    await homePage.expectLoaded(defaultWorkspace.name);

    await homePage.enterEditMode();
    await homePage.addWidgetButton().click();
    await page.getByRole('button', { name: 'Stale entity report' }).click();
    await expect(page.getByText('Stale entity report', { exact: true }).last()).toBeVisible();

    await homePage.cancelDashboardButton().click();
    await expect(homePage.editDashboardButton()).toBeVisible();
    await expect(page.getByText('Not changed in')).toHaveCount(0);
  });

  test('admin can create, rename, switch to, and delete a dashboard @quick', async ({ page }) => {
    const homePage = new HomePage(page, defaultWorkspace.slug);

    await homePage.goto();
    await homePage.expectLoaded(defaultWorkspace.name);

    await homePage.createDashboard('Security posture');
    await expect(homePage.dashboardRow('Security posture')).toBeVisible();
    await homePage.switchDashboard('Security posture');

    await homePage.renameDashboard('Security posture', 'Security posture v2');
    await expect(homePage.dashboardRow('Security posture v2')).toBeVisible();

    await homePage.deleteDashboard('Security posture v2');
    await expect(homePage.dashboardRow('Security posture v2')).toHaveCount(0);
  });
});
