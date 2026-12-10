import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exportAssessmentResponsesToCSV } from './assessmentCsv';

const exportCsvMock = vi.fn();

vi.mock('./orpcClient', () => ({
  orpcClient: { assessmentResponses: { exportCsv: exportCsvMock } }
}));

beforeEach(() => {
  exportCsvMock.mockReset();
});

describe('exportAssessmentResponsesToCSV', () => {
  it('always requests an explicit cycle', async () => {
    const blob = new Blob(['id'], { type: 'text/csv' });
    exportCsvMock.mockResolvedValue({ body: blob });

    await expect(exportAssessmentResponsesToCSV('ws-1', 'assessment-1', 3)).resolves.toBe(blob);

    expect(exportCsvMock).toHaveBeenCalledWith({
      params: { workspace: 'ws-1', assessmentId: 'assessment-1' },
      query: { occurrence: 3 }
    });
  });
});
