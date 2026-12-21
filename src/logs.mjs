// The Host's output goes to <userData>/logs/host.log, so a failed start can be read after the
// window is gone. A terminal attached to the shell also receives it. The file is capped: past the
// limit it is rotated once. A packaged app can run with a closed console pipe, so console output
// is best-effort and never allowed to fail the main process.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeConsole, writeError } from './console.mjs'

const MAX_BYTES = 8 * 1024 * 1024

/**
 * A writer for the Host's stdout and stderr.
 * @param {string} file - the log file
 * @returns {(stream: 'stdout' | 'stderr', text: string) => void}
 */
export function hostLog(file) {
  try {
    mkdirSync(dirname(file), { recursive: true })
  } catch {
    // A blocked user-data directory must not stop the host from starting; the log is best-effort.
  }
  return (stream, text) => {
    writeConsole(stream, text)
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
    } catch {
      // No file yet, or the rotation lost a race with another writer: the append below still works.
    }
    try {
      appendFileSync(file, text)
    } catch (error) {
      writeError(error)
    }
  }
}
