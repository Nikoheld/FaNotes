"""Real key presses on the app's X display (XTest), for keys a browser protocol cannot press: dead keys and the
characters they make. Usage: x-keys.py <keysym name>...   Layout: Swiss German, set with setxkbmap."""
import ctypes
import subprocess
import sys
import time

subprocess.run(['setxkbmap', '-layout', 'ch', '-variant', 'de'], check=True)
x11 = ctypes.CDLL('libX11.so.6')
xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XStringToKeysym.restype = ctypes.c_ulong
display = ctypes.c_void_p(x11.XOpenDisplay(None))
if not display:
    sys.exit('no display')
# No window manager: the window under the pointer gets the keys.
xtst.XTestFakeMotionEvent(display, -1, 400, 300, ctypes.c_ulong(0))
x11.XSetInputFocus(display, ctypes.c_ulong(1), 1, ctypes.c_ulong(0))
x11.XSync(display, 0)
time.sleep(0.2)
for name in sys.argv[1:]:
    keysym = x11.XStringToKeysym(name.encode())
    code = x11.XKeysymToKeycode(display, ctypes.c_ulong(keysym))
    if not code:
        sys.exit(f'no key for {name}')
    for down in (1, 0):
        xtst.XTestFakeKeyEvent(display, code, down, ctypes.c_ulong(0))
        x11.XSync(display, 0)
        time.sleep(0.05)
