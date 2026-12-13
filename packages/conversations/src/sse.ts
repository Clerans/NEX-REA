export const formatSseEvent = (
  sequence: number,
  eventType: string,
  payload: Record<string, unknown>,
): string => `id: ${sequence}\nevent: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;

export const formatSseComment = (comment: string): string => `: ${comment}\n\n`;
