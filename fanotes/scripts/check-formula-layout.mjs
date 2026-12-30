// The parts and signs of a formula told by their strokes (src/lib/inkFormulaLayout.ts), on strokes that were taken for something else.
//   node scripts/check-formula-layout.mjs [another src/lib/inkFormulaLayout.ts]
// Fail-before: on origin/main of 2026-12-30 the first five fail; the last one is about a first draft of these rules.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-formula-layout-'))
const outfile = path.join(folder, 'layout.mjs')
await build({ entryPoints: [path.resolve(process.argv[2] ?? path.join(appRoot, 'src', 'lib', 'inkFormulaLayout.ts'))], bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], outfile, logLevel: 'error' })
const { formulaParts, inkSigns, raisedGroups } = await import(pathToFileURL(outfile).href)

let failed = 0
const check = (name, run) => {
  try {
    run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}: ${error.message.split('\n').slice(0, 6).join(' ')}`)
  }
}
const inkOf = (...texts) => {
  const paths = texts.map((text) => text.split(' ').map((point) => { const [x, y] = point.split(',').map(Number); return { x, y } }))
  const span = (values) => [Math.min(...values), Math.max(...values)]
  const boxes = paths.map((path) => { const [[left, right], [top, bottom]] = [span(path.map(({ x }) => x)), span(path.map(({ y }) => y))]; return { left, right, top, bottom } })
  return [paths, boxes, paths.map((_, at) => at)]
}
/** Strokes of the writers of the bench (UJI Pen Characters v2). */
const SHAPES = {
  // `(g+2)²` without its first bracket: the arch of the g and the bar of the plus.
  g: inkOf(
    '109,504 108,504 106,504 101,504 98,505 97,506 96,506 95,507 95,508 95,509 95,509 96,510 99,510 102,509 104,508 108,506 108,506 109,509 109,512 109,514 109,519 108,523 106,527 103,530 101,531 99,532 98,532 96,532 93,531 92,530 91,529 91,528 91,526',
    '113,509 127,509',
    '120,502 119,516',
    '129,501 128,500 129,500 131,499 134,498 137,498 138,498 139,498 140,498 140,499 140,500 138,502 131,510 131,511 130,513 130,514 130,515 131,516 132,517 133,518 137,518 139,518 141,518 143,517 145,516',
    '148,499 149,498 149,498 151,499 153,500 155,502 156,505 157,509 157,510 157,514 156,515 156,518 155,520',
  ),
  // A root with its long roof in one stroke, and an exponent inside it that stands high.
  root: inkOf(
    '246,653 246,654 246,654 247,652 247,645 248,638 248,636 247,636 245,643 242,648 241,650',
    '329,630 329,629 330,628 331,628 332,627 333,627 334,627 334,627 335,628 335,628 335,629 335,630 334,632 333,634 330,637 330,638 330,638 330,639 331,639 332,639 336,639 339,639 339,638',
    '359,639 360,638 362,636 364,635 365,635 366,635 368,635 368,635 369,636 369,637 368,638 367,641 364,644 359,650 358,651 357,652 357,653 357,654 358,654 359,654 361,654 376,655 377,655 378,655 378,654 378,654',
    '231,647 231,647 231,646 232,646 232,646 232,646 233,646 233,646 233,646 233,647 233,648 234,649 234,651 234,652 235,653 235,655 236,656 236,652 236,648 237,643 237,639 238,635 238,631 239,627 239,622 260,622 282,622 304,622 326,622 347,622 368,621 390,622 412,621',
  ),
  // A 5 whose bar is a stroke of its own.
  five: inkOf(
    '116,522 116,521 115,521 115,521 115,520 114,521 114,521 114,522 115,521 115,522 116,524 118,528 118,532 118,534 118,537 117,538 116,539 115,539 114,539 112,538 111,536 110,534 110,532',
    '112,524 112,524 114,523 116,523 121,520 126,517 128,516 129,515',
    '217,524 217,523 218,523 219,521 221,520 222,519 223,520 222,522 220,526 218,530 218,530 218,531 219,531 221,530 222,530 223,530 224,530 224,531 224,532 224,534 224,535 223,536 222,537 221,538 220,539 219,539 218,539 217,539 216,538 215,538 215,537 215,535 215,535 215,535 216,536 217,536',
  ),
  // A 5 and a flat n.
  n: inkOf(
    '116,456 116,455 115,456 113,460 111,464 110,466 110,468 111,468 111,469 113,469 122,467 128,467 130,467 131,468 132,468 132,469 131,471 130,473 127,475 124,477 121,479 118,479 116,479 114,477',
    '139,468 138,467 138,468 138,476 138,480 138,481 139,481 139,480 141,476 142,473 144,471 147,468 148,467 149,467 149,467 150,468 150,473 151,476 153,479 154,480 155,480 159,481 162,480',
  ),
  // `b: v + 3`: the two dots of the colon are short flat strokes over each other.
  colon: inkOf(
    '779,379 778,378 776,377 774,377 772,377 770,377 768,379 767,381 768,384 769,386 772,387 775,388 778,387 780,386 782,384 782,381 782,379 781,381 781,384 782,386 784,387 785,389 788,388 790,387',
    '804,366 804,365 803,365 803,365 802,366 801,375 801,380 801,385 802,388 802,390 803,391 804,391 805,392 806,391 809,390 811,388 812,387 812,385 812,384 811,383 810,382 808,381 806,380 801,380 796,381 794,382 792,383',
    '834,378 833,380 834,383 835,385 837,388 838,389 840,389 842,388 843,386 842,382 841,378 843,377 847,378',
    '862,381 872,381',
    '867,376 867,387',
    '887,370 887,370 887,369 890,367 892,367 894,368 896,369 897,370 897,371 897,372 895,374 892,376 891,377 896,377 898,378 900,379 902,381 903,382 903,384 902,386 901,387 898,388 896,388 893,389 890,389 887,388 886,387 886,387',
    '814.71,378.56 814.9,377.82 816.51,377.94 817.63,377.46 817.27,376.99 816.2,376.91 815.76,377.03 815.75,377.39',
    '813.34,386.59 814.21,387.14 814.58,387.06 814.23,386.66 813.85,386.59 813.87,387.02 814.72,387.26 816.45,386.47',
  ),
  // `16-4(c²-2A)`: the first minus stands high behind the 6.
  six: inkOf(
    '242,610 242,610 242,610 243,610 250,600 250,607 251,610 252,614 250,614 248,614 246,614 253,613 257,613 258,613 259,613 259,613',
    '267,599 263,602 262,604 261,606 261,609 261,611 262,612 263,612 264,613 266,613 268,613 269,612 270,611 270,609 269,608 268,608 264,610 264,611',
    '272,603 272,604 275,603 279,602 283,602 284,602 284,602 284,602',
    '292,598 290,598 289,599 288,601 287,604 288,605 288,605 290,606 291,606 293,606 295,606 298,604 300,602 300,601 301,599 300,600 299,603 299,607 299,615 299,614 300,613',
    '311,596 310,596 306,601 304,603 304,605 304,606 304,608 304,609 305,611 307,612 308,613 311,613',
    '317,604 317,604 317,604 318,602 320,602 322,602 322,602 322,602 321,602 319,603 317,604 315,605 314,607 313,608 313,610 313,612 314,613 315,614 316,615 318,614 320,613 323,611 324,610',
    '328,596 327,596 327,596 327,595 327,595 328,594 330,593 331,593 332,594 332,594 333,595 333,596 333,597 329,599 329,600 329,600 330,601 330,601 331,601 332,601 334,601 335,601 336,600 336,600',
    '339,602 339,602 338,602 338,603 339,602 342,603 349,604 352,603 352,604',
    '354,604 353,604 353,604 353,603 353,603 354,602 358,601 359,601 360,601 361,602 362,603 363,605 363,605 357,610 357,611 357,611 357,612 358,612 359,613 361,613 364,613 365,612 367,611 368,611',
    '372,611 371,612 371,614 372,612 378,600 379,602 380,609 381,615',
    '376,611 378,611 381,611 383,611',
  ),
}

/** `size` is the height of a digit in the row the strokes are from. */
const parts = ([paths, boxes, all], size) => formulaParts(paths, boxes, all, size).map((part) => part.kind)
const signs = ([paths, boxes, all], size) => inkSigns(paths, boxes, all, size, true).map((sign) => sign.char)
const exponents = ([, boxes, all], size) => raisedGroups(boxes, all, size)

check('the arch of a g before a plus is no root', () => assert.deepEqual(parts(SHAPES.g, 21.3), []))
check('a root with a long roof is no fraction bar', () => assert.deepEqual(parts(SHAPES.root, 18), ['root']))
check('the bar of a 5 is no exponent', () => assert.deepEqual(exponents(SHAPES.five, 19), []))
check('a flat n is no minus', () => assert.deepEqual(signs(SHAPES.n, 24), []))
check('a colon is no equals sign', () => assert.deepEqual(signs(SHAPES.colon, 14.09), ['+']))
check('a minus that stands high behind a 6 is one', () => assert.deepEqual(signs(SHAPES.six, 16), ['-', '-']))

fs.rmSync(folder, { recursive: true, force: true })
console.log(failed ? `${failed} FAILED` : 'all passed')
process.exit(failed ? 1 : 0)
