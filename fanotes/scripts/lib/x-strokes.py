"""Real pointer strokes on the app's X display (XTest). A browser protocol hands its events to the window directly; only these
go the way of a pen or mouse, through the main process. Reads a JSON plan from stdin:
{"steps": 150, "stepMs": 8, "gapMs": 1200, "seconds": 40, "width": 300, "starts": [[x, y], ...]}   (screen coordinates)
Every stroke is a wave `width` wide. Prints one JSON line per stroke when it ends: its number and how long it took."""
import ctypes
import json
import math
import sys
import time

plan = json.load(sys.stdin)
x11 = ctypes.CDLL('libX11.so.6')
xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(x11.XOpenDisplay(None))
if not display:
    sys.exit('no display')


def move(x, y):
    xtst.XTestFakeMotionEvent(display, -1, int(x), int(y), ctypes.c_ulong(0))
    x11.XSync(display, 0)


def button(down):
    xtst.XTestFakeButtonEvent(display, 1, down, ctypes.c_ulong(0))
    x11.XSync(display, 0)


step = plan['stepMs'] / 1000
end = time.monotonic() + plan['seconds']
number = 0
while time.monotonic() < end:
    left, top = plan['starts'][number % len(plan['starts'])]
    move(left, top)
    time.sleep(0.03)
    started = time.monotonic()
    button(1)
    for index in range(1, plan['steps'] + 1):
        # By the clock, not by sleeping the same time again: a late step does not delay the others.
        time.sleep(max(0, started + index * step - time.monotonic()))
        move(left + index * plan['width'] / plan['steps'], top + 16 * math.sin(index / 9) + (index % 2))
    button(0)
    print(json.dumps({'stroke': number, 'ms': round((time.monotonic() - started) * 1000)}), flush=True)
    number += 1
    time.sleep(plan['gapMs'] / 1000)
