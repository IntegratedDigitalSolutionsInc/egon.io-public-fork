// Cloudflare Pages runs this for every request under /api/. It only plugs in
// the real pieces: config.ts reads the project's settings (Access, GitHub
// App) and handler.ts answers the request. Both are tested in api/test/.
import { buildDeps, type Env } from '../../api/config.ts';
import { handleApi } from '../../api/handler.ts';

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  const deps = buildDeps(env, request);
  return deps instanceof Response ? deps : handleApi(request, deps);
};
