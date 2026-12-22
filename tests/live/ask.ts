/** How many times one address is asked: once, and twice more if the connection fails. */
const TRIES = 3;
/** How long to wait before asking again, in milliseconds. */
const WAIT = 2_000;

/**
 * The live site's answer for one address, no redirect followed. The way from the test's machine to
 * a healthy site can fail for a moment, so a connection that fails is tried again; an answer,
 * right or wrong, is the site's own and is never asked for twice.
 */
export async function ask(
  address: string,
  get: typeof fetch = fetch,
  wait: number = WAIT,
): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await get(address, { redirect: 'manual' });
    } catch (error) {
      if (attempt === TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
