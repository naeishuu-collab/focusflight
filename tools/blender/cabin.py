"""Cabin window, pre-rendered as light passes (sky / cabin lamps / sun) plus a transmission mask.

    .venv/Scripts/python.exe cabin.py                      quick 640x360 look into out/cabin/
    .venv/Scripts/python.exe cabin.py --final              2560x1440 passes, then the assets
    .venv/Scripts/python.exe cabin.py --post [--final]     repack and preview existing passes
    .venv/Scripts/python.exe cabin.py --depth              how far off each part of the plate is, for the live parallax

Metres. +X is aft (right of the frame), -X the nose, +Y outboard, +Z up. The sidewall face is
Y = 0 and the main window is centred on the origin: a starboard seat.
"""
import argparse
import json
import math
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
OUT = HERE / "out" / "cabin"
ASSETS = HERE.parents[1] / "src-tauri" / "assets"

A, B, N = 0.150, 0.2375, 3.1      # clear opening: half width, half height, superellipse exponent
PITCH = 0.56                      # window pitch
FOV_Y, YAW = 50.0, 8.0            # yaw towards the nose
EYE = (0.083, -0.47, 0.06)        # 0.55 m from the scratch pane
SHIFT = (0.0039, -0.105)                # frame centre from the optical axis: fraction of width, of height
SUN_AZ, SUN_EL = 48.0, 28.0       # forward of abeam, above the horizon
DUST, MID, OUTER = 0.082, 0.108, 0.117
TEX_X, TEX_Z = 0.18, 0.27         # half extents covered by the pane textures


# ---------------------------------------------------------------- geometry

def bend(y, z):
    """The fuselage curves inwards above and below its widest level."""
    return y - (z + 0.08) ** 2 / (2 * 2.9)


def contour(count=720):
    """Points and outward normals of the clear opening, evenly spaced along the curve."""
    t = np.linspace(0, 2 * np.pi, 20001)
    c, s = np.cos(t), np.sin(t)
    p = np.stack([A * np.sign(c) * np.abs(c) ** (2 / N), B * np.sign(s) * np.abs(s) ** (2 / N)], 1)
    run = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    at = np.linspace(0, run[-1], count, endpoint=False)
    p = np.stack([np.interp(at, run, p[:, 0]), np.interp(at, run, p[:, 1])], 1)
    n = np.stack([np.sign(p[:, 0]) * np.abs(p[:, 0] / A) ** (N - 1) / A,
                  np.sign(p[:, 1]) * np.abs(p[:, 1] / B) ** (N - 1) / B], 1)
    return p, n / np.linalg.norm(n, axis=1, keepdims=True)


def bezier(p0, p1, p2, p3, count):
    t = np.linspace(0, 1, count)[:, None]
    p0, p1, p2, p3 = map(np.array, (p0, p1, p2, p3))
    return list(map(tuple, (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3))


def mesh(name, verts, faces, mat, smooth=True):
    import bpy
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    me.materials.append(mat)
    if smooth:
        me.shade_smooth()
    me.update()
    return me


def loft(name, rings, mat):
    """Closed rings of (x, z, y) joined into one skin."""
    count = len(rings[0])
    verts = [(x, bend(y, z), z) for ring in rings for x, z, y in ring]
    faces = [(r * count + i, r * count + (i + 1) % count, (r + 1) * count + (i + 1) % count, (r + 1) * count + i)
             for r in range(len(rings) - 1) for i in range(count)]
    return mesh(name, verts, faces, mat)


def around(profile):
    """Sweep a (offset from the clear opening, depth) profile around the window."""
    p, n = contour()
    return [np.column_stack([p + n * d, np.full(len(p), y)]) for d, y in profile]


def panel_rings():
    def funnel(y):
        return 0.004 + (0.080 - y) * 0.30

    prof = [(0.004, 0.088), (0.004, 0.0805)]
    prof += [(funnel(y), y) for y in np.linspace(0.0798, 0.0525, 14)]
    d = funnel(0.048)                                       # the track the shade runs in
    prof += [(d - 0.0012, 0.0514), (d - 0.0009, 0.0510), (d + 0.0002, 0.0507), (d + 0.0038, 0.0506),
             (d + 0.0040, 0.0504), (d + 0.0040, 0.0456), (d + 0.0038, 0.0454), (d + 0.0004, 0.0453),
             (d + 0.0008, 0.0450), (funnel(0.0446), 0.0446)]
    prof += [(funnel(y), y) for y in np.linspace(0.0440, 0.0300, 8)]
    d0 = funnel(0.0300)
    prof += bezier((d0, 0.0300), (d0 + 0.0063, 0.0090), (0.030, -0.0035), (0.0480, -0.0035), 40)[1:]
    prof += [(0.0520, -0.00345), (0.0550, -0.0033), (0.0560, -0.0032)]
    prof += [(0.0563, -0.0030), (0.0564, -0.0010), (0.0571, -0.0010), (0.0572, -0.0029), (0.0575, -0.0031)]  # seam
    prof += [(0.0585, -0.0030), (0.0600, -0.0029)]
    rings = around(prof)
    last = rings[-1][:, :2]
    hx, hz = PITCH / 2 - 0.0011, 0.62
    rect = last * np.minimum(hx / np.maximum(np.abs(last[:, 0]), 1e-9), hz / np.maximum(np.abs(last[:, 1]), 1e-9))[:, None]
    for t in np.linspace(0, 1, 22)[1:]:
        q = last + (rect * np.array([1 - 0.0025 / hx, 1]) - last) * t
        rings.append(np.column_stack([q, np.full(len(q), -0.0029 * (1 - t) ** 2 * (1 + 2 * t))]))
    for k in np.linspace(0, math.pi / 2, 7)[1:]:            # rolled panel edge into the joint
        q = rect * np.array([1 - 0.0025 * (1 - math.sin(k)) / hx, 1])
        rings.append(np.column_stack([q, np.full(len(q), 0.0025 * (1 - math.cos(k)))]))
    rings.append(np.column_stack([rect, np.full(len(rect), 0.015)]))
    return rings


def pane(name, y, grow, mat, flip=False):
    p, n = contour(240)
    rim = p + n * grow
    verts, faces = [(0, bend(y, 0), 0)], []
    steps = 10
    for r in range(1, steps + 1):
        verts += [(x * r / steps, bend(y, z * r / steps), z * r / steps) for x, z in rim]
    c = len(rim)
    faces += [(0, 1 + i, 1 + (i + 1) % c) for i in range(c)]
    faces += [(1 + r * c + i, 1 + (r + 1) * c + i, 1 + (r + 1) * c + (i + 1) % c, 1 + r * c + (i + 1) % c)
              for r in range(steps - 1) for i in range(c)]
    me = mesh(name, verts, faces, mat)
    uv = me.uv_layers.new(name="pane")
    for loop in me.loops:
        x, _, z = me.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = ((-x if flip else x) / (2 * TEX_X) + 0.5, z / (2 * TEX_Z) + 0.5)
    return me


def rounded_box(name, size, at, radius, mat, bent=False, segments=5):
    import bmesh
    import bpy
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = [v.co[i] * size[i] for i in range(3)]
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=radius, segments=segments, profile=0.5, affect="EDGES")
    for v in bm.verts:
        v.co = [v.co[i] + at[i] for i in range(3)]
        if bent:
            v.co.y = bend(v.co.y, v.co.z)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    me.shade_smooth()
    return me


# ---------------------------------------------------------------- pane textures

def fbm(rng, w, h, cells, octaves=5):
    out = np.zeros((h, w), np.float32)
    for o in range(octaves):
        g = rng.random((max(2, int(cells * h / w * 2 ** o)), max(2, cells * 2 ** o))).astype(np.float32)
        out += np.asarray(Image.fromarray(g).resize((w, h), Image.BICUBIC)) * 0.5 ** o
    out -= out.min()
    return out / out.max()


def pane_textures():
    """Two maps, 0.15 mm a pixel: R = light blocked, G = light scattered. Scratch pane and outer pane."""
    rng, rnd = np.random.default_rng(7), random.Random(7)
    w, h = 2400, 3600
    mm = w / (2 * TEX_X * 1000)
    x = (np.arange(w) + 0.5) / w * 2 * TEX_X - TEX_X
    z = TEX_Z - (np.arange(h) + 0.5) / h * 2 * TEX_Z
    xx, zz = np.meshgrid(x, z)
    f = (np.abs(xx / A) ** N + np.abs(zz / B) ** N) ** (1 / N)
    inside = (1 - f) * np.hypot(xx, zz) / np.maximum(f, 1e-6)   # about metres in from the rim

    def layer(draw_on):
        im = Image.new("L", (w, h), 0)
        draw_on(ImageDraw.Draw(im))
        return np.asarray(im.filter(ImageFilter.GaussianBlur(0.7)), np.float32) / 255

    def scratches(d):
        for _ in range(420):
            px, pz = rnd.uniform(0, w), rnd.uniform(0, h)
            a, bow = rnd.gauss(0.5, 0.9), rnd.gauss(0, 0.25)
            length = min(rnd.expovariate(1 / 14), 70) * mm
            pts = []
            for k in range(13):
                pts.append((px, pz))
                a += bow / 12
                px += math.cos(a) * length / 12
                pz += math.sin(a) * length / 12
            d.line(pts, fill=int(rnd.uniform(18, 95)), width=1)

    def crystals(d):
        """Feathers of ice growing inwards from the lower rim, in patches."""
        p, n = contour(4000)
        patch = np.convolve(rng.random(4000), np.ones(90) / 90, "same")
        patch = np.clip((patch - np.percentile(patch, 35)) / np.ptp(patch) * 2.2, 0, 1)

        def stem(px, pz, a, length, tone, depth):
            steps = max(3, int(length / 2.2))
            for k in range(steps):
                qx, qz = px + math.cos(a) * length / steps, pz + math.sin(a) * length / steps
                d.line([(px, pz), (qx, qz)], fill=int(tone * (1 - 0.6 * k / steps)), width=1)
                px, pz, a = qx, qz, a + rnd.gauss(0, 0.05)
                if depth and rnd.random() < 0.8:
                    stem(px, pz, a + rnd.choice((-1, 1)) * math.pi / 3, length * 0.36 * (1 - k / steps), tone * 0.7, depth - 1)

        for _ in range(5200):
            i = rnd.randrange(4000)
            fall = (-p[i, 1] - 0.165) / 0.06
            if rnd.random() > fall * patch[i]:
                continue
            px, pz = (p[i, 0] + TEX_X) / (2 * TEX_X) * w, (TEX_Z - p[i, 1]) / (2 * TEX_Z) * h
            a = math.atan2(n[i, 1], -n[i, 0]) + rnd.gauss(0, 0.6)
            stem(px, pz, a, min(1.2 + rnd.expovariate(1 / 1.9), 9) * mm * (0.4 + 0.6 * patch[i]), rnd.uniform(110, 255), 2)

    smudge = np.clip(fbm(rng, w, h, 3) - 0.45, 0, 1) * 1.6 * (0.6 + 0.4 * fbm(rng, w, h, 40, 3))
    scratch = layer(scratches)
    rim = np.clip(1 - inside / 0.007, 0, 1) ** 2
    dust = np.stack([0.012 + 0.035 * smudge + 0.05 * scratch + 0.25 * rim,
                     0.0025 + 0.016 * smudge + 0.10 * scratch + 0.02 * rim], -1)
    low = np.clip((-zz - 0.135) / 0.09, 0, 1) ** 2
    hoar = np.clip(1 - inside / 0.016, 0, 1) ** 2 * low * (0.35 + 0.65 * fbm(rng, w, h, 60, 4))
    ice = np.clip(layer(crystals) + 0.30 * hoar, 0, 1)
    outer = np.stack([0.004 + 0.40 * ice + 0.55 * np.clip(1 - inside / 0.005, 0, 1) ** 1.5, 0.001 + 0.42 * ice], -1)
    return np.clip(dust, 0, 1), np.clip(outer, 0, 1)


# ---------------------------------------------------------------- materials

def nodes_of(name):
    import bpy
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    return m, nt, nt.nodes.new("ShaderNodeOutputMaterial")


def solid(name, albedo, rough, grain=0.0, metal=0.0, spec=0.5):
    m, nt, out = nodes_of(name)
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (albedo, albedo, albedo, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Specular IOR Level"].default_value = spec
    if grain:                                   # moulded thermoplastic: fine leather grain, slight unevenness
        co = nt.nodes.new("ShaderNodeTexCoord")
        fine, wide = nt.nodes.new("ShaderNodeTexNoise"), nt.nodes.new("ShaderNodeTexNoise")
        fine.inputs["Scale"].default_value, fine.inputs["Detail"].default_value = 620, 1.5
        wide.inputs["Scale"].default_value, wide.inputs["Detail"].default_value = 14, 2
        first, second = nt.nodes.new("ShaderNodeBump"), nt.nodes.new("ShaderNodeBump")
        first.inputs["Distance"].default_value, first.inputs["Strength"].default_value = 0.0012, 0.12
        second.inputs["Distance"].default_value, second.inputs["Strength"].default_value = 0.00022 * grain, 0.5
        nt.links.new(co.outputs["Object"], fine.inputs["Vector"])
        nt.links.new(co.outputs["Object"], wide.inputs["Vector"])
        nt.links.new(wide.outputs["Fac"], first.inputs["Height"])
        nt.links.new(fine.outputs["Fac"], second.inputs["Height"])
        nt.links.new(first.outputs["Normal"], second.inputs["Normal"])
        nt.links.new(second.outputs["Normal"], b.inputs["Normal"])
    nt.links.new(b.outputs[0], out.inputs["Surface"])
    return m


def glass(name, tex, reflect, mask):
    """A thin pane: straight transmission (so lamps can be sampled through it), a clear-coat reflection
    from both faces and a little scatter where it is dirty. For the mask only the transmission."""
    import bpy
    m, nt, out = nodes_of(name)
    new, link = nt.nodes.new, nt.links.new
    h, w = tex.shape[:2]
    im = bpy.data.images.new(name, w, h, float_buffer=True, is_data=True)
    px = np.ones((h, w, 4), np.float32)
    px[..., :2] = tex[::-1]
    im.pixels.foreach_set(px.ravel())
    im.pack()
    t = new("ShaderNodeTexImage")
    t.image = im
    split = new("ShaderNodeSeparateColor")
    link(t.outputs["Color"], split.inputs[0])
    through = new("ShaderNodeMath")
    through.operation, through.inputs[0].default_value = "SUBTRACT", 1.0
    link(split.outputs[0], through.inputs[1])
    clear = new("ShaderNodeBsdfTransparent")
    link(through.outputs[0], clear.inputs["Color"])
    if mask:
        link(clear.outputs[0], out.inputs["Surface"])
        return m
    geo, dot, facing, power, fres = (new("ShaderNodeNewGeometry"), new("ShaderNodeVectorMath"), new("ShaderNodeMath"),
                                     new("ShaderNodeMath"), new("ShaderNodeMath"))
    dot.operation = "DOT_PRODUCT"
    link(geo.outputs["Incoming"], dot.inputs[0])
    link(geo.outputs["Normal"], dot.inputs[1])
    absolute = new("ShaderNodeMath")
    absolute.operation = "ABSOLUTE"
    link(dot.outputs["Value"], absolute.inputs[0])
    facing.operation, facing.inputs[0].default_value = "SUBTRACT", 1.0
    link(absolute.outputs[0], facing.inputs[1])
    power.operation, power.inputs[1].default_value = "POWER", 5.0
    link(facing.outputs[0], power.inputs[0])
    fres.operation, fres.inputs[1].default_value, fres.inputs[2].default_value = "MULTIPLY_ADD", 0.9 * reflect, 0.08 * reflect
    link(power.outputs[0], fres.inputs[0])
    gloss, back, front = new("ShaderNodeBsdfAnisotropic"), new("ShaderNodeBsdfTranslucent"), new("ShaderNodeBsdfDiffuse")
    gloss.inputs["Roughness"].default_value = 0.10
    link(fres.outputs[0], gloss.inputs["Color"])
    link(split.outputs[1], back.inputs["Color"])
    link(split.outputs[1], front.inputs["Color"])
    s1, s2, s3 = (new("ShaderNodeAddShader") for _ in range(3))
    link(clear.outputs[0], s1.inputs[0]); link(gloss.outputs[0], s1.inputs[1])
    link(back.outputs[0], s2.inputs[0]); link(front.outputs[0], s2.inputs[1])
    link(s1.outputs[0], s3.inputs[0]); link(s2.outputs[0], s3.inputs[1])
    link(s3.outputs[0], out.inputs["Surface"])
    return m


# ---------------------------------------------------------------- scene

def build(which):
    import bpy
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    is_mask = which == "M"

    def put(me, x=0.0):
        ob = bpy.data.objects.new(me.name, me)
        ob.location.x = x
        scene.collection.objects.link(ob)
        return ob

    if is_mask:
        black, nt, out = nodes_of("black")
        nt.links.new(nt.nodes.new("ShaderNodeHoldout").outputs[0], out.inputs["Surface"])
        wall = rubber = tunnel = gasket = skin = shade = cloth = carpet = trim = black
    else:
        wall = solid("sidewall", 0.80, 0.48, 1.0)
        shade = solid("shade", 0.76, 0.40, 0.6)
        rubber = solid("seal", 0.10, 0.60)
        tunnel = solid("tunnel", 0.42, 0.65)
        gasket = solid("gasket", 0.022, 0.55, spec=0.35)
        skin = solid("skin edge", 0.55, 0.35, metal=0.6)
        cloth = solid("seat", 0.22, 0.85, spec=0.2)
        carpet = solid("carpet", 0.14, 0.95, spec=0.1)
        trim = solid("cabin lining", 0.74, 0.55)

    dust_tex, outer_tex = pane_textures()
    clean = np.zeros((8, 8, 2), np.float32) + [0.006, 0.0008]
    dust = glass("scratch pane", dust_tex, 0.75, is_mask)
    middle = glass("middle pane", clean, 0.35, is_mask)
    outer = glass("outer pane", outer_tex, 0.35, is_mask)

    module = [
        loft("sidewall panel", panel_rings(), wall),
        loft("seal", around([(0.0052 + 0.0018 * math.cos(a), 0.0795 + 0.0018 * math.sin(a))
                             for a in np.linspace(0, math.tau, 17)]), rubber),
        loft("tunnel", around([(0.0065, 0.0835), (0.0068, 0.090), (0.0068, 0.1005), (0.0060, 0.1015)]), tunnel),
        loft("gasket", around([(0.0090, 0.1010), (0.0030, 0.1010)] +
                              bezier((0.0030, 0.1010), (0.0008, 0.1010), (0.0000, 0.1018), (0.0000, 0.1035), 8)[1:] +
                              [(0.0000, 0.1190), (0.0008, 0.1200), (0.0060, 0.1202)]), gasket),
        loft("skin edge", around([(0.0060, 0.1204), (0.0006, 0.1204), (0.0000, 0.1210), (0.0002, 0.1240), (0.02, 0.1245)]), skin),
        loft("middle pane bushing", hole_rings(), gasket),
        pane("middle pane", MID, 0.002, middle),
        # shade, pushed up into its track: the leaf, its lower lip and a small finger tab
        rounded_box("shade leaf", (0.44, 0.0016, 0.20), (0, 0.0480, B + 0.0136 - 0.019 + 0.10), 0.0006, shade, True),
        rounded_box("shade lip", (0.44, 0.0062, 0.0080), (0, 0.0468, B + 0.0136 - 0.0185), 0.0022, shade, True),
        rounded_box("shade tab", (0.062, 0.0085, 0.0050), (0, 0.0415, B + 0.0136 - 0.0195), 0.0022, shade, True),
    ]
    panes = {flip: (pane("scratch pane", DUST, 0.0055, dust, flip), pane("outer pane", OUTER, 0.002, outer, flip))
             for flip in (False, True)}
    zs = np.linspace(-0.63, 0.63, 60)
    strip = mesh("joint", [(x, bend(0.0055, z), z) for z in zs for x in (-0.012, 0.012)],
                 [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(len(zs) - 1)], rubber)
    for k in range(-3, 4):
        for me in (*module, *panes[k % 2 == 1]):
            put(me, k * PITCH)
        put(strip, (k + 0.5) * PITCH)

    # the rest of the cabin: only its light and its faint reflection are ever seen
    L = 3.5 * PITCH

    def slab(name, x, y, z, mat):
        size = [max(b - a, 0.004) for a, b in (x, y, z)]
        put(rounded_box(name, size, [(a + b) / 2 for a, b in (x, y, z)], 0.0015, mat))

    slab("lower wall", (-L, L), (-0.07, 0.02), (-1.05, -0.60), trim)
    slab("floor", (-L, L), (-3.7, 0.02), (-1.06, -1.05), carpet)
    slab("ceiling", (-L, L), (-3.7, 0.02), (1.25, 1.26), trim)
    slab("nose bulkhead", (-L - 0.01, -L), (-3.7, 0.15), (-1.06, 1.26), trim)
    slab("tail bulkhead", (L, L + 0.01), (-3.7, 0.15), (-1.06, 1.26), trim)
    slab("far wall", (-L, L), (-3.71, -3.70), (-1.06, 1.26), trim)
    slab("behind the panels", (-L, L), (0.16, 0.17), (0.62, 1.26), trim)
    put(rounded_box("bin", (2 * L, 0.52, 0.42), (0, -0.40, 0.93), 0.09, trim, segments=8))
    put(rounded_box("far bin", (2 * L, 0.52, 0.42), (0, -3.30, 0.93), 0.09, trim, segments=8))
    for row in (-1.42, -0.62, 0.36, 1.16):
        for seat in range(3):
            y = -0.36 - seat * 0.50
            put(rounded_box("seat back", (0.10, 0.45, 0.72), (row, y, -0.28), 0.045, cloth, segments=8))
            put(rounded_box("head rest", (0.085, 0.30, 0.20), (row, y, 0.16), 0.04, cloth, segments=8))
            put(rounded_box("seat", (0.46, 0.45, 0.14), (row - 0.26, y, -0.58), 0.05, cloth, segments=8))

    def area(name, at, rot, sx, sy, radiance, shape="RECTANGLE"):
        lamp = bpy.data.lights.new(name, "AREA")
        lamp.shape, lamp.size, lamp.size_y = shape, sx, sy
        lamp.energy = radiance * math.pi * sx * sy * (math.pi / 4 if shape == "ELLIPSE" else 1)
        ob = bpy.data.objects.new(name, lamp)
        ob.location, ob.rotation_euler = at, [math.radians(r) for r in rot]
        ob.visible_camera = False
        scene.collection.objects.link(ob)
        return ob

    world = bpy.data.worlds.new("outside")
    scene.world = world
    world.use_nodes = True
    level = world.node_tree.nodes["Background"].inputs
    level[0].default_value, level[1].default_value = (1, 1, 1, 1), 1.0 if is_mask else 0.0
    if which == "A":
        # daylight bounced around the open cabin, lifted the way a camera's exposure would
        area("cabin bounce", (0, -1.75, 1.22), (0, 0, 0), 2 * L, 1.3, 0.35).visible_glossy = False
        # a radiance-1 sheet against each window is the same light as a uniform sky behind it
        for k in range(-3, 4):
            area("sky", (k * PITCH, 0.128, 0), (-90, 0, 0), 0.36, 0.54, 1.0)
            area("far sky", (k * PITCH, -3.66, 0), (90, 0, 0), 0.30, 0.47, 3.0).visible_glossy = False
    elif which == "B":
        area("cove", (0, -0.085, 0.655), (0, 0, 0), 2 * L, 0.035, 5.0)
        area("ceiling wash", (0, -1.75, 1.22), (0, 0, 0), 2 * L, 1.3, 1.0)
        area("far cove", (0, -3.60, 0.655), (0, 0, 0), 2 * L, 0.035, 5.0)
    elif which == "C":
        lamp = bpy.data.lights.new("sun", "SUN")
        lamp.angle, lamp.energy = math.radians(0.5), 10.0
        ob = bpy.data.objects.new("sun", lamp)
        from mathutils import Vector
        az, el = math.radians(SUN_AZ), math.radians(SUN_EL)
        towards = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), -math.sin(el)))
        ob.rotation_euler = towards.to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(ob)

    cam = bpy.data.cameras.new("eye")
    cam.sensor_fit, cam.sensor_width = "HORIZONTAL", 36.0
    cam.lens = 18.0 / (math.tan(math.radians(FOV_Y / 2)) * 16 / 9)
    cam.shift_x, cam.shift_y = SHIFT[0], SHIFT[1] * 9 / 16
    cam.clip_start = 0.01
    eye = bpy.data.objects.new("eye", cam)
    eye.location, eye.rotation_euler = EYE, (math.pi / 2, 0, math.radians(YAW))
    scene.collection.objects.link(eye)
    scene.camera = eye
    return scene


def hole_rings():
    """The breather hole's bushing low in the middle pane."""
    out = []
    for r, y in ((0.00095, MID + 0.0005), (0.00095, MID - 0.0008), (0.0013, MID - 0.0011), (0.0017, MID - 0.0008), (0.0018, MID + 0.0005)):
        a = np.linspace(0, math.tau, 32, endpoint=False)
        out.append(np.column_stack([r * np.cos(a), -0.182 + r * np.sin(a), np.full(32, y)]))
    return out


def render(which, width, samples, device, path):
    import bpy
    scene = build(which)
    scene.render.engine = "CYCLES"
    c = scene.cycles
    if device == "GPU":
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "HIP"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == "HIP"
        c.device = "GPU"
    else:
        scene.render.threads_mode, scene.render.threads = "FIXED", 4
    scene.render.resolution_x, scene.render.resolution_y = width, width * 9 // 16
    scene.render.film_transparent = False
    c.samples, c.use_adaptive_sampling, c.seed = samples, False, 3
    c.max_bounces, c.diffuse_bounces, c.glossy_bounces, c.transparent_max_bounces = 10, 8, 3, 24
    c.caustics_reflective = c.caustics_refractive = False
    c.blur_glossy, c.sample_clamp_indirect = 1.0, 3.0
    c.pixel_filter_type, c.filter_width = "BLACKMAN_HARRIS", 1.5
    c.use_denoising = which != "M"
    if c.use_denoising:
        c.denoiser, c.denoising_input_passes = "OPENIMAGEDENOISE", "RGB_ALBEDO_NORMAL"
        c.denoising_prefilter, c.denoising_quality = "ACCURATE", "HIGH"
    s = scene.render.image_settings
    s.file_format, s.color_mode, s.color_depth, s.exr_codec = "OPEN_EXR", "RGB", "32", "ZIP"
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def load(path):
    import bpy
    im = bpy.data.images.load(str(path), check_existing=False)
    im.colorspace_settings.name = "Non-Color"
    w, h = im.size
    px = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(px)
    bpy.data.images.remove(im)
    return px.reshape(h, w, 4)[::-1, :, :3].mean(-1)


# ---------------------------------------------------------------- packing and looking

def pack(passes, mask):
    """sqrt-encoded 8-bit channels, each scaled so its 99.8th percentile off the glass is 1."""
    rng = np.random.default_rng(1)
    scales, channels = [], []
    for p in passes:
        scale = float(np.percentile(p[mask <= 0], 99.8))
        v = np.sqrt(np.clip(p / scale, 0, 1)) * 255
        channels.append(np.clip(np.floor(v + rng.random(v.shape) * 0.7 + 0.15), 0, 255).astype(np.uint8))
        scales.append(scale)
    return np.stack(channels, -1), scales


def preview(rgb, mask8, name, zenith, horizon, ground, sky, lamp, sun, sun_disc=0.0):
    """What the app does each frame: tint the three passes, add the view through the glass, tone map."""
    lin = (rgb.astype(np.float32) / 255) ** 2
    h, w = mask8.shape
    v = np.linspace(0, 1, h)[:, None]
    up = np.clip((0.56 - v) / 0.56, 0, 1)[..., None] ** 0.6
    haze = np.exp(-np.abs(v - 0.56) / 0.02)[..., None]
    view = np.where(v[..., None] < 0.56, np.array(horizon) * (1 - up) + np.array(zenith) * up,
                    np.array(ground) + (np.array(horizon) - ground) * np.exp(-(v[..., None] - 0.56) / 0.07))
    view = np.broadcast_to(view + haze * np.array(horizon) * 0.15, (h, w, 3))
    out = lin[..., :1] * sky + lin[..., 1:2] * lamp + lin[..., 2:] * sun + (mask8.astype(np.float32) / 255)[..., None] * view
    out = 1 - np.exp(-out)
    out = np.where(out <= 0.0031308, out * 12.92, 1.055 * np.maximum(out, 1e-6) ** (1 / 2.4) - 0.055)
    Image.fromarray((out * 255 + 0.5).astype(np.uint8)).save(OUT / f"preview-{name}.png")


def previews(rgb, m):
    V = np.array
    preview(rgb, m, "noon", V([.16, .38, .95]), V([.95, 1.25, 1.6]), V([.55, .68, .8]), V([1.45, 1.55, 1.72]), V([.10, .095, .085]), V([1.5, 1.44, 1.32]))
    preview(rgb, m, "golden", V([.12, .20, .42]), V([1.9, .85, .32]), V([.20, .14, .13]), V([.62, .50, .46]), V([.10, .085, .065]), V([2.3, 1.15, .42]))
    preview(rgb, m, "blue", V([.012, .035, .12]), V([.16, .20, .36]), V([.012, .02, .045]), V([.055, .085, .17]), V([.42, .33, .24]), V([0, 0, 0]))
    preview(rgb, m, "night", V([.0015, .003, .008]), V([.010, .014, .026]), V([.002, .003, .005]), V([.003, .005, .010]), V([.085, .068, .052]), V([0, 0, 0]))


def opening(mask8):
    """Bounding box of the main window's clear area, normalised from the top left."""
    h, w = mask8.shape
    on = mask8 > 127
    cols = on[h // 2]
    x0 = x1 = w // 2
    while cols[x0 - 1]:
        x0 -= 1
    while cols[x1]:
        x1 += 1
    ys = np.nonzero(on[:, x0:x1].any(1))[0]
    return [round(float(v), 5) for v in (x0 / w, ys[0] / h, x1 / w, (ys[-1] + 1) / h)]


# How far the grid of distances reaches, as a share of the frame, and its size.
EDGE, GRID = 0.1, (481, 273)


def depth():
    """Distances along the optical axis in tenths of a millimetre, from the bottom left. The plate is hung
    on them in the app, so it moves like a room when the head does. The glass counts as its outer pane."""
    import bpy
    from mathutils import Vector
    scene = build("A")
    for ob in list(scene.objects):
        if ob.type == "MESH" and ob.data.name.split(".")[0].endswith(" pane"):
            bpy.data.objects.remove(ob)
    bpy.context.view_layer.update()
    deps, eye = bpy.context.evaluated_depsgraph_get(), scene.camera
    turn, at, tan = eye.matrix_world.to_3x3(), Vector(EYE), math.tan(math.radians(FOV_Y / 2))
    w, h = GRID
    out = np.zeros((h, w), np.float32)
    for j in range(h):
        for i in range(w):
            u, v = -EDGE + (1 + 2 * EDGE) * i / (w - 1), -EDGE + (1 + 2 * EDGE) * j / (h - 1)
            ray = turn @ Vector(((2 * (u + SHIFT[0]) - 1) * tan * 16 / 9, (2 * (v + SHIFT[1]) - 1) * tan, -1))
            hit, where, *_ = scene.ray_cast(deps, at, ray.normalized())
            far = (where - at).length / ray.length if hit else 9.0
            z = at.z
            for _ in range(4):                          # the outer pane follows the bend of the wall
                pane_ = (bend(OUTER, z) - at.y) / ray.y if ray.y > 1e-3 else 9.0
                z = at.z + ray.z * pane_
            wall = (bend(0, z) - at.y) / ray.y if ray.y > 1e-3 else 9.0
            # The windows beside are only glimpsed: flat as the wall, they have no edge to tear.
            out[j, i] = min(far, pane_ if abs(at.x + ray.x * wall) < PITCH / 2 else wall, 6.5) * 10_000
    for _ in range(2):                                  # a step between two points would show as teeth
        p = np.pad(out, 1, mode="edge")
        out = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:] + 4 * p[1:-1, 1:-1]) / 8
    (ASSETS / "cabin-depth.bin").write_bytes(np.round(out).astype("<u2").tobytes())
    print("cabin-depth.bin", out.size * 2, "nearest", out.min() / 10, "mm, furthest", out.max() / 10, "mm")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--final", action="store_true")
    ap.add_argument("--post", action="store_true")
    ap.add_argument("--depth", action="store_true")
    ap.add_argument("--passes", default="ABCM")
    ap.add_argument("--width", type=int)
    ap.add_argument("--spp", type=int)
    ap.add_argument("--device", default="GPU")
    o = ap.parse_args()
    if o.depth:
        return depth()
    width, spp = o.width or (2560 if o.final else 640), o.spp or (256 if o.final else 64)
    OUT.mkdir(parents=True, exist_ok=True)
    tag = "final" if o.final else "draft"
    files = {k: OUT / f"{tag}-{k}.exr" for k in "ABCM"}
    if not o.post:
        for k in o.passes:
            render(k, width, 128 if k == "M" else spp, o.device, files[k])
    raw = {k: load(f) for k, f in files.items()}
    mask = np.clip(raw["M"], 0, 1)
    mask8 = np.floor(mask * 255 + 0.5).astype(np.uint8)
    rgb, scales = pack([raw[k] for k in "ABC"], mask)
    box = opening(mask8)
    print("opening", box, "height", round(box[3] - box[1], 3), "centre", (box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
    print("scales", scales, "centre transmission", mask8[mask8.shape[0] // 2, mask8.shape[1] // 2] / 255)
    previews(rgb, mask8)
    if o.final:
        export(rgb, mask8, scales, box)


def export(rgb, mask8, scales, box):
    h, w = mask8.shape
    Image.fromarray(rgb).save(ASSETS / "cabin.webp", lossless=True, quality=100, method=6)
    Image.fromarray(np.repeat(mask8[..., None], 3, -1)).save(ASSETS / "cabin-mask.webp", lossless=True, quality=100, method=6)
    meta = dict(width=w, height=h, fovY=FOV_Y, yawDeg=YAW, pitchDeg=0.0, shiftX=SHIFT[0], shiftY=SHIFT[1],
                scaleA=round(scales[0], 6), scaleB=round(scales[1], 6), scaleC=round(scales[2], 6), opening=box, seatSide="R")
    (ASSETS / "cabin.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    check(rgb, mask8)


def check(rgb, mask8):
    """Read the assets back as the app will and hold them to what it relies on."""
    meta = json.loads((ASSETS / "cabin.json").read_text(encoding="utf-8"))
    light, mask = Image.open(ASSETS / "cabin.webp"), Image.open(ASSETS / "cabin-mask.webp")
    size = (meta["width"], meta["height"])
    assert light.format == mask.format == "WEBP" and light.mode == mask.mode == "RGB"
    assert light.size == mask.size == size == (2560, 1440)
    light, mask = np.asarray(light), np.asarray(mask)
    assert (light == rgb).all() and (mask == mask8[..., None]).all(), "not lossless"
    assert (ASSETS / "cabin.webp").stat().st_size < 2.5e6
    w, h = size
    x0, y0, x1, y1 = meta["opening"]
    assert mask[int((y0 + y1) / 2 * h), int((x0 + x1) / 2 * w), 0] / 255 > 0.95
    beside = [int((x0 - 0.06) * w), int((x1 + 0.06) * w)]
    assert (mask[:, beside] == 0).all(), "the wall lets light through"
    assert 0.84 <= y1 - y0 <= 0.88 and abs((x0 + x1) / 2 - 0.5) < 0.004
    for name in ("cabin.webp", "cabin-mask.webp", "cabin.json"):
        print(name, (ASSETS / name).stat().st_size)


if __name__ == "__main__":
    sys.exit(main())
