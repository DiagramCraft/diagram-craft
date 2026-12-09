import type { AiConfigDbResult } from './db/aiDatabase';
import { WorkspaceAiConfig } from '@arch-register/api-types/aiContract';
import type { AiConfigInputDbUpsert } from '../../db/database';
import { httpAssert } from '../../utils/httpAssert';
import { encrypt } from '../../utils/encryption';
import type { ModelMessage, UIMessage } from '@tanstack/ai';
import { aiChatMessageSchema, type AiChatMessage } from '@arch-register/api-types/aiContract';
import { z } from 'zod';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const getTextPartContent = (part: Record<string, unknown>): string => {
  if (typeof part['content'] === 'string') return part['content'];
  if (typeof part['text'] === 'string') return part['text'];
  return '';
};

const extractedEntitySchema = z.object({
  name: z.string(),
  schema_id: z.string(),
  fields: z.record(z.string(), z.unknown()).optional(),
  confidence: z.number().min(0).max(1).optional(),
  source: z.string().optional()
});

export const parseAiChatMessages = (messages: AiChatMessage[]): Array<ModelMessage | UIMessage> =>
  messages as Array<ModelMessage | UIMessage>;

export const parseAiChatMessagesFromUnknown = (
  messages: unknown
): Array<ModelMessage | UIMessage> => {
  const parsed = aiChatMessageSchema.array().safeParse(messages);
  if (!parsed.success) {
    throw new Error('Invalid AI chat messages');
  }
  return parseAiChatMessages(parsed.data);
};

export const extractUserTextContent = (message: unknown): string => {
  if (!isRecord(message)) return '';

  const parts = message['parts'];
  if (Array.isArray(parts)) {
    return parts
      .filter(isRecord)
      .filter(part => part['type'] === 'text')
      .map(getTextPartContent)
      .join('');
  }

  const content = message['content'];
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter(isRecord)
      .filter(part => part['type'] === 'text')
      .map(getTextPartContent)
      .join('');
  }
  return '';
};

export const buildConversationAutoTitle = (text: string) =>
  text.length > 50 ? `${text.substring(0, 47)}...` : text;

export const createAiConfigResponse = (config: AiConfigDbResult): WorkspaceAiConfig => {
  return {
    workspace: config.workspace,
    provider: config.provider,
    base_url: config.base_url,
    model: config.model,
    temperature: config.temperature,
    system_prompt: config.system_prompt,
    enabled: config.enabled,
    has_api_key: !!config.api_key_enc,
    created_at:
      config.created_at instanceof Date ? config.created_at.toISOString() : config.created_at,
    updated_at:
      config.updated_at instanceof Date ? config.updated_at.toISOString() : config.updated_at
  };
};

export const buildAiConfigInput = (
  body: Record<string, unknown> | undefined
): AiConfigInputDbUpsert => {
  httpAssert.present(body, { message: 'Request body is required' });

  const input: AiConfigInputDbUpsert = {};

  if (body['provider'] !== undefined) {
    httpAssert.true(body['provider'] === 'openrouter' || body['provider'] === 'openai', {
      message: 'provider must be "openrouter" or "openai"'
    });
    input.provider = body['provider'] as string;
  }

  if (body['api_key'] !== undefined) {
    if (body['api_key'] === null || body['api_key'] === '') {
      input.api_key_enc = null;
    } else {
      httpAssert.string(body['api_key'], { message: 'api_key must be a non-empty string or null' });
      input.api_key_enc = encrypt(body['api_key']);
    }
  }

  if (body['model'] !== undefined) {
    if (body['model'] === null || body['model'] === '') {
      input.model = null;
    } else {
      httpAssert.string(body['model'], { message: 'model must be a string or null' });
      input.model = body['model'] as string;
    }
  }

  if (body['base_url'] !== undefined) {
    if (body['base_url'] === null || body['base_url'] === '') {
      input.base_url = null;
    } else {
      httpAssert.string(body['base_url'], { message: 'base_url must be a string or null' });
      input.base_url = body['base_url'] as string;
    }
  }

  if (body['temperature'] !== undefined) {
    if (body['temperature'] !== null) {
      httpAssert.true(
        typeof body['temperature'] === 'number' &&
          body['temperature'] >= 0 &&
          body['temperature'] <= 2,
        { message: 'temperature must be a number between 0 and 2' }
      );
    }
    input.temperature = body['temperature'] as number | null;
  }

  if (body['system_prompt'] !== undefined) {
    if (body['system_prompt'] === null || body['system_prompt'] === '') {
      input.system_prompt = null;
    } else {
      httpAssert.string(body['system_prompt'], {
        message: 'system_prompt must be a string or null'
      });
      input.system_prompt = body['system_prompt'] as string;
    }
  }

  if (body['enabled'] !== undefined) {
    httpAssert.boolean(body['enabled'], { message: 'enabled must be a boolean' });
    input.enabled = body['enabled'];
  }

  return input;
};

export const parseExtractResponse = (result: string) => {
  try {
    const jsonMatch = result.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      const parsed = extractedEntitySchema.array().safeParse(JSON.parse(jsonMatch[0]));
      if (parsed.success) return { entities: parsed.data };
    }
    return { entities: [], raw: result };
  } catch {
    return { entities: [], raw: result };
  }
};

const diagramRawSchema = z.object({
  nodes: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        type: z.string().nullish(),
        schema_id: z.string().nullish(),
        group: z.string().nullish(),
        technology: z.string().nullish(),
        confidence: z.number().min(0).max(1).optional(),
        evidence: z.string().optional()
      })
    )
    .default([]),
  edges: z
    .array(
      z.object({
        source: z.string(),
        target: z.string(),
        label: z.string().nullish(),
        direction: z.enum(['forward', 'backward', 'both', 'none']).optional(),
        relation_schema_id: z.string().nullish(),
        confidence: z.number().min(0).max(1).optional(),
        evidence: z.string().optional()
      })
    )
    .default([])
});

export type ParsedDiagramExtraction = {
  nodes: Array<{
    tempId: string;
    label: string;
    schemaId: string | null;
    group: string | null;
    technology: string | null;
    confidence: number;
    evidence: string;
    typeName: string | null;
  }>;
  edges: Array<{
    sourceTempId: string;
    targetTempId: string;
    label: string | null;
    direction: 'forward' | 'backward' | 'both' | 'none';
    relationSchemaId: string | null;
    confidence: number;
    evidence: string;
  }>;
  raw?: string;
};

/**
 * Parses the model's JSON. Unknown schema ids are nulled, duplicate node ids and edges
 * referencing unknown nodes (or self-loops) are dropped.
 */
export const parseDiagramExtractResponse = (
  result: string,
  validSchemaIds: Set<string>,
  validRelationSchemaIds: Set<string>
): ParsedDiagramExtraction => {
  const fail = { nodes: [], edges: [], raw: result };
  const match = result.match(/\{[\s\S]*\}/);
  if (!match) return fail;
  let json: unknown;
  try {
    json = JSON.parse(match[0]);
  } catch {
    return fail;
  }
  const parsed = diagramRawSchema.safeParse(json);
  if (!parsed.success) return fail;

  const seen = new Set<string>();
  const nodes: ParsedDiagramExtraction['nodes'] = [];
  for (const n of parsed.data.nodes) {
    if (seen.has(n.id) || n.label.trim() === '') continue;
    seen.add(n.id);
    nodes.push({
      tempId: n.id,
      label: n.label.trim(),
      schemaId: n.schema_id && validSchemaIds.has(n.schema_id) ? n.schema_id : null,
      group: n.group ?? null,
      technology: n.technology ?? null,
      confidence: n.confidence ?? 0.5,
      evidence: n.evidence ?? '',
      typeName: n.type ?? null
    });
  }

  const edges: ParsedDiagramExtraction['edges'] = [];
  for (const e of parsed.data.edges) {
    if (!seen.has(e.source) || !seen.has(e.target) || e.source === e.target) continue;
    edges.push({
      sourceTempId: e.source,
      targetTempId: e.target,
      label: e.label ?? null,
      direction: e.direction ?? 'forward',
      relationSchemaId:
        e.relation_schema_id && validRelationSchemaIds.has(e.relation_schema_id)
          ? e.relation_schema_id
          : null,
      confidence: e.confidence ?? 0.5,
      evidence: e.evidence ?? ''
    });
  }
  return { nodes, edges };
};

const normalizeName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const bigrams = (s: string) => {
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
};

/** Dice coefficient on normalized names; 1 = identical after normalization. */
export const nameSimilarity = (a: string, b: string): number => {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (x === '' || y === '') return 0;
  if (x === y) return 1;
  const bx = bigrams(x);
  const by = bigrams(y);
  let overlap = 0;
  let total = 0;
  for (const [g, c] of bx) {
    overlap += Math.min(c, by.get(g) ?? 0);
    total += c;
  }
  for (const c of by.values()) total += c;
  return total === 0 ? 0 : (2 * overlap) / total;
};

export const findBestEntityMatch = (
  label: string,
  entities: Array<{ id: string; name: string }>,
  threshold = 0.8
): { entityId: string; name: string; score: number } | null => {
  let best: { entityId: string; name: string; score: number } | null = null;
  for (const e of entities) {
    const score = nameSimilarity(label, e.name);
    if (score >= threshold && (!best || score > best.score)) {
      best = { entityId: e.id, name: e.name, score };
    }
  }
  return best;
};

/**
 * Merges extractions from several chunks of data. Node ids are local to each chunk, so they are
 * prefixed with the chunk index; nodes with the same label (case-insensitive) are collapsed into
 * the first occurrence and edges are remapped and de-duplicated.
 */
export const mergeChunkExtractions = (
  parts: ParsedDiagramExtraction[]
): ParsedDiagramExtraction => {
  const nodes: ParsedDiagramExtraction['nodes'] = [];
  const edges: ParsedDiagramExtraction['edges'] = [];
  const byLabel = new Map<string, string>();
  const seenEdges = new Set<string>();

  parts.forEach((part, idx) => {
    const remap = new Map<string, string>();
    for (const n of part.nodes) {
      const key = n.label.trim().toLowerCase();
      const existing = byLabel.get(key);
      if (existing) {
        remap.set(n.tempId, existing);
        continue;
      }
      const tempId = `c${idx}-${n.tempId}`;
      byLabel.set(key, tempId);
      remap.set(n.tempId, tempId);
      nodes.push({ ...n, tempId });
    }
    for (const e of part.edges) {
      const sourceTempId = remap.get(e.sourceTempId);
      const targetTempId = remap.get(e.targetTempId);
      if (!sourceTempId || !targetTempId || sourceTempId === targetTempId) continue;
      const key = `${sourceTempId}|${targetTempId}|${e.relationSchemaId ?? ''}|${e.label ?? ''}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      edges.push({ ...e, sourceTempId, targetTempId });
    }
  });

  const raw = parts.find(p => p.raw)?.raw;
  return { nodes, edges, ...(raw ? { raw } : {}) };
};
