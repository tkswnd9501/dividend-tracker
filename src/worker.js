import {authenticate} from './auth.js';
const security = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",'X-Frame-Options':'DENY'};
const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...security,'Content-Type':'application/json; charset=utf-8'}});
export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    if (request.method==='GET' && url.pathname==='/api/health') return json({status:'ok'});
    if (!await authenticate(request,env)) return json({error:'Unauthorized'},401);
    if (request.method!=='GET') return json({error:'Method not allowed'},405);
    try {
      if (url.pathname==='/api/portfolio') {
        if (!env.DB) return json({error:'Database unavailable'},503);
        const [accounts,trades,dividends] = await Promise.all([
          env.DB.prepare('SELECT id,name,type,currency FROM accounts ORDER BY id').all(),
          env.DB.prepare('SELECT t.id,a.name AS account,i.symbol,t.side,t.quantity_decimal,t.unit_price_decimal,t.currency,t.traded_at FROM trades t JOIN accounts a ON a.id=t.account_id JOIN instruments i ON i.id=t.instrument_id ORDER BY t.traded_at DESC LIMIT 100').all(),
          env.DB.prepare('SELECT d.id,a.name AS account,i.symbol,d.net_amount_minor,d.currency,d.paid_on FROM dividends d JOIN accounts a ON a.id=d.account_id JOIN instruments i ON i.id=d.instrument_id ORDER BY d.paid_on DESC LIMIT 100').all()
        ]);
        return json({accounts:accounts.results,trades:trades.results,dividends:dividends.results});
      }
      if (url.pathname.startsWith('/api/')) return json({error:'Not found'},404);
      if (!['/','/index.html','/style.css','/app.js'].includes(url.pathname)) return json({error:'Not found'},404);
      const res = await env.ASSETS.fetch(request);
      const headers = new Headers(res.headers);
      for(const [k,v] of Object.entries(security)) headers.set(k,v);
      return new Response(res.body,{status:res.status,headers});
    } catch {return json({error:'Service unavailable'},503);}
  }
};
