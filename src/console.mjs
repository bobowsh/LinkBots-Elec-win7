// Console output of the shell: best-effort, never fatal. A packaged app can run with a closed
// console pipe, so write failures are swallowed.
export function writeConsole(stream, text) {
  try {
    (stream === 'stderr' ? process.stderr : process.stdout).write(text)
  } catch {
    // The console is gone; the log file still receives the same text.
  }
}

export function writeError(error) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
  writeConsole('stderr', `LinkBots: ${message}\n`)
}
