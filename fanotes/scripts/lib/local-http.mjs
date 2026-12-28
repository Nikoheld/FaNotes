import { createServer } from 'node:http'

/**
 * An HTTP server that has its port already: the system gives it one and it is kept. A number that is only looked up or drawn, and
 * listened on later, can belong to another program by then (EADDRINUSE). For servers that need to know their address before
 * they are loaded: `origin` is right at once, the answers come with `httpServer.on('request', ...)`.
 */
export const listenLocal = async () => {
  const httpServer = createServer()
  await new Promise((resolve, reject) => { httpServer.once('error', reject); httpServer.listen(0, '127.0.0.1', () => { httpServer.off('error', reject); resolve() }) })
  return { httpServer, origin: `http://127.0.0.1:${httpServer.address().port}` }
}
