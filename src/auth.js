// Cloudflare Access JWT validation. Fail closed when configuration is missing.
const decode = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')), c=>c.charCodeAt(0));
const parse = s => JSON.parse(new TextDecoder().decode(decode(s)));
export async function authenticate(request, env, fetcher = fetch) {
  try {
    const issuer = env.ACCESS_ISSUER, aud = env.ACCESS_AUD, email = env.ALLOWED_EMAIL;
    if (!issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !aud || !email) return null;
    const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!jwt || jwt.length > 16384) return null;
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const [h,p,s] = parts, header = parse(h), claims = parse(p);
    if (header.alg !== 'RS256' || !header.kid) return null;
    const now = Math.floor(Date.now()/1000);
    if (claims.iss !== issuer || !Array.isArray(claims.aud) || !claims.aud.includes(aud) || !Number.isFinite(claims.exp) || claims.exp <= now || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) || claims.email?.toLowerCase() !== email.toLowerCase() || !claims.sub) return null;
    const response = await fetcher(issuer+'/cdn-cgi/access/certs', {redirect:'error'});
    if (!response.ok) return null;
    const jwk = (await response.json()).keys.find(k=>k.kid===header.kid && k.kty==='RSA');
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(s),new TextEncoder().encode(h+'.'+p))) return null;
    return {sub:claims.sub};
  } catch { return null; }
}
