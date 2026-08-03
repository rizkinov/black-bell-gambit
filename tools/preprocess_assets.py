#!/usr/bin/env python3
"""Normalize Black Bell source art into runtime-ready sprite assets.

Per `build-hybrid-game-assets`: normalize at the asset boundary so no pivot
offsets or scale fixes leak into gameplay code.

Outputs:
  assets/derived/pieces/<id>.png          trimmed, alpha-clean, budget-sized
  assets/derived/pieces/<id>.shadow.png  blurred alpha-only shadow matte
  src/data/spriteMeta.js                 bbox / aspect / ground-contact pivot
"""
import json
import math
import os
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
OUT = ASSETS / "derived" / "pieces"
META_OUT = ROOT / "src" / "data" / "spriteMeta.js"

# id -> source path (relative to public/assets), max edge in px
SOURCES = {
    # --- The Oathbound (player host) ---
    "oathward_knight": ("asset-catalog/characters/oathward-knight-img2three-hires.png", 768),
    "sorcerer": ("asset-catalog/characters/sorcerer-hires.png", 768),
    "ashstrider": ("asset-catalog/characters/ashstrider-hires.png", 768),
    "briar_hound": ("asset-catalog/enemies/briar-hound.png", 512),
    "mire_bulwark": ("asset-catalog/enemies/mire-bulwark.png", 512),
    "gravebound_stalker": ("asset-catalog/enemies/gravebound-stalker.png", 512),
    # --- The Tollveil (opposing host) ---
    "bell_warden": ("asset-catalog/enemies/bell-warden.png", 512),
    "tollveil_wraith": ("asset-catalog/enemies/tollveil-wraith.png", 512),
    "cinder_seer": ("asset-catalog/enemies/cinder-seer.png", 512),
    "rimefen_hound": ("asset-catalog/enemies/rimefen-hound.png", 512),
    "iron_penitent": ("asset-catalog/enemies/iron-penitent.png", 512),
    "lantern_wretch": ("asset-catalog/enemies/lantern-wretch.png", 512),
    # --- Spare / heralds ---
    "hollow_lantern_warden": ("asset-catalog/enemies/hollow-lantern-warden.png", 512),
}

ALPHA_FLOOR = 8  # treat <=8 as empty when computing the content bbox


def trim_box(img: Image.Image):
    alpha = img.getchannel("A")
    # Threshold so faint AI-render halos do not inflate the bbox.
    mask = alpha.point(lambda v: 255 if v > ALPHA_FLOOR else 0)
    return mask.getbbox()


def clean_halo(img: Image.Image) -> Image.Image:
    """Kill the dark fringe that premultiplied-looking AI cutouts leave behind.

    Un-premultiply mid-alpha pixels so edge texels do not read as a black
    outline once the sprite is lit additively in-scene.
    """
    px = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if 0 < a < 250:
                f = 255.0 / a
                px[x, y] = (
                    min(255, int(r * f)),
                    min(255, int(g * f)),
                    min(255, int(b * f)),
                    a,
                )
    return img


def build_shadow(img: Image.Image, size: int) -> Image.Image:
    """Alpha-only matte used for the ground blob so shadows keep the silhouette."""
    a = img.getchannel("A").resize((size, size), Image.LANCZOS)
    a = a.filter(ImageFilter.GaussianBlur(size / 48.0))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.putalpha(a)
    return out


VFX_OUT = ASSETS / "derived" / "vfx"

# The VFX boards are hero renders on a dark navy plate. Key the plate out so
# they can be drawn additively without dragging a blue haze into the scene.
VFX_SHEETS = [
    "impact-vfx-pool", "backstab", "frost-nova", "fireball", "cinder-explosion",
    "sanctum-swordfire", "magic-missiles", "weapon-spell-trail", "targeting-marks",
    "enemy-attack-telegraph", "world-pickup-aura", "power-shot-wind", "projectile-kit",
]


def key_vfx(name: str, size: int = 512) -> dict:
    src = ASSETS / "asset-catalog" / "vfx" / f"{name}.webp"
    im = Image.open(src).convert("RGB").resize((size, size), Image.LANCZOS)
    px = im.load()

    # Background level = the darkest decile of the plate, sampled on a grid.
    samples = []
    for y in range(0, size, 7):
        for x in range(0, size, 7):
            r, g, b = px[x, y]
            samples.append(0.299 * r + 0.587 * g + 0.114 * b)
    samples.sort()
    floor = samples[len(samples) // 10]
    ceil = max(samples[-1], floor + 1.0)

    out = Image.new("RGBA", (size, size))
    opx = out.load()
    inv = 1.0 / (ceil - floor)
    for y in range(size):
        for x in range(size):
            r, g, b = px[x, y]
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            a = (lum - floor) * inv
            if a <= 0.0:
                opx[x, y] = (0, 0, 0, 0)
                continue
            a = min(1.0, a) ** 0.78          # keep the faint outer glow alive
            # Un-plate the colour so embers stay orange instead of turning navy.
            k = 1.0 / max(0.18, min(1.0, a))
            opx[x, y] = (
                min(255, int(max(0, r - floor * 0.9) * k)),
                min(255, int(max(0, g - floor * 0.9) * k)),
                min(255, int(max(0, b - floor * 0.9) * k)),
                int(a * 255),
            )
    out.save(VFX_OUT / f"{name}.png", optimize=True)
    return {"src": f"assets/derived/vfx/{name}.png", "size": size}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    VFX_OUT.mkdir(parents=True, exist_ok=True)
    META_OUT.parent.mkdir(parents=True, exist_ok=True)
    meta = {}

    for pid, (rel, max_edge) in SOURCES.items():
        src = ASSETS / rel
        img = Image.open(src).convert("RGBA")
        sw, sh = img.size
        box = trim_box(img)
        if box is None:
            raise SystemExit(f"{pid}: fully transparent source {rel}")
        img = img.crop(box)
        img = clean_halo(img)

        cw, ch = img.size
        scale = min(1.0, max_edge / float(max(cw, ch)))
        tw, th = max(1, int(round(cw * scale))), max(1, int(round(ch * scale)))
        img = img.resize((tw, th), Image.LANCZOS)

        img.save(OUT / f"{pid}.png", optimize=True)
        build_shadow(img, 128).save(OUT / f"{pid}.shadow.png", optimize=True)

        # Ground contact: lowest row that still has meaningful coverage, as a
        # fraction of the trimmed height (1.0 == the sprite's own bottom edge).
        alpha = img.getchannel("A")
        w, h = img.size
        foot = 1.0
        apx = alpha.load()
        for y in range(h - 1, -1, -1):
            row = sum(1 for x in range(0, w, 2) if apx[x, y] > 40)
            if row > 1:
                foot = (y + 1) / float(h)
                break

        meta[pid] = {
            "src": f"assets/derived/pieces/{pid}.png",
            "shadow": f"assets/derived/pieces/{pid}.shadow.png",
            "w": tw,
            "h": th,
            "aspect": round(tw / float(th), 5),
            "footFrac": round(foot, 5),
            "sourceSize": [sw, sh],
            "trimBox": list(box),
            "provenance": f"generated-2d :: {rel}",
        }
        print(f"{pid:24s} {sw}x{sh} -> {tw}x{th}  aspect={meta[pid]['aspect']:.3f} foot={foot:.3f}")

    vfx = {}
    for name in VFX_SHEETS:
        vfx[name] = key_vfx(name)
        print(f"vfx {name:24s} keyed -> {vfx[name]['src']}")

    banner = "// GENERATED by tools/preprocess_assets.py — do not edit by hand.\n"
    META_OUT.write_text(banner + "export default " + json.dumps(meta, indent=2) + ";\n")
    (META_OUT.parent / "vfxMeta.js").write_text(banner + "export default " + json.dumps(vfx, indent=2) + ";\n")
    print(f"\nwrote {META_OUT.relative_to(ROOT)} ({len(meta)} sprites, {len(vfx)} vfx plates)")


if __name__ == "__main__":
    main()
