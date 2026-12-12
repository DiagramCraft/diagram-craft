const positiveEnvNumber = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export type ImportLimits = {
  maxUploadBytes: number;
  maxEntries: number;
  maxUncompressedBytes: number;
};

export const IMPORT_LIMITS: ImportLimits = {
  maxUploadBytes: positiveEnvNumber('IMPORT_MAX_UPLOAD_MB', 100) * 1024 * 1024,
  maxEntries: positiveEnvNumber('IMPORT_MAX_ENTRIES', 10_000),
  maxUncompressedBytes: positiveEnvNumber('IMPORT_MAX_UNCOMPRESSED_MB', 256) * 1024 * 1024
};

export const formatMegabytes = (bytes: number) =>
  `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;
