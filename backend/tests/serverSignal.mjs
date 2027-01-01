// Preloaded into a test's server process: an IPC message naming a signal raises it there, as the operating system would.
if (process.send) {
  process.on('message', (signal) => process.emit(signal, signal))
  process.channel?.unref() // the channel alone must not keep the process alive
}
