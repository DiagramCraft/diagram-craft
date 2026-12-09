import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { DocumentType } from '@arch-register/api-types/documentContract';
import type { MarkdownContent } from '@arch-register/api-types/projectMarkdownContract';
import type { ProjectFile } from '@arch-register/api-types/projectContentContract';
import { test } from '../fixtures';
import { LoginPage } from '../pages/LoginPage';
import { customerApiEntity } from '../support/entities';
import { portalRedesignProject } from '../support/projects';
import { defaultWorkspace } from '../support/workspaces';

const WIKI_HOME_ID = '00000000-0000-0000-0031-000000000006';

const rejectFirstWrite = async (
  page: Page,
  path: string,
  method: 'PUT' | 'POST',
  message: string
) => {
  let reject = true;
  await page.route(`**${path}`, async route => {
    if (route.request().method() !== method || !reject) {
      await route.fallback();
      return;
    }
    reject = false;
    await route.fulfill({
      status: 409,
      json: { defined: false, code: 'CONFLICT', status: 409, message }
    });
  });
};

const readMarkdown = async (page: Page, url: string): Promise<MarkdownContent> => {
  const response = await page.request.get(url);
  await expect(response).toBeOK();
  return await response.json();
};

const insertDiagram = async (page: Page, afterText: string, name: string, caption: string) => {
  const editor = page.locator('[data-slate-editor="true"]');
  await editor.getByText(afterText, { exact: true }).click();
  await editor.press('End');
  await editor.press('Enter');
  await editor.pressSequentially('/diagram');
  await page.getByRole('button', { name: /^Diagram A read-only preview/ }).click();

  const config = page.getByRole('alertdialog', { name: 'Diagram', exact: true });
  await config.getByPlaceholder('Diagram name…').fill(name);
  await config.getByPlaceholder('Add a caption…').fill(caption);
  await config.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(config).toBeHidden();
};

test.describe('markdown editor', () => {
  test('renders the seeded wiki page @quick', async ({ page }) => {
    await page.goto(`/${defaultWorkspace.slug}/content/wiki/${WIKI_HOME_ID}`);

    await expect(
      page.getByRole('heading', { name: 'Example Corp Wiki', exact: true })
    ).toBeVisible();
    await expect(page.getByText('Welcome to the Example Corp architecture wiki.')).toBeVisible();
  });

  test('redirects an id-based wiki URL to the readable path URL', async ({ page }) => {
    await page.goto(`/${defaultWorkspace.slug}/content/wiki/${WIKI_HOME_ID}`);

    await expect(page).not.toHaveURL(new RegExp(WIKI_HOME_ID));
    await expect(page).toHaveURL(/\/content\/wiki\/.+/);
    await expect(
      page.getByRole('heading', { name: 'Example Corp Wiki', exact: true })
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Example Corp Wiki', exact: true })
    ).toBeVisible();
  });

  for (const { scope, apiPath, wikiPath } of [
    { scope: 'workspace', apiPath: '/content', wikiPath: '/content/wiki' },
    {
      scope: 'project',
      apiPath: `/projects/${portalRedesignProject.id}`,
      wikiPath: `/projects/${portalRedesignProject.id}/wiki`
    },
    {
      scope: 'entity',
      apiPath: `/entities/${customerApiEntity.publicId}`,
      wikiPath: `/entities/${customerApiEntity.publicId}/wiki`
    }
  ]) {
    test(`replaces the URL after renaming an open ${scope} wiki page`, async ({ page }) => {
      const workspace = defaultWorkspace.slug;
      const api = `/api/application/v1/${workspace}`;
      const filesApi = `${api}${apiPath}${scope === 'entity' ? '/content' : ''}/files`;
      const folder = `rename-${randomUUID()}`;
      const originalName = 'Original wiki page';
      const newName = 'Renamed wiki page';
      const body = 'This content stays visible after the rename.';
      const created = await page.request.post(`${api}${apiPath}/markdown`, {
        data: { name: originalName, folder }
      });
      await expect(created).toBeOK();
      const { id } = (await created.json()) as ProjectFile;
      const markdownUrl = `${api}/markdown/${id}`;
      await expect(
        await page.request.put(markdownUrl, {
          data: { body, base_revision: (await readMarkdown(page, markdownUrl)).revision }
        })
      ).toBeOK();

      await page.goto(
        `/${workspace}${wikiPath}/${folder}/${encodeURIComponent(originalName)}?mode=preview#section`
      );
      await expect(page.getByText(body, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Document actions' }).click();
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Rename document' });
      await dialog.getByRole('textbox').fill(newName);

      const relocated = page.waitForResponse(
        response =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname === `${filesApi}/relocate`
      );
      await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
      const response = await relocated;
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ id, path: `${folder}/${newName}.md` });

      await expect(page).toHaveURL(
        url =>
          decodeURIComponent(url.pathname) === `/${workspace}${wikiPath}/${folder}/${newName}` &&
          url.searchParams.get('mode') === 'preview' &&
          url.hash === '#section'
      );
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('heading', { name: newName, exact: true })).toBeVisible();
      await expect(page.getByText(body, { exact: true })).toBeVisible();

      const reloaded = page.waitForResponse(
        response => new URL(response.url()).pathname === markdownUrl
      );
      await page.reload();
      expect((await reloaded).status()).toBe(200);
      await expect(page.getByText(body, { exact: true })).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL(url => url.pathname === `/${workspace}`);
    });
  }

  test('restores editor mode through reload and browser history', async ({ page }) => {
    await page.goto(`/${defaultWorkspace.slug}/content/wiki/${WIKI_HOME_ID}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/mode=edit/);

    await page.reload();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();

    await page.goBack();
    await expect(page).not.toHaveURL(/mode=edit/);
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  });

  test('warns before discarding wiki text or properties to open an embedded diagram', async ({
    page
  }) => {
    const workspace = defaultWorkspace.slug;
    const api = `/api/application/v1/${workspace}`;
    const type = await page.request.post(`${api}/document-types`, {
      data: {
        name: `Diagram warning type ${randomUUID()}`,
        fields: [{ id: 'notes', name: 'Notes', type: 'text', requirement: 'optional' }]
      }
    });
    await expect(type).toBeOK();
    const { id: documentTypeId } = (await type.json()) as DocumentType;
    const created = await page.request.post(`${api}/content/markdown`, {
      data: { name: `Diagram warning ${randomUUID()}` }
    });
    await expect(created).toBeOK();
    const { id: nodeId } = (await created.json()) as ProjectFile;
    const savedBody = 'Saved wiki text.';
    const savedNotes = 'Saved notes';
    const draftBody = 'Draft wiki text.';
    const draftNotes = 'Draft notes';
    const caption = 'Diagram to open';
    await expect(
      await page.request.post(`${api}/markdown/${nodeId}/migrate`, {
        data: {
          base_revision: (await readMarkdown(page, `${api}/markdown/${nodeId}`)).revision,
          body: savedBody,
          document_type_id: documentTypeId,
          metadata: { notes: savedNotes }
        }
      })
    ).toBeOK();

    await page.goto(`/${workspace}/content/wiki/${nodeId}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/diagramSessionId=/);
    await insertDiagram(page, savedBody, 'Saved diagram', caption);
    const urlBeforeSave = page.url();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
    await expect(page).not.toHaveURL(urlBeforeSave);
    const editorUrl = page.url();

    const properties = page.getByRole('button', { name: /^Properties/ });
    const notes = properties.locator('..').getByRole('textbox');
    const preview = page.getByRole('button', { name: 'Preview', exact: true });
    const embed = page.getByText(caption, { exact: true });
    const warning = page.getByRole('alertdialog', { name: 'Discard unsaved wiki changes?' });
    const confirm = warning.getByRole('button', { name: 'Discard and open diagram', exact: true });
    const diagramUrl = /\/content\/diagrams\/[^?]+\?/;

    await preview.click();
    await expect(notes).toHaveValue(savedNotes);
    await notes.fill(draftNotes);
    await embed.click();
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(warning).toBeHidden();
    await expect(page).toHaveURL(editorUrl);
    await expect(notes).toHaveValue(draftNotes);

    await page.getByRole('button', { name: 'Raw', exact: true }).click();
    const raw = page.getByPlaceholder('Start writing in Markdown…');
    await raw.fill(`${await raw.inputValue()}\n\n${draftBody}`);
    await preview.click();
    await embed.click();
    await expect(warning).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(warning).toBeHidden();
    await expect(page.getByText(draftBody, { exact: true })).toBeVisible();
    await expect(notes).toHaveValue(draftNotes);

    await embed.click();
    await confirm.click();
    await expect(page).toHaveURL(diagramUrl);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page).toHaveURL(editorUrl);

    await preview.click();
    await expect(page.getByText(savedBody, { exact: true })).toBeVisible();
    await expect(page.getByText(draftBody, { exact: true })).toHaveCount(0);
    await expect(notes).toHaveValue(savedNotes);
    await embed.click();
    await expect(page).toHaveURL(diagramUrl);
  });

  test('shows a rejected Save and keeps wiki edits for retry', async ({ page }) => {
    const workspace = defaultWorkspace.slug;
    const api = `/api/application/v1/${workspace}`;
    const created = await page.request.post(`${api}/content/markdown`, {
      data: { name: `Save rejection ${randomUUID()}` }
    });
    await expect(created).toBeOK();
    const { id: nodeId } = (await created.json()) as ProjectFile;
    const markdownUrl = `${api}/markdown/${nodeId}`;
    const message = 'Another page already uses this name.';
    await rejectFirstWrite(page, markdownUrl, 'PUT', message);

    await page.goto(`/${workspace}/content/wiki/${nodeId}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Raw', exact: true }).click();
    const raw = page.getByPlaceholder('Start writing in Markdown…');
    const body = 'Wiki text to keep after the rejected save.';
    await raw.fill(body);

    const save = page.getByRole('button', { name: 'Save', exact: true });
    const alert = page.getByRole('alert').filter({ hasText: message });
    await save.click();
    await expect(alert).toBeVisible();
    await expect(page).toHaveURL(/mode=edit/);
    await expect(raw).toHaveValue(body);
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Save & Close', exact: true })).toBeEnabled();

    await save.click();
    await expect(alert).toHaveCount(0);
    await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
    expect(await readMarkdown(page, markdownUrl)).toMatchObject({ body });
  });

  test('shows a rejected migration after change impact confirmation and retries it', async ({
    page
  }) => {
    const workspace = defaultWorkspace.slug;
    const api = `/api/application/v1/${workspace}`;
    const typeName = `Migration retry type ${randomUUID()}`;
    const type = await page.request.post(`${api}/document-types`, {
      data: {
        name: typeName,
        fields: [
          { id: 'notes', name: 'Notes', type: 'text', requirement: 'optional' },
          {
            id: 'status',
            name: 'Status',
            type: 'enum',
            requirement: 'optional',
            isStatus: true,
            enumOptions: [{ value: 'draft', label: 'Draft' }]
          }
        ]
      }
    });
    await expect(type).toBeOK();
    const { id: documentTypeId } = (await type.json()) as DocumentType;
    const created = await page.request.post(`${api}/content/markdown`, {
      data: { name: `Migration rejection ${randomUUID()}` }
    });
    await expect(created).toBeOK();
    const { id: nodeId } = (await created.json()) as ProjectFile;
    const markdownUrl = `${api}/markdown/${nodeId}`;
    const message = 'The document type changed while you were editing.';
    await rejectFirstWrite(page, `${markdownUrl}/migrate`, 'POST', message);

    await page.goto(`/${workspace}/content/wiki/${nodeId}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Raw', exact: true }).click();
    const raw = page.getByPlaceholder('Start writing in Markdown…');
    const body = 'Wiki text to keep after the rejected migration.';
    await raw.fill(body);

    const properties = page.getByRole('button', { name: /^Properties/ });
    const panel = properties.locator('..');
    await properties.click();
    const documentType = panel.getByRole('combobox').first();
    await documentType.click();
    await page.getByRole('option', { name: typeName, exact: true }).click();
    const notes = panel.getByRole('textbox');
    const metadata = { notes: 'Notes to save with the new type.' };
    await notes.fill(metadata.notes);

    const saveAndClose = page.getByRole('button', { name: 'Save & Close', exact: true });
    const dialog = page.getByRole('alertdialog', { name: 'Choose change impact' });
    const confirm = dialog.getByRole('button', { name: 'Save & Close', exact: true });
    const alert = page.getByRole('alert').filter({ hasText: message });
    await saveAndClose.click();
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(alert).toBeVisible();
    await expect(page).toHaveURL(/mode=edit/);
    await expect(raw).toHaveValue(body);
    await expect(documentType).toHaveText(typeName);
    await expect(notes).toHaveValue(metadata.notes);
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
    await expect(saveAndClose).toBeEnabled();

    await saveAndClose.click();
    await confirm.click();
    await expect(page).toHaveURL(/mode=preview/);
    await expect(alert).toHaveCount(0);
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    expect(await readMarkdown(page, markdownUrl)).toMatchObject({
      body,
      document_type_id: documentTypeId,
      metadata
    });
  });

  for (const action of ['Save', 'Save & Close'] as const) {
    test(`keeps edits made during ${action}`, async ({ page }) => {
      const workspace = defaultWorkspace.slug;
      const api = `/api/application/v1/${workspace}`;
      const created = await page.request.post(`${api}/content/markdown`, {
        data: { name: `Concurrent wiki edits ${randomUUID()}` }
      });
      await expect(created).toBeOK();
      const { id: nodeId } = (await created.json()) as ProjectFile;
      const markdownUrl = `${api}/markdown/${nodeId}`;
      const originalText = 'Original text.';
      const submittedText = `${originalText} First edit.`;
      const laterText = `${submittedText} Later edit.`;
      await expect(
        await page.request.put(markdownUrl, {
          data: {
            body: originalText,
            base_revision: (await readMarkdown(page, markdownUrl)).revision
          }
        })
      ).toBeOK();

      const firstSave = Promise.withResolvers<{ body: string; ok: boolean }>();
      const releaseResponse = Promise.withResolvers<void>();
      let delayFirstSave = true;
      await page.route(`**${markdownUrl}`, async route => {
        if (route.request().method() !== 'PUT' || !delayFirstSave) {
          await route.fallback();
          return;
        }
        delayFirstSave = false;
        const { body } = route.request().postDataJSON() as { body: string };
        const response = await route.fetch();
        firstSave.resolve({ body, ok: response.ok() });
        await releaseResponse.promise;
        await route.fulfill({ response });
      });

      const readBody = async () => {
        const response = await page.request.get(markdownUrl);
        await expect(response).toBeOK();
        return ((await response.json()) as MarkdownContent).body;
      };

      await page.goto(`/${workspace}/content/wiki/${nodeId}`);
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const editor = page.locator('[data-slate-editor="true"]');
      const save = page.getByRole('button', { name: 'Save', exact: true });
      const saveAndClose = page.getByRole('button', { name: 'Save & Close', exact: true });
      const button = action === 'Save' ? save : saveAndClose;
      const append = async (text: string) => {
        await editor.click();
        await editor.press('End');
        await editor.pressSequentially(text);
      };

      try {
        await expect(editor).toHaveText(originalText);
        await append(' First edit.');
        await expect(editor).toHaveText(submittedText);
        await button.click();
        const submitted = await firstSave.promise;
        expect(submitted.ok).toBe(true);
        expect(submitted.body.trim()).toBe(submittedText);
        await expect(save).toBeDisabled();
        await expect(saveAndClose).toBeDisabled();
        await append(' Later edit.');
        await expect(editor).toHaveText(laterText);
        expect(await readBody()).toBe(submitted.body);
      } finally {
        releaseResponse.resolve();
      }

      await expect(button).toBeEnabled();
      await expect(page).toHaveURL(/mode=edit/);
      await expect(editor).toHaveText(laterText);
      await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
      await button.click();

      if (action === 'Save') {
        await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();
        await expect(editor).toHaveText(laterText);
      } else {
        await expect(page).toHaveURL(/mode=preview/);
        await expect(page.getByText(laterText, { exact: true })).toBeVisible();
      }
      expect((await readBody()).trim()).toBe(laterText);
    });
  }

  test('preserves a conflicting wiki draft and saves it after review', async ({
    page,
    browser
  }) => {
    const workspace = defaultWorkspace.slug;
    const api = `/api/application/v1/${workspace}`;
    const type = await page.request.post(`${api}/document-types`, {
      data: {
        name: `Wiki conflict type ${randomUUID()}`,
        fields: [{ id: 'notes', name: 'Notes', type: 'text', requirement: 'optional' }]
      }
    });
    await expect(type).toBeOK();
    const { id: documentTypeId } = (await type.json()) as DocumentType;
    const created = await page.request.post(`${api}/markdown`, {
      data: {
        scope: 'workspace',
        name: `Wiki conflict ${randomUUID()}`,
        body: 'Original body',
        document_type_id: documentTypeId,
        metadata: { notes: 'Original notes' }
      }
    });
    await expect(created).toBeOK();
    const { id } = (await created.json()) as ProjectFile;
    const url = new URL(`/${workspace}/content/wiki/${id}`, page.url()).href;
    const markdownUrl = `${api}/markdown/${id}`;
    const otherContext = await browser.newContext({ baseURL: new URL(url).origin });
    try {
      const other = await otherContext.newPage();
      const login = new LoginPage(other);
      await login.goto();
      await login.signInAsSeededUser();
      await expect(other.getByRole('button', { name: 'Account menu' })).toBeVisible();

      const edit = async (target: Page, body: string, notes: string) => {
        await target.goto(url);
        await target.getByRole('button', { name: 'Edit', exact: true }).click();
        await target.getByRole('button', { name: 'Raw', exact: true }).click();
        const editor = target.getByPlaceholder('Start writing in Markdown…');
        await editor.fill(body);
        const properties = target.getByRole('button', { name: /^Properties/ });
        const field = properties.locator('..').getByRole('textbox');
        await expect(field).toHaveValue('Original notes');
        await field.fill(notes);
        return { editor, field };
      };
      await edit(page, 'First saved body', 'First saved notes');
      const draft = await edit(other, 'Second draft body', 'Second draft notes');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('All changes saved', { exact: true })).toBeVisible();

      const save = other.getByRole('button', { name: 'Save & Close', exact: true });
      await save.click();
      const conflict = other.getByRole('region', { name: 'Save conflict' });
      await expect(conflict).toBeVisible();
      await expect(save).toBeDisabled();
      await expect(draft.editor).toHaveValue('Second draft body');
      await expect(draft.field).toHaveValue('Second draft notes');
      expect(await readMarkdown(page, markdownUrl)).toMatchObject({
        body: 'First saved body',
        metadata: { notes: 'First saved notes' }
      });

      await conflict.getByRole('button', { name: 'Compare with latest' }).click();
      await expect(conflict.getByText('First saved notes', { exact: true })).toBeVisible();
      await expect(conflict.getByText('Second draft notes', { exact: true })).toBeVisible();
      await draft.editor.fill('First saved body\n\nSecond draft body');
      await conflict.getByRole('button', { name: 'Use reviewed draft' }).click();
      await save.click();
      await expect(other).toHaveURL(/mode=preview/);
      expect(await readMarkdown(page, markdownUrl)).toMatchObject({
        body: 'First saved body\n\nSecond draft body',
        metadata: { notes: 'Second draft notes' }
      });
    } finally {
      await otherContext.close();
    }
  });

  test('removes a discarded diagram attachment after returning from the diagram editor', async ({
    page
  }) => {
    const workspace = defaultWorkspace.slug;
    const api = `/api/application/v1/${workspace}`;
    const created = await page.request.post(`${api}/content/markdown`, {
      data: { name: `Diagram discard ${randomUUID()}` }
    });
    await expect(created).toBeOK();
    const { id: nodeId } = (await created.json()) as ProjectFile;
    const markdownUrl = `${api}/markdown/${nodeId}`;
    const originalText = 'Original wiki content.';
    await expect(
      await page.request.put(markdownUrl, {
        data: {
          body: originalText,
          base_revision: (await readMarkdown(page, markdownUrl)).revision
        }
      })
    ).toBeOK();
    const saved = await readMarkdown(page, markdownUrl);
    const diagramName = 'Unsaved diagram';
    const caption = 'Diagram to discard';

    await page.goto(`/${workspace}/content/wiki/${nodeId}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/diagramSessionId=/);
    const editorUrl = page.url();
    await insertDiagram(page, originalText, diagramName, caption);
    const withAttachment = await readMarkdown(page, markdownUrl);
    expect(withAttachment.body).toBe(saved.body);
    expect(withAttachment.attachments).toEqual([
      expect.objectContaining({ name: diagramName, type: 'diagram' })
    ]);
    const diagramId = withAttachment.attachments[0]!.id;

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByText(caption, { exact: true }).click();
    await page
      .getByRole('alertdialog', { name: 'Discard unsaved wiki changes?' })
      .getByRole('button', { name: 'Discard and open diagram', exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/content/diagrams/${diagramId}\\?`));
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page).toHaveURL(editorUrl);

    await page.getByRole('button', { name: 'Close', exact: true }).click();
    const discard = page.getByRole('alertdialog', { name: 'Discard markdown changes?' });
    await expect(
      discard.getByText('New embedded diagrams that will be removed', { exact: true })
    ).toBeVisible();
    await expect(
      discard.getByRole('listitem').getByText(diagramName, { exact: true })
    ).toBeVisible();
    await discard.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page).toHaveURL(/mode=preview/);
    const afterDiscard = await readMarkdown(page, markdownUrl);
    expect(afterDiscard.body).toBe(saved.body);
    expect(afterDiscard.attachments).toEqual(saved.attachments);
    expect((await page.request.get(`${api}/files/${diagramId}`)).status()).toBe(404);
  });

  test('opens an externally mounted MDX document in read-only wiki mode', async ({ page }) => {
    const nodeId = 'external-mdx-node';
    const file = {
      id: nodeId,
      project_id: null,
      project_public_id: null,
      path: 'external-docs/architecture.mdx',
      name: 'architecture',
      role: null,
      size_bytes: 45,
      comment_count: 0,
      unresolved_comment_count: 0,
      is_template: false,
      is_workspace_template: false,
      preview_svg: null,
      created_at: '2026-07-15T00:00:00.000Z',
      updated_at: '2026-07-15T00:00:00.000Z',
      type: 'markdown',
      created_by: null,
      updated_by: null,
      mime_type: 'text/plain',
      original_filename: null,
      content_metadata: null,
      read_only: true,
      mount_id: 'external-mdx-mount'
    };

    await page.route('**/api/application/v1/default/content', route =>
      route.fulfill({
        json: {
          rootFiles: [],
          folders: [
            {
              path: 'external-docs',
              name: 'external-docs',
              files: [file],
              read_only: true,
              mount_id: 'external-mdx-mount'
            }
          ]
        }
      })
    );
    await page.route(`**/api/application/v1/default/markdown/${nodeId}`, route =>
      route.fulfill({
        json: {
          body: '# Architecture\n\nThis document comes from MDX.',
          attachments: [],
          document_type: null,
          document_type_id: null,
          metadata: {},
          available_fields: [],
          retired_fields: []
        }
      })
    );
    await page.route(`**/api/application/v1/default/markdown/${nodeId}/revisions`, route =>
      route.fulfill({ json: [] })
    );

    await page.goto(`/${defaultWorkspace.slug}/content/wiki/${nodeId}`);

    await expect(page).toHaveURL(new RegExp(`/content/wiki/${nodeId}`));
    await expect(page.getByRole('heading', { name: 'Architecture', exact: true })).toBeVisible();
    await expect(page.getByText('This document comes from MDX.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attach file', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  });
});
