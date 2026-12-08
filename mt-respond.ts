// How a handler answers. arra's server wraps every plain-object answer of a built-in route in its response-format middleware
// (src/middleware/response-format.ts: { success: true, data: body, ...body }) and turns a thrown validation error into the
// structured 422 of src/middleware/errors.ts. The loader runs neither for a plugin route, so the plugin says both itself.
// `standardize` is a port of standardizeJsonResponse, key order included (the bytes of the answer are compared with core's).
export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);

function errorText(payload: Plain): string {
  if (typeof payload.error === 'string') return payload.error;
  if (payload.error != null) return String(payload.error);
  return typeof payload.message === 'string' ? payload.message : 'Request failed';
}

/** What core's middleware makes of `body` answered with `status`. */
export function standardize(body: unknown, status: number): unknown {
  const success = status < 400;
  if (Array.isArray(body)) return { success, data: body, ...(success ? {} : { error: 'Request failed' }) };
  if (!isPlain(body)) return { success, data: body };
  if (typeof body.success === 'boolean') return body;
  if (!success || typeof body.error === 'string') return { success: false, error: errorText(body), ...body };
  return { success: true, data: body, ...body };
}

/** A plain-object answer, standardized the way core's server does. */
export const standard = (body: unknown, status = 200): Response => json(standardize(body, status), status);

/** The answer for a request core's tenant middleware refuses (bad headers): 400 { success:false, error }. */
export const tenantRefusal = (error: unknown): Response =>
  json({ success: false, error: error instanceof Error ? error.message : String(error) }, 400);

const LABELS: Record<number, string> = { 400: 'Bad Request', 404: 'Not Found', 422: 'Unprocessable Entity', 500: 'Internal Server Error', 503: 'Service Unavailable' };

/** core's structured error (src/middleware/errors.ts apiErrorResponse): what the server answers for a thrown error or a refused schema. */
export function structured(status: number, message: string, request?: Request): Response {
  const correlationId = request?.headers.get('x-request-id') ?? crypto.randomUUID();
  return json({ success: false, error: LABELS[status] ?? 'Request Error', code: status, details: { message, correlationId } }, status);
}

/** A body or query the route's schema refuses: 422. */
export const invalid = (message: string, request?: Request): Response => structured(422, message, request);
