import { createRemoteJWKSet, jwtVerify } from 'jose'

export interface AccessConfig {
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
}

// Cache the team's rotating public keys, never an authorization decision.
let team: { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined

export async function requireAdmin(req: Request, env: AccessConfig): Promise<Response | null> {
  const domain = env.ACCESS_TEAM_DOMAIN?.trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
  const audience = env.ACCESS_AUD?.trim()
  if (!domain || !/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(domain) || !audience) {
    return new Response('Configure Cloudflare Access with ACCESS_TEAM_DOMAIN and ACCESS_AUD.', { status: 503 })
  }

  const assertion = req.headers.get('Cf-Access-Jwt-Assertion')
  const denied = () => new Response('Sign in through Cloudflare Access to manage this relay.', { status: 403 })
  if (!assertion) return denied()

  const issuer = 'https://' + domain
  if (team?.issuer !== issuer) {
    team = { issuer, keys: createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs')) }
  }
  try {
    const { payload } = await jwtVerify(assertion, team.keys, {
      algorithms: ['RS256'],
      issuer,
      audience,
      requiredClaims: ['exp', 'sub', 'email', 'type']
    })
    // The Access application's Allow policy chooses the administrators.
    // Only signed user identities for this application can administer Vide.
    if (
      payload.type !== 'app' ||
      typeof payload.email !== 'string' ||
      !payload.email.trim() ||
      typeof payload.sub !== 'string' ||
      !payload.sub.trim()
    )
      return denied()
    return null
  } catch {
    return denied()
  }
}
