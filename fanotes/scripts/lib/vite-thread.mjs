// Vite in a thread of its own. In the thread of the check it stops the check while it compiles App.tsx or DrawingBoard.tsx (up to
// some seconds): a finger that is down then stays down that long, and a tap of 40 ms becomes a long press.
//   const server = await viteInThread({ root, logLevel: 'error' })   server.url, server.close()
import { createServer as createNetServer } from 'node:net'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { noFileWatcher } from './vite-no-watch.mjs'

export const viteInThread = async (config) => {
  const worker = new Worker(new URL(import.meta.url), { workerData: { viteThread: config } })
  const url = await new Promise((resolve, reject) => {
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => reject(new Error(`Vite ended before it was ready (${code})`)))
  })
  return { url, worker, close: () => worker.terminate() }
}

if (!isMainThread && workerData?.viteThread) {
  const { createServer } = await import('vite')
  const { server: options, ...config } = workerData.viteThread
  // The config wants one certain port; checks side by side need one each.
  const port = await new Promise((resolve) => { const probe = createNetServer().listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)) }) })
  const server = await createServer({ appType: 'spa', ...config, plugins: [noFileWatcher()], server: { host: '127.0.0.1', port, strictPort: true, ...options } })
  await server.listen()
  parentPort.postMessage(`http://127.0.0.1:${server.httpServer.address().port}/`)
}
