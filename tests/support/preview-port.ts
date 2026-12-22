const DEFAULT = 4322;
const LAST = 65_535;

/**
 * The port the browser tests serve the built site on. A second checkout on the same machine sets
 * PREVIEW_PORT to a port of its own. Set to anything that is no port, it stops the tests here: they
 * would otherwise fail one by one, each with a message about a server.
 */
export function previewPort(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT;
  }
  const port = /^\d+$/.test(value) ? Number(value) : 0;
  if (port < 1 || port > LAST) {
    throw new Error(
      `PREVIEW_PORT is "${value}": it has to be a port number from 1 to ${String(LAST)}, or not set at all`,
    );
  }
  return port;
}
