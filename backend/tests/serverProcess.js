// Starts src/server.js as a real child process against this test file's in-memory MongoDB, for the tests that need two
// API instances or a real shutdown. Windows cannot deliver SIGTERM to a child, so `stop()` asks the child, over IPC, to
// raise the signal on itself there (serverSignal.mjs); elsewhere it is the real signal.
import { spawn } from 'node:child_process'
import net from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'

import mongoose from 'mongoose'

const BACKEND = fileURLToPath(new URL('..', import.meta.url))
const BRIDGE = pathToFileURL(fileURLToPath(new URL('./serverSignal.mjs', import.meta.url))).href

/** @returns {Promise<number>} A port nothing listens on right now. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

/**
 * @param {Record<string, string>} [env]
 * @returns {Promise<{ url: string, port: number, child: import('node:child_process').ChildProcess,
 *   exited: Promise<number | null>, output: () => string, stop: () => void }>} Once it answers /health.
 */
export async function spawnServer(env = {}) {
  const { host, port: dbPort, name } = mongoose.connection
  const port = await freePort()
  const child = spawn(process.execPath, ['--import', BRIDGE, 'src/server.js'], {
    cwd: BACKEND,
    env: {
      ...process.env,
      PORT: String(port),
      MONGO_URI: `mongodb://${host}:${dbPort}/${name}?directConnection=true`,
      METRICS_PORT: '0',
      LOG_LEVEL: 'silent',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let out = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stderr.on('data', (chunk) => (out += chunk))
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)))
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; ; i += 1) {
    try {
      if ((await fetch(`${url}/health`)).ok) break
    } catch {
      // not listening yet
    }
    if (i > 400 || child.exitCode !== null) throw new Error(`server did not start: ${out}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const stop = () => {
    if (process.platform === 'win32') child.send('SIGTERM')
    else child.kill('SIGTERM')
  }
  return { url, port, child, exited, output: () => out, stop }
}
