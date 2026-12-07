import { z } from 'zod';
import type { TechnologyEolMapping } from '@arch-register/api-types/jobsContract';
import type { ExternalUpdateEnvelope } from '@arch-register/api-types/common';
import type { DatabaseAdapter } from '../../db/database';
import { RetryableJobError } from './jobRetry';
import { listAllCatalogEntities } from '../catalog/entityLoader';
import { updateEntityWithAuditIfVersion } from '../catalog/entityMutations';
import {
  applyExternalFieldUpdate,
  assertNoExternalFieldWrites,
  assertValidExternalUpdateTarget
} from '../externalMetadata/externalMetadataHelpers';
import type {
  EntityDbResult,
  SchemaDbResult,
  WorkspaceEnumDbResult
} from '../catalog/db/catalogDatabase';
import { getSystemUserId } from '../auth/systemUsers';
import { computeEntityCompleteness } from '../../utils/completeness';
import { assertTechnologyEolMapping, isTechnologyEolMapping } from './technologyEolMapping';
import { withCatalogMutationTransaction } from '../catalog/mutationTransaction';
import { normalizeEntityScalarFields } from '../catalog/entityScalarValues';
import { getWorkspaceEnumDefinitions } from '../catalog/enumOptions';

export const TECHNOLOGY_EOL_SOURCE = 'endoflife.date';
// See domain/auth/systemUsers.ts for the registry.
export const TECHNOLOGY_EOL_SYSTEM_USER_ID = getSystemUserId('technology-eol-job');

/** Number of times a write is retried when the entity changed between load and write. */
const MAX_WRITE_ATTEMPTS = 2;

type EolRelease = {
  cycle: string | null;
  releaseDate: unknown;
  latest: unknown;
  support: unknown;
  /** End of community security support. Commercial/extended support is intentionally excluded. */
  security: unknown;
  eol: unknown;
};

type ProviderResult =
  | { kind: 'found'; release: EolRelease }
  | { kind: 'missing' }
  | { kind: 'malformed'; reason: string };

type TechnologyEolPayload = {
  schemaId: string;
  mapping: TechnologyEolMapping;
};

type Destination = { fieldId: string; value: string | null };

type WriteOutcome = 'updated' | 'unchanged' | 'skipped';

const isTechnologyEolPayload = (value: Record<string, unknown>): value is TechnologyEolPayload => {
  return typeof value['schemaId'] === 'string' && isTechnologyEolMapping(value['mapping']);
};

const retryAfterMs = (value: string | null) => {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = new Date(value).getTime();
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
};

const parseRelease = (body: unknown): ProviderResult => {
  if (body == null || typeof body !== 'object') {
    return { kind: 'malformed', reason: 'endoflife.date returned an invalid release response' };
  }
  const result = (body as Record<string, unknown>)['result'];
  if (result == null || typeof result !== 'object' || Array.isArray(result)) {
    return { kind: 'malformed', reason: 'endoflife.date returned an invalid release result' };
  }
  const release = result as Record<string, unknown>;
  const cycle = release['cycle'] ?? release['name'];
  if (typeof cycle !== 'string' && typeof cycle !== 'number') {
    return { kind: 'malformed', reason: 'endoflife.date release result has no cycle name' };
  }
  const latest = release['latest'];
  return {
    kind: 'found',
    release: {
      cycle: String(cycle),
      releaseDate: release['releaseDate'],
      latest:
        typeof latest === 'object' && latest != null
          ? (latest as Record<string, unknown>)['name']
          : latest,
      support: release['eoasFrom'] ?? release['support'],
      security: release['eolFrom'] ?? release['eol'],
      eol: release['eolFrom'] ?? release['eol']
    }
  };
};

const fetchRelease = async (
  product: string,
  cycle: string,
  signal: AbortSignal
): Promise<ProviderResult> => {
  const url = `https://endoflife.date/api/v1/products/${encodeURIComponent(product)}/releases/${encodeURIComponent(cycle)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      signal,
      headers: { accept: 'application/json', 'user-agent': 'Arch-Register/Technology-EOL' }
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RetryableJobError(
      `Could not reach endoflife.date: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (response.status === 404) return { kind: 'missing' };
  if (response.status === 429) {
    throw new RetryableJobError(
      'endoflife.date rate limit reached',
      retryAfterMs(response.headers.get('retry-after'))
    );
  }
  if (response.status >= 500) {
    throw new RetryableJobError(`endoflife.date returned HTTP ${response.status}`);
  }
  if (!response.ok) throw new Error(`endoflife.date returned HTTP ${response.status}`);

  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RetryableJobError(
      `Could not read the endoflife.date response body: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return { kind: 'malformed', reason: 'endoflife.date returned a response that is not JSON' };
  }
  return parseRelease(body);
};

const readText = (value: unknown) => {
  if (value == null || value === false) return null;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
};

const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

/** Returns a `YYYY-MM-DD` date from a provider date or ISO timestamp, or null. */
const readDate = (value: unknown) => {
  const text = readText(value);
  if (text == null || !DATE_PREFIX.test(text)) return null;
  const date = text.slice(0, 10);
  return Number.isNaN(new Date(`${date}T00:00:00.000Z`).getTime()) ? null : date;
};

const securityDateSchema = z.iso.date().or(z.iso.datetime({ offset: true, local: true }));

const readSecurityDate = (value: unknown) => {
  const parsed = securityDateSchema.safeParse(value);
  return parsed.success ? parsed.data.slice(0, 10) : null;
};

const buildDestinations = (
  schema: SchemaDbResult,
  mapping: TechnologyEolMapping,
  release: EolRelease | null,
  product: string,
  now: Date
): Destination[] => {
  const candidates: Array<{ fieldId: string | null; value: unknown }> = [
    { fieldId: mapping.latestVersionFieldId, value: release?.latest },
    { fieldId: mapping.releaseDateFieldId, value: release?.releaseDate },
    { fieldId: mapping.supportUntilFieldId, value: release?.support },
    { fieldId: mapping.securityUntilFieldId, value: release?.security },
    { fieldId: mapping.eolDateFieldId, value: release?.eol },
    {
      fieldId: mapping.sourceUrlFieldId,
      value: `https://endoflife.date/${encodeURIComponent(product)}`
    },
    // Date fields keep the UTC calendar date; text fields keep the timestamp.
    { fieldId: mapping.synchronizedAtFieldId, value: now.toISOString() }
  ];
  const destinations: Destination[] = [];
  for (const { fieldId, value: rawValue } of candidates) {
    if (fieldId == null) continue;

    let value: string | null = null;
    if (release) {
      const field = schema.fields.find(candidate => candidate.id === fieldId);
      const isSecuritySupport = fieldId === mapping.securityUntilFieldId;
      if (field?.type === 'date') {
        value = isSecuritySupport ? readSecurityDate(rawValue) : readDate(rawValue);
      } else {
        value = readText(rawValue);
      }
      if (isSecuritySupport && value == null) continue;
    }
    destinations.push({ fieldId, value });
  }
  return destinations;
};

type ApplyContext = {
  schema: SchemaDbResult;
  mapping: TechnologyEolMapping;
  enumDefinitions: WorkspaceEnumDbResult[] | undefined;
  product: string;
  cycle: string;
  jobId: string;
  release: EolRelease | null;
  failureNotice?: string;
};

/**
 * Builds the next entity state for `entity` (always a freshly loaded row).
 * A successful result with no applicable destinations and a repeated write both return `null`.
 */
const buildUpdate = (entity: EntityDbResult, context: ApplyContext, now: Date) => {
  const { schema, mapping, release, jobId } = context;
  const status = release ? 'success' : 'failed';
  const destinations = buildDestinations(schema, mapping, release, context.product, now);
  if (status === 'success' && destinations.length === 0) return null;

  if (
    destinations.length > 0 &&
    destinations.every(destination => {
      const metadata = entity.generated_metadata?.[destination.fieldId];
      return metadata?.requestId === jobId && metadata.status === status;
    })
  ) {
    return null;
  }

  const nextData = { ...entity.data };
  if (status === 'success') {
    for (const { fieldId, value } of destinations) {
      nextData[fieldId] = value;
    }
  }
  const normalizedData = normalizeEntityScalarFields({
    schemaFields: schema.fields,
    fields: nextData,
    validateMissing: false,
    enumDefinitions: context.enumDefinitions,
    previousFields: entity.data
  });

  let remainingFields: Array<{ id: string; external_kind?: 'ai' | 'automation' | 'integration' }> =
    schema.fields;
  const generatedMetadata = { ...(entity.generated_metadata ?? {}) };
  for (const destination of destinations) {
    const envelope: ExternalUpdateEnvelope = {
      fieldId: destination.fieldId,
      kind: 'integration',
      source: TECHNOLOGY_EOL_SOURCE,
      status,
      requestId: jobId,
      sourceVersion: release?.cycle ?? undefined,
      failureNotice: context.failureNotice
    };
    remainingFields = assertValidExternalUpdateTarget(
      remainingFields,
      envelope,
      entity.data,
      normalizedData
    );
    generatedMetadata[destination.fieldId] = applyExternalFieldUpdate(
      destination.fieldId,
      envelope,
      now
    );
  }
  assertNoExternalFieldWrites(remainingFields, entity.data, normalizedData);

  return {
    status,
    next: {
      data: normalizedData,
      generated_metadata: generatedMetadata,
      updated_at: now,
      name: entity.name,
      slug: entity.slug,
      namespace: entity.namespace,
      description: entity.description,
      owner: entity.owner,
      lifecycle: entity.lifecycle,
      target_lifecycle: entity.target_lifecycle,
      target_lifecycle_date: entity.target_lifecycle_date,
      tags: entity.tags,
      links: entity.links,
      schema_id: entity.schema_id,
      project_id: entity.project_id,
      approval_policy_override: entity.approval_policy_override,
      completeness: computeEntityCompleteness(
        {
          description: entity.description,
          owner: entity.owner,
          lifecycle: entity.lifecycle,
          data: normalizedData
        },
        schema
      )
    }
  };
};

/**
 * Persists a provider result against the entity's *current* state. The entity is reloaded inside
 * the transaction and the write is version-checked, so edits made while the provider request was
 * in flight are never overwritten.
 */
const persistResult = async (
  db: DatabaseAdapter,
  workspace: string,
  entityId: string,
  context: ApplyContext,
  signal: AbortSignal
): Promise<WriteOutcome> => {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    // Never start a write once the run has been cancelled.
    if (signal.aborted) return 'skipped';

    const outcome = await withCatalogMutationTransaction(db, async tx => {
      const current = await tx.catalog.getEntity(workspace, entityId);
      if (!current) return 'skipped' as const;
      // The provider result belongs to the product/cycle that was looked up.
      if (
        readText(current.data[context.mapping.productFieldId]) !== context.product ||
        readText(current.data[context.mapping.cycleFieldId]) !== context.cycle
      ) {
        return 'skipped' as const;
      }

      const update = buildUpdate(current, context, new Date());
      if (update == null) return 'unchanged' as const;

      const row = await updateEntityWithAuditIfVersion(tx, {
        workspace,
        entityId,
        previous: current,
        expectedVersion: current.version ?? 1,
        actor: { id: TECHNOLOGY_EOL_SYSTEM_USER_ID, displayName: 'Technology EOL job' },
        next: update.next,
        auditMetadata: {
          external_kind: 'integration',
          source: TECHNOLOGY_EOL_SOURCE,
          requestId: context.jobId,
          status: update.status
        }
      });
      return row ? ('updated' as const) : ('conflict' as const);
    });
    if (outcome !== 'conflict') return outcome;
  }
  return 'skipped';
};

export const createTechnologyEolJobHandler =
  (db: DatabaseAdapter) =>
  async (context: {
    jobId: string;
    workspace: string;
    payload: Record<string, unknown>;
    signal: AbortSignal;
  }) => {
    if (!isTechnologyEolPayload(context.payload)) {
      throw new Error('Technology EOL job has an invalid payload');
    }
    const { schemaId, mapping } = context.payload;
    const schema = await db.catalog.getSchema(context.workspace, schemaId);
    const validatedSchema = assertTechnologyEolMapping(schema, mapping);
    const entities = await listAllCatalogEntities(db, context.workspace, { schemaId });
    const enumDefinitions = await getWorkspaceEnumDefinitions(db, context.workspace);
    const summary = { processed: 0, updated: 0, failed: 0, skipped: 0 };
    // One provider lookup per product/cycle within this attempt.
    const lookups = new Map<string, Promise<ProviderResult>>();

    for (const entity of entities) {
      if (context.signal.aborted) return summary;
      const product = readText(entity.data[mapping.productFieldId]);
      const cycle = readText(entity.data[mapping.cycleFieldId]);
      if (!product || !cycle) {
        summary.skipped += 1;
        continue;
      }

      summary.processed += 1;
      try {
        const key = JSON.stringify([product, cycle]);
        let lookup = lookups.get(key);
        if (!lookup) {
          lookup = fetchRelease(product, cycle, context.signal);
          lookups.set(key, lookup);
        }
        const result = await lookup;
        if (context.signal.aborted) return summary;

        const failureNotice =
          result.kind === 'missing'
            ? `No release cycle '${cycle}' was found for product '${product}'`
            : result.kind === 'malformed'
              ? result.reason
              : undefined;
        const outcome = await persistResult(
          db,
          context.workspace,
          entity.id,
          {
            schema: validatedSchema,
            mapping,
            enumDefinitions,
            product,
            cycle,
            jobId: context.jobId,
            release: result.kind === 'found' ? result.release : null,
            failureNotice
          },
          context.signal
        );

        if (outcome === 'skipped') {
          summary.processed -= 1;
          summary.skipped += 1;
        } else if (result.kind === 'found') {
          summary.updated += outcome === 'updated' ? 1 : 0;
        } else {
          summary.failed += 1;
        }
      } catch (error) {
        if (error instanceof RetryableJobError || context.signal.aborted) throw error;
        console.error(
          `Technology EOL sync failed for entity ${entity.id} (${product}/${cycle}):`,
          error
        );
        summary.failed += 1;
      }
    }
    return summary;
  };
