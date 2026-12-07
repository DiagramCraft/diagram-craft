import { orpcClient } from './orpcClient';

export type ExtractEntityInput = {
  name: string;
  schemaId: string;
  fields: Record<string, unknown>;
};

export const createExtractedEntities = (
  workspace: string,
  entities: ExtractEntityInput[],
  provenance?: Record<string, string>
) =>
  orpcClient.entities.bulkCreate({
    params: { workspace },
    body: {
      entities: entities.map(entity => ({
        _schemaId: entity.schemaId,
        _name: entity.name,
        _description: '',
        ...entity.fields
      })),
      ...(provenance ? { provenance } : {})
    }
  });

export const createExtractedRelation = (
  workspace: string,
  relation: { schemaId: string; inEntityId: string; outEntityId: string }
) =>
  orpcClient.relations.create({
    params: { workspace },
    body: {
      _schemaId: relation.schemaId,
      _inEntityId: relation.inEntityId,
      _outEntityId: relation.outEntityId
    }
  });
