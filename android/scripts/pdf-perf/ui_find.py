#!/usr/bin/env python3
"""Reads a uiautomator dump on stdin; prints "x y" of the centre of the first node whose text or
content description contains argv[1] (case-insensitive). Exit 1 when there is none."""
import re, sys
import xml.etree.ElementTree as ET

label = sys.argv[1].lower()
data = sys.stdin.read()
start = data.find("<?xml")
if start < 0:
    sys.exit(1)
root = ET.fromstring(data[start:data.rfind(">") + 1])
for node in root.iter("node"):
    text = (node.get("text") or "") + " " + (node.get("content-desc") or "")
    if label in text.lower():
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds") or "")
        if not m:
            continue
        x1, y1, x2, y2 = map(int, m.groups())
        if x2 <= x1 or y2 <= y1:
            continue
        print((x1 + x2) // 2, (y1 + y2) // 2)
        sys.exit(0)
sys.exit(1)
