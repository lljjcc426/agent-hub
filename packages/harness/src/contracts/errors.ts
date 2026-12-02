/** An adapter may throw this only if it knows the requested mutation did not occur. */
export class ToolNotExecutedError extends Error {
  override name = 'ToolNotExecutedError'
}
