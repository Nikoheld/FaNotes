#!/usr/bin/env python3
"""Raw multi-touch events for a two-finger pinch (zoom in, then out) on an emulator touchscreen.

`adb shell input` has no multi-touch, so bench.sh writes these `struct input_event` records (64-bit layout:
16 bytes of time the kernel fills, u16 type, u16 code, s32 value) to /dev/input/eventN, one step per frame.
Writes pinch.bin and prints the byte size of one step (every step has the same size).
Usage: make_pinch.py OUT_DIR SCREEN_W SCREEN_H [STEPS]
"""
import os, struct, sys

EV_SYN, EV_ABS = 0, 3
SYN_REPORT = 0
ABS_MT_SLOT, ABS_MT_TRACKING_ID, ABS_MT_POSITION_X, ABS_MT_POSITION_Y = 0x2F, 0x39, 0x35, 0x36
ABS_MT_TOUCH_MAJOR, ABS_MT_TOOL_TYPE, ABS_MT_PRESSURE = 0x30, 0x37, 0x3A
RANGE = 32767


def ev(kind, code, value):
    return struct.pack("<qqHHi", 0, 0, kind, code, value)


def main():
    out, width, height = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    steps = int(sys.argv[4]) if len(sys.argv) > 4 else 40
    cx, cy = width / 2, height / 2

    def pos(x, y):
        return int(x / width * RANGE), int(y / height * RANGE)

    frames = []
    # Spread from 200 px to 900 px apart and back: zoom in ~4.5x, then out again.
    spreads = [200 + 700 * i / (steps - 1) for i in range(steps)] + [900 - 700 * i / (steps - 1) for i in range(steps)]
    for n, spread in enumerate(spreads):
        rec = b""
        for slot, sign in ((0, -1), (1, 1)):
            x, y = pos(cx, cy + sign * spread / 2)
            rec += ev(EV_ABS, ABS_MT_SLOT, slot)
            # The tracking id is (re)sent every step so all steps have one size; the kernel ignores repeats.
            rec += ev(EV_ABS, ABS_MT_TRACKING_ID, 100 + slot)
            rec += ev(EV_ABS, ABS_MT_POSITION_X, x)
            rec += ev(EV_ABS, ABS_MT_POSITION_Y, y)
            # A contact without pressure reads as hovering on a device that reports pressure.
            rec += ev(EV_ABS, ABS_MT_TOOL_TYPE, 0)
            rec += ev(EV_ABS, ABS_MT_TOUCH_MAJOR, 40)
            rec += ev(EV_ABS, ABS_MT_PRESSURE, 600)
        rec += ev(EV_SYN, SYN_REPORT, 0)
        frames.append(rec)
    up = b""
    for slot in (0, 1):
        up += ev(EV_ABS, ABS_MT_SLOT, slot) + ev(EV_ABS, ABS_MT_TRACKING_ID, -1)
    up += ev(EV_SYN, SYN_REPORT, 0)
    size = len(frames[0])
    with open(os.path.join(out, "pinch.bin"), "wb") as f:
        f.write(b"".join(frames))
    with open(os.path.join(out, "pinch-up.bin"), "wb") as f:
        f.write(up)
    print(size, len(frames))


if __name__ == "__main__":
    main()
