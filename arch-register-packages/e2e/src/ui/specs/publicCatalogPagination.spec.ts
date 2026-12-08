import { expect, type Page } from '@playwright/test';
import type { ApiSpecificationItem } from '@arch-register/api-types/artifactContract';
import type {
  PublicCatalogApiSpecificationPage,
  PublicCatalogEntity,
  PublicCatalogManifest
} from '@arch-register/api-types/publicCatalogContract';
import { test } from '../fixtures';
import { defaultWorkspace } from '../support/workspaces';

test.use({ authenticated: false });

const catalogPath = `/public/${defaultWorkspace.slug}`;
const apiPath = `/api/public/v1/${defaultWorkspace.slug}`;
const updatedAt = '2026-01-15T00:00:00.000Z';

const entities = Array.from({ length: 101 }, (_, index): PublicCatalogEntity => {
  const number = index + 1;
  return {
    publicId: `SVC-${number}`,
    slug: `service-${number}`,
    name: `Service ${number}`,
    namespace: 'platform',
    description: number === 101 ? 'Unique search match' : '',
    owner: null,
    lifecycle: null,
    tags: [],
    updatedAt,
    schema: { id: 'service', name: 'Service', keyPrefix: 'SVC', fields: [] },
    fields: {},
    apiArtifacts: []
  };
});

const mockManifest = (page: Page) =>
  page.route(
    url => url.pathname === `${apiPath}/manifest`,
    route =>
      route.fulfill({
        json: {
          workspace: defaultWorkspace.slug,
          title: 'Platform Catalog',
          description: '',
          indexable: false,
          schemas: [],
          pages: [],
          apiArtifacts: [],
          entityCount: entities.length,
          endpoints: {
            entities: `${apiPath}/entities`,
            topology: `${apiPath}/topology`,
            wiki: `${apiPath}/wiki`
          }
        } satisfies PublicCatalogManifest
      })
  );

const mockEntities = (page: Page, getEntities = () => entities) =>
  page.route(
    url => url.pathname === `${apiPath}/entities`,
    route => {
      const url = new URL(route.request().url());
      const search = url.searchParams.get('q') ?? '';
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const matches = getEntities().filter(entity =>
        `${entity.name} ${entity.description}`.includes(search)
      );
      return route.fulfill({
        json: { items: matches.slice(offset, offset + limit), total: matches.length }
      });
    }
  );

const mockSpecification = async (
  page: Page,
  protocol: 'openapi' | 'asyncapi',
  shouldFail = () => false
) => {
  const revisionId = `${protocol}-revision`;
  const items = Array.from({ length: 201 }, (_, index): ApiSpecificationItem => {
    const identifier = `${protocol}-item-${index + 1}`;
    return {
      id: identifier,
      itemKey: identifier,
      identifier,
      revisionId,
      protocol,
      itemKind: protocol === 'openapi' ? 'operation' : 'message',
      path: protocol === 'openapi' ? `/resource/${index + 1}` : null,
      channel: protocol === 'asyncapi' ? `events/${index + 1}` : null,
      action: protocol === 'openapi' ? 'get' : 'receive',
      declaredIdentifier: null,
      summary: null,
      description: null,
      tags: [],
      deprecated: false,
      parameters: [],
      input: null,
      output: null,
      metadata: {},
      source: { pointer: '', line: null, column: null }
    };
  });
  await page.route(
    url =>
      url.pathname === `${apiPath}/entities/SVC-1/api-specifications/spec/revisions/${revisionId}`,
    route => {
      const url = new URL(route.request().url());
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      if (offset > 0 && shouldFail()) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: {
          revision: {
            revision: {
              id: revisionId,
              artifactId: 'spec',
              sourceRevision: null,
              checksum: 'checksum',
              mediaType: null,
              contentSize: 1024,
              createdAt: updatedAt
            },
            protocol,
            specificationVersion: null,
            title: 'Public API',
            description: null,
            status: 'current',
            isCurrent: true,
            itemCount: items.length,
            diagnostics: []
          },
          items: items.slice(offset, offset + limit),
          total: items.length,
          limit,
          offset
        } satisfies PublicCatalogApiSpecificationPage
      });
    }
  );
  return `${catalogPath}/api/SVC-1/spec/${revisionId}`;
};

test.beforeEach(async ({ page }) => {
  await mockManifest(page);
});

test('browses every published entity and resets pagination when searching', async ({ page }) => {
  await mockEntities(page);
  await page.goto(`${catalogPath}/entities`);

  const pager = page.getByRole('navigation', { name: 'Entity pages' });
  const previous = pager.getByRole('button', { name: 'Previous' });
  const next = pager.getByRole('button', { name: 'Next' });
  const search = page.getByRole('textbox', { name: 'Search published entities' });
  await expect(pager.getByText('1–50 of 101')).toBeVisible();
  await expect(previous).toBeDisabled();
  await next.press('Enter');
  await expect(pager.getByText('51–100 of 101')).toBeVisible();
  await expect(next).toBeFocused();
  await next.press('Enter');
  await expect(pager.getByText('101 of 101')).toBeVisible();
  await expect(page.getByText('Service 101', { exact: true })).toBeVisible();
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(pager.getByText('51–100 of 101')).toBeVisible();

  await search.fill('Unique search match');
  await expect(page.getByText('1 published', { exact: true })).toBeVisible();
  await expect(page.getByText('Service 101', { exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  await expect(pager).toBeHidden();

  await search.fill('No matches');
  await expect(page.getByText('No published entities match this search.')).toBeVisible();
  await expect(pager).toBeHidden();
  await search.clear();
  await expect(pager.getByText('1–50 of 101')).toBeVisible();
  await expect(page.getByText('Service 1', { exact: true })).toBeVisible();
});

test('returns to the last available entity page after results shrink', async ({ page }) => {
  let published = entities;
  await mockEntities(page, () => published);
  await page.goto(`${catalogPath}/entities`);

  const pager = page.getByRole('navigation', { name: 'Entity pages' });
  await expect(pager.getByText('1–50 of 101')).toBeVisible();
  published = entities.slice(0, 40);
  await pager.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('40 published', { exact: true })).toBeVisible();
  await expect(page.getByText('Service 40', { exact: true })).toBeVisible();
  await expect(pager).toBeHidden();
});

for (const { protocol, resource } of [
  { protocol: 'openapi', resource: '/resource/' },
  { protocol: 'asyncapi', resource: 'events/' }
] as const) {
  test(`reaches the last item in a public ${protocol} specification`, async ({ page }) => {
    await page.goto(await mockSpecification(page, protocol));

    const pager = page.getByRole('navigation', { name: 'Specification pages' });
    await expect(pager.getByText('1–200 of 201')).toBeVisible();
    await expect(page.getByText(`${resource}201`, { exact: true })).toBeHidden();
    await pager.getByRole('button', { name: 'Next' }).click();
    await expect(pager.getByText('201 of 201')).toBeVisible();
    await expect(page.getByText(`${resource}201`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${resource}1`, { exact: true })).toBeHidden();
    await expect(pager.getByRole('button', { name: 'Next' })).toBeDisabled();
    await pager.getByRole('button', { name: 'Previous' }).click();
    await expect(page.getByText(`${resource}1`, { exact: true })).toBeVisible();
  });
}

test('retries a failed specification page', async ({ page }) => {
  let fail = true;
  await page.goto(await mockSpecification(page, 'openapi', () => fail));

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('alert')).toHaveText('This API specification is not available.', {
    timeout: 15_000
  });
  await expect(page.getByText('/resource/1', { exact: true })).toBeHidden();

  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('/resource/201', { exact: true })).toBeVisible();
});
