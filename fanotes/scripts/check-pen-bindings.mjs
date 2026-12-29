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
  const shapes = await server.ssrLoadModule('/src/lib/tabletShapes.ts')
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

  // The first catalogue: number of express keys and the controls of the ring. Settings are saved under these ids, so
  // every tablet, pen and control of it must stay known, shown on the model or listed as one it no longer has.
  const first = {
    'wacom-intuos-s': [4, ''],
    'wacom-intuos-m': [4, ''],
    'wacom-intuos-pro-s': [6, 'up down button'],
    'wacom-intuos-pro-m': [8, 'up down button'],
    'wacom-intuos-pro-l': [8, 'up down button'],
    'one-by-wacom-s': [0, ''],
    'one-by-wacom-m': [0, ''],
    'wacom-express-remote': [17, 'up down button'],
    'wacom-cintiq-16': [0, ''],
    'wacom-cintiq-22': [0, ''],
    'wacom-cintiq-pro-16': [8, 'up down'],
    'wacom-cintiq-pro-24': [8, 'up down button'],
    'wacom-mobilestudio-13': [6, 'up down'],
    'wacom-mobilestudio-16': [8, 'up down'],
    'wacom-one-13': [0, ''],
    'xppen-deco-01-v2': [8, ''],
    'xppen-deco-pro-m': [8, 'up down button'],
    'xppen-deco-pro-s': [6, 'up down button'],
    'xppen-artist-12': [6, ''],
    'xppen-artist-16-pro': [8, 'up down'],
    'xppen-artist-22': [16, 'up down'],
    'huion-inspiroy-h640p': [6, ''],
    'huion-inspiroy-h950p': [8, ''],
    'huion-inspiroy-dial': [8, 'up down button'],
    'huion-kamvas-13': [6, ''],
    'huion-kamvas-16-pro': [8, ''],
    'huion-kamvas-22': [10, ''],
    'gaomon-s620': [4, ''],
    'gaomon-m10k-pro': [10, ''],
    'gaomon-pd1161': [8, ''],
    'surface-pro': [0, ''],
    'lenovo-yoga': [0, ''],
    'dell-xps-2in1': [0, ''],
    'samsung-galaxy-book': [0, ''],
    'generic-slate': [0, ''],
    'generic': [8, 'up down button'],
  }
  for (const [id, [keys, ring]] of Object.entries(first)) {
    const model = catalog.tabletModelById(id)
    assert.ok(model, `${id} is still in the catalogue`)
    const shown = catalog.tabletModelControls(model).map((control) => control.id)
    for (const control of [...Array.from({ length: keys }, (_, i) => `express-${i + 1}`), ...ring.split(' ').filter(Boolean).map((part) => `ring-${part}`)]) {
      assert.ok(shown.includes(control) || catalog.strayControlLabel(control), `${id} ${control} is still known`)
    }
  }
  for (const id of ['wacom-pro-pen-2', 'wacom-pro-pen-3', 'wacom-pro-pen-slim', 'wacom-pen', 'xp-pen-x3', 'huion-pw517', 'gaomon-pen', 'surface-pen', 'lenovo-active-pen', 'dell-active-pen', 's-pen', 'generic-stylus', 'generic-pen']) assert.ok(catalog.penModelById(id), `${id} is still in the catalogue`)
  assert.equal(catalog.strayControlLabel('express-12'), 'ExpressKey 12')
  assert.equal(catalog.strayControlLabel('ring-button'), 'Taste in der Mitte')
  assert.equal(catalog.strayControlLabel('bogus'), null)

  // Layout: every key and ring lies on the body and none covers another; measured on the outlines the views draw.
  for (const model of models) {
    const onBody = shapes.insideOutline(shapes.rectOutline(model.body.w, model.body.h, model.body.radius))
    const area = [model.area.x - model.area.w / 2, model.area.x + model.area.w / 2, model.area.y - model.area.h / 2, model.area.y + model.area.h / 2]
    if (model.area.w) assert.ok(area[0] >= -model.body.w / 2 && area[1] <= model.body.w / 2 && area[2] >= -model.body.h / 2 && area[3] <= model.body.h / 2, `${model.id}: the active area lies on the body`)
    for (const plate of model.look.plates ?? []) {
      if (plate.finish === 'groove') continue
      const edge = Math.min(model.look.edge, model.body.depth * 0.48)
      assert.ok(Math.abs(plate.x) + plate.w / 2 <= model.body.w / 2 - edge + 0.01 && Math.abs(plate.y) + plate.h / 2 <= model.body.h / 2 - edge + 0.01, `${model.id}: a plate at ${plate.x} ${plate.y} stays within the rounded edge`)
    }
    const controls = shapes.controlShapes(model)
    // A hair towards their middle: the two halves of a ring share an edge on purpose.
    const outlines = controls.map(({ outline, x, y }) => {
      const inside = shapes.insideOutline(outline)
      const points = outline(0)
      const [cx, cy] = [points.reduce((sum, p) => sum + p.x, 0) / points.length, points.reduce((sum, p) => sum + p.y, 0) / points.length]
      return { points: points.map((p) => [p.x + (cx - p.x) * 0.01 + x, p.y + (cy - p.y) * 0.01 + y]), inside: (px, py) => inside(px - x, py - y) }
    })
    controls.forEach((control, i) => {
      for (const [x, y] of outlines[i].points) {
        assert.ok(onBody(x, y), `${model.id} ${control.id} lies on the body`)
        assert.ok(!model.area.w || x < area[0] || x > area[1] || y < area[2] || y > area[3], `${model.id} ${control.id} stays off the active area`)
        outlines.forEach((other, j) => assert.ok(i === j || !other.inside(x, y), `${model.id}: ${control.id} does not cover ${controls[j].id}`))
      }
    })
  }
  for (const pen of catalog.PEN_MODELS) {
    const ends = pen.buttons.map((button) => [button.at * pen.length - button.size / 2, button.at * pen.length + button.size / 2])
    ends.forEach(([from, to], i) => assert.ok(from > pen.look.cone && to < pen.length && (!i || from >= ends[i - 1][1] - 0.01), `${pen.id} ${pen.buttons[i].control} has its own place on the barrel`))
    assert.ok(Math.abs(pen.look.shape.at(-1)[0] - pen.length) < 0.01, `${pen.id} is drawn in its full length`)
  }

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
  assert.equal(match('HUION Kamvas 16 Pen'), 'huion-kamvas-16')
  assert.equal(match('HUION Kamvas Pro 16 Pen'), 'huion-kamvas-16-pro')
  assert.equal(match('HUION Huion Tablet_H951P Pen'), 'huion-inspiroy-2-m')
  assert.equal(match('Wacom Cintiq Pro 24 Pen'), 'wacom-cintiq-pro-24')
  assert.equal(match('Wacom Cintiq Pro 27 Pen'), 'wacom-cintiq-pro-27')
  assert.equal(match('Wacom Movink 13 Pen'), 'wacom-movink-13')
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

  // A tablet that used to be shown as another one starts with the bindings saved there, and gets its own on the first change.
  const before = bindings.sanitizePenBindings({ profiles: { 'huion-kamvas-16-pro': { actions: { 'express-1': 'edit.undo', 'pen-barrel': 'tool.marker' }, triggers: { 'express-1': { kind: 'key', combo: 'F14' } } } } })
  assert.equal(bindings.resolveControlAction(shared, before, 'huion-kamvas-16', 'express-1'), 'edit.undo')
  assert.equal(bindings.effectiveTabletButtons(shared, before, 'huion-kamvas-16')['pen-barrel'], 'tool.marker')
  assert.equal(bindings.buildTriggerIndex(before, 'huion-kamvas-16', catalog.GENERIC_TABLET_ID).get('key:F14')?.action, 'edit.undo')
  const own = bindings.assignControlAction(shared, before, 'huion-kamvas-16', 'pen-barrel', 'tool.pen').penBindings.profiles
  assert.equal(own['huion-kamvas-16'].actions['pen-barrel'], 'tool.pen')
  assert.equal(own['huion-kamvas-16'].actions['express-1'], 'edit.undo', 'the other bindings come along')
  assert.equal(own['huion-kamvas-16-pro'].actions['pen-barrel'], 'tool.marker', 'the older entry keeps its own')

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
      // Back faces are not drawn: a face wound the wrong way round would be a hole.
      const { positions: p, normals: n, indices } = part.geometry
      let wrong = 0
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3]
        const e = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]
        const f = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]
        const face = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]]
        const along = [0, 1, 2].reduce((sum, axis) => sum + face[axis] * (n[a + axis] + n[b + axis] + n[c + axis]), 0)
        if (along < -1e-6) wrong += 1
      }
      assert.equal(wrong, 0, `${model.id} ${part.id} shows its outside`)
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
