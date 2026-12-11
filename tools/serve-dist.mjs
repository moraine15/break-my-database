// Serves dist/ on 127.0.0.1 the way Vercel will, by reading vercel.json: the
// same header rules, the same clean addresses and the same 404 page. The
// browser tests run against this, so they run under the real content policy.
//
// One deliberate difference: upgrade-insecure-requests is left out of the
// policy, because this server speaks plain HTTP.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';

const root = resolve('dist');
if (!existsSync(root)) {
  console.error('dist/ not found. Run "pnpm build" first.');
  process.exit(1);
}

const portFlag = process.argv.indexOf('--port');
const port = portFlag === -1 ? 4322 : Number(process.argv[portFlag + 1]);

const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
const rules = config.headers.map((rule) => ({
  pattern: new RegExp(`^${rule.source}$`),
  headers: rule.headers,
}));

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

function headersFor(path) {
  const headers = {};
  for (const rule of rules) {
    if (!rule.pattern.test(path)) continue;
    for (const { key, value } of rule.headers) headers[key] = value;
  }
  const policy = headers['Content-Security-Policy'];
  if (policy !== undefined) {
    headers['Content-Security-Policy'] = policy
      .split(';')
      .map((directive) => directive.trim())
      .filter((directive) => directive !== 'upgrade-insecure-requests')
      .join('; ');
  }
  return headers;
}

/** The file inside dist/ that answers this path, if there is one. Never a file outside dist/. */
function fileFor(path) {
  const name = path.slice(1);
  for (const candidate of path === '/' ? ['index.html'] : [name, `${name}.html`]) {
    const file = resolve(root, candidate);
    if (!file.startsWith(root + sep)) return undefined;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return undefined;
}

/**
 * The request's path as the client wrote it, percent-encoding kept, or
 * undefined if it is not a path. A redirect is built from this form, so that
 * nothing a client sends can put a raw character into a header.
 */
function requestedPath(url) {
  if (!url.startsWith('/')) return undefined;
  try {
    return new URL(`http://127.0.0.1${url}`).pathname;
  } catch {
    return undefined;
  }
}

/** The path with its percent-encoding removed, or undefined if that is malformed. */
function decoded(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

function cleanForm(path) {
  if (path.endsWith('/index.html')) return path.slice(0, -'index.html'.length);
  if (path.endsWith('.html')) return path.slice(0, -'.html'.length);
  if (path.length > 1 && path.endsWith('/')) return path.slice(0, -1);
  return path;
}

const server = createServer((request, response) => {
  const path = requestedPath(request.url ?? '/');
  const name = path === undefined ? undefined : decoded(path);
  if (path === undefined || name === undefined) {
    response.writeHead(400).end();
    return;
  }

  // A browser reads a target that starts with two slashes as another site, so
  // such a path is never redirected. It ends as a 404 below.
  const clean = cleanForm(path);
  if (clean !== path && !clean.startsWith('//')) {
    response.writeHead(308, { ...headersFor(path), Location: clean }).end();
    return;
  }

  const file = fileFor(name);
  if (file === undefined) {
    response
      .writeHead(404, { ...headersFor(path), 'Content-Type': contentTypes['.html'] })
      .end(readFileSync(resolve(root, '404.html')));
    return;
  }

  response
    .writeHead(200, {
      ...headersFor(path),
      'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
    })
    .end(readFileSync(file));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${port}`);
});
