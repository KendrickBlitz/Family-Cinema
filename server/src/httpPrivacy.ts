import type {FastifyInstance} from 'fastify';

// Older players can put bearer credentials and signed playback URLs in the
// query string. Keep framework errors and unmatched routes free of request data.
export function privateResponses(app:FastifyInstance){
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('Referrer-Policy','no-referrer');
    if(req.url.startsWith('/api/')||req.url.startsWith('/internal/')||
        req.url.startsWith('/passkey')||req.headers.authorization){
      reply.header('Cache-Control','no-store');
    }
  });
  app.setNotFoundHandler((_req,reply)=>reply.code(404).send({error:'资源不存在'}));
  app.setErrorHandler((error,_req,reply)=>{
    const status=error instanceof Error && 'statusCode' in error ? error.statusCode : 500;
    const code=typeof status==='number'&&Number.isInteger(status)&&status>=400&&status<=599?status:500;
    if(code>=500)console.warn('server.request.failed',code);
    return reply.code(code).send({error:code>=500?'服务暂不可用':'请求无效'});
  });
}
