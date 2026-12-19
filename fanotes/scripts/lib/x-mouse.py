#!/usr/bin/env python3
"""Real pointer and keyboard input on the X display in $DISPLAY (libXtst), for what CDP input cannot do: a drag that leaves
the window is the system's own drag and drop. Reads one command per line: `move x y`, `down`, `up`, `sleep ms`."""
import ctypes
import sys
import time

x11 = ctypes.CDLL('libX11.so.6')
xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
for call in (x11.XFlush, x11.XCloseDisplay):
    call.argtypes = [ctypes.c_void_p]
x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
display = x11.XOpenDisplay(None)
if not display:
    sys.exit('no X display')
for line in sys.stdin:
    word, *values = line.split() or ['']
    if word == 'move':
        xtst.XTestFakeMotionEvent(display, -1, int(values[0]), int(values[1]), 0)
    elif word in ('down', 'up'):
        xtst.XTestFakeButtonEvent(display, 1, word == 'down', 0)
    elif word == 'sleep':
        time.sleep(int(values[0]) / 1000)
    x11.XSync(display, 0)
x11.XCloseDisplay(display)
