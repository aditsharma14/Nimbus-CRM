// @ts-check
// Connects to MongoDB, then starts the HTTP listener.
import mongoose from 'mongoose'

import app from './app.js'
import { connectDB, env } from './config/index.js'
import { shutdownDeadlineMs } from './config/limits.js'
import { logger } from './config/logger.js'
import { flushRateLimiter } from './middleware/rateLimit.js'
import { startMetricsServer } from './telemetry/metricsServer.js'
import { shutdownTelemetry } from './telemetry/sdk.js'
import { handleClientError } from './utils/clientError.js'
import { drainServer } from './utils/drainServer.js'

/** What putting things away may take after the requests are done. */
const CLEANUP_MS = 3000

try {
  await connectDB()
  logger.info('MongoDB connected')
  if (env.jwtSecretGenerated)
    logger.warn(
      'JWT_ACCESS_SECRET is not set: using a random one for this process, so sessions end on restart. Set one in .env to keep them.',
    )

  startMetricsServer({ port: env.metricsPort, host: env.metricsHost, log: logger })
  const server = app.listen(env.port, () => {
    // trustProxy in the startup line, so the logs show which hop count it runs with.
    logger.info({ port: env.port, nodeEnv: env.nodeEnv, trustProxy: env.trustProxy }, 'listening')
  })
  // A request Node refuses before Express (oversized headers) gets the envelope too (audit N4-05).
  server.on('clientError', handleClientError)
  let stopping = false
  // A deploy stops this process: the requests in hand are answered first, then what this process still holds (rate-limit
  // counts, the database connection, the last spans) is put away.
  const stop = async (/** @type {string} */ signal) => {
    if (stopping) return
    stopping = true
    logger.info({ signal, deadlineMs: shutdownDeadlineMs }, 'stopping: finishing the requests in flight')
    // Nothing below may hold the process for ever either.
    setTimeout(() => process.exit(1), shutdownDeadlineMs + CLEANUP_MS).unref()
    const { cut } = await drainServer(server, shutdownDeadlineMs)
    if (cut) logger.warn('shutdown deadline reached: open connections were closed')
    await flushRateLimiter()
    await mongoose.disconnect()
    await shutdownTelemetry()
    process.exit(0)
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => void stop(signal))
} catch (err) {
  logger.fatal({ err }, 'failed to start')
  process.exit(1)
}
