// Forward the same API paths to the authenticated Federwerk SQLite server.
export default {
  async fetch(request,env) {
    const source=new URL(request.url);
    const target=new URL(env.FEDERWERK_ORIGIN);
    if (!source.pathname.startsWith('/api/')||target.origin===source.origin||target.protocol!=='https:')
      return new Response('Invalid API route',{status:404});
    target.pathname=source.pathname;
    target.search=source.search;
    const upstream=new Request(target.href,request);
    const origin=request.headers.get('origin');
    if(origin&&origin!==source.origin)return new Response('Forbidden',{status:403});
    if(origin)upstream.headers.set('origin',target.origin);
    return fetch(upstream,{redirect:'manual'});
  }
};
