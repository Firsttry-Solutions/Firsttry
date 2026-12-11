/**
 * @forge/bridge >= 6 types invoke() as `T | { body: T; metadata?: ... }`.
 * The wrapper shape is returned only when response metadata was requested; these callers request none,
 * so the plain body is returned. This helper makes that explicit and also tolerates the wrapped shape.
 */
export function invokeBody<T extends object>(response: T | { body: T; metadata?: unknown }): T {
  if (
    response !== null &&
    typeof response === 'object' &&
    'body' in response &&
    (response as { body?: unknown }).body !== null &&
    typeof (response as { body?: unknown }).body === 'object' &&
    Object.keys(response).every((k) => k === 'body' || k === 'metadata')
  ) {
    return (response as { body: T }).body;
  }
  return response as T;
}
