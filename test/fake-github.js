import { createHash } from 'node:crypto';

const idOf = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const empty = '{"version":1,"series":[],"removed":[]}';

/** Answers as api.github.com did on 2026-12-25 for one file: 200, 401, 404, 409 and 422. */
export function fakeGitHub(text = empty) {
  const file = {
    bytes: Buffer.from(text), saves: 0, reads: 0, down: false,
    library: () => JSON.parse(file.bytes),
    place: (extra = {}) => ({ repo: 'me/library', token: 'key', fetch: file.fetch, delayMs: 5, ...extra }),
    async fetch(url, { method, headers, body }) {
      if (file.down) throw new TypeError('fetch failed');
      if (headers.authorization !== 'Bearer key') return Response.json({ message: 'Bad credentials' }, { status: 401 });
      if (url === 'https://api.github.com/user') return Response.json({ login: 'me' });
      if (url === 'https://api.github.com/repos/me/library') return Response.json({ private: true });
      if (url !== 'https://api.github.com/repos/me/library/contents/library.json') {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      if (method === 'GET') {
        file.reads += 1;
        return new Response(file.bytes);
      }
      const { content, sha } = JSON.parse(body);
      if (!sha) return Response.json({ message: '"sha" wasn\'t supplied.' }, { status: 422 });
      if (sha !== idOf(file.bytes)) return Response.json({ message: 'does not match' }, { status: 409 });
      file.bytes = Buffer.from(content, 'base64');
      file.saves += 1;
      return Response.json({ content: { sha: idOf(file.bytes) } });
    },
  };
  return file;
}
