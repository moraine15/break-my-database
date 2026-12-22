import { getViteConfig } from 'astro/config';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import type { AstroComponentFactory } from 'astro/runtime/server/index.js';
import { createViteServer } from 'vitest/node';

/**
 * The HTML of one component of the site, rendered alone. The component is compiled by a server of
 * its own, so that the other tests start without Astro.
 */
export async function rendered(path: string, props: Record<string, unknown>): Promise<string> {
  const config = await getViteConfig({ server: { middlewareMode: true, ws: false } })({
    mode: 'test',
    command: 'serve',
  });
  const server = await createViteServer({ ...config, configFile: false });
  try {
    const { default: component } = (await server.ssrLoadModule(path)) as {
      default: AstroComponentFactory;
    };
    const container = await AstroContainer.create();
    return await container.renderToString(component, { props });
  } finally {
    await server.close();
  }
}
