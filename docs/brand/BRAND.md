# FaNotes mark

The FaNotes logo is a **handwritten f whose crossbar is a highlighter stroke**: blue fountain-pen ink
over a stroke of yellow marker, on a paper tile. It says what the app is for: writing by hand,
marking what matters, and learning from your own notes.

![The FaNotes icon on every surface](applied.png)

On a real launcher (Android 15 emulator, Pixel launcher):

![FaNotes in the Pixel app drawer](launcher-emulator.png)

Every copy of the mark comes from one source. Edit [`mark.py`](mark.py) (geometry and colours),
then regenerate:

```sh
python3 docs/brand/gen.py      # SVG masters, Android vectors, desktop/web/site SVGs, boot logo
python3 docs/brand/export.py   # PNG/ICO exports, Play icon and feature graphic, applied.png
python3 docs/brand/concepts.py # concept sheets (only when the concepts change)
```

`export.py` and `concepts.py` need Chromium and ImageMagick (`magick`). The site's share image
(`fanotes-site/public/assets/og/fanotes-og.png`) embeds the logo and is rendered by
`fanotes-site/scripts/generate-seo-images.mjs`.

## Why this mark

Four directions were drawn and compared at 512, 48, 24 and 16 px on light and dark grounds, in
colour and in one colour ([overview](concepts.png)):

| | Concept | Verdict |
| --- | --- | --- |
| A | **Register**: an F built from a page spine and two subject tabs ([sheet](concept-a-register.png)) | Strong at 16 px, but in one colour it is just a block F, and it looks like a design tool, not a notes app. |
| B | **Nib**: a fountain-pen nib with a highlighter cap ([sheet](concept-b-nib.png)) | Clean, but the nib is the stock symbol of every writing app. Nothing about it says FaNotes. |
| C | **Ink f**: a handwritten f, its crossbar a highlighter stroke ([sheet](concept-c-ink-f.png)) | **Chosen.** |
| D | **Spread**: a PDF page with a blank side page for handwriting ([sheet](concept-d-spread.png)) | The most literal FaNotes feature, but it falls apart below 48 px, and in one colour it becomes two rectangles. |

C wins because:

- **It is ours.** It is the initial of the name, written the way students write in FaNotes: one
  pressure-sensitive pen stroke, with the marker swipe they use on PDFs and notes. It is not a
  notebook, a pencil or a nib.
- **It survives every size.** The diagonal stem and the bar are two big shapes, so it reads at
  16 px. At 32 px and below the exports draw the f slightly larger and heavier (`export.py`,
  `small()`).
- **It works in one colour.** The bar and the f merge into a clean ƒ silhouette for the Android
  themed icon, the notification icon and a monochrome favicon. No detail depends on colour.
- **It is clearly not Kanti+.** Kanti+ ([its brand](../../android/companion/docs/brand/BRAND.md)) is a
  geometric white K+ on a dark navy tile. FaNotes is a calligraphic blue f on a light paper tile.
  They differ in letter, stroke style, ground and value, and they still look related because they
  share a warm, flat, rounded style (see the bottom row of [concepts.png](concepts.png)).
- **It is an upgrade.** The previous icon ([previous-icon.svg](previous-icon.svg)) was a
  purple-to-teal notebook with a pencil, with a drop shadow and a gradient. It was generic, it
  turned to mush at 16 px, and its purple matched nothing else in the product. The new mark uses
  the colours the app and website already use (paper, ink, accent blue, marker yellow).

![Concepts](concepts.png)

## Palette

| Token | Hex | Use |
| --- | --- | --- |
| Paper | `#F7F5F0` | Tile and adaptive-icon background, splash background (light). The site's `--paper`. |
| Ink blue | `#1D5B87` | The f. Fountain-pen blue, the darker sibling of the app accent `#2A6F97`. |
| Marker | `#F6CF3E` | The highlighter crossbar. |
| Ink | `#1B1F27` | One-colour mark on light grounds, wordmark. The site's `--ink`. |
| Night | `#191919` | Splash background in dark mode (the f then sits on a paper disc). |

Contrast: ink blue on paper 6.6:1, ink blue on marker 4.8:1, the paper tile on a dark ground 14.8:1.
On white the paper tile almost disappears (1.09:1). That is intended: the f carries the mark on
light grounds, and the tile only frames it.

The **wordmark** is "FaNotes" in Newsreader SemiBold (the website's serif), in ink. Set it next to
the tile at a gap of half the tile width, never inside the tile.

## Geometry and clear space

- Grid: the 108 x 108 Android adaptive-icon canvas. The f is a filled outline around three cubic
  Beziers with a pen width that tapers from 12.6 units in the stem to 6.4 units at the hooks. The
  bar is a parallelogram with chisel-cut ends, drawn behind the stem.
- **Adaptive icon:** the mark is scaled to 0.86 and stays inside the 66 dp safe circle (radius
  32.3 of 33), so circle, squircle and rounded-square masks all keep the whole mark.
- **Rounded tile** (desktop, web, website): the visible 72-unit square of the grid with a 22.5 %
  corner radius and the mark at 0.96.
- **Clear space:** keep at least **25 % of the tile width** free around the tile (for the bare
  mark, the height of its crossbar). Nothing else goes inside the tile.
- **Minimum size:** 16 px for the tile and 12 px for the bare one-colour mark.

## Where it is used

| Surface | Files |
| --- | --- |
| Android launcher | `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml` (paper background, `drawable/ic_launcher_foreground.xml`, `drawable/ic_launcher_monochrome.xml` for themed icons). Legacy PNGs `mipmap-{m,h,xh,xxh,xxxh}dpi/ic_launcher.png` (48 to 192 px). |
| Android splash (12+) | `values/themes.xml`, `values-night/themes.xml`: `windowSplashScreenBackground`, `windowSplashScreenAnimatedIcon`, and in dark mode `windowSplashScreenIconBackgroundColor`. |
| Android notifications | `drawable/ic_stat_pen.xml`: the white f silhouette. It keeps its old name so the Kotlin call sites do not change. |
| Electron, Windows | `fanotes/build/icon.ico` (16, 20, 24, 32, 40, 48, 64, 128 and 256 px). |
| Electron, Linux | `fanotes/build/icons/NxN.png` (16 to 512 px; `linux.icon` in `fanotes/package.json`), `fanotes/build/icon.png` (window icon in development), `fanotes/packaging/fanotes.svg` (Arch package, hicolor scalable). |
| Web app / PWA | `fanotes/public/fanotes-app.svg`, `fanotes/public/icons/` (192, 512, maskable 512, apple-touch), `fanotes/public/favicon.ico`, the manifests, and the boot-screen logo inlined in `fanotes/index.html`. |
| Website | `fanotes-site/public/assets/fanotes.svg` (header logo and SVG favicon), `favicon.ico` (also the `/favicon.ico` redirect target), `apple-touch-icon.png`, `fanotes-logo-512.png` (JSON-LD logo), `og/fanotes-og.png`. |
| README | `docs/brand/fanotes-icon.svg` |
| Google Play | [`play/fanotes/`](play/fanotes/README.md) |

Masters in this folder: `fanotes-icon.svg` (rounded tile), `fanotes-icon-square.svg` (full bleed),
`fanotes-adaptive.svg` (108 grid, adaptive scale), `fanotes-mark.svg` (mark only, transparent) and
`fanotes-mono.svg` (one colour).

## Do

- Use the generated files. Regenerate them from `mark.py` and don't edit the outputs by hand.
- Put the tile on any ground. On light grounds the bare f on paper is fine, as in the site header.
- Use the one-colour mark (`fanotes-mono.svg`) in a single ink colour, or white on dark, where only
  one colour is possible (themed icons, notifications, embossing, a fax-quality print).

## Don't

- Don't recolour the f or the bar (for example a purple f or a green bar). Don't add gradients,
  shadows inside the tile, outlines or a 3D effect.
- Don't redraw the f in a font. Its shape is the pen stroke from `mark.py`.
- Don't rotate, skew or stretch the mark, and don't move the bar off the stem.
- Don't put the mark on the Kanti+ navy, and don't combine it with the K+.
- Don't place text, badges or a beta ribbon inside the tile.
- Don't use the old notebook-and-pencil icon ([previous-icon.svg](previous-icon.svg)) anywhere new.
