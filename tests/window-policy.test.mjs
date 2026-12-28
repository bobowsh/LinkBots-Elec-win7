// The tray icon's rules and the close question, as plain functions.
//
// The window itself needs Electron, but nothing here does: which windows the one tray icon
// stands for, what a double click brings back, what the close button asks, and what the icon
// file must be for the notification area to draw it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CLOSE_PROMPT,
  CLOSE_PROMPT_CHOICES,
  TRAY_BALLOON,
  closePromptAction,
  restoreOnDoubleClick,
  trayMenuItems,
  trayNeeded,
  trayState,
  trayTooltip,
} from '../src/window-policy.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', 'src', name))

test('the tray icon exists only while a window is tucked away', () => {
  assert.equal(trayNeeded({ mainHidden: false, petSnoozed: false }), false)
  assert.equal(trayNeeded({ mainHidden: true, petSnoozed: false }), true)
  assert.equal(trayNeeded({ mainHidden: false, petSnoozed: true }), true)
  assert.equal(trayNeeded({ mainHidden: true, petSnoozed: true }), true)
  // Anything that is not a real yes is a no: a missing value must not leave a tray icon behind.
  assert.equal(trayNeeded({}), false)
  assert.equal(trayNeeded({ mainHidden: 1, petSnoozed: 'yes' }), false)
  assert.deepEqual(trayState({ mainHidden: 1, petSnoozed: true }), { mainHidden: false, petSnoozed: true })
})

test('a double click brings back everything that is away, not one of the two', () => {
  assert.deepEqual(restoreOnDoubleClick({ mainHidden: true, petSnoozed: true }), { main: true, pet: true })
  assert.deepEqual(restoreOnDoubleClick({ mainHidden: true, petSnoozed: false }), { main: true, pet: false })
  assert.deepEqual(restoreOnDoubleClick({ mainHidden: false, petSnoozed: true }), { main: false, pet: true })
  assert.deepEqual(restoreOnDoubleClick({ mainHidden: false, petSnoozed: false }), { main: false, pet: false })
})

test('the close question offers a quit and a trip to the tray, and never remembers the answer', () => {
  assert.deepEqual(CLOSE_PROMPT.buttons, ['退出程序', '最小化到托盘', '取消'])
  assert.equal(CLOSE_PROMPT.type, 'question')
  // Enter must not quit: it lands on the tray choice.
  assert.equal(CLOSE_PROMPT.defaultId, CLOSE_PROMPT_CHOICES.tray)
  // Escape and the box's own close button must leave the window alone, so the cancel answer
  // cannot be either of the two real choices (issue #28, A1).
  assert.equal(CLOSE_PROMPT.cancelId, CLOSE_PROMPT_CHOICES.cancel)
  assert.notEqual(CLOSE_PROMPT.cancelId, CLOSE_PROMPT_CHOICES.quit)
  assert.notEqual(CLOSE_PROMPT.cancelId, CLOSE_PROMPT_CHOICES.tray)
  assert.equal(CLOSE_PROMPT.buttons[CLOSE_PROMPT.cancelId], '取消')
  assert.equal(CLOSE_PROMPT.noLink, true, 'Windows draws command links otherwise')
  assert.equal('checkboxLabel' in CLOSE_PROMPT, false, 'the person asked to be asked every time')

  assert.equal(closePromptAction(CLOSE_PROMPT_CHOICES.quit), 'quit')
  assert.equal(closePromptAction(CLOSE_PROMPT_CHOICES.tray), 'tray')
  assert.equal(closePromptAction(CLOSE_PROMPT_CHOICES.cancel), 'cancel', 'a dismissed box keeps the window')
  // Dismissed (the box's own close button, or an answer Electron does not produce) keeps the window.
  assert.equal(closePromptAction(-1), 'cancel')
  assert.equal(closePromptAction(undefined), 'cancel')
  assert.equal(closePromptAction('0'), 'cancel')
})

test('the tray menu brings a window back or leaves, and does not switch quiet mode', () => {
  const both = trayMenuItems({ mainHidden: true, petSnoozed: true })
  assert.deepEqual(both.map((item) => item.id), ['main', 'pet', 'quit'])
  assert.deepEqual(both.map((item) => item.label), ['显示主窗口', '显示桌宠', '退出'])
  assert.deepEqual(both.map((item) => item.enabled), [true, true, true])
  // A row that would do nothing is disabled instead of hidden: the menu keeps its shape.
  const mainOnly = trayMenuItems({ mainHidden: true, petSnoozed: false })
  assert.deepEqual(mainOnly.map((item) => item.enabled), [true, false, true])
  const petOnly = trayMenuItems({ mainHidden: false, petSnoozed: true })
  assert.deepEqual(petOnly.map((item) => item.enabled), [false, true, true])
  // Quiet mode has exactly one switch, on the orb's own menu.
  for (const item of both) {
    assert.doesNotMatch(item.label, /免打扰|打扰/u)
    assert.doesNotMatch(String(item.id), /snooze|quiet/u)
  }
})

test('the tooltip says what the icon is holding', () => {
  assert.match(trayTooltip({ mainHidden: true, petSnoozed: true }), /主窗口与桌宠都已收进托盘/u)
  assert.match(trayTooltip({ mainHidden: true, petSnoozed: false }), /主窗口在托盘里/u)
  assert.match(trayTooltip({ mainHidden: false, petSnoozed: true }), /免打扰中/u)
  assert.match(TRAY_BALLOON.content, /单击图标恢复/u, 'the first notice says how to get it back')
  assert.equal(TRAY_BALLOON.title, 'LinkBots')
  // The text follows what the icon actually does: one click is enough, a double click too.
  for (const state of [{ mainHidden: true, petSnoozed: true }, { mainHidden: true, petSnoozed: false }, { mainHidden: false, petSnoozed: true }]) {
    assert.match(trayTooltip(state), /单击恢复/u)
    assert.doesNotMatch(trayTooltip(state), /双击/u, 'a stale "double click" would send people clicking twice for nothing')
  }
})

test('tray.ico is an icon the notification area can draw, in the sizes it asks for', () => {
  const ico = read('tray.ico')
  assert.equal(ico.readUInt16LE(0), 0, 'reserved')
  assert.equal(ico.readUInt16LE(2), 1, 'an icon, not a cursor')
  const frames = ico.readUInt16LE(4)
  const sizes = []
  for (let i = 0; i < frames; i += 1) {
    const at = 6 + i * 16
    sizes.push(ico[at] === 0 ? 256 : ico[at])
  }
  assert.deepEqual(sizes, [16, 24, 32], 'the sizes Windows asks a tray icon for')
  for (let i = 0; i < frames; i += 1) {
    const at = 6 + i * 16
    const bytes = ico.readUInt32LE(at + 8)
    const offset = ico.readUInt32LE(at + 12)
    assert.equal(ico.readUInt16LE(at + 4), 1, 'one image')
    assert.equal(ico.readUInt16LE(at + 6), 32, '32-bit with alpha')
    assert.equal(offset + bytes <= ico.length, true, 'the frame lies inside the file')
  }
  // The icon is built from the application icon, not drawn by hand.
  const builder = readFileSync(join(here, '..', 'scripts', 'make-tray-icon.mjs'), 'utf8')
  assert.match(builder, /LinkBots\.ico/u)
  assert.match(builder, /\[16, 24, 32\]/u)
})
