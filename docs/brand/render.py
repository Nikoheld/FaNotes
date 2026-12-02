"""Small Chromium-headless and ImageMagick helpers shared by the FaNotes brand scripts."""
import pathlib
import subprocess
import tempfile


def shoot(html, width, height, out, transparent=False):
    """Render an HTML string to a PNG of exactly width x height CSS px."""
    with tempfile.TemporaryDirectory() as tmp:
        page = pathlib.Path(tmp) / "page.html"
        page.write_text(html)
        args = ["chromium", "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars",
                "--allow-file-access-from-files", "--force-device-scale-factor=1", "--virtual-time-budget=4000",
                f"--window-size={width},{height}", f"--screenshot={out}", f"file://{page}"]
        if transparent:
            args.insert(4, "--default-background-color=00000000")
        subprocess.run(args, check=True, capture_output=True, timeout=180)


def quantize(path, colors):
    """Shrink a documentation PNG (palette PNG, no alpha)."""
    subprocess.run(["magick", str(path), "-alpha", "off", "-dither", "None", "-colors", str(colors), f"PNG8:{path}"], check=True)


def magick(*args):
    subprocess.run(["magick", *map(str, args)], check=True)
