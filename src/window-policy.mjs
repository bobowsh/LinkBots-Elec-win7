// What the tray icon stands for, and what the two windows should do about it.
//
// The shell now has two things that can be tucked away: the DSH window (the user picked
// "minimize to tray" instead of quitting) and the desktop pet (its quiet mode hides it).
// One tray icon stands for both, so the rules — when it exists, what a double click brings
// back, what its menu offers — live here as plain functions the tests can drive without
// Electron.

/** The icon's own label when it is first needed; shown once per process. */
export const TRAY_BALLOON = {
  title: 'LinkBots',
  content: '已收进托盘，单击图标恢复',
}

/**
 * The question the DSH window's close button asks.
 *
 * Three buttons, because a dismissed box answers with `cancelId` and that answer has to mean
 * "stay" (issue #28, A1): with two buttons Escape would land on one of them — quit, or the trip
 * to the tray. `defaultId` is the tray choice so Enter never quits; `noLink` keeps Windows from
 * drawing the buttons as command links. There is no "remember my choice" checkbox on purpose:
 * every close asks.
 */
export const CLOSE_PROMPT = {
  type: 'question',
  buttons: ['退出程序', '最小化到托盘', '取消'],
  defaultId: 1,
  cancelId: 2,
  noLink: true,
  title: 'LinkBots',
  message: '要退出 LinkBots，还是最小化到托盘继续在后台运行？',
  detail: '最小化后可从托盘图标恢复；退出会结束正在运行的任务。',
}

/** Button indexes of CLOSE_PROMPT, so the caller names a choice instead of a number. */
export const CLOSE_PROMPT_CHOICES = { quit: 0, tray: 1, cancel: 2 }

/** Which windows are currently off the desktop. */
export function trayState({ mainHidden, petSnoozed }) {
  return { mainHidden: mainHidden === true, petSnoozed: petSnoozed === true }
}

/** The tray icon exists only while something is tucked away: nothing hidden, no icon. */
export function trayNeeded(state) {
  return trayState(state).mainHidden || trayState(state).petSnoozed
}

/** A double click brings back everything that is away, not one of the two. */
export function restoreOnDoubleClick(state) {
  const current = trayState(state)
  return { main: current.mainHidden, pet: current.petSnoozed }
}

/** What the close prompt's answer means. A dismissed box cancels: the window stays. */
export function closePromptAction(response) {
  if (response === CLOSE_PROMPT_CHOICES.quit) return 'quit'
  if (response === CLOSE_PROMPT_CHOICES.tray) return 'tray'
  return 'cancel'
}

/** The tray tooltip, in the language the rest of the shell speaks. */
export function trayTooltip(state) {
  const current = trayState(state)
  if (current.mainHidden && current.petSnoozed) return 'LinkBots：主窗口与桌宠都已收进托盘，单击恢复'
  if (current.mainHidden) return 'LinkBots：主窗口在托盘里，单击恢复'
  return 'LinkBots 桌宠免打扰中，单击恢复'
}

/**
 * The tray's right-click menu. Quiet mode is deliberately absent: the orb's own menu is
 * where it is switched on, and a second switch here would give the same state two sources.
 */
export function trayMenuItems(state) {
  const current = trayState(state)
  return [
    { id: 'main', label: '显示主窗口', enabled: current.mainHidden },
    { id: 'pet', label: '显示桌宠', enabled: current.petSnoozed },
    { id: 'quit', label: '退出', enabled: true },
  ]
}
