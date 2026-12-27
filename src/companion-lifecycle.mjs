// What the shell does when the pet window cannot show its page.
//
// Two ways the pet never appears and the user is left with nothing: the Host page fails to load
// (`loadURL` rejects, e.g. the Host is not up yet or the plugin is gone) and its renderer dies after
// it started. Either way the window exists but shows nothing, and `isHosted` would still tell DSH's
// page to hide its own orb — the pet disappears from both places. The rule kept here, apart from
// Electron so it can be tested on its own: drop the half-made window (so the DSH page draws its orb
// again) and give the page one more chance after a pause, then stop instead of looping.

/** How many times the shell builds the pet window before leaving the orb to DSH's own page. */
export const PET_LOAD_MAX_ATTEMPTS = 2

/** The pause before the one retry: long enough for a Host that is still starting its plugins. */
export const PET_LOAD_RETRY_MS = 10_000

/**
 * How long a pet window has to keep working before its failures stop counting. Without this a page
 * that loads and then crashes would start over from "first failure" every round and be rebuilt for
 * ever; with it, recovering costs one retry per stable window, the same as a first-time failure.
 */
export const PET_LOAD_STABLE_MS = 60_000

/**
 * The plan for a failed pet page load.
 * @param {{ attempt: number, maxAttempts?: number, retryDelayMs?: number }} options
 *   `attempt` is 1 for the first try and grows with each rebuild.
 * @returns {{ destroyWindow: true, attempts: number, retry: boolean, retryDelayMs: number }}
 */
export function petLoadFailure({ attempt, maxAttempts = PET_LOAD_MAX_ATTEMPTS, retryDelayMs = PET_LOAD_RETRY_MS }) {
  const tries = Number.isFinite(attempt) ? Math.max(1, Math.trunc(attempt)) : 1
  const limit = Number.isFinite(maxAttempts) ? Math.max(1, Math.trunc(maxAttempts)) : PET_LOAD_MAX_ATTEMPTS
  const pause = Number.isFinite(retryDelayMs) && retryDelayMs > 0 ? Math.trunc(retryDelayMs) : PET_LOAD_RETRY_MS
  return { destroyWindow: true, attempts: tries, retry: tries < limit, retryDelayMs: pause }
}
