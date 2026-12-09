// Pen and tablet bindings: the action catalogue and command registry, the tablet catalogue and name matching,
// binding resolution (per-tablet profile over the shared pen bindings), learned key and scroll inputs,
// the packaged settings sanitizer and the device-name parsers. Pure logic; no window needed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const require = createRequire(import.meta.url)
try {
  const actions = await server.ssrLoadModule('/src/lib/penActions.ts')
  const catalog = await server.ssrLoadModule('/src/lib/tabletCatalog.ts')
  const bindings = await server.ssrLoadModule('/src/lib/penBindings.ts')
  const buttons = await server.ssrLoadModule('/src/lib/tabletButtons.ts')
  const scene = await server.ssrLoadModule('/src/lib/tabletScene.ts')
  const { defaultSettingsForPlatform } = await server.ssrLoadModule('/src/defaults.ts')
  const packaged = require('../electron/pen-bindings.cjs')
  const packagedButtons = require('../electron/tablet-buttons.cjs')
  const detect = require('../electron/tablet-detect.cjs')

  // ---- Action catalogue ---------------------------------------------------------------------------------
  const ids = actions.PEN_ACTIONS.map((action) => action.id)
  assert.equal(new Set(ids).size, ids.length, 'action ids are unique')
  for (const id of ['none', 'os', 'tool.pen', 'tool.marker', 'tool.eraser', 'tool.lasso', 'tool.ruler', 'tool.setSquare', 'tool.compass', 'tool.fill', 'tool.midpoint', 'tool.textField',
    'construction.toggle', 'construction.showHide', 'construction.layerNext', 'construction.layerPrev', 'construction.layerToggle',
    'edit.undo', 'edit.redo', 'edit.penKeyboard', 'view.zoomIn', 'view.zoomOut', 'view.fit', 'view.panMode', 'color.next', 'color.prev', 'color.slot1', 'width.cycle',
    'page.next', 'page.prev', 'tab.next', 'tab.prev', 'app.palette', 'app.save', 'app.ai']) {
    assert.ok(actions.isPenActionId(id), `${id} is in the catalogue`)
  }
  assert.ok(actions.PEN_ACTIONS.length >= 55, 'a large catalogue')
  for (const action of actions.PEN_ACTIONS) assert.ok(actions.PEN_ACTION_GROUPS.some((group) => group.id === action.group), `${action.id} has a group`)
  assert.ok(actions.isPenActionId('palette:save') && !actions.isPenActionId('palette:') && !actions.isPenActionId('nonsense') && !actions.isPenActionId(5))
  assert.equal(actions.oneShotAction('undo'), 'edit.undo')
  assert.equal(actions.oneShotAction('tool.pen'), 'tool.pen')
  assert.ok(actions.isCommandAction('tool.pen') && !actions.isCommandAction('eraser') && !actions.isCommandAction('none'))

  // Command registry: register, run, unavailable, unregister, palette passthrough.
  const ran = []
  const missing = []
  actions.onPenCommandUnavailable((id) => missing.push(id))
  const construction = await server.ssrLoadModule('/src/lib/constructionCommands.ts')
  const off = actions.registerPenCommands({ 'tool.pen': () => ran.push('tool.pen'), 'edit.undo': () => ran.push('undo') })
  assert.equal(actions.runPenCommand('tool.pen'), true)
  assert.equal(actions.runPenCommand('undo'), true, 'a legacy hold action used as a one-shot maps to its command')
  assert.equal(actions.runPenCommand('tool.lasso'), false)
  assert.deepEqual(missing, ['tool.lasso'])
  assert.equal(actions.isPenCommandAvailable('tool.pen'), true)
  assert.equal(actions.isPenCommandAvailable('tool.lasso'), false)
  assert.equal(actions.runPenCommand('none'), false)
  // The construction actions forward to the drawing board's construction commands.
  assert.equal(actions.runPenCommand('construction.layerNext'), false, 'without an open board there is nothing to run')
  const offBoard = construction.registerConstructionCommands({
    toggleConstructionMode: () => ran.push('mode'), nextConstructionLayer: () => ran.push('next'), previousConstructionLayer: () => ran.push('prev'),
    toggleActiveLayerVisibility: () => ran.push('layer-vis'), toggleAllConstructionVisibility: () => ran.push('all-vis'),
  })
  for (const id of ['construction.toggle', 'construction.layerNext', 'construction.layerPrev', 'construction.layerToggle', 'construction.showHide']) assert.equal(actions.runPenCommand(id), true, id)
  offBoard()
  const offPalette = actions.registerPenPaletteProvider(() => [{ id: 'save', label: 'Speichern', run: () => ran.push('palette-save') }])
  assert.equal(actions.runPenCommand('palette:save'), true)
  assert.equal(actions.runPenCommand('palette:gone'), false)
  assert.deepEqual(ran, ['tool.pen', 'undo', 'mode', 'next', 'prev', 'layer-vis', 'all-vis', 'palette-save'])
  offPalette(); off()
  assert.equal(actions.runPenCommand('tool.pen'), false)
  actions.onPenCommandUnavailable(null)

  // ---- Tablet catalogue ---------------------------------------------------------------------------------
  const models = catalog.TABLET_MODELS
  assert.ok(models.length >= 30, 'many models')
  assert.equal(new Set(models.map((model) => model.id)).size, models.length)
  for (const brand of ['Wacom', 'XP-Pen', 'Huion', 'Gaomon', 'Microsoft', 'Lenovo', 'Dell', 'Samsung', 'Allgemein']) assert.ok(models.some((model) => model.brand === brand), `${brand} is covered`)
  for (const name of ['Intuos S', 'Intuos M', 'Intuos Pro S', 'Intuos Pro M', 'Intuos Pro L', 'One by Wacom S', 'Cintiq 16', 'Cintiq 22', 'Cintiq Pro 16', 'MobileStudio Pro 13', 'MobileStudio Pro 16', 'Deco 01 V2', 'Deco Pro M', 'Inspiroy H640P', 'Kamvas 13']) {
    assert.ok(models.some((model) => model.name === name), `${name} is in the catalogue`)
  }
  for (const pen of ['Pro Pen 2', 'Pro Pen 3', 'Pro Pen slim', 'X3 Smart-Chip Stift', 'PW517']) assert.ok(catalog.PEN_MODELS.some((model) => model.name === pen), `${pen} is in the catalogue`)
  for (const model of models) {
    assert.ok(catalog.penModelById(model.pen), `${model.id} names a known pen`)
    const controls = catalog.tabletModelControls(model).map((control) => control.id)
    assert.equal(new Set(controls).size, controls.length, `${model.id} has unique control ids`)
    for (const key of model.keys) {
      assert.ok(Math.abs(key.x) < model.body.w / 2 && Math.abs(key.y) < model.body.h / 2, `${model.id} ${key.id} sits on the body`)
      assert.ok(/^[a-z][a-z0-9-]{1,31}$/.test(key.id))
    }
  }
  assert.equal(catalog.tabletModelById('wacom-intuos-pro-m').keys.length, 8)
  assert.equal(catalog.tabletModelById('wacom-intuos-pro-m').rings.length, 1)
  assert.equal(catalog.tabletModelById('xppen-deco-pro-m').rings[0].kind, 'dial')
  assert.equal(catalog.tabletModelById('wacom-express-remote').keys.length, 17)
  assert.equal(catalog.penModelById('wacom-pro-pen-3').buttons.length, 3)

  // Name matching: Linux input names and Windows friendly names.
  const match = (...names) => catalog.matchTabletNames(names)?.id ?? null
  assert.equal(match('Wacom Intuos Pro M Pen', 'Wacom Intuos Pro M Pad'), 'wacom-intuos-pro-m')
  assert.equal(match('Wacom Intuos Pro L Pen'), 'wacom-intuos-pro-l')
  assert.equal(match('Wacom Intuos Pro S Pad'), 'wacom-intuos-pro-s')
  assert.equal(match('Wacom Intuos S Pen'), 'wacom-intuos-s')
  assert.equal(match('Wacom Intuos BT M Pad pad'), 'wacom-intuos-m')
  assert.equal(match('Wacom Cintiq Pro 16 Pen'), 'wacom-cintiq-pro-16')
  assert.equal(match('Wacom Cintiq 16 Pen'), 'wacom-cintiq-16')
  assert.equal(match('Wacom MobileStudio Pro 16 Pen'), 'wacom-mobilestudio-16')
  assert.equal(match('HUION Huion Tablet_H950P Pen'), 'huion-inspiroy-h950p')
  assert.equal(match('XP-PEN Deco 01 V2 Pen'), 'xppen-deco-01-v2')
  assert.equal(match('XP-PEN Deco Pro MW'), 'xppen-deco-pro-m')
  assert.equal(match('Gaomon S620'), 'gaomon-s620')
  assert.equal(match('Surface Pen'), 'surface-pro')
  assert.equal(match('Logitech USB Receiver Mouse'), null)
  assert.equal(match(), null)

  // ---- Binding resolution -------------------------------------------------------------------------------
  const shared = { ...buttons.DEFAULT_TABLET_BUTTON_ACTIONS, 'pen-barrel': 'tool.lasso' }
  const profiles = bindings.sanitizePenBindings({
    device: 'auto',
    profiles: {
      'wacom-intuos-pro-m': { actions: { 'pen-barrel': 'construction.toggle', 'express-1': 'edit.undo', 'ring-up': 'width.thicker', junk: 'nonsense' }, triggers: { 'express-1': { kind: 'key', combo: 'Ctrl+Shift+F5' }, 'ring-up': { kind: 'wheel', dir: 'up', mods: '' }, 'express-2': { kind: 'key', combo: 'Ctrl+' } } },
      generic: { actions: { 'express-3': 'app.palette' }, triggers: { 'express-3': { kind: 'key', combo: 'F13' } } },
      'not-a-tablet': { actions: { 'express-1': 'tool.pen' } },
    },
  })
  assert.deepEqual(Object.keys(profiles.profiles).sort(), ['generic', 'wacom-intuos-pro-m'], 'unknown tablets are dropped')
  assert.equal(profiles.profiles['wacom-intuos-pro-m'].actions.junk, undefined, 'unknown actions are dropped')
  assert.equal(profiles.profiles['wacom-intuos-pro-m'].triggers['express-2'], undefined, 'a broken combo is dropped')
  assert.equal(bindings.activeProfileId(profiles, 'wacom-intuos-pro-m'), 'wacom-intuos-pro-m')
  assert.equal(bindings.activeProfileId(profiles, null), 'generic', 'auto without a detected tablet uses the generic tablet')
  assert.equal(bindings.activeProfileId({ ...profiles, device: 'any' }, 'wacom-intuos-pro-m'), null)
  assert.equal(bindings.activeProfileId({ ...profiles, device: 'huion-kamvas-13' }, 'wacom-intuos-pro-m'), 'huion-kamvas-13', 'a chosen tablet beats the detected one')
  assert.equal(bindings.resolveControlAction(shared, profiles, 'wacom-intuos-pro-m', 'pen-barrel'), 'construction.toggle', 'the tablet profile overrides the shared pen button')
  assert.equal(bindings.resolveControlAction(shared, profiles, 'huion-kamvas-13', 'pen-barrel'), 'tool.lasso', 'another tablet falls back to the shared binding')
  assert.equal(bindings.resolveControlAction(shared, profiles, null, 'pen-barrel'), 'tool.lasso')
  assert.equal(bindings.resolveControlAction(shared, profiles, 'wacom-intuos-pro-m', 'pen-eraser'), 'eraser', 'unset controls keep the shared default')
  assert.equal(bindings.resolveControlAction(shared, profiles, 'wacom-intuos-pro-m', 'express-5'), 'none', 'a key without a binding does nothing')
  const effective = bindings.effectiveTabletButtons(shared, profiles, 'wacom-intuos-pro-m')
  assert.equal(effective['pen-barrel'], 'construction.toggle')
  assert.equal(effective['pen-tip'], 'ink')
  assert.equal(bindings.effectiveTabletButtons(shared, profiles, null)['pen-barrel'], 'tool.lasso')
  // Settings and the 3D configurator show and edit the same binding: the one in force for the active tablet.
  for (const control of Object.keys(buttons.DEFAULT_TABLET_BUTTON_ACTIONS)) {
    for (const id of ['wacom-intuos-pro-m', 'huion-kamvas-13', null]) {
      assert.equal(bindings.resolveControlAction(shared, profiles, id, control), bindings.effectiveTabletButtons(shared, profiles, id)[control], `${control} on ${id}: shown = used`)
    }
  }
  const overridden = bindings.assignControlAction(shared, profiles, 'wacom-intuos-pro-m', 'pen-barrel', 'tool.marker')
  assert.equal(overridden.penBindings.profiles['wacom-intuos-pro-m'].actions['pen-barrel'], 'tool.marker', 'a tablet override is edited in place')
  assert.equal(overridden.tabletButtons['pen-barrel'], 'tool.lasso', 'the shared binding stays')
  assert.equal(bindings.resolveControlAction(overridden.tabletButtons, overridden.penBindings, 'wacom-intuos-pro-m', 'pen-barrel'), 'tool.marker')
  const sharedEdit = bindings.assignControlAction(shared, profiles, 'huion-kamvas-13', 'pen-barrel', 'tool.marker')
  assert.equal(sharedEdit.tabletButtons['pen-barrel'], 'tool.marker', 'without an override the shared binding changes')
  assert.equal(sharedEdit.penBindings.profiles['wacom-intuos-pro-m'].actions['pen-barrel'], 'construction.toggle', 'other profiles are untouched')
  assert.equal(bindings.assignControlAction(shared, profiles, 'generic', 'pen-tip', 'tool.pen').tabletButtons['pen-tip'], 'ink', 'the tip still always writes')
  assert.equal(bindings.resolveControlAction(shared, { device: 'auto', profiles: { generic: { actions: { 'pen-tip': 'tool.pen' }, triggers: {} } } }, 'generic', 'pen-tip'), 'ink', 'a profile entry for the tip is never shown as in force')
  assert.equal(buttons.sanitizeTabletButtonMap({ 'pen-tip': 'tool.pen' })['pen-tip'], 'ink', 'the tip cannot be turned into a command')
  assert.equal(buttons.sanitizeTabletButtonMap({ 'pen-barrel': 'palette:save' })['pen-barrel'], 'palette:save')
  assert.equal(buttons.sanitizeTabletButtonMap({ 'pen-barrel': 'bogus' })['pen-barrel'], 'eraser')
  const factory = defaultSettingsForPlatform('linux')
  assert.deepEqual(factory.penBindings, { device: 'auto', profiles: {} })
  assert.equal(buttons.tabletButtonIdentityFromPointer({ pointerType: 'pen', button: 2, buttons: 2 }), 'pen-barrel')
  assert.equal(buttons.tabletButtonActionFromPointer({ ...factory.tabletButtons, 'pen-barrel': 'construction.toggle' }, { pointerType: 'pen', button: 2, buttons: 3 }), 'construction.toggle')

  // ---- Learned inputs -----------------------------------------------------------------------------------
  const key = (init) => ({ key: 'a', code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init })
  assert.equal(bindings.comboFromKeyEvent(key({ key: 'F5', code: 'F5', ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+F5')
  assert.equal(bindings.comboFromKeyEvent(key({ key: 'z', code: 'KeyZ', ctrlKey: true })), 'Ctrl+Z')
  assert.equal(bindings.comboFromKeyEvent(key({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+Z')
  assert.equal(bindings.comboFromKeyEvent(key({ key: 'Control', code: 'ControlLeft', ctrlKey: true })), null, 'a bare modifier is not a combo')
  assert.equal(bindings.comboFromKeyEvent(key({ key: 'Unidentified', code: 'F20' })), 'F20')
  assert.equal(bindings.comboFromKeyEvent(key({ key: ' ', code: 'Space' })), 'Space')
  // The plus key (Ctrl+Plus is the usual zoom-in key of a tablet's express key) must survive the settings sanitizer and stay a typing key.
  for (const combo of ['+', 'Ctrl++', 'Ctrl+Shift++']) {
    assert.deepEqual(bindings.sanitizeTrigger({ kind: 'key', combo }), { kind: 'key', combo }, `${combo} is kept by the renderer sanitizer`)
    assert.deepEqual(packaged.sanitizePenBindings({ profiles: { 'wacom-intuos-pro-m': { triggers: { 'express-1': { kind: 'key', combo } } } } }).profiles['wacom-intuos-pro-m'].triggers['express-1'], { kind: 'key', combo }, `${combo} is kept by the packaged sanitizer`)
  }
  assert.equal(bindings.comboFromKeyEvent(key({ key: '+', code: 'Equal', ctrlKey: true })), 'Ctrl++')
  assert.equal(bindings.isPlainTextCombo('+'), true, 'a bare plus is a typing key')
  assert.equal(bindings.isPlainTextCombo('Ctrl++'), false)
  for (const combo of ['Ctrl+', '+Ctrl', 'Ctrl+++', '++']) assert.equal(bindings.sanitizeTrigger({ kind: 'key', combo }), null, `${combo} stays rejected`)
  assert.ok(bindings.isPlainTextCombo('B') && bindings.isPlainTextCombo('Shift+B') && bindings.isPlainTextCombo('Space'))
  assert.ok(!bindings.isPlainTextCombo('Ctrl+B') && !bindings.isPlainTextCombo('F5') && !bindings.isPlainTextCombo('Alt+Left'))
  const wheel = bindings.wheelTriggerFromEvent({ deltaY: -120, deltaX: 0, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })
  assert.deepEqual(wheel, { kind: 'wheel', dir: 'up', mods: 'Ctrl' })
  assert.equal(bindings.wheelTriggerFromEvent({ deltaY: 0, deltaX: 40, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }), null, 'horizontal scroll is not a ring')
  const index = bindings.buildTriggerIndex(profiles, 'wacom-intuos-pro-m', catalog.GENERIC_TABLET_ID)
  assert.deepEqual(index.get('key:Ctrl+Shift+F5'), { control: 'express-1', action: 'edit.undo' })
  assert.deepEqual(index.get('wheel:up:'), { control: 'ring-up', action: 'width.thicker' })
  assert.deepEqual(index.get('key:F13'), { control: 'express-3', action: 'app.palette' }, 'the generic tablet is the fallback for every tablet')
  assert.equal(index.get('key:Ctrl+Z'), undefined, 'a normal shortcut is never bound unless it was learned')
  assert.equal(index.get('key:B'), undefined)
  assert.equal(bindings.buildTriggerIndex(profiles, 'huion-kamvas-13', catalog.GENERIC_TABLET_ID).get('key:Ctrl+Shift+F5'), undefined, 'another tablet does not use the profile')
  assert.equal(bindings.hasLearnedTriggers(profiles), true)
  assert.equal(bindings.hasLearnedTriggers(factory.penBindings), false)
  assert.equal(bindings.triggerLabel({ kind: 'wheel', dir: 'down', mods: 'Ctrl' }), 'Ctrl+Scroll ↓')

  // ---- 3D scene from the catalogue ----------------------------------------------------------------------
  for (const model of models) {
    const pen = catalog.penModelById(model.pen)
    const built = scene.buildTabletScene(model, pen)
    assert.ok(built.parts.length > 3, `${model.id} builds parts`)
    for (const part of built.parts) {
      assert.ok(part.geometry.positions.length % 3 === 0 && part.geometry.indices.length % 3 === 0)
      assert.ok(part.geometry.positions.length / 3 < 65536, `${model.id} ${part.id} fits 16-bit indices`)
      assert.ok(part.geometry.positions.every(Number.isFinite) && part.geometry.normals.every(Number.isFinite), `${model.id} ${part.id} has finite geometry`)
      assert.ok(Math.max(...part.geometry.indices) < part.geometry.positions.length / 3)
    }
    const pickable = new Set(built.parts.filter((part) => part.pick).map((part) => part.id))
    const wanted = [...catalog.tabletModelControls(model).map((control) => control.id), ...pen.buttons.map((button) => button.control), ...(pen.eraserEnd ? ['pen-eraser'] : [])]
    for (const control of wanted) {
      assert.ok(pickable.has(`${scene.PART_PREFIX}${control}`), `${model.id}: ${control} can be picked`)
      assert.ok(built.anchors[control], `${model.id}: ${control} has a callout anchor`)
    }
  }

  // ---- Packaged sanitizer and device-name parsing -------------------------------------------------------
  assert.deepEqual(packaged.sanitizePenBindings(profiles), profiles)
  assert.deepEqual(packaged.sanitizePenBindings('junk'), { device: 'auto', profiles: {} })
  assert.equal(packaged.sanitizePenBindings({ profiles: { 'wacom-intuos-pro-m': { actions: { 'express-1': 'tool.pen; rm' } } } }).profiles['wacom-intuos-pro-m'].actions['express-1'], undefined)
  assert.equal(packagedButtons.sanitizeTabletButtonMap({ 'pen-barrel': 'construction.toggle' })['pen-barrel'], 'construction.toggle')
  assert.equal(packagedButtons.sanitizeTabletButtonMap({ 'pen-tip': 'tool.pen' })['pen-tip'], 'ink')
  const proc = [
    'I: Bus=0003 Vendor=056a Product=0357 Version=0111', 'N: Name="Wacom Intuos Pro M Pen"', 'P: Phys=', '',
    'I: Bus=0011 Vendor=0002 Product=0007 Version=0000', 'N: Name="SynPS/2 Synaptics TouchPad"', '',
    'I: Bus=0003 Vendor=046d Product=c52b Version=0111', 'N: Name="Logitech USB Receiver Mouse"', '',
    'N: Name="AT Translated Set 2 keyboard"', 'N: Name="Wacom Intuos Pro M Pad"',
  ].join('\n')
  assert.deepEqual(detect.parseProcInputDevices(proc), ['Wacom Intuos Pro M Pen', 'Wacom Intuos Pro M Pad'])
  assert.deepEqual(detect.parseWindowsNames('HID-compliant pen\r\nWacom Tablet\r\nLogitech Mouse\r\n'), ['HID-compliant pen', 'Wacom Tablet'])
  console.log('pen-bindings ok')
} finally {
  await server.close()
}
