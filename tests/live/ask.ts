/** How many times one address is asked: once, and twice more if the connection fails. */
const TRIES = 3;
/** How long to wait before asking again, in milliseconds. */
const WAIT = 2_000;

/** Why a connection failed, in the words of the error under `fetch`'s own "fetch failed". */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { message, code } = (error.cause ?? {}) as { message?: string; code?: string };
  // With every address of a host tried, the message is empty and only the code says why.
  return [message, code].find((words) => words !== undefined && words !== '') ?? error.message;
}

/**
 * The live site's answer for one address, no redirect followed. The way from the test's machine to
 * a healthy site can fail for a moment, so a connection that fails is tried again; an answer,
 * right or wrong, is the site's own and is never asked for twice. Each failure is printed, so that
 * a site that drops connections shows in the log of a check that passed.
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
      console.log(`${address} did not connect (${reasonOf(error)}): asking again`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
