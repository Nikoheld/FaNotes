// "Konstruieren" (AI constructions as ink): the plan DSL validator, the geometry engine, the drawing and the ink at
// true millimetres. Pure modules only; the Electron flow is check-ai-construct-electron.mjs.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
let passed = 0
const ok = (name, fn) => { fn(); passed += 1 }
try {
  const plan = await server.ssrLoadModule('/src/lib/aiConstruct/plan.ts')
  const drawing = await server.ssrLoadModule('/src/lib/aiConstruct/drawing.ts')
  const ink = await server.ssrLoadModule('/src/lib/aiConstruct/ink.ts')
  const prompt = await server.ssrLoadModule('/src/lib/aiConstruct/prompt.ts')
  const drafting = await server.ssrLoadModule('/src/lib/draftingTools.ts')
  const flow = await server.ssrLoadModule('/src/lib/aiActions/flow.ts')
  const actions = await server.ssrLoadModule('/src/lib/aiActions/actions.ts')
  const labels = await server.ssrLoadModule('/src/lib/aiConstruct/labels.ts')

  const run = (elements, extra = {}) => plan.evaluatePlan(plan.parsePlan(JSON.stringify({ version: 1, title: 't', elements, ...extra })))
  const P = (evaluated, id) => evaluated.objects.get(id).p
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
  const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps
  const angleAt = (v, a, b) => {
    const u = { x: a.x - v.x, y: a.y - v.y }; const w = { x: b.x - v.x, y: b.y - v.y }
    return Math.acos((u.x * w.x + u.y * w.y) / (Math.hypot(u.x, u.y) * Math.hypot(w.x, w.y))) * 180 / Math.PI
  }
  const fails = (elements, code, extra) => {
    try { run(elements, extra) } catch (error) {
      assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`)
      assert.ok(error.message.length > 8)
      return error
    }
    assert.fail(`expected ${code}, but the plan was accepted`)
  }

  // ---- geometry --------------------------------------------------------------------------------------------------
  ok('SSS triangle has exact side lengths', () => {
    const e = run([
      { id: 'A', type: 'point' }, { id: 'B', type: 'point', from: 'A', distance: 7, angle: 0 },
      { id: 'k1', type: 'circle', center: 'A', radius: 5 }, { id: 'k2', type: 'circle', center: 'B', radius: 6 },
      { id: 'C', type: 'intersect', of: ['k1', 'k2'], pick: 'above' }, { type: 'polygon', points: ['A', 'B', 'C'] },
    ])
    assert.ok(near(dist(P(e, 'A'), P(e, 'B')), 7)); assert.ok(near(dist(P(e, 'A'), P(e, 'C')), 5)); assert.ok(near(dist(P(e, 'B'), P(e, 'C')), 6))
    assert.ok(P(e, 'C').y > 0, 'pick above')
  })

  ok('SAS with γ = 60°: a = 5, b = 6, c² = a² + b² − 2ab·cos γ', () => {
    const e = run([
      { id: 'C', type: 'point' }, { id: 'B', type: 'point', from: 'C', distance: 5, angle: 0 },
      { id: 'a', type: 'segment', from: 'C', to: 'B' },
      { id: 'w', type: 'ray', from: 'C', base: 'B', angle: 60 }, { id: 'k', type: 'circle', center: 'C', radius: 6 },
      { id: 'A', type: 'intersect', of: ['w', 'k'], pick: 'above' }, { type: 'polygon', points: ['A', 'B', 'C'] },
      { type: 'angleMark', vertex: 'C', arms: ['B', 'A'], text: 'γ = 60°' },
    ])
    assert.ok(near(dist(P(e, 'C'), P(e, 'A')), 6)); assert.ok(near(dist(P(e, 'C'), P(e, 'B')), 5))
    assert.ok(near(angleAt(P(e, 'C'), P(e, 'A'), P(e, 'B')), 60, 1e-9))
    assert.ok(near(dist(P(e, 'A'), P(e, 'B')) ** 2, 25 + 36 - 60 * 0.5))
    // The same with a polar point and a segment as distance.
    const f = run([{ id: 'C', type: 'point' }, { id: 'B', type: 'point', from: 'C', distance: 5 }, { id: 'a', type: 'segment', from: 'C', to: 'B' }, { id: 'A', type: 'point', from: 'C', distance: 6, base: 'B', angle: 60 }, { id: 'D', type: 'point', from: 'A', distance: 'a', angle: 0 }])
    assert.ok(near(dist(P(f, 'A'), P(e, 'A')), 0)); assert.ok(near(dist(P(f, 'A'), P(f, 'D')), 5))
  })

  ok('circumcentre is equidistant from all vertices', () => {
    const e = run(prompt.CONSTRUCT_EXAMPLES[0].elements)
    const U = P(e, 'U')
    const r = dist(U, P(e, 'A'))
    assert.ok(near(dist(U, P(e, 'B')), r)); assert.ok(near(dist(U, P(e, 'C')), r))
    assert.ok(near(dist(P(e, 'A'), P(e, 'C')), 4)); assert.ok(near(angleAt(P(e, 'A'), P(e, 'B'), P(e, 'C')), 50, 1e-9))
    assert.ok(near(e.objects.get('ku').r, r))
  })

  ok('perpendicular bisector passes through the midpoint at 90°', () => {
    const e = run([
      { id: 'A', type: 'point', at: [1, 2] }, { id: 'B', type: 'point', at: [5, 5] }, { id: 's', type: 'segment', from: 'A', to: 'B' },
      { id: 'm', type: 'perpendicularBisector', of: 's' }, { id: 'M', type: 'midpoint', of: ['A', 'B'] },
      { id: 'X', type: 'intersect', of: ['m', 's'] },
    ])
    const m = e.objects.get('m'); const s = e.objects.get('s')
    assert.ok(near(m.d.x * s.d.x + m.d.y * s.d.y, 0), '90°')
    assert.ok(near(dist(P(e, 'X'), P(e, 'M')), 0), 'through the midpoint')
    assert.ok(near(dist(P(e, 'M'), { x: 3, y: 3.5 }), 0))
  })

  ok('Thales circle: every point on it sees AB at 90°', () => {
    const e = run(prompt.CONSTRUCT_EXAMPLES[2].elements)
    const A = P(e, 'A'); const B = P(e, 'B'); const M = P(e, 'M')
    assert.ok(near(dist(M, { x: 3, y: 0 }), 0))
    const circle = e.byIndex.at(-1)
    for (const t of [0.4, 1.3, 2.2]) {
      const X = { x: circle.c.x + circle.r * Math.cos(t), y: circle.c.y + circle.r * Math.sin(t) }
      assert.ok(near(angleAt(X, A, B), 90, 1e-9))
    }
  })

  ok('regular hexagon with side 4 cm, parallel and bisector', () => {
    const e = run([
      { id: 'M', type: 'point' },
      ...[0, 1, 2, 3, 4, 5].map((k) => ({ id: `P${k}`, type: 'point', from: 'M', distance: 4, angle: 60 * k })),
      { type: 'polygon', points: ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'] },
      { id: 'g', type: 'line', through: ['P0', 'P1'] }, { id: 'h', type: 'parallel', through: 'M', to: 'g' },
      { id: 'n', type: 'perpendicular', through: 'P3', to: 'g' },
      { id: 'w', type: 'bisector', vertex: 'P0', arms: ['P1', 'P5'] },
    ])
    for (let k = 0; k < 6; k += 1) assert.ok(near(dist(P(e, `P${k}`), P(e, `P${(k + 1) % 6}`)), 4))
    const g = e.objects.get('g'); const h = e.objects.get('h'); const n = e.objects.get('n')
    assert.ok(near(g.d.x * h.d.y - g.d.y * h.d.x, 0), 'parallel'); assert.ok(near(g.d.x * n.d.x + g.d.y * n.d.y, 0), 'perpendicular')
    const w = e.objects.get('w')
    assert.ok(near(w.d.x, -1) && near(w.d.y, 0), 'the bisector at P0 points to M')
  })

  ok('intersection pick: above, below, left, right, near, far; tangents need none', () => {
    const base = [{ id: 'A', type: 'point' }, { id: 'B', type: 'point', at: [4, 0] }, { id: 'k1', type: 'circle', center: 'A', radius: 3 }, { id: 'k2', type: 'circle', center: 'B', radius: 3 }, { id: 'Q', type: 'point', at: [2, 5] }]
    const y = (pick) => P(run([...base, { id: 'X', type: 'intersect', of: ['k1', 'k2'], pick }]), 'X').y
    assert.ok(y('above') > 0 && y('below') < 0 && y('near:Q') > 0 && y('far:Q') < 0)
    const g = [{ id: 'A', type: 'point' }, { id: 'B', type: 'point', at: [1, 0] }, { id: 'g', type: 'line', through: ['A', 'B'] }, { id: 'k', type: 'circle', center: 'A', radius: 2 }]
    const x = (pick) => P(run([...g, { id: 'X', type: 'intersect', of: ['g', 'k'], pick }]), 'X').x
    assert.equal(Math.round(x('left')), -2); assert.equal(Math.round(x('right')), 2); assert.equal(Math.round(x('near:B')), 2); assert.equal(Math.round(x('far:B')), -2)
    const tangent = run([{ id: 'A', type: 'point' }, { id: 'B', type: 'point', at: [4, 0] }, { id: 'k1', type: 'circle', center: 'A', radius: 2 }, { id: 'k2', type: 'circle', center: 'B', radius: 2 }, { id: 'T', type: 'intersect', of: ['k1', 'k2'] }])
    assert.ok(near(dist(P(tangent, 'T'), { x: 2, y: 0 }), 0))
  })

  // ---- every error ---------------------------------------------------------------------------------------------
  ok('the validator rejects bad plans with a clear message', () => {
    const A = { id: 'A', type: 'point' }
    assert.throws(() => plan.parsePlan('not json at all'), (error) => error.code === 'json' || error.code === 'empty')
    assert.throws(() => plan.parsePlan('{"elements": [1,'), (error) => error.code === 'json')
    assert.throws(() => plan.parsePlan('[1,2]'), (error) => error.code === 'shape')
    assert.throws(() => plan.parsePlan(`{"elements":[${'{"type":"point"},'.repeat(plan.MAX_ELEMENTS)}{"type":"point"}]}`), (error) => error.code === 'size')
    assert.throws(() => plan.parsePlan(`{"title":"${'x'.repeat(plan.MAX_PLAN_CHARS)}","elements":[{"type":"point"}]}`), (error) => error.code === 'size')
    fails([A], 'version', { version: 9 })
    fails([], 'empty')
    fails([A, { type: 'hexagon' }], 'unknown-type')
    fails([A, { id: 's', type: 'segment', from: 'A' }], 'missing')
    fails([A, A], 'duplicate-id')
    fails([{ id: '1A', type: 'point' }], 'bad-id')
    const unknown = fails([A, { type: 'segment', from: 'A', to: 'Z' }], 'unknown-ref')
    assert.match(unknown.message, /"Z"/u)
    fails([A, { id: 'k', type: 'circle', center: 'A', radius: 2 }, { type: 'segment', from: 'A', to: 'k' }], 'wrong-ref')
    fails([{ id: 'P', type: 'point', from: 'Q', distance: 2 }, { id: 'Q', type: 'point', from: 'P', distance: 2 }], 'cycle')
    fails([A, { id: 'B', type: 'point', from: 'A', distance: 500 }], 'range')
    fails([A, { id: 'B', type: 'point', from: 'A', distance: 3, angle: 9999 }], 'range')
    fails([A, { id: 'k', type: 'circle', center: 'A', radius: -1 }], 'range')
    fails([A, { id: 'B', type: 'point', at: [0, 0] }, { type: 'segment', from: 'A', to: 'B' }], 'degenerate')
    const triangle = fails([A, { id: 'B', type: 'point', from: 'A', distance: 10 }, { id: 'k1', type: 'circle', center: 'A', radius: 3 }, { id: 'k2', type: 'circle', center: 'B', radius: 4 }, { id: 'C', type: 'intersect', of: ['k1', 'k2'], pick: 'above' }], 'no-intersection')
    assert.match(triangle.message, /triangle inequality/u)
    fails([A, { id: 'B', type: 'point', at: [1, 0] }, { id: 'C', type: 'point', at: [0, 1] }, { id: 'D', type: 'point', at: [1, 1] }, { id: 'g', type: 'line', through: ['A', 'B'] }, { id: 'h', type: 'line', through: ['C', 'D'] }, { type: 'intersect', of: ['g', 'h'] }], 'no-intersection')
    fails([A, { id: 'B', type: 'point', at: [4, 0] }, { id: 'k1', type: 'circle', center: 'A', radius: 3 }, { id: 'k2', type: 'circle', center: 'B', radius: 3 }, { type: 'intersect', of: ['k1', 'k2'] }], 'ambiguous-pick')
    fails([A, { id: 'B', type: 'point', at: [4, 0] }, { id: 'k1', type: 'circle', center: 'A', radius: 3 }, { id: 'k2', type: 'circle', center: 'B', radius: 3 }, { type: 'intersect', of: ['k1', 'k2'], pick: 'left' }], 'ambiguous-pick')
    fails([A, { id: 'B', type: 'point', from: 'A', distance: 59 }, { id: 'C', type: 'point', from: 'B', distance: 59 }, { id: 'D', type: 'point', from: 'C', distance: 59 }], 'too-large')
  })

  ok('the model answer is read from tags, fences and reasoning', () => {
    const body = JSON.stringify({ version: 1, title: 'x', elements: [{ id: 'A', type: 'point' }] })
    for (const raw of [`<result>${body}</result>`, `\`\`\`json\n${body}\n\`\`\``, `<think>hmm {"a":1}</think>Here: ${body}`]) assert.equal(plan.parsePlan(raw).elements.length, 1)
    assert.equal(prompt.planRefusal('{"version":1,"error":"Die Dreiecksungleichung ist verletzt.","elements":[]}'), 'Die Dreiecksungleichung ist verletzt.')
    assert.equal(prompt.planRefusal(body), null)
  })

  ok('the worked examples of the prompt are valid plans', () => {
    for (const example of prompt.CONSTRUCT_EXAMPLES) drawing.buildConstruction(JSON.stringify(example))
    assert.ok(prompt.CONSTRUCT_SYSTEM.includes('perpendicularBisector') && prompt.CONSTRUCT_SYSTEM.includes('centimetres') && prompt.CONSTRUCT_SYSTEM.includes('<result>'))
    const retry = prompt.constructRetryPrompt('TASK: x', '{"elements":[]}', 'C: no intersection')
    assert.ok(retry.includes('IT WAS REJECTED: C: no intersection') && retry.includes('<previous>'))
  })

  // ---- drawing and ink at true millimetres ---------------------------------------------------------------------
  ok('strokes have true millimetre lengths through the drafting-tool scale', () => {
    const built = drawing.buildConstruction(JSON.stringify(prompt.CONSTRUCT_EXAMPLES[0]))
    const { drawing: d } = built
    assert.ok(d.steps.length >= 6 && d.steps[0].text.startsWith('1.'))
    assert.ok(d.width > 50 && d.width < 120, `width ${d.width}`)
    for (const [sw, sh, display] of [[900, 1273, undefined], [900, 2600, undefined], [1200, 1700, { width: 600, height: 850 }]]) {
      const strokes = ink.constructionInk(d, { center: { x: 0.5, y: 0.3 }, sourceWidth: sw, sourceHeight: sh, display, pen: { color: '#112233', width: 3 }, construction: { layerId: 'lai', color: '#9aa3b0' } })
      assert.equal(strokes.length, d.items.length)
      const box = display ?? { width: sw, height: sh }
      // Screen millimetres: x and y share one scale (pxPerMmOnDisplay), so circles stay round.
      const perMm = drafting.pxPerMmOnDisplay(sw, box)
      const mm = (p, q) => Math.hypot((p.x - q.x) * box.width, (p.y - q.y) * box.height) / perMm
      const segment = strokes.find((entry) => built.plan.elements[entry.element].id === 'c' && d.items[strokes.indexOf(entry)].kind === 'line')
      assert.ok(near(mm(segment.stroke.points[0], segment.stroke.points.at(-1)), 50, 1e-6), `c = 5 cm at ${sw}×${sh}`)
      // Without a display the x axis is exactly the drafting tools' normToMm.
      if (!display) assert.ok(near(drafting.normToMm(Math.abs(segment.stroke.points.at(-1).x - segment.stroke.points[0].x), sw), 50, 1e-6))
      const circle = strokes.find((entry) => built.plan.elements[entry.element].id === 'kb')
      const centre = strokes.find((entry) => built.plan.elements[entry.element].id === 'A')
      const A = ink.drawingMapper(d, { center: { x: 0.5, y: 0.3 }, sourceWidth: sw, sourceHeight: sh, display })({ x: 0, y: 0 })
      for (const point of circle.stroke.points) assert.ok(near(mm(point, A), 40, 1e-6), 'the arc radius is 4 cm everywhere')
      assert.ok(centre === undefined || centre.stroke)
      assert.ok(circle.stroke.points.length >= 20, 'an arc is a smooth polyline (about one point per mm)')
      const umkreis = strokes.find((entry) => built.plan.elements[entry.element].id === 'ku')
      assert.ok(umkreis.stroke.points.length >= 72, 'a circle is a smooth polyline')
      for (const { stroke } of strokes) {
        if (stroke.construction) assert.equal(stroke.layerId, 'lai')
        else assert.ok(!('layerId' in stroke) && stroke.color === '#112233')
        assert.ok(stroke.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && typeof p.t === 'number' && p.pointerType === 'pen'))
        const fields = Object.keys(stroke).sort().join(',')
        assert.ok(['baseWidth,brush,color,colorEffect,opacity,points,pressureEnabled,purpose', 'baseWidth,brush,color,colorEffect,construction,layerId,opacity,points,pressureEnabled,purpose'].includes(fields), fields)
      }
    }
  })

  ok('roles: helper lines are construction strokes, the figure and labels are result strokes', () => {
    const { plan: p, drawing: d } = drawing.buildConstruction(JSON.stringify(prompt.CONSTRUCT_EXAMPLES[0]))
    const strokes = ink.constructionInk(d, { center: { x: 0.5, y: 0.5 }, sourceWidth: 900, sourceHeight: 1273, pen: { color: '#000000', width: 3 }, construction: { layerId: 'L', color: '#9aa3b0' } })
    const roleOf = (id) => new Set(strokes.filter((entry) => p.elements[entry.element].id === id).map((entry) => Boolean(entry.stroke.construction)))
    assert.deepEqual([...roleOf('w')], [true], 'the angle ray is a helper line')
    assert.deepEqual([...roleOf('ma')], [true])
    assert.deepEqual([...roleOf('abc')], [false], 'the triangle is the result')
    assert.deepEqual([...roleOf('ku')], [false], 'the circumcircle is a result')
    assert.ok(d.items.some((item) => item.kind === 'label' && item.role === 'result'), 'point labels are ink')
    assert.ok(d.items.filter((item) => p.elements[item.element].type === 'angleMark').length >= 3, 'angle mark arc and its text')
  })

  ok('labels use the school script and the Greek letters', () => {
    const text = labels.textInk('γ = 60°', 5)
    assert.ok(text.strokes.length >= 5 && text.width > 10 && text.width < 40, `${text.strokes.length} strokes, ${text.width} mm`)
    assert.ok(labels.textInk('ABC', 5).strokes.length >= 3)
  })

  ok('a construction bigger than the page is offered a fitting scale', () => {
    const { drawing: d } = drawing.buildConstruction(JSON.stringify({ elements: [{ id: 'A', type: 'point' }, { id: 'B', type: 'point', from: 'A', distance: 30 }, { type: 'segment', from: 'A', to: 'B' }] }))
    assert.equal(ink.fitScale(d, { width: 400, height: 400 }), 1)
    const scale = ink.fitScale(d, { width: 190, height: 260 })
    assert.ok(scale < 1 && d.width * scale <= 190, String(scale))
    const extent = ink.drawingExtent(d, { sourceWidth: 900, sourceHeight: 1273, scale })
    assert.ok(drafting.normToMm(extent.width, 900) <= 190 + 1e-6)
  })

  // ---- the action --------------------------------------------------------------------------------------------
  ok('the action is offered only with a drawing board and asks for the task without a selection', () => {
    const def = actions.actionById('construct')
    assert.equal(def.kind, 'construct')
    assert.deepEqual([...def.sources].sort(), ['ink', 'note'])
    assert.equal(actions.isAvailable(def, { source: 'note', editable: true, hasText: true }), false)
    assert.equal(actions.isAvailable(def, { source: 'note', editable: true, hasText: true, drawing: true }), true)
    assert.equal(actions.isAvailable(def, { source: 'note', editable: false, hasText: true, drawing: true }), false)
    assert.equal(actions.isAvailable(def, { source: 'pdf', editable: false, hasText: true, drawing: true }), false)
    const prepared = flow.prepareRun({ def, source: 'note', editable: true, scope: 'note', text: '# Notiz', title: 'Geo', instruction: 'Mittelsenkrechte von AB = 6 cm' })
    assert.equal(prepared.kind, 'construct')
    assert.ok(prepared.system.includes('PLAN FORMAT') && prepared.prompt.includes('TASK: Mittelsenkrechte von AB = 6 cm') && !prepared.prompt.includes('# Notiz'))
    const selected = flow.prepareRun({ def, source: 'note', editable: true, scope: 'selection', text: 'Konstruiere ein Dreieck mit a = 5 cm', title: 'Geo' })
    assert.ok(selected.prompt.includes('<text>\nKonstruiere ein Dreieck'))
    const good = flow.interpretResult({ def }, prepared, `<result>${JSON.stringify(prompt.CONSTRUCT_EXAMPLES[1])}</result>`)
    assert.equal(good.kind, 'construct'); assert.ok(good.drawing.items.length > 5)
    const bad = flow.interpretResult({ def }, prepared, '<result>{"elements":[{"type":"segment","from":"A","to":"B"}]}</result>')
    assert.equal(bad.kind, 'error'); assert.equal(bad.reason, 'plan'); assert.match(bad.detail, /not defined/u)
    const refused = flow.interpretResult({ def }, prepared, '{"version":1,"error":"Nicht konstruierbar.","elements":[]}')
    assert.equal(refused.kind, 'answer'); assert.equal(refused.markdown, 'Nicht konstruierbar.')
  })
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await server.close()
}
if (!process.exitCode) console.log(`AI construct: ${passed} checks passed`)
