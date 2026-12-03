import type { RelationRecord } from '@arch-register/api-types/relationContract';
import type { RelationSchema } from '@arch-register/api-types/relationSchemaContract';
import type { WorkspaceTeam } from '@arch-register/api-types/workspaceConfigContract';
import type { WorkspaceLifecycleState } from '@arch-register/api-types/workspaceContract';
import type { FieldGroupAccess } from '@arch-register/permissions';
import type { EditorOption } from '../../components/table/cellEditors';
import {
  countCheck,
  formatChoice,
  formatReadOnlyValue,
  idOf,
  idsOf,
  plainText,
  requiredCheck,
  type GridColumnSpec
} from '../entities/components/entityGridColumns';

type RelationField = RelationSchema['fields'][number];

export type RelationGridContext = {
  teams: Pick<WorkspaceTeam, 'id' | 'name'>[];
  lifecycleStates: Pick<WorkspaceLifecycleState, 'id' | 'label'>[];
  // Selectable entities for entityRelation cells, limited to one entity schema
  entityOptions: (schemaId: string) => EditorOption[];
  getFieldAccess: (field: RelationField) => FieldGroupAccess;
};

export type RelationGridColumn = GridColumnSpec<RelationRecord>;

const readOnly = (
  field: RelationField,
  reason: string,
  context: RelationGridContext
): RelationGridColumn => {
  const entityOptions =
    field.type === 'entityRelation' ? context.entityOptions(field.schemaId) : [];
  const selectOptions =
    field.type === 'select' ? field.options.map(o => ({ value: o.value, label: o.label })) : [];
  return {
    id: field.id,
    label: field.name,
    editor: 'text',
    editable: false,
    readOnlyReason: reason,
    read: relation =>
      field.type === 'entityRelation' ? idsOf(relation[field.id]) : (relation[field.id] ?? null),
    format:
      field.type === 'entityRelation'
        ? formatChoice(entityOptions)
        : field.type === 'select'
          ? formatChoice(selectOptions)
          : field.type === 'derived'
            ? formatReadOnlyValue(
                field.resultType,
                field.options?.map(o => ({ value: o.value, label: o.label }))
              )
            : formatReadOnlyValue(field.type),
    toChanges: () => ({}),
    validate: () => null
  };
};

const scalar = (
  field: RelationField,
  editor: string,
  format: (value: unknown) => string,
  extra: Partial<RelationGridColumn> = {}
): RelationGridColumn => ({
  id: field.id,
  label: field.name,
  editor,
  editable: true,
  read: relation => relation[field.id] ?? null,
  format,
  toChanges: value => ({ [field.id]: value }),
  validate: requiredCheck(field),
  ...extra
});

const fieldColumn = (field: RelationField, context: RelationGridContext): RelationGridColumn => {
  if (field.type === 'derived') return readOnly(field, 'Derived fields are calculated', context);
  if (field.external_kind) return readOnly(field, 'Managed by an external producer', context);
  if (context.getFieldAccess(field) !== 'edit') {
    return readOnly(field, 'You cannot edit this field group', context);
  }

  switch (field.type) {
    case 'text':
    case 'longtext':
      return scalar(field, 'text', plainText);
    case 'boolean':
      return scalar(field, 'boolean', v => (v === true ? 'Yes' : v === false ? 'No' : ''));
    case 'date':
      return scalar(field, 'date', plainText);
    case 'number':
      return scalar(field, 'number', plainText, {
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
    case 'select': {
      const options = field.options
        .filter(o => !o.retired)
        .map(o => ({
          value: o.value,
          label: o.label
        }));
      const max = field.maxCardinality ?? 1;
      const multi = max === -1 || max > 1;
      return scalar(field, multi ? 'multiselect' : 'select', formatChoice(options), {
        options,
        read: relation => {
          const value = relation[field.id];
          if (!multi) return value ?? null;
          return Array.isArray(value) ? value : value ? [value] : null;
        }
      });
    }
    case 'entityRelation': {
      const options = context.entityOptions(field.schemaId);
      const single = field.maxCount === 1;
      return {
        id: field.id,
        label: field.name,
        editor: single ? 'reference' : 'multiselect',
        options,
        editable: true,
        read: relation =>
          single ? (idsOf(relation[field.id])[0] ?? null) : idsOf(relation[field.id]),
        format: formatChoice(options),
        toChanges: value => ({ [field.id]: idsOf(value) }),
        validate: countCheck(field, field.minCount, field.maxCount)
      };
    }
    default:
      return readOnly(field, 'This field type is edited on the relation', context);
  }
};

// Columns of the relation grid for one relation schema. The endpoints are part of a relation's
// identity and therefore read-only; owner, lifecycle and the schema's fields are editable.
export const buildRelationGridColumns = (
  schema: RelationSchema,
  context: RelationGridContext
): RelationGridColumn[] => {
  const teamOptions = context.teams.map(t => ({ value: t.id, label: t.name }));
  const lifecycleOptions = context.lifecycleStates.map(s => ({ value: s.id, label: s.label }));

  const endpoint = (id: '_in' | '_out', label: string): RelationGridColumn => ({
    id,
    label,
    editor: 'text',
    editable: false,
    readOnlyReason: 'Endpoints cannot be changed after a relation is created',
    sticky: id === '_in',
    read: relation => relation[id].name,
    format: plainText,
    toChanges: () => ({}),
    validate: () => null
  });

  return [
    endpoint('_in', schema.in.label ?? 'In'),
    endpoint('_out', schema.out.label ?? 'Out'),
    {
      id: '_owner',
      label: 'Owner',
      editor: 'reference',
      options: teamOptions,
      editable: true,
      read: relation => idOf(relation._owner),
      format: formatChoice(teamOptions),
      toChanges: value => ({ _owner: value ?? null }),
      validate: () => null
    },
    {
      id: '_lifecycle',
      label: 'Lifecycle',
      editor: 'reference',
      options: lifecycleOptions,
      editable: true,
      read: relation => idOf(relation._lifecycle),
      format: formatChoice(lifecycleOptions),
      toChanges: value => ({ _lifecycle: value ?? null }),
      validate: () => null
    },
    ...schema.fields.filter(f => !f.archived).map(f => fieldColumn(f, context))
  ];
};
