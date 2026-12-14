#!/usr/bin/env python3
"""Converts the GPUI Kit themes (github.com/longbridge/gpui-component, folder `themes/`, plus the
Default Light / Dark from its `default-theme.json`) into Umbra's theme format and writes
`themes/gpui-kit-presets.json`.

Usage:
    python3 tools/convert-gpui-kit-themes.py <gpui-component checkout> [--skip "Name,Name"]

Missing colors are filled in the way GPUI Kit does it (src/theme/schema.rs `apply_config`), so a
converted theme looks like it does on gpui-kit.com. Themes Umbra already ships are skipped.
"""

import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Already in themes/umbra-presets.json.
SKIP = {"Tokyo Night", "Catppuccin Mocha", "Solarized Dark", "Gruvbox Dark"}

# ------------------------------------------------------------------------------------------------
# Colors: (r, g, b, a) with r/g/b in 0..255 and a in 0..1

PALETTE = {}


def load_palette(path):
    d = json.load(open(path))
    for name, v in d.items():
        if isinstance(v, dict) and "hex" in v:
            PALETTE[name] = v["hex"]
        elif isinstance(v, list):
            for e in v:
                PALETTE[f"{name}-{e['scale']}"] = e["hex"]


def parse(v):
    if not isinstance(v, str):
        return None
    v = v.strip()
    m = re.match(r"linear-gradient\([^,]*,\s*(#[0-9a-fA-F]+)", v)
    if m:
        v = m.group(1)
    op = 1.0
    m = re.fullmatch(r"([a-z]+(?:-\d+)?)/(\d+)", v)
    if m:
        v, op = m.group(1), int(m.group(2)) / 100
    v = PALETTE.get(v, v)
    h = v.lstrip("#")
    if not re.fullmatch(r"[0-9a-fA-F]{3,8}", h) or len(h) not in (3, 4, 6, 8):
        return None
    if len(h) in (3, 4):
        h = "".join(c * 2 for c in h)
    r, g, b = (int(h[i : i + 2], 16) for i in (0, 2, 4))
    a = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
    return (r, g, b, a * op)


def opacity(c, f):
    return (c[0], c[1], c[2], c[3] * f)


def blend(base, top):
    """`top` painted over `base` (GPUI's Hsla::blend)."""
    a = top[3] + base[3] * (1 - top[3])
    if a == 0:
        return (0, 0, 0, 0)
    ch = lambda i: (top[i] * top[3] + base[i] * base[3] * (1 - top[3])) / a
    return (ch(0), ch(1), ch(2), a)


def flat(c, over):
    """Opaque color: `c` painted over the opaque `over`."""
    r = blend(over, c)
    return (r[0], r[1], r[2], 1.0)


def hx(c):
    return "#" + "".join(f"{max(0, min(255, int(c[i] + 0.5))):02X}" for i in range(3))


# ------------------------------------------------------------------------------------------------


def convert(t, default):
    dark = t["mode"] == "dark"
    cfg = t.get("colors", {})
    dcfg = default.get("colors", {})

    def get(key, fallback=None):
        c = parse(cfg.get(key))
        if c is not None:
            return c
        if fallback is not None:
            return fallback
        return parse(dcfg.get(key))

    bg = get("background")
    fg = get("foreground")
    border = get("border")
    primary = get("primary.background")
    secondary = get("secondary.background")
    muted = get("muted.background")
    muted_fg = get("muted.foreground", blend(muted, opacity(fg, 0.7)))
    accent = get("accent.background", secondary)
    sidebar = get("sidebar.background", blend(bg, opacity(border, 0.15)))
    sidebar_fg = get("sidebar.foreground", fg)
    title_bar = get("title_bar.background", bg)
    status_bar = get("status_bar.background", title_bar)
    tab_bar = get("tab_bar.background", bg)
    tab = get("tab.background", bg)
    tab_active = get("tab.active.background", bg)
    popover = get("popover.background", bg)
    popover_fg = get("popover.foreground", fg)
    list_active = get("list.active.background", blend(bg, opacity(primary, 0.1)))
    list_active = (list_active[0], list_active[1], list_active[2], min(list_active[3], 0.2))
    list_hover = get("list.hover.background", opacity(accent, 0.6))
    selection = parse(cfg.get("selection.background")) or opacity(primary, 0.3)
    caret = get("caret", primary)
    thumb = get("scrollbar.thumb.background", accent)

    hl = t.get("highlight", {})
    ed_bg = parse(hl.get("editor.background")) or bg
    ed_bg = flat(ed_bg, bg)
    ed_fg = parse(hl.get("editor.foreground")) or fg

    # Umbra draws the selection at alpha 0xAA over the editor, so pick the color that lands on the
    # same final shade.
    k = selection[3] / (0xAA / 255)
    sel = tuple(ed_bg[i] + (selection[i] - ed_bg[i]) * k for i in range(3)) + (1.0,)

    ui = {
        "editor": hx(ed_bg),
        "editorFg": hx(ed_fg),
        "sideBar": hx(flat(sidebar, bg)),
        "sideBarFg": hx(sidebar_fg),
        "activityBar": hx(flat(title_bar, bg)),
        "activityBarFg": hx(fg),
        "activityBarInactiveFg": hx(muted_fg),
        "titleBar": hx(flat(title_bar, bg)),
        "titleBarFg": hx(muted_fg),
        "statusBar": hx(flat(status_bar, bg)),
        "statusBarFg": hx(muted_fg),
        "tabBar": hx(flat(tab_bar, bg)),
        "tabActive": hx(flat(tab_active, bg)),
        "tabActiveFg": hx(get("tab.active.foreground", fg)),
        "tabInactive": hx(flat(tab, bg)),
        "tabInactiveFg": hx(get("tab.foreground", muted_fg)),
        "widget": hx(flat(popover, bg)),
        "widgetFg": hx(popover_fg),
        "accent": hx(flat(primary, bg)),
        "border": hx(flat(border, bg)),
        "scrollbar": hx(flat(thumb, ed_bg)),
        "listHover": hx(flat(list_hover, flat(sidebar, bg))),
        "listActive": hx(flat(list_active, flat(sidebar, bg))),
        "selection": hx(sel),
        "cursor": hx(flat(caret, ed_bg)),
    }
    if parse(cfg.get("input.background")):
        ui["input"] = hx(flat(get("input.background"), bg))
    for key, hk in [
        ("lineHighlight", "editor.active_line.background"),
        ("lineNumber", "editor.line_number"),
        ("lineNumberActive", "editor.active_line_number"),
    ]:
        c = parse(hl.get(hk))
        if c is not None:
            ui[key] = hx(flat(c, ed_bg))
    # The theme's own palette for the terminal.
    for name in ["Red", "Green", "Yellow", "Blue", "Magenta", "Cyan"]:
        c = parse(cfg.get(f"base.{name.lower()}"))
        if c is not None:
            ui[f"terminal.ansi{name}"] = hx(flat(c, ed_bg))
            ui[f"terminal.ansiBright{name}"] = hx(flat(c, ed_bg))

    syn = hl.get("syntax", {})
    syntax, styles = {}, {}
    pairs = [
        ("comment", ["comment"]),
        ("keyword", ["keyword"]),
        ("control", ["keyword"]),
        ("string", ["string"]),
        ("number", ["number"]),
        ("constant", ["boolean", "constant"]),
        ("function", ["function"]),
        ("type", ["type"]),
        ("builtin", ["variable.special", "type"]),
        ("property", ["property"]),
        ("variable", ["variable"]),
        ("operator", ["operator", "punctuation"]),
    ]
    for key, cands in pairs:
        for cand in cands:
            s = syn.get(cand)
            c = parse(s.get("color")) if isinstance(s, dict) else None
            if c is None:
                continue
            syntax[key] = hx(flat(c, ed_bg))
            st = []
            if (s.get("font_weight") or 0) >= 600:
                st.append("bold")
            if s.get("font_style") == "italic":
                st.append("italic")
            if st:
                styles[key] = " ".join(st)
            break

    tid = re.sub(r"[^a-z0-9]+", "-", t["name"].lower()).strip("-")
    return {"id": tid, "name": t["name"], "type": "dark" if dark else "light", "ui": ui, "syntax": syntax, "styles": styles}


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    repo = sys.argv[1]
    skip = set(SKIP)
    if "--skip" in sys.argv:
        skip |= {s.strip() for s in sys.argv[sys.argv.index("--skip") + 1].split(",")}
    def find(name):
        hits = [p for p in glob.glob(os.path.join(repo, "**", name), recursive=True) if "/theme/" in p.replace(os.sep, "/")]
        if not hits:
            sys.exit(f"{name} not found in {repo}")
        return hits[0]

    load_palette(find("default-colors.json"))
    defaults_path = find("default-theme.json")
    defaults = {t["mode"]: t for t in json.load(open(defaults_path))["themes"]}

    # Same order as the site's picker: light themes, then dark, Default first, then A–Z.
    found = list(defaults.values())
    for f in sorted(glob.glob(os.path.join(repo, "themes", "*.json"))):
        found += json.load(open(f))["themes"]
    out = [convert(t, defaults[t["mode"]]) for t in found if t["name"] not in skip]
    out.sort(key=lambda t: (t["type"] != "light", not t["name"].startswith("Default"), t["name"].lower()))
    dest = os.path.join(ROOT, "themes", "gpui-kit-presets.json")
    with open(dest, "w", newline="\n") as fh:
        json.dump({"source": "https://github.com/longbridge/gpui-component (themes/, src/theme/default-theme.json)", "themes": out}, fh, indent=2)
        fh.write("\n")
    print(f"{len(out)} themes -> {dest}")


if __name__ == "__main__":
    main()
