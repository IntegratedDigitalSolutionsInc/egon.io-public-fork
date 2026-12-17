// Signs in to GitHub as the egon GitHub App. The App's private key (a
// Cloudflare secret, never in the repo) signs a short JWT; GitHub swaps that
// for an installation token that can only write the contents of the one
// diagrams repo, and that expires after an hour.
import { importPKCS8, SignJWT } from 'jose';

const GITHUB_API = 'https://api.github.com';

export interface GitHubAppConfig {
  appId: string;
  /** PKCS#8 PEM (the kind openssl pkcs8 -topk8 writes). */
  privateKey: string;
  installationId: string;
  /** owner/name of the diagrams repo. */
  repo: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** The JWT that proves we are the App: valid from a minute ago for 9 minutes (GitHub allows 10). */
export async function appJwt(
  appId: string,
  privateKey: string,
  now: Date,
): Promise<string> {
  // Secrets are often stored on one line, with \n for the line breaks.
  const privateKeyPem = privateKey.replace(/\\n/g, '\n');
  if (/BEGIN RSA PRIVATE/.test(privateKeyPem)) {
    // Don't echo the key: errors end up in logs.
    throw new Error(
      'GITHUB_APP_PRIVATE_KEY is a PKCS#1 key; it must be PKCS#8. Convert it with: ' +
        'openssl pkcs8 -topk8 -nocrypt -in app.private-key.pem -out app.pkcs8.pem',
    );
  }
  let key: CryptoKey;
  try {
    key = await importPKCS8(privateKeyPem, 'RS256');
  } catch {
    throw new Error('GITHUB_APP_PRIVATE_KEY is not a valid PKCS#8 RSA key');
  }
  const nowSec = Math.floor(now.getTime() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(appId)
    .setIssuedAt(nowSec - 60)
    .setExpirationTime(nowSec + 9 * 60)
    .sign(key);
}

/** Hands out installation tokens, reusing one until 5 minutes before it expires. */
export class GitHubAppAuth {
  private readonly config: GitHubAppConfig;
  private cached: { token: string; expiresAt: number } | null = null;
  private pending: Promise<string> | null = null;

  constructor(config: GitHubAppConfig) {
    this.config = config;
  }

  token(): Promise<string> {
    const now = this.now().getTime();
    if (this.cached && this.cached.expiresAt - 5 * 60 * 1000 > now) {
      return Promise.resolve(this.cached.token);
    }
    // Requests arriving together share one token request.
    this.pending ??= this.fetchToken().finally(() => (this.pending = null));
    return this.pending;
  }

  private now(): Date {
    return this.config.now?.() ?? new Date();
  }

  private async fetchToken(): Promise<string> {
    const { appId, privateKey, installationId, repo } = this.config;
    const jwt = await appJwt(appId, privateKey, this.now());
    const doFetch = this.config.fetch ?? fetch;
    const res = await doFetch(
      `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'egon-diagrams',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repositories: [repo.split('/')[1]],
          permissions: { contents: 'write' },
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`GitHub App token request failed: ${res.status}`);
    }
    const body = (await res.json()) as { token: string; expires_at: string };
    this.cached = { token: body.token, expiresAt: Date.parse(body.expires_at) };
    return body.token;
  }
}
