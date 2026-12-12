import { describe, expect, it } from 'vitest';
import { ImportArchiveLimitError, ImportArchiveValidationError } from './zipArchiveReader';
import { ZipBuilder, ZipExtractor } from './zipBuilder';

const toBuffer = async (stream: NodeJS.ReadableStream) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks);
};

describe('ZipExtractor.parseImportZip', () => {
  it('rejects malformed JSON before returning import data', async () => {
    const archive = new ZipBuilder();
    archive.addText('manifest.json', '{"version":');
    const buffer = await toBuffer(await archive.finalize());

    await expect(ZipExtractor.parseImportZip(buffer)).rejects.toBeInstanceOf(
      ImportArchiveValidationError
    );
  });

  const limits = { maxEntries: 10, maxUncompressedBytes: 10_000 };

  const buildArchive = async (contentFiles: Record<string, string> = {}) => {
    const archive = new ZipBuilder();
    archive.addJson('manifest.json', {
      version: '1.0',
      format: 'zip-multi-file',
      exported_at: '2026-01-01T00:00:00.000Z',
      exported_by: 'user-1',
      source_workspace: { id: 'ws-1', name: 'Workspace', url_slug: 'workspace' },
      export_options: [],
      files: {},
      statistics: {
        entity_count: 0,
        project_count: 0,
        schema_count: 0,
        content_node_count: 0,
        total_content_size_bytes: 0
      },
      checksums: {}
    });
    for (const [path, content] of Object.entries(contentFiles)) archive.addText(path, content);
    return toBuffer(await archive.finalize());
  };

  // Rewrites every declared uncompressed size, in both local and central directory headers
  const forgeDeclaredSizes = (zip: Buffer, size: number) => {
    const forged = Buffer.from(zip);
    for (const [signature, offset] of [
      [0x04034b50, 22],
      [0x02014b50, 24],
      [0x08074b50, 12]
    ] as const) {
      for (let i = 0; i <= forged.length - offset - 4; i++) {
        if (forged.readUInt32LE(i) === signature) forged.writeUInt32LE(size, i + offset);
      }
    }
    return forged;
  };

  it('parses an archive within the limits', async () => {
    const buffer = await buildArchive({ 'content/a.txt': 'hello' });

    const result = await ZipExtractor.parseImportZip(buffer, limits);

    expect(result.contentFiles?.get('content/a.txt')?.toString()).toBe('hello');
  });

  it('rejects an archive with too many entries', async () => {
    const buffer = await buildArchive(
      Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`content/${i}.txt`, 'x']))
    );

    await expect(ZipExtractor.parseImportZip(buffer, limits)).rejects.toThrow(
      'more than 10 entries'
    );
  });

  it('rejects an archive that declares too much decompressed data', async () => {
    const buffer = await buildArchive({
      'content/a.txt': 'a'.repeat(6000),
      'content/b.txt': 'b'.repeat(6000)
    });

    await expect(ZipExtractor.parseImportZip(buffer, limits)).rejects.toBeInstanceOf(
      ImportArchiveLimitError
    );
  });

  it('counts decompressed bytes when the declared sizes are forged', async () => {
    const buffer = forgeDeclaredSizes(
      await buildArchive({ 'content/a.txt': 'a'.repeat(1_000_000) }),
      1
    );

    await expect(ZipExtractor.parseImportZip(buffer, limits)).rejects.toBeInstanceOf(
      ImportArchiveLimitError
    );
  });

  it('rejects input that is not a ZIP file', async () => {
    await expect(
      ZipExtractor.parseImportZip(Buffer.from('not a zip file'), limits)
    ).rejects.toBeInstanceOf(ImportArchiveValidationError);
  });
});
