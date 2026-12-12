import unzipper from 'unzipper';
import { formatMegabytes, type ImportLimits } from '../domain/workspace/importLimits';

export class ImportArchiveValidationError extends Error {
  constructor(
    readonly filename: string,
    cause: unknown
  ) {
    const detail = cause instanceof Error ? cause.message : 'invalid JSON structure';
    super(`Invalid import archive file "${filename}": ${detail}`, { cause });
    this.name = 'ImportArchiveValidationError';
  }
}

export class ImportArchiveLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportArchiveLimitError';
  }
}

export type ArchiveLimits = Pick<ImportLimits, 'maxEntries' | 'maxUncompressedBytes'>;

const END_OF_DIRECTORY_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const END_OF_DIRECTORY_SIZE = 22;
// The number of trailing bytes unzipper searches for the end of central directory record
const END_OF_DIRECTORY_SEARCH_SIZE = 80;

/**
 * unzipper allocates and parses the central directory based on the declared record count, so
 * the count has to be checked before the archive is opened. The record is located the same way
 * unzipper locates it, to ensure both read the same value.
 */
const assertEntryCount = (zipBuffer: Buffer, maxEntries: number) => {
  const tail = zipBuffer.subarray(Math.max(0, zipBuffer.length - END_OF_DIRECTORY_SEARCH_SIZE));
  const start = tail.indexOf(END_OF_DIRECTORY_SIGNATURE);
  if (start === -1 || tail.length - start < END_OF_DIRECTORY_SIZE) {
    throw new ImportArchiveValidationError('archive', new Error('not a valid ZIP file'));
  }

  const diskNumber = tail.readUInt16LE(start + 4);
  const entryCount = tail.readUInt16LE(start + 10);
  const directoryOffset = tail.readUInt32LE(start + 16);

  // Zip64 archives are only needed beyond 65,535 entries or 4GB, which no import may reach
  const isZip64 = diskNumber === 0xffff || entryCount === 0xffff || directoryOffset === 0xffffffff;
  if (isZip64) {
    throw new ImportArchiveLimitError('Import archive uses the ZIP64 format, which is too large');
  }
  if (entryCount > maxEntries) {
    throw new ImportArchiveLimitError(`Import archive contains more than ${maxEntries} entries`);
  }
};

/**
 * Opens a ZIP buffer for reading within the given limits. The decompressed size limit is shared
 * by all entries read through the returned reader.
 */
export const openBoundedArchive = async (zipBuffer: Buffer, limits: ArchiveLimits) => {
  assertEntryCount(zipBuffer, limits.maxEntries);

  let directory: unzipper.CentralDirectory;
  try {
    directory = await unzipper.Open.buffer(zipBuffer);
  } catch (error) {
    throw new ImportArchiveValidationError('archive', error);
  }

  const tooLarge = () =>
    new ImportArchiveLimitError(
      `Import archive expands to more than ${formatMegabytes(limits.maxUncompressedBytes)}`
    );

  const declaredBytes = directory.files.reduce((sum, file) => sum + file.uncompressedSize, 0);
  if (declaredBytes > limits.maxUncompressedBytes) throw tooLarge();

  let remainingBytes = limits.maxUncompressedBytes;

  // Declared sizes can be forged, so the actual number of decompressed bytes is counted too
  const read = async (file: unzipper.File): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    try {
      const stream = file.stream();
      // unzipper may emit further errors after reading has been aborted
      stream.on('error', () => {});
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        remainingBytes -= chunk.length;
        if (remainingBytes < 0) throw tooLarge();
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof ImportArchiveLimitError) throw error;
      throw new ImportArchiveValidationError(file.path, error);
    }
    return Buffer.concat(chunks);
  };

  return { files: directory.files, read };
};
