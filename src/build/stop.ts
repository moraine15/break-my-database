import type { PlantedBug } from '../engine/raft/bugs.ts';

/** Stops the build, with the case's name and what its page says that is no longer so. */
export function stop(bug: PlantedBug, why: string): never {
  throw new Error(`the case "${bug}": ${why}`);
}
