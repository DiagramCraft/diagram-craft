type StoredCookie = { name: string; value: string; path: string };

const parseSetCookie = (header: string): StoredCookie & { expired: boolean } => {
  const [pair, ...attrs] = header.split(';').map(s => s.trim());
  const idx = pair!.indexOf('=');
  let path = '/';
  let expired = false;
  for (const attr of attrs) {
    const [k, v] = attr.split('=');
    if (k!.toLowerCase() === 'path') path = v ?? '/';
    if (k!.toLowerCase() === 'max-age' && Number(v) <= 0) expired = true;
  }
  return { name: pair!.slice(0, idx), value: pair!.slice(idx + 1), path, expired };
};

const pathMatches = (cookiePath: string, requestPath: string) =>
  requestPath === cookiePath ||
  (requestPath.startsWith(cookiePath) &&
    (cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/'));

/** Minimal browser-like cookie jar that honours cookie Path scoping (RFC 6265). */
export class CookieJar {
  private cookies: StoredCookie[] = [];

  store(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const c = parseSetCookie(header);
      this.cookies = this.cookies.filter(x => !(x.name === c.name && x.path === c.path));
      if (!c.expired) this.cookies.push({ name: c.name, value: c.value, path: c.path });
    }
  }

  /** Cookie header a browser would send for the given request path */
  headerFor = (requestPath: string) =>
    this.cookies
      .filter(c => pathMatches(c.path, requestPath))
      .sort((a, b) => b.path.length - a.path.length)
      .map(c => `${c.name}=${c.value}`)
      .join('; ');

  add = (name: string, value: string, path: string) => {
    this.cookies.push({ name, value, path });
  };

  has = (name: string, path?: string) =>
    this.cookies.some(c => c.name === name && (path === undefined || c.path === path));
}
