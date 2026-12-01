import type { EntityRecord } from '@arch-register/api-types/entityContract';
import type { EntitySchema } from '@arch-register/api-types/schemaContract';
import type { WorkspaceEnum } from '@arch-register/api-types/enumContract';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import type { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import type { FieldGroupAccess } from '@arch-register/permissions';
import type { EditorOption } from '../../../components/table/cellEditors';
import { isMultiValuedScalarField } from '../../../lib/scalarFieldValues';
import { formatCurrencyValue } from '../../../utils/currencyFormat';
import { formatDurationValue } from '../../../utils/durationFormat';

type SchemaField = EntitySchema['fields'][number];

// One relation instance as seen from the owning entity of a typedRelation field
export type OwnedRelation = { uid: string; otherEntityId: string };

export type EntityGridContext = {
  enums: WorkspaceEnum[];
  teams: Pick<WorkspaceTeam, 'id' | 'name'>[];
  lifecycleStates: Pick<WorkspaceLifecycleState, 'id' | 'label'>[];
  // Selectable entities for reference and typedRelation cells, optionally limited to some schemas
  entityOptions: (schemaIds: string[] | 'any') => EditorOption[];
  // Users and teams selectable in principal cells; values are `user:<id>` / `team:<id>`
  principalOptions: EditorOption[];
  // Entity schemas allowed at the far end of a typedRelation field
  typedRelationTargets: (field: SchemaField) => string[] | 'any';
  // Relation instances per typedRelation field id and owning entity id
  relations: (fieldId: string, entityId: string) => OwnedRelation[];
  // Access of the caller to a field's group; anything but 'edit' makes the column read-only
  getFieldAccess: (field: SchemaField) => FieldGroupAccess;
};

export type GridColumnSpec<Row = EntityRecord> = {
  id: string;
  label: string;
  editor: string;
  options?: EditorOption[];
  numeric?: boolean;
  sticky?: boolean;
  // false makes every cell read-only; `readOnlyReason` explains why
  editable: boolean;
  readOnlyReason?: string;
  read: (row: Row) => unknown;
  format: (value: unknown) => string;
  // Maps an edited value to the partial mutation body it stands for
  toChanges: (value: unknown, row: Row) => Record<string, unknown>;
  // Error for a pending value, or null
  validate: (value: unknown) => string | null;
};

export const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

export const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'id' in value) {
    return String((value as { id: unknown }).id);
  }
  return null;
};

export const idsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).flatMap(v => {
    const id = idOf(v);
    return id === null ? [] : [id];
  });

// A principal is stored as `{ principal_type, principal_id }`; cells work with `<type>:<id>` keys
const principalKey = (value: unknown): string | null => {
  if (typeof value !== 'object' || value === null) return null;
  const { principal_type: type, principal_id: id } = value as {
    principal_type?: unknown;
    principal_id?: unknown;
  };
  return typeof type === 'string' && typeof id === 'string' && id !== '' ? `${type}:${id}` : null;
};

const principalKeys = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap(v => {
    const key = principalKey(v);
    return key === null ? [] : [key];
  });

const toPrincipal = (key: string) => {
  const at = key.indexOf(':');
  return { principal_type: key.slice(0, at), principal_id: key.slice(at + 1) };
};

const labelOf = (options: EditorOption[] | undefined, value: string) =>
  options?.find(o => o.value === value)?.label ?? value;

export const formatChoice = (options: EditorOption[] | undefined) => (value: unknown) =>
  Array.isArray(value)
    ? value.map(v => labelOf(options, String(v))).join(', ')
    : typeof value === 'string' && value !== ''
      ? labelOf(options, value)
      : '';

export const requiredCheck =
  (field: { name: string; requirementLevel?: string | null }) => (value: unknown) =>
    field.requirementLevel === 'required' && isEmpty(value) ? `${field.name} is required` : null;

export const plainText = (value: unknown) => (isEmpty(value) ? '' : String(value));

const rawText = (value: unknown): string =>
  isEmpty(value)
    ? ''
    : Array.isArray(value)
      ? value.map(rawText).join(', ')
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);

// Formats a stored value for a read-only cell, one item at a time for multi-valued fields.
// `kind` is the value's type (a field type or a derived field's result type).
export const formatReadOnlyValue = (kind: string | undefined, options?: EditorOption[]) => {
  const one = (value: unknown): string => {
    switch (kind) {
      case 'currency':
        return formatCurrencyValue(value);
      case 'duration':
        return formatDurationValue(value);
      case 'boolean':
        return value === true ? 'Yes' : value === false ? 'No' : rawText(value);
      case 'select':
        return labelOf(options, String(value));
      default:
        return rawText(value);
    }
  };
  return (value: unknown): string =>
    isEmpty(value) ? '' : Array.isArray(value) ? value.map(one).join(', ') : one(value);
};

// How a read-only cell reads and shows its value: references and relations show the names of the
// entities they point to, selects their labels, and structured values their formatted form
const readOnlyDisplay = (
  field: SchemaField,
  context: EntityGridContext
): Pick<GridColumnSpec, 'read' | 'format' | 'options'> => {
  switch (field.type) {
    case 'reference':
    case 'containment': {
      const options = context.entityOptions([field.schemaId]);
      return {
        read: entity => idsOf(entity[field.id]),
        format: formatChoice(options),
        options
      };
    }
    case 'typedRelation': {
      const options = context.entityOptions(context.typedRelationTargets(field));
      return {
        read: entity => context.relations(field.id, entity._uid).map(r => r.otherEntityId),
        format: formatChoice(options),
        options
      };
    }
    case 'select': {
      const options = (context.enums.find(e => e.id === field.enumId)?.options ?? []).map(o => ({
        value: o.value,
        label: o.label
      }));
      return { read: entity => entity[field.id] ?? null, format: formatChoice(options), options };
    }
    case 'principal':
      return {
        read: entity => principalKeys(entity[field.id]),
        format: formatChoice(context.principalOptions),
        options: context.principalOptions
      };
    case 'derived': {
      const options =
        field.resultType === 'select'
          ? (context.enums.find(e => e.id === field.enumId)?.options ?? []).map(o => ({
              value: o.value,
              label: o.label
            }))
          : undefined;
      return {
        read: entity => entity[field.id] ?? null,
        format: formatReadOnlyValue(field.resultType, options)
      };
    }
    case 'currency':
    case 'duration':
    case 'boolean':
      return { read: entity => entity[field.id] ?? null, format: formatReadOnlyValue(field.type) };
    default:
      return { read: entity => entity[field.id] ?? null, format: formatReadOnlyValue(undefined) };
  }
};

const readOnly = (
  field: SchemaField,
  reason: string,
  context: EntityGridContext
): GridColumnSpec => ({
  id: field.id,
  label: field.name,
  editor: 'text',
  editable: false,
  readOnlyReason: reason,
  ...readOnlyDisplay(field, context),
  toChanges: () => ({}),
  validate: () => null
});

const MULTI_VALUED = 'Multi-valued fields are edited on the entity';

const scalarSpec = (
  field: SchemaField,
  editor: string,
  format: (value: unknown) => string,
  extra: Partial<GridColumnSpec> = {}
): GridColumnSpec => ({
  id: field.id,
  label: field.name,
  editor,
  editable: true,
  read: entity => entity[field.id] ?? null,
  format,
  toChanges: value => ({ [field.id]: value }),
  validate: requiredCheck(field),
  ...extra
});

export const countCheck =
  (field: { name: string }, min: number, max: number) => (value: unknown) => {
    const count = idsOf(value).length;
    if (count < min) return min === 1 ? `${field.name} is required` : `At least ${min} required`;
    if (max !== -1 && count > max) return `At most ${max} allowed`;
    return null;
  };

const fieldSpec = (field: SchemaField, context: EntityGridContext): GridColumnSpec => {
  if (field.type === 'derived') return readOnly(field, 'Derived fields are calculated', context);
  if ('external_kind' in field && field.external_kind) {
    return readOnly(field, 'Managed by an external producer', context);
  }
  if (context.getFieldAccess(field) !== 'edit') {
    return readOnly(field, 'You cannot edit this field group', context);
  }

  const multi = isMultiValuedScalarField(field);

  switch (field.type) {
    case 'text':
    case 'longtext':
      return multi ? readOnly(field, MULTI_VALUED, context) : scalarSpec(field, 'text', plainText);
    case 'number':
      if (multi) return readOnly(field, MULTI_VALUED, context);
      return scalarSpec(field, 'number', plainText, {
        numeric: true,
        validate: value => {
          const missing = requiredCheck(field)(value);
          if (missing) return missing;
          if (typeof value !== 'number') return null;
          if (!Number.isInteger(value)) return 'Must be a whole number';
          if (field.min !== undefined && value < field.min) return `Must be at least ${field.min}`;
          if (field.max !== undefined && value > field.max) return `Must be at most ${field.max}`;
          return null;
        }
      });
    case 'boolean':
      return multi
        ? readOnly(field, MULTI_VALUED, context)
        : scalarSpec(field, 'boolean', v => (v === true ? 'Yes' : v === false ? 'No' : ''));
    case 'date':
      return multi ? readOnly(field, MULTI_VALUED, context) : scalarSpec(field, 'date', plainText);
    case 'currency':
      return multi
        ? readOnly(field, MULTI_VALUED, context)
        : scalarSpec(field, 'currency', v => (isEmpty(v) ? '' : formatCurrencyValue(v)));
    case 'duration':
      return multi
        ? readOnly(field, MULTI_VALUED, context)
        : scalarSpec(field, 'duration', v => (isEmpty(v) ? '' : formatDurationValue(v)));
    case 'select': {
      const options = (context.enums.find(e => e.id === field.enumId)?.options ?? [])
        .filter(o => !o.retired)
        .map(o => ({ value: o.value, label: o.label }));
      return scalarSpec(field, multi ? 'multiselect' : 'select', formatChoice(options), {
        options,
        read: entity => {
          const value = entity[field.id];
          if (!multi) return value ?? null;
          return Array.isArray(value) ? value : value ? [value] : null;
        }
      });
    }
    // A containment field is a single reference to the parent entity
    case 'reference':
    case 'containment': {
      const options = context.entityOptions([field.schemaId]);
      const single = field.maxCount === 1;
      return {
        id: field.id,
        label: field.name,
        editor: single ? 'reference' : 'multiselect',
        options,
        editable: true,
        read: entity => (single ? (idsOf(entity[field.id])[0] ?? null) : idsOf(entity[field.id])),
        format: formatChoice(options),
        toChanges: value => ({ [field.id]: idsOf(value) }),
        validate: countCheck(field, field.minCount, field.maxCount)
      };
    }
    case 'typedRelation': {
      const options = context.entityOptions(context.typedRelationTargets(field));
      return {
        id: field.id,
        label: field.name,
        editor: 'multiselect',
        options,
        editable: true,
        read: entity => context.relations(field.id, entity._uid).map(r => r.otherEntityId),
        format: formatChoice(options),
        toChanges: (value, entity) => {
          const wanted = idsOf(value);
          const existing = context.relations(field.id, entity._uid);
          const present = new Set(existing.map(r => r.otherEntityId));
          const create = wanted
            .filter(id => !present.has(id))
            .map(otherEntityId => ({ otherEntityId, data: {} }));
          const remove = existing.filter(r => !wanted.includes(r.otherEntityId)).map(r => r.uid);
          return {
            _relations: {
              [field.id]: {
                ...(create.length > 0 ? { create } : {}),
                ...(remove.length > 0 ? { delete: remove } : {})
              }
            }
          };
        },
        validate: countCheck(field, field.minCount, field.maxCount)
      };
    }
    case 'principal': {
      const options = context.principalOptions;
      return {
        id: field.id,
        label: field.name,
        editor: multi ? 'multiselect' : 'reference',
        options,
        editable: true,
        read: entity => {
          const keys = principalKeys(entity[field.id]);
          return multi ? keys : (keys[0] ?? null);
        },
        format: formatChoice(options),
        toChanges: value => {
          const keys = idsOf(value);
          return {
            [field.id]: multi ? keys.map(toPrincipal) : keys[0] ? toPrincipal(keys[0]) : null
          };
        },
        validate: requiredCheck(field)
      };
    }
    default:
      return readOnly(field, 'This field type is edited on the entity', context);
  }
};

// Columns of the editable grid for one schema: name, owner, status, then the schema's fields
export const buildEntityGridColumns = (
  schema: EntitySchema,
  context: EntityGridContext
): GridColumnSpec[] => {
  const teamOptions = context.teams.map(t => ({ value: t.id, label: t.name }));
  const lifecycleOptions = context.lifecycleStates.map(s => ({ value: s.id, label: s.label }));

  const core: GridColumnSpec[] = [
    {
      id: '_name',
      label: 'Name',
      editor: 'text',
      sticky: true,
      editable: true,
      read: entity => entity._name ?? null,
      format: plainText,
      toChanges: value => ({ _name: value }),
      validate: value =>
        typeof value === 'string' && value.trim() !== '' ? null : 'Name is required'
    },
    {
      id: '_owner',
      label: 'Owner',
      editor: 'reference',
      options: teamOptions,
      editable: true,
      read: entity => idOf(entity._owner),
      format: formatChoice(teamOptions),
      toChanges: value => ({ _owner: value ?? null }),
      validate: () => null
    },
    {
      id: '_lifecycle',
      label: 'Status',
      editor: 'reference',
      options: lifecycleOptions,
      editable: true,
      read: entity => idOf(entity._lifecycle),
      format: formatChoice(lifecycleOptions),
      toChanges: value => ({ _lifecycle: value ?? null }),
      validate: () => null
    }
  ];

  return [...core, ...schema.fields.filter(f => !f.archived).map(f => fieldSpec(f, context))];
};

// Combines the staged cell values of one row into a single batch patch body
export const buildRowChanges = <Row>(
  specs: GridColumnSpec<Row>[],
  entity: Row,
  staged: Record<string, unknown>
): Record<string, unknown> => {
  const changes: Record<string, unknown> = {};
  const relations: Record<string, unknown> = {};
  for (const [columnId, value] of Object.entries(staged)) {
    const spec = specs.find(s => s.id === columnId);
    if (!spec?.editable) continue;
    const { _relations, ...rest } = spec.toChanges(value, entity) as {
      _relations?: Record<string, unknown>;
    } & Record<string, unknown>;
    Object.assign(changes, rest);
    if (_relations) Object.assign(relations, _relations);
  }
  if (Object.keys(relations).length > 0) changes['_relations'] = relations;
  return changes;
};
