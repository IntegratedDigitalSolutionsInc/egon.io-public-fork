// Input checks for the API. Diagram ids are UUIDs (made on first save), so
// "../x" can never reach a file path; version hashes are git hashes, so
// nothing else can reach a git ref.

export const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const HASH_PATTERN = /^[0-9a-f]{7,40}$/;
export const MAX_NAME_LENGTH = 500;

export interface SaveBody {
  name: string;
  content: unknown;
  diagramId?: string;
  html?: string;
}

/** The checked save body, or a message saying what is wrong with it. */
export function parseSaveBody(body: unknown): SaveBody | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'body must be a JSON object';
  }
  const { name, content, diagramId, html } = body as Record<string, unknown>;
  if (typeof name !== 'string' || name.length === 0) {
    return 'name must be non-empty text';
  }
  if (name.length > MAX_NAME_LENGTH) {
    return `name must be at most ${MAX_NAME_LENGTH} characters`;
  }
  if (content === undefined || content === null) {
    return 'content is required';
  }
  if (
    diagramId !== undefined &&
    (typeof diagramId !== 'string' || !UUID_PATTERN.test(diagramId))
  ) {
    return 'diagramId must be a UUID';
  }
  if (html !== undefined && typeof html !== 'string') {
    return 'html must be text';
  }
  return { name, content, diagramId, html };
}
