import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { accountEmail } from './email';

interface AccessConfig {
  issuer: string;
  audience: string;
  origin: string;
  adminEmails: string[];
}
export interface AccessIdentity { subject: string; email: string; issuer: string; }

export function accessConfig(env: NodeJS.ProcessEnv = process.env): AccessConfig {
  const issuer = new URL(env.CF_ACCESS_TEAM_DOMAIN || '');
  const origin = new URL(env.APP_ORIGIN || '');
  if (issuer.protocol !== 'https:' || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer.hostname) || issuer.port || issuer.username || issuer.password || issuer.pathname !== '/' || issuer.search || issuer.hash) {
    throw new Error('Invalid Access team domain.');
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('HTTPS APP_ORIGIN required.');
  const audience = env.CF_ACCESS_AUD?.trim();
  if (!audience) throw new Error('Access application audience required.');
  return {
    issuer: issuer.origin, audience, origin: origin.origin,
    adminEmails: (env.APP_ADMIN_EMAILS ?? '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean)
  };
}

const keySets = new Map<string, JWTVerifyGetKey>();
function signingKeys(issuer: string) {
  let keys = keySets.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), { timeoutDuration: 5000 });
    keySets.set(issuer, keys);
  }
  return keys;
}

export async function verifyAccessToken(token: string, config: AccessConfig, keys = signingKeys(config.issuer)): Promise<AccessIdentity> {
  const { payload } = await jwtVerify(token, keys, {
    issuer: config.issuer, audience: config.audience, algorithms: ['RS256'],
    requiredClaims: ['sub', 'email', 'iat', 'exp']
  });
  // Only human application sessions can enroll devices; service tokens have no email identity.
  if (payload.type !== 'app' || !payload.sub || typeof payload.email !== 'string' || !payload.email.trim()) throw new Error('Human Access identity required.');
  return { subject: payload.sub, email: accountEmail(payload.email), issuer: config.issuer };
}
