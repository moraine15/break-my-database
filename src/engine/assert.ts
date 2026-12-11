/** Stops the run. In a simulator an impossible state is a finding, not something to recover from. */
export function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

/** For the default branch of a switch over a tagged union. Throws `unreachable: <the value as JSON>`. */
export function unreachable(value: never): never {
  throw new Error(`unreachable: ${JSON.stringify(value)}`);
}
