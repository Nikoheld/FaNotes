# Tablet and pen models: values and sources

The 3D models of "Stift- und Tablett-Tasten" are built from `src/lib/tabletCatalog.ts`; there are no meshes, pictures or
logos of the makers in the app. This table says where the values come from. Sizes are the makers' data; places of keys,
rings and marks are measured on their product pictures or on the layouts of libwacom (`data/layouts`), to about 1 mm.
What stands under "Estimated" was not found and is a guess. Colours are taken from the pictures by eye.

All values in millimetres. The offset of the active area is from the middle of the body, x right and y down.

## Tablets

| Model | Body (w x h x thickness) | Corner | Active area (offset) | Keys | Ring, dial, strip | Stand | Source | Estimated |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wacom Intuos S | 200 x 160 x 8.8 | 8 | 152 x 95 (0, 18.4) | 4 | - | - | wacom.com product page, product picture | corner radius, dot pitch |
| Wacom Intuos M | 264 x 200 x 8.8 | 8 | 216 x 135 (0, 21) | 4 | - | - | wacom.com product page, product picture | offset of the area, place of the keys (scaled from the S) |
| Wacom Intuos Pro S | 269 x 170 x 8.5 | 9 | 160 x 100 (-4, 0) | 6 | touch ring with button | - | wacom.com product page (2017 series), libwacom layout | offset of the area |
| Wacom Intuos Pro M | 338 x 219 x 8 | 10 | 224 x 148 (-4, 0) | 8 | touch ring with button | - | wacom.com product page (2017 series), libwacom layout, product picture | edge radius |
| Wacom Intuos Pro L | 430 x 287 x 8 | 10 | 311 x 216 (-4, 0) | 8 | touch ring with button | - | wacom.com product page (2017 series), libwacom layout | edge radius |
| Wacom Intuos Pro M (2025) | 291 x 206 x 6 | 5 | 263 x 148 (0, 18) | 10 | 2 dials | - | wacom.com product page, libwacom layout, product picture | height at the front, offset of the area |
| Wacom One by Wacom S | 210 x 146 x 8.7 | 6 | 152 x 95 (0, 6) | - | - | - | wacom.com product page (archived 2020/21) | offset of the area, corner radius |
| Wacom One by Wacom M | 277 x 189 x 8.7 | 6 | 216 x 135 (0, 8) | - | - | - | wacom.com product page (archived 2020/21) | offset of the area, corner radius |
| Wacom ExpressKey Remote | 52 x 135 x 10 | 14 | - | 17 | touch ring with button | - | wacom.com product page, libwacom layout, product picture | height of the lowest keys |
| Wacom Cintiq 16 | 422 x 285 x 24.5 | 14 | 344 x 194 (0, -7.5) | - | - | legs, 19° | wacom.com product page (archived 2020/21), product picture | place of the legs |
| Wacom Cintiq 22 | 570 x 359 x 40 | 17 | 476 x 268 (0, -4) | - | - | bar, 22° | wacom.com product page (archived 2020/21), product picture | corner radius, size of the bar, place of the loop |
| Wacom Cintiq Pro 16 | 410 x 266 x 22 | 5 | 344 x 194 (0, -6) | 8 | - | legs, 20° | wacom.com product page (DTH-167), libwacom layout | place of the keys along the side edges, offset of the area |
| Wacom Cintiq Pro 24 | 677 x 394 x 47 | 6 | 522 x 294 (0, -8) | - | - | legs, 20° | wacom.com product page (archived 2020/21) | offset of the area |
| Wacom Cintiq Pro 27 | 638 x 379 x 31 | 7 | 596 x 335 (0, 0) | 8 | - | bar, 20° | wacom.com product page, libwacom layout | place of the keys along the side edges |
| Wacom MobileStudio Pro 13 | 367 x 229 x 16 | 9 | 294 x 165 (17, 0) | 6 | touch ring with button | - | wacom.com product page (archived 2020/21), libwacom layout, product picture | offset of the area |
| Wacom MobileStudio Pro 16 | 418 x 262 x 21 | 9 | 346 x 194 (16, 0) | 8 | touch ring with button | - | wacom.com product page (archived 2020/21), libwacom layout, product picture | offset of the area |
| Wacom One 13 (Display) | 357 x 225 x 14.6 | 14 | 294 x 166 (0, -6) | - | - | legs, 19° | wacom.com product page (archived 2020/21) (DTC-133), product picture | offset of the area, loop |
| Wacom Movink 13 | 319.5 x 205.2 x 5.5 | 5 | 294 x 165 (0, -5) | 2 | - | - | wacom.com product page, libwacom layout | offset of the area; the third key on the side edge is not shown |
| XP-Pen Deco 01 V2 | 351 x 217 x 8 | 9 | 254 x 158.8 (24, 0) | 8 | - | - | xp-pen.com product page, libwacom layout | offset of the area, column of the keys |
| XP-Pen Deco Pro M | 399.7 x 227 x 9 | 4 | 279.4 x 157.2 (30.5, 0) | 8 | dial with button | - | xp-pen.com product page, product picture | the raised key strip is drawn flat (up to 16.5 mm) |
| XP-Pen Deco Pro S | 350.8 x 199.5 x 9 | 4 | 230.9 x 129.9 (27, 0) | 8 | dial with button | - | xp-pen.com product page | key block scaled from the M |
| XP-Pen Deco mini7 | 260.2 x 162.2 x 9.3 | 14 | 177.8 x 111.1 (19.8, 0) | 8 | - | - | xp-pen.com product page, product picture | - |
| XP-Pen Artist 12 (2. Gen) | 346.2 x 209 x 12 | 11 | 263.2 x 148.1 (11, 0) | 8 | - | - | xp-pen.com product page, product picture | offset of the area |
| XP-Pen Artist Pro 16 | 443.3 x 256.5 x 9 | 2.5 | 344 x 194 (18, 0) | 8 | dial | - | xp-pen.com product page, product picture | - |
| XP-Pen Artist 22R Pro | 570 x 334.8 x 24 | 7 | 476.1 x 267.8 (0, -4) | 20 | 2 dials | bar, 20° | xp-pen.com product page (22R Pro), product picture | thickness without the stand, tilt |
| Huion Inspiroy H640P | 260 x 147.7 x 8 | 12 | 160 x 100 (20, 0) | 6 | - | - | huion.com product page, product picture | offset of the area |
| Huion Inspiroy H950P | 320.8 x 188.8 x 8 | 13 | 221 x 138 (21, -1) | 8 | - | - | huion.com product page, libwacom layout, product picture | - |
| Huion Inspiroy 2 M (H951P) | 306 x 180 x 9 | 6 | 221 x 138 (22, 0) | 11 | scroll wheel | - | huion.com product page, product picture | - |
| Huion Inspiroy Dial (Q620M) | 375.5 x 220.4 x 8 | 10 | 266.7 x 166.7 (25.3, 0) | 8 | dial with button | - | huion.com product page and manual, product picture | - |
| Huion Kamvas 13 | 366.5 x 217.4 x 11.8 | 11 | 293.8 x 165.2 (9, -1.5) | 8 | - | - | huion.com product page, product picture | offset of the area |
| Huion Kamvas 16 (2021) | 423.5 x 253 x 12 | 11 | 344.2 x 193.6 (9.8, -1.5) | 10 | - | - | huion.com product page, product picture | - |
| Huion Kamvas Pro 16 | 437.8 x 251.2 x 11.5 | 7 | 344.2 x 193.6 (11, 0) | 6 | touch strip | - | huion.com product page, product picture | size of the two switches beside the keys |
| Huion Kamvas Pro 22 (GT-221) | 589 x 344 x 21 | 9 | 476.6 x 268.1 (0, 0) | 20 | 2 touch strips | bar, 20° | huion.com product page (GT-221), product picture | tilt |
| Gaomon S620 | 211 x 174 x 8 | 8 | 165.1 x 101.6 (0, 16) | 4 | - | - | gaomon.net and user manual, product picture | inset surface |
| Gaomon M10K Pro | 360 x 240 x 10.5 | 6 | 255 x 159.8 (18, 0) | 10 | touch ring with button | - | gaomon.net and user manual, product picture | offset of the area |
| Gaomon PD1161 (Display) | 361.6 x 200 x 13 | 13 | 256.3 x 144.2 (15.4, 2) | 8 | - | - | gaomon.net and user manual, product picture | - |
| Microsoft Surface Pro / Laptop Studio | 287 x 209 x 9.3 | 8 | 274 x 183 (0, 0) | - | - | kickstand, 18° | - | everything; one shape for a whole family |
| Lenovo Yoga / ThinkPad X1 (Active Pen) | 314 x 223 x 15.5 | 9 | 301.6 x 188.5 (0, -6) | - | - | - | - | everything; one shape for a whole family |
| Dell XPS 2-in-1 / Latitude (Active Pen) | 292.5 x 201.2 x 7.4 | 8 | 274 x 183 (0, 0) | - | - | - | - | everything; one shape for a whole family |
| Samsung Galaxy Book (S Pen) | 302 x 202 x 13 | 9 | 294 x 165.6 (0, -8) | - | - | - | - | everything |
| (generic) Touch-Display mit Stift (Apple-Stil) | 248.6 x 179.5 x 7 | 17 | 227 x 157.8 (0, 0) | - | - | - | - | everything |
| (generic) Beliebiges Tablett (8 Tasten, Ring) | 330 x 210 x 8 | 9 | 240 x 150 (14, 0) | 8 | touch ring with button | - | - | made up, no real device |

Not modelled: USB port and cable (their place is not in the sources for most models), rubber feet (never in view), the
printed names.

## Pens

| Model | Length | Thickest | Buttons (middle, from the tip) | Eraser | Length and thickness from | Outline from | Estimated |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Wacom Pro Pen 2 | 157 | 15 | 36.4, 49 | yes | wacom.com product page | picture | - |
| Wacom Pro Pen 3 | 160 | 12.6 | 34.4, 44.8, 55.2 | no | maker and dealer data sheet (160 x 8.4 mm) | picture | grip sleeve |
| Wacom Pro Pen slim | 154 | 10.6 | 38.5, 50.8 | no | - | picture | length and outline |
| Wacom Wacom Pen (Intuos, One) | 148 | 12.6 | 40, 59.2 | no | - | picture (LP-1100K, CP-913) | length |
| XP-Pen X3 Smart-Chip Stift | 162 | 14.6 | 44.6, 58.3 | yes | - | picture (X3 Elite Plus) | length |
| Huion PW517 | 156 | 13.8 | 42.1, 56.2 | no | - | picture | length; it has no eraser |
| Gaomon Gaomon-Stift (AP50 / PH50) | 158 | 13.2 | 47.4, 63.2 | no | - | picture (AP32, AP50) | length |
| Microsoft Surface Pen / Slim Pen | 136.8 | 11.3 x 6.3 | 41 | yes | - | - | everything (after the Slim Pen 2) |
| Lenovo Active Pen / Precision Pen | 150 | 9.6 | 40.5 | yes | psref.lenovo.com, 150 x 9.65 mm (Precision Pen 2) | - | place of the button |
| Dell Premium Active Pen | 155 | 9.8 | 38.8, 52.7 | yes | Dell data sheet, 155 x 9.8 mm (PN7522W) | - | place of the buttons |
| Samsung S Pen (Windows) | 140 | 8.8 x 7.6 | 46.2 | no | - | - | everything |
| (generic) Stift ohne Tasten (Apple-Stil) | 166 | 8.9 | - | no | - | - | everything |
| (generic) Beliebiger Stift (2 Tasten + Radierer) | 154 | 13.6 | 41.6, 55.4 | yes | - | - | made up, no real device |

## Changes of the layout and saved bindings

Bindings are saved under the id of the model and of the key (`express-N`, `ring-up` ...). Ids are never reused or
renumbered: a model that gains keys gets the next numbers, wherever they sit. A binding of a key that a model no longer
shows stays in the list of the dialog and keeps working. A model that got its own entry later names its former one in
`splitFrom` and starts with the bindings saved there. `scripts/check-pen-bindings.mjs` holds the first list of ids and
measures that every key lies on the body and covers no other.

| Model | Before | Now |
| --- | --- | --- |
| Intuos S, Intuos M, Gaomon S620 | 4 keys on the left | 4 keys at the top |
| Cintiq Pro 16 | 8 keys on the front, ring | 8 keys on the side edges, no ring |
| Cintiq Pro 24 | 8 keys, ring | none on the tablet (it ships with the ExpressKey Remote) |
| MobileStudio Pro 13 and 16 | dial | touch ring with button |
| Deco Pro S | 6 keys | 8 keys |
| Artist 12 | 6 keys | 8 keys |
| Artist 22 (now "22R Pro") | 16 keys, 1 dial | 20 keys, 2 dials |
| Kamvas 13 | 6 keys | 8 keys |
| Kamvas Pro 16 | 8 keys | 6 keys, touch strip |
| Kamvas 22 (now "Pro 22 (GT-221)") | 10 keys | 20 keys, 2 touch strips |
| M10K Pro | 10 keys | 10 keys, touch ring with button |
| PW517 | eraser | no eraser |

Added: Intuos Pro M (2025), Cintiq Pro 27, Movink 13, Kamvas 16 (2021), Inspiroy 2 M, Deco mini7.
