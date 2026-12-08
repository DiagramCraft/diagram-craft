import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@diagram-craft/app-components/Button';
import type {
  PublicCatalogApiSpecificationPage,
  PublicCatalogEntity
} from '@arch-register/api-types/publicCatalogContract';
import { SafeMarkdown } from '../components/SafeMarkdown';
import articleTypography from '../sections/markdown/articleTypography.module.css';
import {
  publicCatalogKeys,
  usePublicCatalogEntities,
  usePublicCatalogEntity,
  usePublicCatalogManifest,
  usePublicCatalogWikiPage
} from '../hooks/usePublicCatalog';
import { publicCatalogRequest } from '../lib/orpcClient';
import { publicCatalogApiRoute, publicCatalogEntityRoute } from '../routes/publicObjectRoutes';
import styles from './publicCatalog.module.css';
import { formatDate } from '../utils/dateFormat';

const ENTITY_PAGE_SIZE = 50;
const SPECIFICATION_PAGE_SIZE = 200;

const routeParams = () =>
  useParams({ strict: false }) as {
    workspaceSlug?: string;
    entityPublicId?: string;
    artifactId?: string;
    revisionId?: string;
  };

const ErrorState = ({ message }: { message: string }) => (
  <div className={styles.state}>{message}</div>
);

const PageError = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <div className={styles.pageError}>
    <span role="alert">{message}</span>
    <Button onClick={onRetry}>Retry</Button>
  </div>
);

const CatalogPagination = ({
  label,
  pageIndex,
  pageSize,
  total,
  itemCount,
  pending,
  onPageChange
}: {
  label: string;
  pageIndex: number;
  pageSize: number;
  total: number;
  itemCount: number;
  pending: boolean;
  onPageChange: (pageIndex: number) => void;
}) => {
  if (pageIndex === 0 && total <= pageSize) return null;

  const offset = pageIndex * pageSize;
  const range = itemCount === 1 ? String(offset + 1) : `${offset + 1}–${offset + itemCount}`;
  const canGoPrevious = !pending && pageIndex > 0;
  const canGoNext = !pending && itemCount > 0 && offset + pageSize < total;
  return (
    <nav aria-label={label} className={styles.pagination}>
      <Button
        aria-disabled={!canGoPrevious}
        onClick={() => {
          if (canGoPrevious) onPageChange(pageIndex - 1);
        }}
      >
        Previous
      </Button>
      <Button
        aria-disabled={!canGoNext}
        onClick={() => {
          if (canGoNext) onPageChange(pageIndex + 1);
        }}
      >
        Next
      </Button>
      <span className={styles.muted} role="status">
        {itemCount > 0 && `${range} of ${total}`}
      </span>
    </nav>
  );
};

export const PublicCatalogHome = () => {
  const { workspaceSlug = '' } = routeParams();
  const { data: manifest } = usePublicCatalogManifest(workspaceSlug);
  const { data: entities } = usePublicCatalogEntities(workspaceSlug);
  if (!manifest) return <ErrorState message="This public catalog is not available." />;
  return (
    <section className={styles.hero}>
      <p className={styles.eyebrow}>PUBLIC CATALOG</p>
      <h1>{manifest.title}</h1>
      {manifest.description && <p className={styles.lede}>{manifest.description}</p>}
      <div className={styles.stats}>
        <div>
          <strong>{manifest.entityCount}</strong>
          <span>published entities</span>
        </div>
        <div>
          <strong>{manifest.schemas.length}</strong>
          <span>entity schemas</span>
        </div>
        <div>
          <strong>{manifest.pages.length}</strong>
          <span>wiki pages</span>
        </div>
      </div>
      {manifest.pages.length > 0 && (
        <div className={styles.cardGrid}>
          {manifest.pages.map(page => (
            <Link
              className={styles.card}
              key={page.path}
              to="/public/$workspaceSlug/wiki"
              params={{ workspaceSlug }}
              search={{ path: page.path }}
            >
              <span className={styles.cardKicker}>{page.scope}</span>
              <strong>{page.label}</strong>
              <span>/{page.path}</span>
            </Link>
          ))}
        </div>
      )}
      <div className={styles.sectionHeading}>
        <h2>Published entities</h2>
        <Link to="/public/$workspaceSlug/entities" params={{ workspaceSlug }}>
          Browse all
        </Link>
      </div>
      <div className={styles.entityList}>
        {(entities?.items ?? []).slice(0, 8).map(entity => (
          <EntityCard key={entity.publicId} entity={entity} workspaceSlug={workspaceSlug} />
        ))}
      </div>
    </section>
  );
};

const EntityCard = ({
  entity,
  workspaceSlug
}: {
  entity: PublicCatalogEntity;
  workspaceSlug: string;
}) => (
  <Link className={styles.entityCard} {...publicCatalogEntityRoute(workspaceSlug, entity.publicId)}>
    <span className={styles.cardKicker}>{entity.schema.name}</span>
    <strong>{entity.name}</strong>
    <span>{entity.publicId}</span>
    {entity.description && <p>{entity.description}</p>}
  </Link>
);

export const PublicCatalogEntities = () => {
  const { workspaceSlug = '' } = routeParams();
  return <PublicCatalogEntityList key={workspaceSlug} workspaceSlug={workspaceSlug} />;
};

const PublicCatalogEntityList = ({ workspaceSlug }: { workspaceSlug: string }) => {
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const query = usePublicCatalogEntities(workspaceSlug, {
    q,
    limit: ENTITY_PAGE_SIZE,
    offset: pageIndex * ENTITY_PAGE_SIZE
  });
  const { data } = query;
  const lastPageIndex = Math.max(0, Math.ceil((data?.total ?? 0) / ENTITY_PAGE_SIZE) - 1);
  const pageOutOfRange = query.isSuccess && !query.isPlaceholderData && pageIndex > lastPageIndex;
  useEffect(() => {
    if (!pageOutOfRange) return;
    queryClient.removeQueries({
      queryKey: publicCatalogKeys
        .entities(workspaceSlug, q, undefined, ENTITY_PAGE_SIZE)
        .slice(0, -1),
      type: 'inactive'
    });
    setPageIndex(lastPageIndex);
  }, [lastPageIndex, pageOutOfRange, q, queryClient, workspaceSlug]);

  const pending = query.isPending || query.isPlaceholderData || pageOutOfRange;
  const items = pending || query.isError ? undefined : data?.items;
  return (
    <section>
      <div className={styles.pageHeading}>
        <div>
          <p className={styles.eyebrow}>CATALOG</p>
          <h1>Entities</h1>
        </div>
        {data && <span>{data.total} published</span>}
      </div>
      <input
        className={styles.search}
        value={q}
        onChange={event => {
          setQ(event.target.value);
          setPageIndex(0);
        }}
        placeholder="Search published entities"
        aria-label="Search published entities"
      />
      <CatalogPagination
        label="Entity pages"
        pageIndex={pageIndex}
        pageSize={ENTITY_PAGE_SIZE}
        total={data?.total ?? 0}
        itemCount={items?.length ?? 0}
        pending={pending}
        onPageChange={setPageIndex}
      />
      {pending && <p role="status">Loading entities…</p>}
      {query.isError && (
        <PageError
          message="Unable to load published entities."
          onRetry={() => void query.refetch()}
        />
      )}
      {items && (
        <div className={styles.entityList}>
          {items.map(entity => (
            <EntityCard key={entity.publicId} entity={entity} workspaceSlug={workspaceSlug} />
          ))}
        </div>
      )}
      {items?.length === 0 && (
        <p className={styles.muted}>No published entities match this search.</p>
      )}
    </section>
  );
};

export const PublicCatalogEntityPage = () => {
  const { workspaceSlug = '', entityPublicId = '' } = routeParams();
  const navigate = useNavigate();
  const { data, isLoading, isError } = usePublicCatalogEntity(workspaceSlug, entityPublicId);
  const redirectTo = data?.redirect?.to;
  useEffect(() => {
    if (!redirectTo || redirectTo === entityPublicId) return;
    void navigate({
      ...publicCatalogEntityRoute(workspaceSlug, redirectTo),
      replace: true
    });
  }, [entityPublicId, navigate, redirectTo, workspaceSlug]);

  if (isLoading) return <ErrorState message="Loading entity…" />;
  if (isError || !data) return <ErrorState message="This published entity is not available." />;
  if (redirectTo && redirectTo !== entityPublicId) return <ErrorState message="Redirecting…" />;
  const fieldDefinitions = new Map(data.schema.fields.map(field => [field.id, field]));
  return (
    <section>
      <Link className={styles.back} to="/public/$workspaceSlug/entities" params={{ workspaceSlug }}>
        ← All entities
      </Link>
      <div className={styles.pageHeading}>
        <div>
          <p className={styles.eyebrow}>{data.schema.name}</p>
          <h1>{data.name}</h1>
          <p className={styles.muted}>{data.publicId}</p>
        </div>
      </div>
      {data.description && <p className={styles.lede}>{data.description}</p>}
      <div className={styles.detailGrid}>
        <div>
          <span>Lifecycle</span>
          <strong>{data.lifecycle ?? '—'}</strong>
        </div>
        <div>
          <span>Owner</span>
          <strong>{data.owner ?? '—'}</strong>
        </div>
        <div>
          <span>Updated</span>
          <strong>{formatDate(data.updatedAt)}</strong>
        </div>
      </div>
      <div className={styles.fieldTable}>
        {Object.entries(data.fields).map(([fieldId, value]) => (
          <div key={fieldId}>
            <span>{fieldDefinitions.get(fieldId)?.name ?? fieldId}</span>
            <strong>{formatValue(value)}</strong>
          </div>
        ))}
      </div>
      {data.apiArtifacts.length > 0 && (
        <div className={styles.sectionBlock}>
          <h2>API specifications</h2>
          {data.apiArtifacts.map(api =>
            api.currentRevisionId ? (
              <Link
                className={styles.card}
                key={api.artifactId}
                {...publicCatalogApiRoute(
                  workspaceSlug,
                  data.publicId,
                  api.artifactId,
                  api.currentRevisionId
                )}
              >
                <strong>{api.title ?? 'API specification'}</strong>
                <span>
                  {api.protocol ?? 'Unknown protocol'} ·{' '}
                  {api.rawAvailable ? 'raw source available' : 'normalized browse only'}
                </span>
              </Link>
            ) : (
              <div className={styles.card} key={api.artifactId}>
                <strong>{api.title ?? 'API specification'}</strong>
                <span>
                  {api.protocol ?? 'Unknown protocol'} ·{' '}
                  {api.rawAvailable ? 'raw source available' : 'normalized browse only'}
                </span>
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
};

const formatValue = (value: unknown): string => {
  if (value == null || value === '') return '—';
  if (Array.isArray(value)) return value.map(formatValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

export const PublicCatalogWikiPage = () => {
  const { workspaceSlug = '' } = routeParams();
  const search = useSearch({ strict: false }) as { path?: string };
  const navigate = useNavigate();
  const path = search.path ?? '';
  const { data, isLoading, isError } = usePublicCatalogWikiPage(workspaceSlug, path);
  if (!path) return <ErrorState message="Choose a published wiki page." />;
  if (isLoading) return <ErrorState message="Loading wiki page…" />;
  if (isError || !data) return <ErrorState message="This published wiki page is not available." />;
  return (
    <article className={styles.article}>
      <Link className={styles.back} to="/public/$workspaceSlug" params={{ workspaceSlug }}>
        ← Catalog home
      </Link>
      <p className={styles.eyebrow}>{data.scope} wiki</p>
      <h1>{data.label}</h1>
      <SafeMarkdown
        text={data.body}
        classNames={{
          root: `${styles.markdown} ${articleTypography.articleTypography}`,
          link: styles.markdownLink
        }}
        onEntityLink={entityId => {
          void navigate({
            ...publicCatalogEntityRoute(workspaceSlug, entityId)
          });
        }}
      />
    </article>
  );
};

export const PublicCatalogApiPage = () => {
  const {
    workspaceSlug = '',
    entityPublicId = '',
    artifactId = '',
    revisionId = ''
  } = routeParams();
  return (
    <PublicCatalogApiSpecification
      key={JSON.stringify([workspaceSlug, entityPublicId, artifactId, revisionId])}
      workspaceSlug={workspaceSlug}
      entityPublicId={entityPublicId}
      artifactId={artifactId}
      revisionId={revisionId}
    />
  );
};

const PublicCatalogApiSpecification = ({
  workspaceSlug,
  entityPublicId,
  artifactId,
  revisionId
}: {
  workspaceSlug: string;
  entityPublicId: string;
  artifactId: string;
  revisionId: string;
}) => {
  const navigate = useNavigate();
  const [pageIndex, setPageIndex] = useState(0);
  const offset = pageIndex * SPECIFICATION_PAGE_SIZE;
  const query = useQuery({
    queryKey: ['public-catalog-api', workspaceSlug, entityPublicId, artifactId, revisionId, offset],
    queryFn: () =>
      publicCatalogRequest<PublicCatalogApiSpecificationPage>(
        `/${encodeURIComponent(workspaceSlug)}/entities/${encodeURIComponent(entityPublicId)}/api-specifications/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(revisionId)}?limit=${SPECIFICATION_PAGE_SIZE}&offset=${offset}`
      ),
    placeholderData: keepPreviousData,
    enabled: Boolean(workspaceSlug && entityPublicId && artifactId && revisionId),
    staleTime: 60_000
  });
  const redirectTo = query.data?.redirect?.to;
  useEffect(() => {
    if (!redirectTo || redirectTo === entityPublicId) return;
    void navigate({
      ...publicCatalogApiRoute(workspaceSlug, redirectTo, artifactId, revisionId),
      replace: true
    });
  }, [artifactId, entityPublicId, navigate, redirectTo, revisionId, workspaceSlug]);

  if (redirectTo && redirectTo !== entityPublicId) return <ErrorState message="Redirecting…" />;
  const pending = query.isPending || query.isPlaceholderData;
  const revision = query.data?.revision;
  const items = pending || query.isError ? undefined : query.data?.items;
  return (
    <section>
      <Link className={styles.back} {...publicCatalogEntityRoute(workspaceSlug, entityPublicId)}>
        ← Entity
      </Link>
      <p className={styles.eyebrow}>{revision?.protocol ?? 'API'} specification</p>
      <h1>{revision?.title ?? 'API specification'}</h1>
      {revision?.description && <p className={styles.lede}>{revision.description}</p>}
      {revision && (
        <p className={styles.muted}>
          {revision.itemCount} normalized items · revision {revision.revision.id}
        </p>
      )}
      <CatalogPagination
        label="Specification pages"
        pageIndex={pageIndex}
        pageSize={SPECIFICATION_PAGE_SIZE}
        total={query.data?.total ?? 0}
        itemCount={items?.length ?? 0}
        pending={pending}
        onPageChange={setPageIndex}
      />
      {pending && <p role="status">Loading API specification…</p>}
      {query.isError && (
        <PageError
          message="This API specification is not available."
          onRetry={() => void query.refetch()}
        />
      )}
      <div className={styles.apiList}>
        {items?.map(item => (
          <div className={styles.apiItem} key={item.id}>
            <div>
              <span className={styles.method}>{item.action.toUpperCase()}</span>{' '}
              <strong>{item.path ?? item.channel ?? item.identifier}</strong>
            </div>
            {item.summary && <p>{item.summary}</p>}
            {item.description && <p className={styles.muted}>{item.description}</p>}
            {item.tags.length > 0 && <span className={styles.muted}>{item.tags.join(' · ')}</span>}
          </div>
        ))}
      </div>
    </section>
  );
};
