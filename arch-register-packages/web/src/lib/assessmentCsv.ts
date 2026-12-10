export const exportAssessmentResponsesToCSV = async (
  workspace: string,
  assessmentId: string,
  occurrence?: number
): Promise<Blob> => {
  const { orpcClient } = await import('./orpcClient');
  const result = await orpcClient.assessmentResponses.exportCsv({
    params: { workspace, assessmentId },
    query: occurrence === undefined ? undefined : { occurrence }
  });
  return result.body;
};
