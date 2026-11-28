/** Placeholder used by contract stubs until each module is written. */
export function notImplemented(name: string, ..._args: unknown[]): Error {
  return new Error(`${name} is not implemented yet`);
}
