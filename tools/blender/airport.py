"""Airport kit -> src-tauri/assets/airport.glb. Original, generic geometry; no textures.

  python airport.py                        build, quantize, check
  python airport.py preview <view> [night] render out/airport/<view>-<day|night>.png (a view or a piece name)

Coordinates here are the app's: x right, y up, +z airside, metres. Only Piece.mesh() knows Blender's axes.
"""
import math, random, subprocess, sys
from contextlib import contextmanager
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
OUT = HERE / "out/airport"
GLB = HERE.parents[1] / "src-tauri/assets/airport.glb"

MATERIALS = {  # sRGB, roughness, metallic
    "white": ("eef0f1", .45, 0), "wall": ("cfcac1", .8, 0), "roof": ("8f989f", .42, .3), "concrete": ("a9a8a3", .9, 0),
    "steel": ("3f474e", .45, .4), "glazing": ("4d6678", .1, 0), "yellow": ("f2b41c", .5, 0), "navy": ("16365c", .45, 0),
    "lamp": ("ffb02e", .4, 0), "dark": ("17191c", .28, 0), "tire": ("1d1d1e", .92, 0), "lightface": ("fff4dc", .4, 0),
    "leaf": ("56743f", .9, 0), "bark": ("5b4634", .95, 0),
}
X, Y, Z = np.eye(3)
V = lambda *a: np.array(a, float)
clamp = lambda v, a, b: max(a, min(b, v))


class Piece:
    """Collects faces; `rnd` is seeded by name so a rebuild gives the same windows."""

    def __init__(s, name, reach=1.0):
        s.name, s.reach, s.rnd = name, reach, random.Random(name)
        s.v, s.index, s.f, s.m, s.group = [], {}, [], Matrix(), 0

    @contextmanager
    def at(s, x=0, y=0, z=0, ry=0, rx=0, mirror=False):
        old = s.m
        s.m = old @ Matrix.Translation((x, y, z)) @ Matrix.Rotation(math.radians(ry), 4, "Y") @ \
            Matrix.Rotation(math.radians(rx), 4, "X") @ Matrix.Diagonal((-1 if mirror else 1, 1, 1, 1))
        yield
        s.m = old

    def add(s, mat, pts, faces, smooth=False, out=None, cols=None):
        """Winding is settled here: towards `out`, or away from the shape's own middle."""
        pts = [V(*q) for q in pts]
        mid, turn = sum(pts) / len(pts), 0
        for f in faces:
            a = pts[f[0]]
            n = sum(np.cross(pts[f[i]] - a, pts[f[i + 1]] - a) for i in range(1, len(f) - 1))
            turn += n @ (out if out is not None else a - mid)
        flip = (turn < 0) != (s.m.determinant() < 0)
        s.group += 1
        ids = []
        for q in pts:
            q = tuple(round(c, 4) for c in s.m @ Vector(q))
            key = (q, s.group if smooth else 0)  # flat faces may share points, each smooth surface keeps its own
            if key not in s.index:
                s.index[key] = len(s.v)
                s.v.append(q)
            ids.append(s.index[key])
        for k, f in enumerate(faces):
            c = cols[k] if cols else None
            g = [ids[i] for i in f]
            s.f.append((g[::-1], mat, smooth, c and c[::-1]) if flip else (g, mat, smooth, c))

    def poly(s, mat, pts, out, col=None):
        s.add(mat, pts, [list(range(len(pts)))], out=V(*out), cols=[[col] * len(pts)] if col else None)

    def panel(s, mat, o, u, v, nu=1, nv=1, out=Z, smooth=False, val=None):
        """A grid; `val(i, j)` gives a pane's (bottom, top) brightness and makes the panes separate."""
        o, u, v = V(*o), V(*u), V(*v)
        pts = [o + u * i / nu + v * j / nv for j in range(nv + 1) for i in range(nu + 1)]
        cells = [(i, j) for j in range(nv) for i in range(nu)]
        faces = [[j * (nu + 1) + i, j * (nu + 1) + i + 1, (j + 1) * (nu + 1) + i + 1, (j + 1) * (nu + 1) + i] for i, j in cells]
        cols = [(lambda b, t: [b, b, t, t])(*val(*c)) for c in cells] if val else None
        s.add(mat, pts, faces, smooth, V(*out), cols)

    def strip(s, mat, line, x0, x1, out=Y, nx=1, smooth=True):
        """A (z, y) line swept along x."""
        n = len(line)
        pts = [(x0 + (x1 - x0) * i / nx, y, z) for i in range(nx + 1) for z, y in line]
        s.add(mat, pts, [[i * n + k, i * n + k + 1, (i + 1) * n + k + 1, (i + 1) * n + k] for i in range(nx) for k in range(n - 1)],
              smooth, V(*out))

    def obox(s, mat, o, a, b, c, skip="", na=1, nc=1, bs=()):
        """Box from a corner and three edges; skip hides faces: l r (a), b t (b), k f (c). `bs` cuts the sides at heights 0..1."""
        o, a, b, c = V(*o), V(*a), V(*b), V(*c)
        bs = [0, *bs, 1]
        for key, base, u, nu, out in (("k", o, a, na, -c), ("f", o + c, a, na, c), ("l", o, c, nc, -a), ("r", o + a, c, nc, a)):
            if key not in skip:
                pts = [base + u * i / nu + b * h for h in bs for i in range(nu + 1)]
                w = nu + 1
                s.add(mat, pts, [[j * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i]
                                 for j in range(len(bs) - 1) for i in range(nu)], out=out)
        if "b" not in skip: s.panel(mat, o, a, c, na, nc, -b)
        if "t" not in skip: s.panel(mat, o + b, a, c, na, nc, b)

    def box(s, mat, x0, x1, y0, y1, z0, z1, skip="", **k):
        s.obox(mat, (x0, y0, z0), X * (x1 - x0), Y * (y1 - y0), Z * (z1 - z0), skip, **k)

    def loft(s, mat, rings, smooth=False, caps="", closed=True):
        n = len(rings[0])
        pts = [q for r in rings for q in r]
        faces = [[k * n + i, k * n + (i + 1) % n, (k + 1) * n + (i + 1) % n, (k + 1) * n + i]
                 for k in range(len(rings) - 1) for i in range(n if closed else n - 1)]
        s.add(mat, pts, faces, smooth)
        mid = [sum(V(*q) for q in r) / n for r in rings]
        if "0" in caps: s.poly(mat, rings[0], mid[0] - mid[-1])
        if "1" in caps: s.poly(mat, rings[-1], mid[-1] - mid[0])

    def tube(s, mat, a, b, r0, r1=None, n=6, caps="", smooth=True):
        a, b = V(*a), V(*b)
        d = (b - a) / np.linalg.norm(b - a)
        u = np.cross(d, X if abs(d[0]) < .9 else Y); u /= np.linalg.norm(u)
        w = np.cross(d, u)
        ring = lambda c, r: [c + r * (u * math.cos(t) + w * math.sin(t)) for t in (math.tau * (i + .5) / n for i in range(n))]
        s.loft(mat, [ring(a, r0), ring(b, r0 if r1 is None else r1)], smooth, caps)

    def hull(s, mat, prof, w, b=.07, x=0):
        """A vehicle body: side profile [(z, y)] across width w, with a chamfer down both sides."""
        c = sum(V(*q) for q in prof) / len(prof)
        inner = [V(*q) - np.clip((V(*q) - c) / b, -1, 1) * b for q in prof]
        ring = lambda px, line: [(px, y, z) for z, y in line]
        s.loft(mat, [ring(x - w / 2, inner), ring(x - w / 2 + b, prof), ring(x + w / 2 - b, prof), ring(x + w / 2, inner)], caps="01")

    def glass(s, o, u, v, nu, nv, out, val, bar=.09, depth=.16, mat="steel", rows=True):
        """Panes 2 cm proud of the wall behind them, and the bars between."""
        o, u, v, n = V(*o), V(*u), V(*v), V(*out)
        lu, lv = np.linalg.norm(u), np.linalg.norm(v)
        s.panel("glazing", o + n * .02, u, v, nu, nv, n, val=val)
        for i in range(nu + 1):
            s.obox(mat, o + u * i / nu - u / lu * bar / 2, u / lu * bar, v, n * depth, "kbt")
        for j in range(nv + 1) if rows else ():
            s.obox(mat, o + v * j / nv - v / lv * bar * (0 if j == 0 else 1 if j == nv else .5), u, v / lv * bar, n * depth * .7, "klr")

    def wheel(s, x, z, r, w=.3, n=12, arch=True):
        sx = 1 if x > 0 else -1
        disc = lambda px, rr, m: [(px, r + rr * math.sin(t), z + rr * math.cos(t)) for t in (math.tau * i / m for i in range(m))]
        s.loft("tire", [disc(x - sx * w, r, n), disc(x, r, n)], True)
        s.poly("tire", disc(x, r, n), (sx, 0, 0))
        s.poly("white", disc(x + sx * .02, r * .52, max(6, n - 4)), (sx, 0, 0))
        if not arch: s.poly("tire", disc(x - sx * w, r, n), (-sx, 0, 0))  # nothing hides the inner side
        if arch: s.poly("dark", [q for q in disc(x - sx * .03, r * 1.2, 14) if q[1] > r * .5], (sx, 0, 0))

    def mesh(s, occluders=()):
        """Blender mesh with AO in 'Col'. Occluders are (piece, dx) neighbours that cast but are not exported."""
        me = bpy.data.meshes.new(s.name)
        me.from_pydata([(x, -z, y) for x, y, z in s.v], [], [f[0] for f in s.f])
        names = sorted({f[1] for f in s.f}, key=list(MATERIALS).index)
        for n in names: me.materials.append(bpy.data.materials[n])
        me.polygons.foreach_set("material_index", [names.index(f[1]) for f in s.f])
        me.polygons.foreach_set("use_smooth", [f[2] for f in s.f])
        me.update()
        normals = np.empty(len(me.loops) * 3, "f4"); me.corner_normals.foreach_get("vector", normals)
        normals = normals.reshape(-1, 3)
        V3, F3 = [Vector((x, -z, y)) for x, y, z in s.v], [f[0] for f in s.f]
        for q, dx in occluders:
            F3 = F3 + [[i + len(V3) for i in f[0]] for f in q.f]
            V3 = V3 + [Vector((x + dx, -z, y)) for x, y, z in q.v]
        F3 = F3 + [[len(V3) + i for i in range(4)]]
        V3 = V3 + [Vector((x * 900, y * 900, -.01)) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        tree, memo, col, loop = BVHTree.FromPolygons(V3, F3), {}, [], 0
        for f, mat, smooth, fixed in s.f:
            mid = sum((V3[i] for i in f), Vector()) / len(f)
            for k, i in enumerate(f):
                if fixed: a = fixed[k]
                elif mat == "glazing": a = .4
                elif mat in ("lightface",): a = 1
                else:
                    n = Vector(normals[loop + k]); key = (i, *(round(c, 2) for c in n))
                    if key not in memo: memo[key] = occlusion(tree, V3[i], n, mid, s.reach)
                    a = memo[key]
                col += [a, a, a, 1]
            loop += len(f)
        layer = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
        layer.data.foreach_set("color", col)
        me.color_attributes.active_color = layer
        return me


RAYS = [(math.sqrt(u) * math.cos(t), math.sqrt(u) * math.sin(t), math.sqrt(1 - u))
        for u, t in (((i + .5) / 72, i * 2.399963) for i in range(72))]


def occlusion(tree, p, n, mid, reach):
    turn = n.to_track_quat("Z", "Y")
    dirs = [turn @ Vector(r) for r in RAYS]
    # A corner buried in a neighbouring solid sees only back faces: sample further into its own face instead.
    for t in (.002, .12, .35, .7):
        o, lost, inside = p.lerp(mid, t) + n * .015, 0, 0
        for d in dirs:
            _, hn, _, dist = tree.ray_cast(o, d, reach)
            if dist is not None:
                lost += 1 - dist / reach
                inside += hn.dot(d) > 0
        if inside < len(dirs) * .3: break
    return clamp(1.04 - 1.12 * lost / len(dirs), .35, 1)


def ring(r, y, n, x=0, z=0, sx=1, sz=1):
    return [(x + r * sx * math.cos(t), y, z + r * sz * math.sin(t)) for t in (math.tau * (i + .5) / n for i in range(n))]


# ---------------------------------------------------------------- terminal

def top(z): return 18.3 - (3.4 * ((z + 9) / 12) ** 2 if z > -9 else 5.1 * ((z + 9) / 18.5) ** 2)
def soffit(z): return top(z) - .3 - .6 * clamp(min((3 - z) / 4.2, (z + 27.5) / 3), 0, 1)

ROOF_Z = [3, 1, -1.2, -4, -7, -10.5, -14, -18, -22.5, -26, -27.5]
FLOORS = [4.3, 6.9, 9.5, 12.1]
GLASS_Z, WALL_Z, BLOCK_Z, BACK_Z = -1.2, -3, -26, -32


def lounge(p):
    """Gate lounge bright, upper hall softer, with whole sections turned down."""
    section = [p.rnd.choice((1, 1, .9, .78, .62)) for _ in range(20)]
    def val(i, j):
        v = (.95, .84, .68, .52)[j] * section[i // 4 + 5 * (j > 1)] + p.rnd.uniform(-.07, .05)
        return clamp(v * .66, .35, 1), clamp(v, .35, 1)
    return val


def offices(p, lit=.6, dim=.4):
    """Independent rooms: some on, some off."""
    def val(i, j):
        v = p.rnd.uniform(.75, 1) if p.rnd.random() < lit else p.rnd.uniform(.35, .35 + dim * .4)
        return v * .9 if v > .4 else v, v
    return val


def terminal_shell(p, x0, x1):
    """What the bay and the end cap share, so that they meet exactly."""
    p.strip("roof", [(z, top(z)) for z in ROOF_Z], x0, x1)
    p.strip("white", [(z, soffit(z)) for z in ROOF_Z[:3]], x0, x1, -Y, nx=max(1, round((x1 - x0) / 10)))
    p.strip("white", [(z, soffit(z)) for z in ROOF_Z[-2:]], x0, x1, -Y)
    for z, out in ((3, Z), (-27.5, -Z)):
        p.panel("white", (x0, soffit(z), z), X * (x1 - x0), Y * (top(z) - soffit(z)), out=out)


def terminal():
    p = Piece("terminal", 6)
    terminal_shell(p, -30, 30)
    for i in range(12):  # standing seams
        x = -27.5 + 5 * i
        for dx, out in ((-.06, -X), (.06, X)):
            p.add("roof", [(x + dx, top(z) + h, z) for z in ROOF_Z for h in (0, .14)],
                  [[2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2] for k in range(len(ROOF_Z) - 1)], True, out)
        p.strip("roof", [(z, top(z) + .14) for z in ROOF_Z], x - .06, x + .06)
    for x in (-20, 0, 20):  # rooflights
        zs = [-3.5, -7, -10.5, -14, -17.5, -21]
        for k, (a, b) in enumerate(zip(zs, zs[1:])):
            v = p.rnd.uniform(.55, .85)
            p.poly("glazing", [(x + sx * 1.3, top(z) + .22, z) for sx, z in ((-1, a), (1, a), (1, b), (-1, b))], Y, v)
            p.obox("white", (x - 1.45, top(b) - .1, b - .06), X * 2.9, Y * .38, Z * .12, "b")
        for sx in (-1, 1):
            p.add("white", [(x + sx * w, top(z) + h, z) for z in zs for w, h in ((1.45, -.02), (1.45, .28), (1.3, .28))],
                  [[3 * k + j, 3 * k + j + 1, 3 * k + j + 4, 3 * k + j + 3] for k in range(5) for j in (0, 1)], out=V(sx, 1, 0))
        p.obox("white", (x - 1.45, top(-3.5) - .1, -3.5), X * 2.9, Y * .38, Z * .12, "bk")
    # airside glazing
    val, head = lounge(p), soffit(GLASS_Z)
    for j, y in enumerate(FLOORS):
        h = (FLOORS + [head])[j + 1] - y
        p.panel("glazing", (-30, y, GLASS_Z), X * 60, Y * h, 24, 1, val=lambda i, _, j=j: val(i, j))
        if j: p.box("white" if j == 2 else "steel", -30, 30, y - (.22 if j == 2 else .05), y + (.22 if j == 2 else .05), GLASS_Z, GLASS_Z + .14, "klr")
    for i in range(24):
        p.box("steel", -30.05 + 2.5 * i, -29.95 + 2.5 * i, 4.3, head, GLASS_Z, GLASS_Z + .24, "kbt")
    for x in range(-25, 30, 10):  # branching columns carry the overhang
        fork = (x, 9.6, .1)
        p.tube("white", (x, 4.3, -.45), fork, .2, .16)
        for dx in (-3, 3): p.tube("white", fork, (x + dx, soffit(1.4) + .05, 1.4), .15, .1)
        p.box("lightface", x - 2, x + 2, soffit(.2) - .13, soffit(.2) - .05, .1, .24)
    # concourse slab with its rail
    p.box("white", -30, 30, 3.5, 4.3, GLASS_Z, 0, "klrb")
    p.panel("concrete", (-30, 3.5, WALL_Z), X * 60, Z * -WALL_Z, 12, 1, -Y)
    p.box("navy", -30, 30, 3.62, 3.8, 0, .03, "klr")
    for y in (4.85, 5.35): p.box("steel", -30, 30, y - .025, y + .025, -.12, -.07, "lr")
    for i in range(12): p.box("steel", -27.53 + 5 * i, -27.47 + 5 * i, 4.3, 5.33, -.12, -.06, "btk")
    # service level
    p.panel("wall", (-30, 0, WALL_Z), X * 60, Y * 3.5, 24, 2)
    for x in range(-25, 30, 10):
        p.box("concrete", x - .35, x + .35, 0, 3.5, -1.15, -.45, "bt", bs=(.3,))
        p.box("yellow", x - .4, x + .4, 0, 1.1, -1.2, -.4, "b")
        p.box("lightface", x + 2.4, x + 3.6, 3.42, 3.48, -1.7, -1.5, "t")
    for x, lit in ((-20, 0), (10, 1), (24, 0)):  # vehicle doors, one open onto the lit baggage hall
        w = 2.6 if x != 24 else 1.7
        for a, b in ((-w - .2, -w), (w, w + .2)): p.box("yellow", x + a, x + b, 0, 3, WALL_Z, WALL_Z + .2, "kb")
        p.box("steel", x - w - .2, x + w + .2, 3, 3.35, WALL_Z, WALL_Z + .3, "k")
        if lit:
            p.panel("glazing", (x - w, 0, WALL_Z + .03), X * 2 * w, Y * 3, 4, 1, val=lambda i, j: (.45 + .1 * (i % 2), .85))
            p.box("dark", x - w, x + w, .75, .95, WALL_Z + .03, WALL_Z + .5, "klr")
        else:
            for k in range(6): p.box("roof", x - w, x + w, .5 * k + .04, .5 * k + .46, WALL_Z, WALL_Z + .08, "klr")
    p.glass((-13.6, 1, WALL_Z), X * 7.2, Y * 1.7, 5, 1, Z, offices(p, .8))
    p.glass((14.4, 1, WALL_Z), X * 4.8, Y * 1.7, 3, 1, Z, offices(p, .7))
    p.glass((-2.4, 0, WALL_Z), X * 4.8, Y * 2.7, 4, 1, Z, lambda i, j: (.8, 1), mat="white")
    p.box("navy", -3, 3, 2.85, 3.1, WALL_Z, -1.3, "k")
    p.box("steel", 6, 7, 0, 2.2, WALL_Z, WALL_Z + .08, "kb")
    p.box("roof", -29, -27.6, 0, 1.9, WALL_Z, -2.2, "kb"); p.box("roof", 27.7, 28.9, 0, 1.5, WALL_Z, -2.3, "kb")
    # landside block
    p.panel("concrete", (-30, 11, BLOCK_Z), X * 60, Z * (BACK_Z - BLOCK_Z), 6, 1, Y)
    p.panel("wall", (-30, 0, BACK_Z), X * 60, Y * 11.5, 6, 4, -Z)
    p.panel("white", (-30, 11, BACK_Z + .3), X * 60, Y * .5); p.panel("white", (-30, 11.5, BACK_Z), X * 60, Z * .3, out=Y)
    p.glass((-30, 1.2, BACK_Z), X * 60, Y * 2.6, 16, 1, -Z, offices(p, .8), mat="white")
    p.glass((-30, 5.6, BACK_Z), X * 60, Y * 3.4, 16, 1, -Z, lounge(p), mat="white")
    p.box("white", -30, 30, 4, 4.3, BACK_Z - 2.6, BACK_Z, "flr")
    p.panel("glazing", (-30, 11, BLOCK_Z), X * 60, Y * (soffit(BLOCK_Z) - 11), 12, 1, -Z, val=lambda i, j: (.6, .7))
    for x, w in ((-22, 5), (-9, 3.5), (8, 6), (21, 3.5)):
        p.box("roof", x - w / 2, x + w / 2, 11, 12.7, -30.6, -28.2, "b")
        p.tube("steel", (x, 12.7, -29.4), (x, 12.95, -29.4), .75, n=10, caps="1")
    return p


def terminal_end():
    p = Piece("terminal_end", 6)
    w, r = 2.5, 5
    terminal_shell(p, 0, r)
    zs = ROOF_Z
    p.add("white", [(r, f(z), z) for z in zs for f in (soffit, top)], [[2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2] for k in range(len(zs) - 1)], out=X)
    p.strip("white", [(z, soffit(z)) for z in zs[2:-1]], w, r, -Y)
    val, cols = lounge(p), [GLASS_Z + (BLOCK_Z - GLASS_Z) * i / 10 for i in range(11)]
    for j, y in enumerate(FLOORS):
        up = lambda z: FLOORS[j + 1] if j < 3 else soffit(z)
        p.panel("glazing", (0, y, GLASS_Z), X * w, Y * (up(GLASS_Z) - y), val=lambda i, _: val(0, j))
        for i, (a, b) in enumerate(zip(cols, cols[1:])):
            lo, hi = val(i, j)
            p.add("glazing", [(w, y, a), (w, y, b), (w, up(b), b), (w, up(a), a)], [[0, 1, 2, 3]], out=X, cols=[[lo, lo, hi, hi]])
        if j:
            h, m = (.22, "white") if j == 2 else (.05, "steel")
            p.box(m, 0, w + .14, y - h, y + h, GLASS_Z, GLASS_Z + .14, "kl"); p.box(m, w, w + .14, y - h, y + h, BLOCK_Z, GLASS_Z, "lkf")
    for z in cols: p.box("steel", w, w + .24, 4.3, soffit(z), z - .05, z + .05, "lbt")
    p.box("steel", -.05, .05, 4.3, soffit(GLASS_Z), GLASS_Z, GLASS_Z + .24, "kbt")
    p.box("white", w - .12, w + .26, 4.3, soffit(GLASS_Z), GLASS_Z - .12, GLASS_Z + .26, "bt")
    p.box("white", 0, w + .8, 3.5, 4.3, BLOCK_Z, 0, "lk", nc=6)
    p.box("navy", 0, w + .83, 3.62, 3.8, 0, .03, "kl"); p.box("navy", w + .8, w + .83, 3.62, 3.8, BLOCK_Z, 0, "lkf")
    for y in (4.85, 5.35):
        p.box("steel", 0, w + .72, y - .025, y + .025, -.12, -.07, "l"); p.box("steel", w + .67, w + .72, y - .025, y + .025, BLOCK_Z, -.12, "k")
    for z in cols[1:]: p.box("steel", w + .67, w + .72, 4.3, 5.33, z, z + .06, "bt")
    p.panel("wall", (0, 0, WALL_Z), X * w, Y * 3.5, 1, 2)
    p.panel("wall", (w, 0, BLOCK_Z), Z * (WALL_Z - BLOCK_Z), Y * 3.5, 8, 2, X)
    p.box("concrete", w - .1, w + .6, 0, 3.5, -1.1, -.4, "bt", bs=(.3,)); p.box("yellow", w - .15, w + .65, 0, 1.1, -1.15, -.35, "b")
    p.glass((w, 1, -12), Z * 7, Y * 1.7, 5, 1, X, offices(p, .7))
    p.glass((w, 0, -21), Z * 3.4, Y * 2.6, 2, 1, X, lambda i, j: (.8, .95), mat="white")
    # landside block's end
    p.panel("concrete", (0, 11, BLOCK_Z), X * w, Z * (BACK_Z - BLOCK_Z), out=Y)
    p.panel("wall", (0, 0, BACK_Z), X * w, Y * 11.5, 1, 4, -Z)
    p.panel("wall", (w, 0, BACK_Z), Z * (BLOCK_Z - BACK_Z), Y * 11.5, 2, 4, X)
    p.panel("white", (w - .3, 11, BACK_Z), Z * 6, Y * .5, out=-X); p.panel("white", (w - .3, 11.5, BACK_Z), X * .3, Z * 6, out=Y)
    p.panel("white", (0, 11.5, BACK_Z), X * (w - .3), Z * .3, out=Y); p.panel("white", (0, 11, BACK_Z + .3), X * (w - .3), Y * .5)
    p.glass((w, 5.6, -31), Z * 4, Y * 3.4, 2, 1, X, offices(p, .8), mat="white")
    p.panel("glazing", (0, 11, BLOCK_Z), X * w, Y * (soffit(BLOCK_Z) - 11), out=-Z, val=lambda i, j: (.6, .7))
    return p


# ---------------------------------------------------------------- gate

def jetbridge():
    p = Piece("jetbridge", 3)
    def tunnel(w, y0, y1, z0, z1, n, ends="01"):
        c = .35
        sec = [(-w, y0), (-w, y1 - c), (-w + c, y1), (w - c, y1), (w, y1 - c), (w, y0)]
        p.loft("white", [[(x, y, z) for x, y in sec] for z in np.linspace(z0, z1, 4)], caps=ends)
        for sx in (-1, 1):
            p.glass((sx * w, y0 + 1.15, z0 + .4), Z * (z1 - z0 - .8), Y * 1.25, n, 1, V(sx, 0, 0), offices(p, .85), bar=.12, depth=.09)
            p.box("navy", min(sx * w, sx * (w + .03)), max(sx * w, sx * (w + .03)), y0 + .45, y0 + .6, z0 + .1, z1 - .1, "kf" + "rl"[sx > 0])
    # rotunda on its column, and the link back to the terminal
    p.tube("concrete", (0, 0, 0), (0, .35, 0), 1.1, .95, n=12, caps="1")
    p.tube("steel", (0, .35, 0), (0, 3.5, 0), .42, n=12); p.tube("steel", (0, 3.3, 0), (0, 3.85, 0), .6, 1.7, n=12)
    p.loft("white", [ring(1.95, y, 16) for y in (3.85, 5.0)], True); p.loft("white", [ring(1.95, y, 16) for y in (6.55, 7.15)], True)
    r = ring(1.9, 5, 16)
    for i in range(16):
        a, b = r[i], r[(i + 1) % 16]
        p.add("glazing", [a, b, (b[0], 6.55, b[2]), (a[0], 6.55, a[2])], [[0, 1, 2, 3]], out=V(a[0], 0, a[2]), cols=[[.75, .75, .95, .95]])
    p.loft("roof", [ring(2.05, 7.15, 16), ring(2.05, 7.27, 16), ring(.8, 7.5, 16)], caps="01")
    p.loft("white", [ring(2.0, 3.85, 16), ring(1.7, 3.8, 16)])
    tunnel(1.4, 3.9, 6.8, -4.2, -1.5, 2); tunnel(1.4, 3.9, 6.8, 1.5, 14, 8)
    tunnel(1.62, 3.72, 7.05, 12.2, 23.2, 7)
    p.box("steel", -1.66, 1.66, 3.68, 7.09, 12.1, 12.35); p.box("steel", -1.3, 1.3, 3.62, 3.9, 1.8, 22.8, "t", nc=5)
    # wheeled bogie
    for sx in (-1, 1):
        p.box("white", sx * 1.95 - .2, sx * 1.95 + .2, 1.9, 6.6, 17.8, 18.3); p.box("steel", sx * 1.95 - .13, sx * 1.95 + .13, .75, 1.9, 17.92, 18.18, "bt")
        p.tube("steel", (sx * 1.2, 1.1, 18.05), (sx * 1.85, 2.6, 18.05), .06)
        for dx in (0, .55): p.wheel(sx * (.95 + dx) + sx * .15, 18.05, .5, .34, 12, arch=False)
    p.box("steel", -2.2, 2.2, 3.35, 3.68, 17.75, 18.35); p.box("yellow", -2.1, 2.1, .78, 1.12, 17.75, 18.35)
    p.box("lamp", 1.88, 2.02, 6.6, 6.78, 17.98, 18.12, "b")
    # cab: a hollow room whose mouth is the opening in the +z face
    cw, y0, y1, zb, zf = 2.15, 3.65, 7.45, 22.8, 25.2
    ox, oy0, oy1 = 1.35, 4.2, 6.75
    sec = [(-cw, y0), (-cw, y1 - .5), (-cw + .6, y1), (cw - .6, y1), (cw, y1 - .5), (cw, y0)]
    p.loft("white", [[(x, y, z) for x, y in sec] for z in (zb, zf)], caps="0")
    p.box("white", -cw, -ox, y0, oy1, zf - .04, zf, "k"); p.box("white", ox, cw, y0, oy1, zf - .04, zf, "k")
    p.box("white", -ox, ox, y0, oy0, zf - .04, zf, "k"); p.poly("white", [(-cw, oy1, zf), (cw, oy1, zf), (cw, y1 - .5, zf), (cw - .6, y1, zf), (-cw + .6, y1, zf), (-cw, y1 - .5, zf)], Z)
    for sx in (-1, 1):
        p.glass((sx * cw, 5.05, zb + .3), Z * 1.8, Y * 1.5, 2, 1, V(sx, 0, 0), lambda i, j: (.7, .9))
        p.poly("wall", [(sx * ox, oy0, zb + .1), (sx * ox, oy0, zf), (sx * ox, oy1, zf), (sx * ox, oy1, zb + .1)], (-sx, 0, 0))
    p.glass((-ox + .1, oy0, zb + .12), X * (2 * ox - .2), Y * 2.45, 2, 1, Z, lambda i, j: (.8, 1), mat="white")
    p.panel("steel", (-ox, oy0, zb + .1), X * 2 * ox, Z * (26 - zb - .1), out=Y, nv=3)
    p.panel("wall", (-ox, oy1, zb + .1), X * 2 * ox, Z * (zf - zb - .1), out=-Y); p.box("lightface", -.7, .7, oy1 - .06, oy1 - .02, 23.6, 23.9, "t")
    for k, (g, z) in enumerate(((.42, 25.2), (.28, 25.36), (.42, 25.52), (.28, 25.68), (.42, 25.84))):  # bellows
        z1 = z + .16
        for x0, x1, a, b in ((-ox - g, -ox, oy0 - .15, oy1 + g), (ox, ox + g, oy0 - .15, oy1 + g), (-ox, ox, oy1, oy1 + g)):
            p.box("dark" if k % 2 == 0 else "steel", x0, x1, a, b, z, z1, "" if k == 4 else "b")
    p.box("yellow", -ox, ox, oy0 - .15, oy0 - .01, zf, 26, "k")
    # service stair
    p.box("steel", cw, cw + 1.1, 4.02, 4.14, 22.9, 24.3); p.box("steel", cw + .01, cw + .05, 4.2, 6.2, 24.45, 25.1, "l")
    n = 15
    for i in range(n): p.box("steel", cw + .1, cw + 1, 4.0 * (i + .5) / n, 4.0 * (i + .5) / n + .05, 17.3 + 5.6 * i / n, 17.3 + 5.6 * i / n + .32, "lrf")
    for x in (cw + .08, cw + 1.02):
        p.obox("yellow", (x - .025, 0, 17.3), X * .05, Y * .25, V(0, 3.98, 5.6), "k")
        p.tube("steel", (x, 1.05, 17.3), (x, 5.1, 22.9), .03, n=4)
        for t in (0, .33, .66, 1): p.tube("steel", (x, 4.05 * t, 17.3 + 5.6 * t), (x, 4.05 * t + 1.05, 17.3 + 5.6 * t), .03, n=4)
    p.box("steel", cw + 1.0, cw + 1.04, 5.07, 5.12, 22.9, 24.3); p.box("steel", cw + 1.0, cw + 1.04, 4.14, 5.1, 24.26, 24.3, "b")
    return p


def gate_sign():
    p = Piece("gate_sign")
    p.box("concrete", -.4, .4, 0, .25, -.4, .4, "b"); p.box("steel", -.09, .09, .25, 5.3, -.2, -.02, "b", bs=(.15,))
    p.box("steel", -1.05, 1.05, 3.25, 5.35, -.04, .12); p.box("navy", -.95, .95, 3.35, 5.25, .12, .15, "k")
    p.box("steel", -.95, .95, 5.45, 5.5, .3, .42); p.box("lightface", -.9, .9, 5.42, 5.45, .32, .4, "t")
    for x in (-.8, .8): p.box("steel", x - .02, x + .02, 5.33, 5.48, 0, .34)
    return p


# ---------------------------------------------------------------- buildings

def tower():
    p, n = Piece("tower", 6), 20
    p.box("wall", -11, 11, 0, 6.6, -8, 8, "bt", na=4, nc=3, bs=(.3,)); p.box("white", -11.6, 11.6, 6.6, 7.3, -8.6, 8.6, na=4, nc=3)
    p.glass((-10.2, .5, 8), X * 20.4, Y * 2.5, 10, 1, Z, offices(p, .7)); p.glass((-10.2, 3.8, 8), X * 20.4, Y * 2.1, 10, 1, Z, offices(p, .5))
    for sx in (-1, 1): p.glass((sx * 11, 3.8, -7), Z * 14, Y * 2.1, 6, 1, V(sx, 0, 0), offices(p, .5))
    shaft = [(4.1, 7.3), (3.75, 13), (3.3, 22), (3.0, 32), (2.95, 40), (3.4, 44.5), (4.6, 48)]
    p.loft("concrete", [ring(r, y, n) for r, y in shaft], True)
    for sx in (-1, 1):  # two white blades that open into the cab's bowl
        line = [(4.9, 7.3), (4.1, 16), (3.65, 28), (3.55, 38), (4.0, 44), (5.3, 48.3)]
        p.loft("white", [[(sx * (r - 1.6), y, -.7), (sx * r, y, -.35), (sx * r, y, .35), (sx * (r - 1.6), y, .7)] for r, y in line])
    for sz in (-1, 1):  # stair slots
        for i in range(9):
            y = 9 + 3.9 * i
            r = np.interp([y, y + 3.2], [q[1] for q in shaft], [q[0] for q in shaft]) + .06
            v = .9 if (i * 5 + sz) % 4 else .45
            p.add("glazing", [(-.45, y, sz * r[0]), (.45, y, sz * r[0]), (.45, y + 3.2, sz * r[1]), (-.45, y + 3.2, sz * r[1])], [[0, 1, 2, 3]], out=Z * sz, cols=[[v] * 4])
    p.loft("white", [ring(4.6, 48, n), ring(5.35, 48.5, n), ring(5.35, 49, n)], caps="0")
    def band(r0, y0, r1, y1, val, m=n):
        a, b = ring(r0, y0, m), ring(r1, y1, m)
        for i in range(m):
            j, v = (i + 1) % m, val(i)
            p.add("glazing", [a[i], a[j], b[j], b[i]], [[0, 1, 2, 3]], out=V(a[i][0], 0, a[i][2]), cols=[[v] * 4])
            p.tube("white", a[i], b[i], .07, n=4)
    band(5.2, 49, 5.2, 50.9, lambda i: p.rnd.choice((.95, .8, .4)))
    p.loft("white", [ring(5.35, 50.9, n), ring(6.3, 51.3, n), ring(6.3, 51.65, n), ring(4.9, 51.65, n)])
    band(5.0, 51.65, 5.95, 55.4, lambda i: .5 + .08 * (i % 3))
    p.loft("white", [ring(5.8, 55.3, n), ring(6.7, 55.55, n), ring(6.7, 55.85, n), ring(2.2, 56.7, n)], caps="01")
    for y in (52.2, 52.7): p.loft("steel", [ring(6.2, y, n), ring(6.2, y + .05, n)])
    p.tube("steel", (0, 56.7, 0), (0, 57.6, 0), 1.5, 1.4, n=12, caps="1"); p.tube("white", (0, 57.6, 0), (0, 61.7, 0), .12, .05)
    p.tube("white", (.9, 57.6, .3), (.9, 59.4, .3), .05, n=4); p.tube("white", (-.8, 57.6, -.4), (-.8, 59.9, -.4), .05, n=4)
    p.box("white", -1.7, 1.7, 58.0, 58.35, -.12, .12); p.box("lamp", -.13, .13, 61.7, 62, -.13, .13)
    return p


def hangar():
    p = Piece("hangar", 6)
    arch = lambda x: 8 + 12 * math.sqrt(1 - (x / 35.5) ** 2)
    xs = [-35, -33.5, -30, -25, -19, -12.5, -6, 0, 6, 12.5, 19, 25, 30, 33.5, 35]
    line = [(-35, 0), (-35, 2.5)] + [(x, arch(x)) for x in xs] + [(35, 2.5), (35, 0)]
    shell = lambda mat, ln, z0, z1, nz=1: p.add(mat, [(x, y, z0 + (z1 - z0) * k / nz) for k in range(nz + 1) for x, y in ln],
        [[k * len(ln) + i, k * len(ln) + i + 1, (k + 1) * len(ln) + i + 1, (k + 1) * len(ln) + i] for k in range(nz) for i in range(len(ln) - 1)], smooth=True)
    for sx in (-1, 1): p.panel("wall", (sx * 35, 0, -60), Z * 60, Y * arch(35), 6, 3, V(sx, 0, 0))
    shell("roof", line[2:-2], -60, 0, 3)
    for z in np.arange(-52.5, -5, 7.5):
        top_line = [(x * 1.004, arch(x) + .22) for x in xs]
        p.add("white", [(x, y, z + dz) for dz in (-.15, .15) for x, y in top_line], [[i, i + 1, i + 16, i + 15] for i in range(14)], smooth=True)
        for dz, out in ((-.15, -Z), (.15, Z)):
            p.add("white", [(x, y, z + dz) for ln in (line[2:-2], top_line) for x, y in ln], [[i, i + 1, i + 16, i + 15] for i in range(14)], out=out)
    # front portal frame, then gable, then the sliding doors
    out_l, in_l = [(x * 1.0, arch(x) + .5) for x in xs], [(x * .965, arch(x) - 1) for x in xs]
    for ln, o in ((out_l, 1), (in_l, 0)): p.add("white", [(x, y, z) for z in (-.6, .9) for x, y in ln], [[i, i + 1, i + 16, i + 15] for i in range(14)], smooth=True, out=None if o else -Y)
    p.add("white", [(x, y, .9) for ln in (in_l, out_l) for x, y in ln], [[i, i + 1, i + 16, i + 15] for i in range(14)], out=Z)
    for sx in (-1, 1): 
        p.box("white", *sorted((sx * 33.775, sx * 35.1)), 0, arch(35) - 1, -.6, .9, "bt", bs=(.25,))
        p.poly("white", [(sx * 33.775, arch(35) - 1, .9), (sx * 35.1, arch(35) - 1, .9), (sx * 35.1, arch(35) + .5, .9), (sx * 35, arch(35) + .5, .9)], Z)
        p.panel("white", (sx * 35.1, arch(35) - 1, -.6), Z * 1.5, Y * 1.5, out=V(sx, 0, 0))
    for z, o in ((-.3, 1), (-60, -1)):
        for a, b in zip(xs, xs[1:]):
            p.add("wall", [(a, 0, z), (b, 0, z), (b, 3, z), (a, 3, z), (b, arch(b), z), (a, arch(a), z)], [[0, 1, 2, 3], [3, 2, 4, 5]], out=Z * o)
    for i in range(8):
        x, z = -28.8 + 7.2 * i, .1 + .35 * (i % 2)
        p.box("roof", x, x + 7.2, 0, 13.6, z - .3, z, "b", na=2, bs=(.2,))
        for k in (1, 3): p.box("steel", x + 1.8 * k - .04, x + 1.8 * k + .04, .3, 13.4, z, z + .06, "kbt")
        p.glass((x + .5, 9.6, z), X * 6.2, Y * 1.9, 3, 1, Z, lambda i, j: (.75, .9), depth=.08)
        p.box("navy", x, x + 7.2, 5, 5.5, z, z + .03, "klr")
    p.box("steel", -30, 30, 13.6, 14.1, -.3, .75); p.box("yellow", -29.4, 29.4, 14.1, 14.2, .4, .5)
    for i in range(6): p.box("lightface", -25.5 + 10 * i, -24.5 + 10 * i, 14.3, 14.6, .8, 1)
    for sx in (-1, 1):
        for z in (-52, -34, -16): p.glass((sx * 35, 5.5, z), Z * 10, Y * 2, 4, 1, V(sx, 0, 0), offices(p, .5))
    p.box("steel", -1.2, 1.2, 0, 2.4, -60.08, -60, "fb")
    return p


def cargo():
    p = Piece("cargo", 6)
    p.box("wall", -40, 40, 0, 12, -40, 0, "bt", na=16, nc=5, bs=(.2, .5)); p.panel("roof", (-40, 11.4, -40), X * 80, Z * 40, 4, 2, Y)
    for a in ((-40.1, 40.1, -40.1, -39.6), (-40.1, 40.1, -.4, .1), (-40.1, -39.6, -39.6, -.4), (39.6, 40.1, -39.6, -.4)): p.box("white", *a[:2], 11.3, 12.15, *a[2:])
    p.box("navy", -40, 40, 9.9, 10.9, 0, .04, "k"); p.box("navy", 40, 40.04, 9.9, 10.9, -40, .04, "l"); p.box("navy", -40.04, -40, 9.9, 10.9, -40, .04, "r")
    for i in range(17): p.box("white", -39.4 + 4.1 * i, -39.28 + 4.1 * i, 6.4, 9.9, 0, .1, "kbt")
    for i in range(10):  # dock doors behind rubber shelters
        x = -35 + 6 * i
        p.box("dark", x - 1.9, x - 1.45, 1.1, 5, 0, .7, "k"); p.box("dark", x + 1.45, x + 1.9, 1.1, 5, 0, .7, "k"); p.box("dark", x - 1.45, x + 1.45, 4.4, 5, 0, .7, "k")
        if i in (3, 7): p.panel("glazing", (x - 1.45, 1.1, .03), X * 2.9, Y * 3.3, val=lambda i, j: (.6, .9))
        else:
            for k in range(4): p.box("white", x - 1.45, x + 1.45, 1.13 + .82 * k, 1.9 + .82 * k, 0, .08, "klr")
        p.box("yellow", x - 1.9, x + 1.9, .85, 1.08, 0, .55, "k"); p.box("concrete", x - 1.9, x + 1.9, 0, .85, 0, .35, "kb")
        p.box("lightface", x - .3, x + .3, 5.95, 6.1, 1.9, 2.1, "")
    p.box("steel", -38, 22, 6.1, 6.35, 0, 2.6, "k", na=6)
    p.glass((25.5, .4, 0), X * 13.5, Y * 8.4, 5, 3, Z, offices(p, .6), mat="white")
    p.box("white", 25, 39.5, 8.9, 9.3, 0, 1.4, "k"); p.box("navy", 30, 34.5, 3, 3.25, 0, 1.8, "k")
    for sx in (-1, 1): p.glass((sx * 40, 6.8, -36), Z * 32, Y * 1.6, 8, 1, V(sx, 0, 0), offices(p, .5))
    for x in range(-30, 40, 15):
        for z in (-12, -28):
            p.box("white", x - 3, x + 3, 11.4, 11.75, z - 1.2, z + 1.2, "b"); p.panel("glazing", (x - 2.8, 11.77, z - 1), X * 5.6, Z * 2, 2, 1, Y, val=lambda i, j: (.55, .55))
    for x in (-22, 5, 21): p.box("roof", x - 2, x + 2, 11.4, 13.2, -21.5, -18.5, "b")
    return p


def carpark():
    p = Piece("carpark", 5)
    w, d, h = 28, 16, 3.1  # half width, half depth, storey; the middle sits at z = -d
    with p.at(z=-d):
        p.box("dark", -w + 5, w - 5, 0, 5 * h - .3, -d + 5, d - 5, "bt")
        for k in range(1, 6):
            y = k * h
            p.box("concrete", -w, w, y - .3, y, -d, d, "t" if k < 5 else "", na=5, nc=3)
            for a in ((-w, w, -d, -d + .2), (-w, w, d - .2, d), (-w, -w + .2, -d + .2, d - .2), (w - .2, w, -d + .2, d - .2)): p.box("wall", *a[:2], y, y + .95, *a[2:], "b")
            for x in range(-22, 23, 11): p.box("lightface", x - .8, x + .8, y - .38, y - .32, d - 2.6, d - 2.45, "t")
        for k in range(3):  # parked cars; nobody sees into the upper storeys
            for i in range(20):
                x = -25 + 2.6 * i
                if p.rnd.random() < .42 and abs(x) > 3:
                    m = p.rnd.choice(("white", "roof", "dark", "navy", "steel"))
                    p.box(m, x - .85, x + .85, k * h + .3, k * h + .95, d - 5, d - .7, "bk"); p.box("dark", x - .7, x + .7, k * h + .95, k * h + 1.5, d - 4, d - 1.9, "bk")
        for x in range(-28, 29, 8):
            for z in (-d + .35, d - .35): p.box("concrete", max(-w, x - .25), min(w, x + .25), 0, 5 * h, z - .25, z + .25, "bt")
        for i in range(29):  # vertical fins veil the storeys
            x = -28 + 2 * i
            if abs(x) > 4:
                for s in (-1, 1): p.box("white", x - .06, x + .06, h - .6, 5 * h + 1.5, *sorted((s * (d + .05), s * (d + .55))), "bk" if s > 0 else "bf")
        p.box("white", -3.4, 3.4, 0, 5 * h + 3.4, d - 3, d + 1.2, "bk", bs=(.15,)); p.glass((-2.6, .3, d + 1.2), X * 5.2, Y * (5 * h + 2.4), 4, 6, Z, lambda i, j: (.8, .95))
        for x in (-16, 16):
            p.tube("steel", (x, 5 * h, 0), (x, 5 * h + 4.5, 0), .08, n=6); p.box("lightface", x - 1, x + 1, 5 * h + 4.4, 5 * h + 4.5, -.12, .12)
    return p


def hotel():
    p = Piece("hotel", 6)
    w, d, h, n = 22, 15, 3.2, 9
    H = 5 + n * h
    p.box("wall", -w, w, 5, H, -d, 0, "bt", nc=2, na=4, bs=(.12,)); p.panel("concrete", (-w, H, -d), X * 2 * w, Z * d, out=Y, nu=2)
    for a in ((-w, w, -d, -d + .3), (-w, w, -.3, 0), (-w, -w + .3, -d + .3, -.3), (w - .3, w, -d + .3, -.3)): p.box("white", *a[:2], H, H + 1, *a[2:], "b")
    for z, out in ((0, Z), (-d, -Z)):
        s = out[2]
        val = offices(p, .4)
        for k in range(n):
            y = 5 + k * h
            for i in range(14):
                x = -w + .6 + 3.06 * i
                p.panel("glazing", (x, y + .55, z + s * .03), X * 2.5, Y * 2.2, out=out, val=lambda *_: val(i, k))
            p.box("white", -w - .15, w + .15, y - .12, y + .18, *sorted((z, z + s * .35)), "k" if s > 0 else "f")
        for i in range(15): p.box("white", -w + .24 + 3.06 * i, -w + .42 + 3.06 * i, 5, H, *sorted((z, z + s * .22)), "bt" + ("k" if s > 0 else "f"))
    for sx in (-1, 1): p.glass((sx * w, 6, -8.4), Z * 1.8, Y * (H - 7.5), 1, n, V(sx, 0, 0), lambda i, j: (.7, .8), mat="white")
    p.box("white", -w - 2, w + 2, 4.4, 5.2, -d - 1, 4, na=5, nc=2); p.panel("wall", (-w, 0, -d), X * 2 * w, Y * 4.4, 4, 2, -Z)
    for sx in (-1, 1): p.panel("wall", (sx * w, 0, -d), Z * d, Y * 4.4, 2, 2, V(sx, 0, 0))
    p.glass((-w, 0, 0), X * 2 * w, Y * 4.4, 16, 1, Z, lambda i, j: (.85, 1), mat="steel")
    for x in range(-20, 21, 10): p.tube("white", (x, 0, 3.2), (x, 4.4, 3.2), .22, n=8)
    p.box("roof", -8, 6, H, H + 2.6, -11, -4, "b"); p.box("navy", 9, 18, H + 1.2, H + 3, -.25, -.1); p.box("steel", 10, 17, H + .3, H + 1.2, -.22, -.14)
    return p


# ---------------------------------------------------------------- vehicles (they drive towards +z)

def screen(p, mat, a, b, w, col=None):
    """A pane on the sloped face between two (z, y) profile points."""
    (z0, y0), (z1, y1) = a, b
    n = V(0, z0 - z1, y1 - y0) / math.hypot(z0 - z1, y1 - y0)
    n = n if n[2] > 0 or (abs(n[2]) < .01 and n[1] > 0) else n
    p.poly(mat, [V(x, y, z) + n * .025 for x, y, z in ((-w / 2, y0, z0), (w / 2, y0, z0), (w / 2 * .94, y1, z1), (-w / 2 * .94, y1, z1))], n, col)


def cabin(p, prof, w, x=0):
    """Glass box with posts and a roof, as on ground equipment; prof goes back-bottom, back-top, front-top, front-bottom."""
    p.hull("dark", prof, w, .03, x)
    (_, _), (zb, yt), (zf, _), (_, _) = prof
    p.hull("white", [(zb - .12, yt - .01), (zb - .08, yt + .1), (zf + .06, yt + .1), (zf + .16, yt - .01)], w + .14, .05, x)
    for sx in (-1, 1):
        for a, b in ((prof[0], prof[1]), (prof[3], prof[2])): p.tube("white", (x + sx * w / 2, a[1], a[0]), (x + sx * w / 2, b[1], b[0]), .05, n=4)
    p.tube("lamp", (x, yt + .09, (zb + zf) / 2), (x, yt + .25, (zb + zf) / 2), .08, n=6, caps="1")


def lights(p, w, y, z, h=.14):
    for sx in (-1, 1): p.box("lightface", sx * w - .14, sx * w + .14, y, y + h, z - .05, z + .02, "k")


def truck_cab(p, z0, z1, y0, y1, w, slope=.35):
    ym = y0 + (y1 - y0) * .52
    p.hull("white", [(z0, y0), (z0, y1), (z1 - slope, y1), (z1 - .04, ym), (z1, ym - .15), (z1, y0)], w, .08)
    screen(p, "dark", (z1 - .06, ym + .05), (z1 - slope + .03, y1 - .1), w - .3)
    for sx in (-1, 1):
        x = sx * (w / 2 + .02)
        p.poly("dark", [(x, ym, z0 + .25), (x, ym, z1 - .28), (x, y1 - .22, z1 - slope - .16), (x, y1 - .22, z0 + .25)], (sx, 0, 0))
        p.box("dark", *sorted((sx * (w / 2 + .05), sx * (w / 2 + .25))), ym + .1, ym + .5, z1 - .3, z1 - .2)
    p.box("dark", -w / 2 + .05, w / 2 - .05, y0 - .12, y0 + .16, z1 - .3, z1 + .06); p.box("dark", -w / 2 + .5, w / 2 - .5, y0 + .3, y0 + .58, z1, z1 + .025, "k")
    lights(p, w / 2 - .28, y0 + .3, z1 + .02)
    p.box("lamp", -.45, .45, y1, y1 + .12, z1 - slope - .5, z1 - slope - .3, "b")


def tug():
    p = Piece("tug")
    p.hull("yellow", [(-3.2, .42), (-3.2, 1.22), (-3.05, 1.38), (2.8, 1.38), (3.15, 1.2), (3.15, .42)], 2.7, .1)
    p.box("dark", -1.2, 1.2, .24, .44, -2.9, 2.9)
    cabin(p, [(-.1, 1.36), (-.05, 2.3), (1.55, 2.3), (1.85, 1.36)], 1.9)
    for x in (-.7, 0, .7): p.box("dark", x - .28, x + .28, 1.36, 1.41, -2.6, -.6, "b")
    for sx in (-1, 1):
        for z in (-1.9, 1.85): p.wheel(sx * 1.4, z, .55, .42)
        p.box("dark", sx * 1.35 - .02, sx * 1.35 + .02, .75, .87, -.9, .9)
        p.box("lamp", sx * 1.05 - .12, sx * 1.05 + .12, .85, .97, -3.23, -3.18, "f")
    p.box("dark", -1.25, 1.25, .45, .72, 3.1, 3.24, "k"); p.box("dark", -1.25, 1.25, .45, .72, -3.29, -3.15, "f")
    lights(p, .95, .8, 3.16)
    # towbar
    p.tube("yellow", (0, .55, 3.2), (0, .5, 7.2), .085, n=8); p.box("yellow", -.35, .35, .38, .62, 7.1, 7.4)
    for sx in (-1, 1): p.box("steel", sx * .28 - .06, sx * .28 + .06, .4, .6, 7.4, 7.75, "k"); p.wheel(sx * .42, 5.6, .2, .12, 8, arch=False)
    p.box("steel", -.35, .35, .18, .24, 5.56, 5.64); p.box("steel", -.04, .04, .2, .5, 5.56, 5.64)
    return p


def baggage():
    p = Piece("baggage")
    with p.at(z=5.3):
        p.hull("white", [(-1.4, .35), (-1.4, .85), (.1, .9), (.25, 1.05), (1.25, .95), (1.4, .8), (1.4, .35)], 1.45, .06)
        cabin(p, [(-.75, .88), (-.7, 1.85), (.25, 1.85), (.45, 1.02)], 1.25)
        p.box("navy", -.74, .74, .5, .62, -1.2, 1.2, "tb"); p.box("dark", -.7, .7, .28, .5, 1.38, 1.47, "k")
        lights(p, .48, .66, 1.41, .12)
        for sx in (-1, 1):
            for z in (-.9, .85): p.wheel(sx * .78, z, .33, .24, 10)
    for c in range(3):
        with p.at(z=2.2 - 3.35 * c):
            p.box("steel", -.8, .8, .48, .62, -1.45, 1.45); p.box("steel", -.04, .04, .45, .52, 1.45, 2.0, "k")
            p.hull("white", [(-1.5, 1.93), (-1.45, 2.02), (1.45, 2.02), (1.5, 1.93)], 1.7, .04)
            for sx in (-1, 1):
                for z in (-1.4, 1.4): p.tube("steel", (sx * .75, .62, z), (sx * .75, 1.93, z), .05, n=4)
                for z in (-1, 1): p.wheel(sx * .74, z, .24, .16, 8, arch=False)
            for z in (-1.42, 1.42): p.box("navy", -.72, .72, .62, 1.93, z - .02, z + .02, "bt")
            z = -1.32
            while z < 1:
                d = min(p.rnd.uniform(.55, .85), 1.36 - z)
                for x in (-.36, .34):
                    m, h, k = p.rnd.choice(("navy", "dark", "roof", "steel", "lamp", "wall")), p.rnd.uniform(.42, .62), p.rnd.uniform(.26, .32)
                    p.box(m, x - k, x + k, .62, .62 + h, z, z + d, "bk")
                    if p.rnd.random() < .4: p.box(p.rnd.choice(("dark", "wall", "navy")), x - .25, x + .25, .62 + h, .92 + h, z + .04, z + d - .06, "bk")
                z += d + .04
    return p


def loader():
    p = Piece("loader")
    p.hull("yellow", [(-3, .4), (-3, .85), (2.35, .85), (2.5, .75), (2.5, .4)], 2.0, .07)
    p.box("dark", -.9, .9, .26, .42, -2.8, 2.3)
    for sx in (-1, 1):
        for z in (-2, 1.6): p.wheel(sx * 1.05, z, .4, .28)
    lights(p, .7, .58, 2.51); p.box("dark", -.95, .95, .36, .55, 2.48, 2.58, "k")
    # belt, resting on the tail and carried by a strut
    a, b = V(-.38, .98, -3.9), V(-.38, 2.75, 4.1)
    d = b - a; up = np.cross(d, X); up /= np.linalg.norm(up)
    p.obox("dark", a - X * .36 + up * .16, X * .72, up * .06, d, "b", nc=4); p.obox("steel", a - X * .36, X * .72, up * .14, d, "t", nc=4)
    for x in (-.45, .37): p.obox("white", a + X * x, X * .08, up * .36, d, nc=4)
    for sx in (-1, 1):
        p.tube("yellow", V(-.38 + sx * .3, .85, -.4), a + d * .74 + X * sx * .3, .06, n=6)
        q = a + X * sx * .41 + up * .36
        for t in (.62, .8, .98): p.tube("yellow", q + d * t, q + d * t + Y * .75, .025, n=4)
        p.tube("yellow", q + d * .62 + Y * .75, q + d * .98 + Y * .75, .03, n=4)
    # driver
    p.box("dark", .3, .85, .85, 1.15, -.35, .15, "b"); p.box("dark", .3, .85, 1.15, 1.65, -.45, -.33, "b"); p.hull("white", [(.75, .85), (.7, 1.45), (.95, 1.45), (1.2, .85)], .8, .04, .56)
    p.tube("dark", (.58, 1.4, .72), (.58, 1.52, .55), .03, n=4); p.tube("dark", (.58, 1.5, .56), (.58, 1.54, .53), .18, n=8, caps="01")
    for x, z in ((.92, -.55), (.92, 1.0), (.2, -.55)): p.box("white", x - .025, x + .025, .85, 2.0, z - .025, z + .025, "bt")
    p.box("white", .12, 1.0, 2.0, 2.06, -.65, 1.1); p.tube("lamp", (.6, 2.06, 0), (.6, 2.22, 0), .07, n=6, caps="1")
    return p


def fuel():
    p = Piece("fuel")
    truck_cab(p, 3.3, 5.3, .55, 2.75, 2.45)
    p.box("dark", -.55, .55, .55, .95, -5, 4.2); p.box("dark", -1.15, 1.15, .5, 1.0, -.5, 1.6)
    sec = lambda z, s: [(1.22 * s * math.copysign(abs(math.cos(t)) ** .7, math.cos(t)), 2.05 + .98 * s * math.copysign(abs(math.sin(t)) ** .75, math.sin(t)), z)
                        for t in (math.tau * (i + .5) / 16 for i in range(16))]
    p.loft("white", [sec(-4.9, .8), sec(-4.7, .97), sec(-4.4, 1), sec(2.7, 1), sec(2.95, .97), sec(3.1, .8)], True, "01")
    for z in (-3, -1, 1): p.loft("steel", [sec(z - .03, 1.012), sec(z + .03, 1.012)])
    for sx in (-1, 1):
        p.box("navy", *sorted((sx * 1.21, sx * 1.245)), 1.85, 2.15, -4.3, 2.6, "r" if sx < 0 else "l")
        for z in (-3.9, -2.75, 4.35): p.wheel(sx * (1.275 if z > 0 else 1.22), z, .5, .34, arch=z > 0)
        p.box("dark", sx * 1.15 - .06, sx * 1.15 + .06, 1.05, 1.13, -4.6, -2.0)
        p.box("steel", *sorted((sx * .6, sx * 1.18))[:2], .55, 1.15, -1.8, -.6); p.tube("steel", (sx * .45, 3.45, -4.2), (sx * .45, 3.45, 2.4), .025, n=4)
        for z in (-4.2, -2, .2, 2.4): p.tube("steel", (sx * .45, 2.98, z), (sx * .45, 3.45, z), .03, n=4)
        p.box("lamp", sx * .95 - .12, sx * .95 + .12, .75, .87, -5.12, -5.05, "f")
    p.box("dark", -1.15, 1.15, .6, .95, -5.05, -4.75)
    for z in (-3, 0, 2): p.tube("roof", (0, 2.98, z), (0, 3.13, z), .28, n=8, caps="1")
    p.box("yellow", -1.18, 1.18, 1.0, 1.5, .2, 1.5); p.box("dark", 1.18, 1.21, 1.05, 1.45, .3, 1.4, "l")
    return p


def catering():
    p = Piece("catering")
    truck_cab(p, 2.0, 3.8, .5, 2.2, 2.35, .3)
    p.box("dark", -.5, .5, .5, .85, -3.9, 3); p.box("steel", -1.1, 1.1, .85, 1.05, -3.9, 1.8)
    p.hull("white", [(-3.9, 2.5), (-3.9, 4.85), (1.6, 4.85), (1.6, 2.5)], 2.45, .05); p.box("steel", -1.1, 1.1, 2.32, 2.5, -3.8, 3.4)
    for sx in (-1, 1):
        x = sx * .85
        for z0, z1 in ((-3.5, 1.3), (1.3, -3.5)): p.obox("yellow", (x - .05, 1.05, z0 - .09), X * .1, V(0, 1.27, z1 - z0), Z * .18, "bt")
        p.tube("steel", (x - .1, 1.68, -1.1), (x + .1, 1.68, -1.1), .11, n=8, caps="01")
        for z in (-2.9, 2.9): p.wheel(sx * (1.225 if z > 0 else 1.17), z, .45, .32, arch=z > 0)
        p.box("navy", *sorted((sx * 1.225, sx * 1.25)), 3.1, 3.55, -3.8, 1.5, "r" if sx < 0 else "l")
        p.box("lamp", *sorted((sx * 1.225, sx * 1.25)), 3.65, 3.72, -3.8, 1.5, "r" if sx < 0 else "l")
        for z in (1.7, 2.5, 3.35): p.box("yellow", sx * 1.05 - .025, sx * 1.05 + .025, 2.5, 3.5, z - .025, z + .025, "b")
        for y in (3.0, 3.5): p.box("yellow", sx * 1.05 - .025, sx * 1.05 + .025, y - .025, y + .025, 1.6, 3.38)
        p.box("steel", sx * 1.2 - .12, sx * 1.2 + .12, 0, .9, -1.4, -1.15, "b")
    p.box("roof", -.8, .8, 2.55, 4.55, 1.6, 1.64, "k"); p.box("dark", -.02, .02, 2.55, 4.55, 1.64, 1.67, "k"); p.box("roof", -1.05, 1.05, 2.6, 4.7, -3.94, -3.9, "f")
    p.box("dark", -1.1, 1.1, .5, .8, -4, -3.85)
    return p


def bus():
    p = Piece("bus")
    p.hull("white", [(-6.5, .35), (-6.5, 2.9), (-6.3, 3.1), (6.0, 3.1), (6.25, 2.95), (6.5, 1.2), (6.5, .35)], 2.9, .12)
    p.hull("roof", [(-4.5, 3.05), (-4.3, 3.32), (3.3, 3.32), (3.6, 3.05)], 1.9, .1)
    screen(p, "glazing", (6.49, 1.25), (6.28, 2.85), 2.55, .5); screen(p, "navy", (6.5, .75), (6.5, 1.0), 2.4)
    for sx in (-1, 1):
        x, out = sx * 1.45, V(sx, 0, 0)
        p.panel("glazing", (x + sx * .02, 1.25, -6.1), Z * 11.8, Y * 1.45, 9, 1, out, val=lambda i, j: (.8 + .04 * (i % 3), .95))
        for i in range(10): p.box("dark", *sorted((x, x + sx * .04)), 1.25, 2.7, -6.13 + i * 11.8 / 9, -6.07 + i * 11.8 / 9, "bt" + "rl"[sx > 0])
        for z in (-3.45, .5, 4.4):
            p.panel("glazing", (x + sx * .045, .5, z - .65), Z * 1.3, Y * 2.2, 2, 1, out, val=lambda i, j: (.8, .95))
            for dz in (-.67, 0, .67): p.box("dark", *sorted((x, x + sx * .07)), .48, 2.75, z + dz - .03, z + dz + .03, "bt" + "rl"[sx > 0])
        for a, b in ((-6.3, -5.6), (-2.7, -.2), (1.2, 2.0)): p.box("navy", *sorted((x, x + sx * .025)), .75, 1.0, a, b, "rl"[sx > 0])
        for z in (-4.9, 2.75): p.wheel(sx * 1.49, z, .46, .3)
        p.box("dark", *sorted((sx * 1.5, sx * 1.72)), 1.9, 2.4, 6.2, 6.32); p.box("lamp", sx * 1.2 - .1, sx * 1.2 + .1, .8, 1.1, -6.54, -6.49, "f")
    p.box("dark", -1.35, 1.35, .25, .45, -6.4, 6.45); p.box("dark", -1.1, 1.1, 1.5, 2.6, -6.53, -6.49, "f")
    p.box("lightface", -.8, .8, 2.9, 3.02, 6.12, 6.24, "kb")
    lights(p, 1.1, .75, 6.5)
    return p


def van():
    p = Piece("van")
    p.hull("white", [(-2.6, .35), (-2.6, 1.95), (-2.45, 2.1), (.75, 2.1), (1.65, 1.25), (2.45, 1.02), (2.6, .85), (2.6, .35)], 1.95, .1)
    screen(p, "dark", (1.58, 1.32), (.85, 2.01), 1.6)
    for sx in (-1, 1):
        x = sx * .995
        p.poly("dark", [(x, 1.25, .05), (x, 1.25, 1.4), (x, 1.9, .72), (x, 1.9, .05)], (sx, 0, 0)); p.poly("dark", [(x, 1.25, -1.3), (x, 1.25, -.1), (x, 1.9, -.1), (x, 1.9, -1.3)], (sx, 0, 0))
        p.box("navy", *sorted((sx * .97, x)), .85, 1.05, -2.45, 2.2, "r" if sx < 0 else "l")
        for z in (-1.65, 1.65): p.wheel(sx * 1.03, z, .36, .24)
        p.box("dark", *sorted((sx * .98, sx * 1.18)), 1.25, 1.45, 1.15, 1.25); p.box("lamp", sx * .85 - .06, sx * .85 + .06, 1.1, 1.5, -2.64, -2.59, "f")
    p.box("dark", -.7, .7, 1.25, 1.85, -2.63, -2.59, "f"); p.box("dark", -.9, .9, .3, .5, 2.5, 2.66); p.box("dark", -.9, .9, .3, .5, -2.68, -2.55)
    p.box("lamp", -.6, .6, 2.1, 2.22, .1, .3, "b"); lights(p, .72, .68, 2.6)
    return p


# ---------------------------------------------------------------- field equipment and planting

def floodmast():
    p = Piece("floodmast", 2)
    p.tube("concrete", (0, 0, 0), (0, .6, 0), .9, .8, n=8, caps="1", smooth=False); p.tube("roof", (0, .6, 0), (0, 25.2, 0), .34, .15, n=10)
    p.box("yellow", -.2, .2, .9, 1.9, .27, .42)
    p.tube("steel", (0, 23.9, 0), (0, 24.05, 0), 1.0, n=12, caps="01", smooth=False)
    for y in (24.5, 25.4): p.box("steel", -2.3, 2.3, y - .06, y + .06, .1, .24)
    for x in (-2.2, 0, 2.2): p.box("steel", x - .05, x + .05, 24, 25.8, .05, .15)
    for i in range(5):
        for y in (24.5, 25.4):
            with p.at(-1.84 + .92 * i, y, .5, rx=38):
                p.box("steel", -.36, .36, -.28, .28, -.25, 0, "f"); p.box("lightface", -.33, .33, -.25, .25, -.02, .02, "k")
    for sx in (-1, 1):
        with p.at(sx * .5, 24.5, -.5, ry=180, rx=38): p.box("steel", -.36, .36, -.28, .28, -.25, 0, "f"); p.box("lightface", -.33, .33, -.25, .25, -.02, .02, "k")
    p.tube("lamp", (0, 25.75, 0), (0, 26, 0), .09, n=6, caps="1"); p.tube("steel", (0, 25.2, 0), (0, 25.75, 0), .04, n=4)
    return p


def sign():
    p = Piece("sign")
    p.box("concrete", -1.6, 1.6, 0, .06, -.45, .45, "b")
    for x in (-1.15, 0, 1.15): p.box("steel", x - .05, x + .05, .06, .34, -.05, .05, "bt")
    p.box("dark", -1.56, 1.56, .34, 1.36, -.13, .13); p.box("yellow", -1.5, 1.5, .4, 1.3, .13, .15, "k"); p.box("yellow", -1.5, 1.5, .4, 1.3, -.15, -.13, "f")
    return p


def windsock():
    p = Piece("windsock")
    p.tube("concrete", (0, 0, 0), (0, .2, 0), .5, n=8, caps="1", smooth=False); p.tube("white", (0, .2, 0), (0, 6.6, 0), .09, .05, n=8); p.tube("lamp", (0, 6.6, 0), (0, 6.75, 0), .07, n=6, caps="1")
    # five bands, sagging a little towards the tail
    n, R = 12, []
    for k in range(6):
        t = k / 5
        c, ang = V(0, 6.1 - .75 * t ** 1.7, .25 + 3.3 * t), math.radians(4 + 22 * t)
        u = V(0, math.cos(ang), math.sin(ang)); r = .45 - .24 * t
        R.append([c + r * (X * math.cos(a) + u * math.sin(a)) for a in (math.tau * i / n for i in range(n))])
    for k in range(5): p.loft("yellow" if k % 2 == 0 else "white", R[k:k + 2], True)
    p.loft("steel", [[q * V(1.03, 1, 1) + V(0, 0, dz) for q in R[0]] for dz in (-.05, .03)]); p.poly("dark", [q + Z * .06 for q in R[0]], -Z); p.poly("dark", [q - Z * .02 for q in R[5]], Z)
    for y in (5.75, 6.45): p.box("steel", -.02, .02, y - .02, y + .02, 0, .25)
    return p


def localizer():
    p = Piece("localizer")
    for z in (-.5, .5): p.box("steel", -14.6, 14.6, .5, .62, z - .06, z + .06, na=4)
    for i in range(8): p.box("concrete", -14.5 + 4.14 * i - .25, -14.5 + 4.14 * i + .25, 0, .5, -.7, .7, "bt")
    for i in range(12):
        x = -13.75 + 2.5 * i
        for z in (-.5, .5): p.tube("yellow", (x, .62, z), (x, 1.75, z), .05, n=4)
        p.box("white", x - .05, x + .05, 1.75, 1.87, -1.1, 1.5)
        for k in range(4): p.box("yellow", x - .95 + .16 * k, x + .95 - .16 * k, 1.78, 1.84, -.95 + .72 * k, -.89 + .72 * k, "lrb")
    p.box("white", 16, 18.4, 0, 2.2, -1, 1, "b"); p.box("steel", 15.9, 18.5, 2.2, 2.32, -1.1, 1.1); p.box("steel", 16.7, 17.5, .1, 2, 1, 1.04, "k"); p.box("lamp", 17.1, 17.3, 2.32, 2.5, -.1, .1, "b")
    return p


def tree_a():
    p = Piece("tree_a", 2.5)
    p.tube("bark", (0, 0, 0), (0, 3.4, 0), .26, .15, n=5)
    phi = (1 + 5 ** .5) / 2
    ico = [V(*q) / math.hypot(1, phi) for q in ((-1, phi, 0), (1, phi, 0), (-1, -phi, 0), (1, -phi, 0), (0, -1, phi), (0, 1, phi), (0, -1, -phi), (0, 1, -phi), (phi, 0, -1), (phi, 0, 1), (-phi, 0, -1), (-phi, 0, 1))]
    tri = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    pts, mid, faces = list(ico), {}, []
    def m(a, b):
        k = (min(a, b), max(a, b))
        if k not in mid: mid[k] = len(pts); q = pts[a] + pts[b]; pts.append(q / np.linalg.norm(q))
        return mid[k]
    for a, b, c in tri: x, y, z = m(a, b), m(b, c), m(c, a); faces += [(a, x, z), (b, y, x), (c, z, y), (x, y, z)]
    p.add("leaf", [V(.1, 5.3, 0) + q * V(2.7, 2.6, 2.6) * p.rnd.uniform(.84, 1.12) for q in pts], [list(f) for f in faces], True)
    p.add("leaf", [V(-1.5, 4.2, 1.1) + q * V(1.7, 1.35, 1.6) * p.rnd.uniform(.9, 1.1) for q in ico], [list(f) for f in tri], True)
    return p


def tree_b():
    p = Piece("tree_b", 2)
    p.tube("bark", (0, 0, 0), (0, 1.8, 0), .22, .16, n=5)
    for r, y, h, turn in ((2.3, 1.2, 4, 0), (1.85, 3.5, 3.7, .4), (1.35, 5.8, 3.3, .9), (.85, 8.1, 3, .2)):
        n = 9
        rim = [(r * k * math.cos(t), y - (k - .9) * 1.6, r * k * math.sin(t)) for k, t in ((p.rnd.uniform(.86, 1.12), turn + math.tau * i / n) for i in range(n))]
        p.add("leaf", rim + [(0, y + h, 0)], [[i, (i + 1) % n, n] for i in range(n)], True)
        p.add("leaf", rim + [(0, y + .5, 0)], [[i, (i + 1) % n, n] for i in range(n)], True, out=-Y)
    return p


def cone():
    p = Piece("cone", .4)
    p.box("dark", -.2, .2, 0, .04, -.2, .2, "b")
    for a, b, m in ((.04, .3, "yellow"), (.3, .48, "white"), (.48, .72, "yellow")):
        r = lambda y: .15 - .12 * (y - .04) / .68
        p.tube(m, (0, a, 0), (0, b, 0), r(a), r(b), n=10, caps="1" if b == .72 else "")
    return p


PIECES = [terminal, terminal_end, jetbridge, gate_sign, tower, hangar, cargo, carpark, hotel, tug, baggage, loader, fuel, catering, bus, van,
          floodmast, sign, windsock, localizer, tree_a, tree_b, cone]
NAMES = [f.__name__ for f in PIECES]


# ---------------------------------------------------------------- build, check, preview

def srgb(h): return [((c / 12.92) if c <= .04045 else ((c + .055) / 1.055) ** 2.4) for c in (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))]


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for name, (hexa, rough, metal) in MATERIALS.items():
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        b = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
        b["Base Color"].default_value, b["Roughness"].default_value, b["Metallic"].default_value = (*srgb(hexa), 1), rough, metal
        mat.use_backface_culling = True  # three.js then draws front faces only
    made = {f.__name__: f() for f in PIECES}
    bay = made["terminal"]
    near = {"terminal": [(bay, -60), (bay, 60)], "terminal_end": [(bay, -30)]}
    for name, p in made.items():
        bpy.context.scene.collection.objects.link(bpy.data.objects.new(name, p.mesh(near.get(name, ()))))
    OUT.mkdir(parents=True, exist_ok=True)
    raw = OUT / "raw.glb"
    bpy.ops.export_scene.gltf(filepath=str(raw), export_format="GLB", export_yup=True, export_texcoords=False, export_animations=False,
                              export_vertex_color="ACTIVE", export_all_vertex_colors=False)
    # Positions stay float: quantized ones would put a scale and offset on every node, which instancing code would have to undo.
    subprocess.run(["npx.cmd", "--yes", "@gltf-transform/cli", "quantize", str(raw), str(GLB), "--pattern", "[NC]O*",
                    "--quantize-normal", "8", "--quantize-color", "8"], check=True)


def load():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(GLB))
    return {o.name: o for o in bpy.context.scene.objects}


def check():
    import json, struct
    data = GLB.read_bytes()
    doc = json.loads(data[20:20 + struct.unpack_from("<I", data, 12)[0]])
    assert set(doc.get("extensionsRequired", [])) <= {"KHR_mesh_quantization"} and not doc.get("images")
    assert {m["name"] for m in doc["materials"]} == set(MATERIALS)
    assert sorted(doc["nodes"][i]["name"] for i in doc["scenes"][0]["nodes"]) == sorted(NAMES)
    assert not any(m.get("doubleSided") for m in doc["materials"])
    assert not any({"matrix", "rotation", "scale", "translation"} & n.keys() for n in doc["nodes"])
    acc, tris, verts = doc["accessors"], {}, 0
    for m in doc["meshes"]:
        prims = m["primitives"]
        assert all("COLOR_0" in q["attributes"] for q in prims) and len({q["material"] for q in prims}) == len(prims), m["name"]
        tris[m["name"]] = sum(acc[q["indices"]]["count"] for q in prims) // 3
        verts += sum(acc[q["attributes"]["POSITION"]]["count"] for q in prims)
    objs = load()
    for name in NAMES:
        me = objs[name].data
        c = np.empty(len(me.vertices) * 3, "f4"); me.vertices.foreach_get("co", c); c = c.reshape(-1, 3)[:, [0, 2, 1]] * (1, 1, -1)
        lo, hi = c.min(0), c.max(0)
        print(f"{name:13}{tris[name]:6} tris  x {lo[0]:7.2f} {hi[0]:7.2f}  y {lo[1]:5.2f} {hi[1]:6.2f}  z {lo[2]:7.2f} {hi[2]:7.2f}")
        assert -.02 < lo[1] < .3, name
        if name == "terminal": assert 17 <= hi[1] <= 19 and hi[0] - lo[0] < 60.2 and lo[0] < -29.99
        if name == "jetbridge": assert abs(hi[2] - 26) < .05
        if name == "tower": assert abs(hi[1] - 62) < .5
        if name.startswith("tree"): assert tris[name] <= 120
    print(f"total {sum(tris.values())} tris, {verts} verts, {len(data) / 1000:.0f} kB")
    assert sum(tris.values()) <= 45000 and len(data) <= 920_000


SCENE = [("terminal", -60, 0, 0), ("terminal", 0, 0, 0), ("terminal", 60, 0, 0), ("terminal_end", 90, 0, 0),
         ("jetbridge", 0, 3, 0), ("jetbridge", 48, 3, 0), ("jetbridge", -48, 3, 0), ("gate_sign", 8, 4, 0), ("gate_sign", 56, 4, 0),
         ("tug", 19, 40, 180), ("baggage", 24, 16, 90), ("loader", 30, 27, 200), ("fuel", 40, 38, 200), ("catering", 12, 28, 250), ("bus", 64, 24, 90),
         ("van", 30, 9, 90), ("floodmast", 24, 5, 0), ("floodmast", -24, 5, 0), ("floodmast", 72, 5, 0), ("cone", 14, 34, 0), ("cone", 15.5, 37, 0), ("cone", 22, 36, 0),
         ("tower", 135, -45, 0), ("hangar", 215, -20, 0), ("cargo", -165, -10, 0), ("carpark", -30, -70, 0), ("hotel", 45, -85, 0), ("sign", 40, 70, 0), ("windsock", 110, 60, 0),
         *((t, x, z, x * 37) for x, z, t in ((102, -8, "tree_a"), (109, -14, "tree_a"), (104, -24, "tree_b"), (112, -30, "tree_a"), (150, -20, "tree_a"), (158, -28, "tree_b"), (165, -12, "tree_a"), (120, -12, "tree_b")))]
VIEWS = {  # camera, target, lens
    "gate": ((37, 3.2, 62), (12, 8, 4), 26), "window": ((-14, 5.2, 78), (30, 8, 0), 30), "chase": ((70, 34, 95), (5, 6, -10), 28),
    "apron": ((34, 1.9, 47), (20, 2.6, 20), 28), "far": ((-60, 45, 190), (45, 8, -30), 30), "end": ((128, 14, 42), (80, 8, -10), 30),
    "wall": ((-6, 2.2, 26), (4, 5, 0), 22), "back": ((112, 24, -66), (70, 6, -24), 28)}


def preview(view, night):
    src, scene = load(), bpy.context.scene
    w = lambda x, y, z: Vector((x, -z, y))
    for name, (_, rough, _) in MATERIALS.items():  # the app's shading: COLOR_0 times base colour, windows glow at night
        mat = bpy.data.materials[name]; nt = mat.node_tree
        b = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"); base = tuple(b.inputs["Base Color"].default_value)
        while b.inputs["Base Color"].links: nt.links.remove(b.inputs["Base Color"].links[0])
        attr, mul = nt.nodes.new("ShaderNodeVertexColor"), nt.nodes.new("ShaderNodeVectorMath"); mul.operation = "MULTIPLY"
        mul.inputs[1].default_value = srgb(MATERIALS[name][0]); nt.links.new(attr.outputs[0], mul.inputs[0]); nt.links.new(mul.outputs[0], b.inputs["Base Color"])
        cull, geo = nt.nodes.new("ShaderNodeMath"), nt.nodes.new("ShaderNodeNewGeometry"); cull.operation = "SUBTRACT"; cull.inputs[0].default_value = 1
        nt.links.new(geo.outputs["Backfacing"], cull.inputs[1]); nt.links.new(cull.outputs[0], b.inputs["Alpha"])  # hide back faces, as three.js does
        if night and name in ("glazing", "lamp", "lightface"):
            glow = nt.nodes.new("ShaderNodeVectorMath"); glow.operation = "MULTIPLY"; pw = nt.nodes.new("ShaderNodeVectorMath"); pw.operation = "MULTIPLY"
            nt.links.new(attr.outputs[0], pw.inputs[0]); nt.links.new(attr.outputs[0], pw.inputs[1]); nt.links.new(pw.outputs[0], glow.inputs[0])
            glow.inputs[1].default_value = {"glazing": (1, .72, .42), "lamp": (1, .45, .05), "lightface": (1, .9, .75)}[name]
            nt.links.new(glow.outputs[0], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = {"glazing": 1.1, "lamp": 3, "lightface": 9}[name]
    def put(name, x, z, deg):
        o = src[name].copy(); o.rotation_mode = "XYZ"; o.location, o.rotation_euler = w(x, 0, z), (0, 0, math.radians(deg)); scene.collection.objects.link(o)
    for o in src.values(): o.hide_render = True
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scene.collection.objects.link(cam); scene.camera = cam; cam.data.clip_end = 3000
    if view in VIEWS:
        for s in SCENE: put(*s)
        eye, aim, cam.data.lens = VIEWS[view]
        body = Piece("body")  # stand-in airliner, for scale only
        with body.at(16, 0, 32): pass
        zs = [(-1, .3), (0, 1.2), (2, 1.85), (5, 2), (28, 2), (36, .5)]
        body.loft("white", [[(19 + r * math.cos(t), 3.6 + r * math.sin(t), 28 + z) for t in (math.tau * i / 24 for i in range(24))] for z, r in zs], True, "01")
        o = bpy.data.objects.new("body", body.mesh()); scene.collection.objects.link(o)
    elif view == "kit":
        x = 0
        for n in ("van", "tug", "baggage", "loader", "fuel", "catering", "bus"): put(n, x, 0, -35); x += 7
        eye, aim, cam.data.lens = (21, 7, 34), (21, 1, 0), 32
    else:
        put(view, 0, 0, 0)
        c = np.array([w(0, 0, 0) + v.co for v in src[view].data.vertices]); lo, hi = c.min(0), c.max(0)
        mid, size = (lo + hi) / 2, max(np.linalg.norm(hi - lo), 1.7 * (hi - lo)[2])
        side = -1 if "-b" in sys.argv else 1
        eye = (mid[0] + size * .75, mid[2] + size * .3, -mid[1] + side * size * 1.0); aim = (mid[0], mid[2], -mid[1]); cam.data.lens = 42
    for o in src.values(): o.hide_render = True
    for o in scene.objects: o.hide_render = o.name in src
    cam.location = w(*eye); cam.rotation_euler = (w(*aim) - w(*eye)).to_track_quat("-Z", "Y").to_euler()
    bpy.ops.mesh.primitive_plane_add(size=3000); g = bpy.data.materials.new("ground"); g.use_nodes = True
    gb = next(n for n in g.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs; gb["Base Color"].default_value = (.16, .165, .17, 1); gb["Roughness"].default_value = .6 if night else .85
    bpy.context.object.data.materials.append(g)
    world = bpy.data.worlds.new("w"); scene.world = world; world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND").inputs
    bg["Color"].default_value, bg["Strength"].default_value = ((.012, .02, .05, 1), 1) if night else ((.42, .6, .9, 1), .9)
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN")); scene.collection.objects.link(sun)
    sun.data.energy, sun.data.angle, sun.data.color = (.04, .05, (.6, .7, 1)) if night else (3.6, .02, (1, .95, .87)); sun.rotation_euler = (math.radians(50), 0, math.radians(38))
    if night and view in VIEWS:
        for x in (-24, 24, 72):
            l = bpy.data.objects.new("spot", bpy.data.lights.new("spot", "SPOT")); scene.collection.objects.link(l); l.data.energy, l.data.spot_size, l.data.color = 26000, 2.2, (1, .92, .8)
            l.location = w(x, 25, 7); l.rotation_euler = (w(x, 0, 34) - w(x, 25, 7)).to_track_quat("-Z", "Y").to_euler()
    r = scene.render
    r.engine, r.threads_mode, r.threads = "CYCLES", "FIXED", 4
    r.resolution_x, r.resolution_y = (960, 540) if "-hq" in sys.argv else (640, 400)
    scene.cycles.samples, scene.cycles.use_denoising, scene.cycles.max_bounces = 48 if "-hq" in sys.argv else 20, True, 4
    scene.view_settings.view_transform = "AgX"; scene.view_settings.look = "AgX - Medium High Contrast"
    r.filepath = str(OUT / f"{view}-{'night' if night else 'day'}.png")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["preview"]: preview(sys.argv[2], "night" in sys.argv)
    elif sys.argv[1:] == ["check"]: check()
    else: build(); check()
