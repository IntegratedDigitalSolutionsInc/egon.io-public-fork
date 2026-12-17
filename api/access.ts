// Who is asking. Cloudflare Access signs the user in before the request
// reaches us and attaches a signed token (Cf-Access-Jwt-Assertion). We check
// that token ourselves, the same way polaris-program does, so the API never
// trusts a request just because it arrived.
import { jwtVerify, type CryptoKey, type JWTVerifyGetKey } from 'jose';
import type { Author } from './store.ts';

export interface AccessCheck {
  /** Our Zero Trust team domain, e.g. https://ids.cloudflareaccess.com: it signs the tokens. */
  issuer: string;
  /** The egon Access app's AUD tag: proves the token was issued for this app. */
  audience: string;
  /** The issuer's public keys (or one key, in tests). */
  keys: JWTVerifyGetKey | CryptoKey;
  /** The signed-in person's display name, if Access knows one. */
  identityName?: (token: string) => Promise<string | undefined>;
}

/** The checked user, or null if there is no valid token (the API then answers 401). */
export async function verifyAccess(
  request: Request,
  check: AccessCheck,
): Promise<Author | null> {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  let email: unknown;
  try {
    // Checks signature, issuer, audience and expiry before we read anything.
    const { payload } = await jwtVerify(token, check.keys as JWTVerifyGetKey, {
      issuer: check.issuer,
      audience: check.audience,
    });
    email = payload['email'];
  } catch {
    return null;
  }
  if (typeof email !== 'string' || email === '') return null;
  let name: string | undefined;
  try {
    name = await check.identityName?.(token);
  } catch {
    name = undefined; // Access didn't answer: use the email's name
  }
  return { name: name?.trim() || nameFromEmail(email), email };
}

/** "jens.thomsen@x.com" -> "Jens Thomsen". */
export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  const words = local.split(/[._-]+/).filter(Boolean);
  if (words.length === 0) return email;
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
