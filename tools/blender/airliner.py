"""Models the three Kumoji airliners and the low-poly parked one, and exports them as GLB.

  python airliner.py build [kamome tsubame ahodori parked]   model, bake AO, export, quantise, check
  python airliner.py view <type> <shot> [<shot> ...]         render the exported GLB to out/airliner

Everything is written in glTF axes (x starboard, y up, z aft, metres) with y=0 on the ground and z measured
from the nose tip; `emit` moves the origin under the main gear and converts to Blender's axes.
"""
import math, subprocess, sys
from pathlib import Path

import bpy, bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parents[1] / 'src-tauri' / 'assets'
OUT = HERE / 'out' / 'airliner'

# base colour (sRGB hex), roughness, metallic
MATERIALS = {
    'skin': ('f4f3ee', .35, 0), 'wing': ('aeb5bc', .42, .1), 'metal': ('c3c7cb', .24, 1), 'navy': ('16365c', .35, 0),
    'lamp': ('ffb02e', .45, 0), 'glass': ('0a0e13', .08, 0), 'window': ('1a222c', .15, 0), 'dark': ('17191c', .8, 0),
    'fan': ('5b6067', .35, .8), 'tire': ('1d1d1f', .85, 0),
}

# L length, R fuselage radius, cy fuselage centre height, semi half span, z0 wing apex, wy wing root below cy,
# c0/ck/ct chords at centreline, kink and tip, kx kink, sw tan(LE sweep), eng engine x positions,
# rn/ln nacelle radius and length, gx main gear x, bogie axles per main leg, tyre radius, winglet height, fin/tail sizes
TYPES = {
    'kamome': dict(L=38, R=2.0, cy=3.85, semi=17.9, z0=12.7, wy=1.28, c0=7.05, ck=3.95, ct=1.55, kx=6.4, sw=.53,
                   eng=[5.7], rn=1.14, ln=3.9, gx=3.7, axles=1, tyre=.57, wl=2.3, fin=(6.0, 5.9, 2.1), tail=(6.3, 4.0, 1.5)),
    'tsubame': dict(L=32, R=1.6, cy=3.2, semi=14.25, z0=10.9, wy=1.02, c0=5.75, ck=3.2, ct=1.3, kx=5.0, sw=.50,
                    eng=[4.5], rn=.92, ln=3.2, gx=2.95, axles=1, tyre=.48, wl=1.7, fin=(5.0, 5.0, 1.9), tail=(5.4, 3.3, 1.3)),
    'ahodori': dict(L=66, R=3.1, cy=5.75, semi=32, z0=20.2, wy=1.95, c0=14.2, ck=8.0, ct=2.6, kx=11.2, sw=.66,
                    eng=[10.2, 20.0], rn=1.42, ln=5.0, gx=5.4, axles=2, tyre=.68, wl=2.9, fin=(9.6, 10.0, 3.6), tail=(10.6, 6.9, 2.5)),
}


def pchip(xs, ys):
    """Monotone cubic through a table: smooth lines with no overshoot between the hand-placed points."""
    xs, ys = np.asarray(xs, float), np.asarray(ys, float)
    h, d = np.diff(xs), np.diff(ys) / np.diff(xs)
    m = np.empty_like(ys)
    m[0], m[-1] = d[0], d[-1]
    w1, w2 = 2 * h[1:] + h[:-1], h[1:] + 2 * h[:-1]
    with np.errstate(divide='ignore', invalid='ignore'):
        m[1:-1] = np.where(d[1:] * d[:-1] > 0, (w1 + w2) / (w1 / d[:-1] + w2 / d[1:]), 0)

    def f(x):
        x = np.clip(np.asarray(x, float), xs[0], xs[-1])
        i = np.clip(np.searchsorted(xs, x) - 1, 0, len(h) - 1)
        t = (x - xs[i]) / h[i]
        return (ys[i] * (1 + 2 * t) * (1 - t) ** 2 + h[i] * m[i] * t * (1 - t) ** 2
                + ys[i + 1] * t * t * (3 - 2 * t) + h[i] * m[i + 1] * t * t * (t - 1))
    return f


class Part:
    """A bag of faces for one node."""

    def __init__(self):
        self.v, self.f, self.m, self.shade = [], [], [], []

    def faces(self, pts, faces, mat, shade=1.0):
        o = len(self.v)
        self.v += [tuple(p) for p in np.asarray(pts, float)]
        self.f += [tuple(o + i for i in f) for f in faces]
        self.m += [mat] * len(faces) if isinstance(mat, str) else list(mat)
        self.shade += [shade] * len(faces) if np.isscalar(shade) else list(shade)

    def grid(self, P, mat, toward=None, inside=False, loop=False, seam_c=(), seam_r=()):
        """Quads over a rows x cols x 3 array. Winding is chosen so that normals leave the centroid, or face
        `toward`. mat may be a list per column. Seams are strips shaded like a groove, since there are no textures."""
        P = np.asarray(P, float)
        if loop:
            P = np.concatenate([P, P[:, :1]], 1)
        r, c = P.shape[:2]
        n = np.cross(P[1:, 1:] - P[:-1, :-1], P[1:, :-1] - P[:-1, 1:]).reshape(-1, 3)
        mid = ((P[1:, 1:] + P[:-1, :-1] + P[1:, :-1] + P[:-1, 1:]) / 4).reshape(-1, 3)
        ref = mid - P.reshape(-1, 3).mean(0) if toward is None else np.broadcast_to(np.asarray(toward, float), mid.shape)
        flip = ((n * ref).sum() > 0) == inside
        faces, mats, shade = [], [], []
        for i in range(r - 1):
            for j in range(c - 1):
                a = i * c + j
                q = (a, a + c, a + c + 1, a + 1)
                faces.append(q if flip else q[::-1])
                mats.append(mat if isinstance(mat, str) else mat[j])
                shade.append(.42 if j in seam_c or i in seam_r else 1.0)
        self.faces(P.reshape(-1, 3), faces, mats, shade)

    def rev(self, prof, at, mat, n=32, axis='z', **kw):
        """Surface of revolution: prof is (along, radius) pairs."""
        a = np.linspace(0, 2 * np.pi, n, endpoint=False)
        prof = np.asarray(prof, float)
        z, r = prof[:, :1], prof[:, 1:]
        P = np.stack([r * np.cos(a), r * np.sin(a), np.broadcast_to(z, (len(prof), n))], -1)
        if axis == 'x':
            P = P[..., [2, 1, 0]]
        self.grid((P + np.asarray(at)).transpose(1, 0, 2)[list(range(n)) + [0]], mat, **kw)

    def tube(self, p, q, r, mat, n=10, r2=None):
        p, q = np.asarray(p, float), np.asarray(q, float)
        d = (q - p) / np.linalg.norm(q - p)
        u = np.cross(d, [1, 0, 0] if abs(d[0]) < .9 else [0, 1, 0])
        u /= np.linalg.norm(u)
        w = np.cross(d, u)
        a = np.linspace(0, 2 * np.pi, n, endpoint=False)[:, None]
        ring = np.cos(a) * u + np.sin(a) * w
        r2 = r if r2 is None else r2
        self.grid([ring * 1e-5 + p, ring * r + p, ring * r2 + q, ring * 1e-5 + q], mat, loop=True)

    def box(self, lo, hi, mat):
        lo, hi = np.asarray(lo, float), np.asarray(hi, float)
        pts = [[(lo, hi)[i][0], (lo, hi)[j][1], (lo, hi)[k][2]] for i in (0, 1) for j in (0, 1) for k in (0, 1)]
        self.faces(pts, [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)], mat)

    def mirrored(self):
        p = Part()
        p.v = [(-x, y, z) for x, y, z in self.v]
        p.f, p.m, p.shade = [f[::-1] for f in self.f], list(self.m), list(self.shade)
        return p

    def join(self, other):
        self.faces(other.v, other.f, other.m, other.shade)


def ring(P):
    """The border of a grid of points, in order."""
    return np.concatenate([P[0], P[1:, -1], P[-1][::-1][1:], P[1:-1, 0][::-1]])


def rounded(w, h, r, side=1, corner=3):
    """Outline of a rounded rectangle, counter-clockwise, with `side` segments per long edge."""
    pts = []
    for k, (sx, sy) in enumerate([(1, 1), (-1, 1), (-1, -1), (1, -1)]):
        for i in range(corner + 1):
            a = (k + i / corner) * np.pi / 2
            pts.append((sx * (w / 2 - r) + r * math.cos(a), sy * (h / 2 - r) + r * math.sin(a)))
    out = []
    for i, p in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        long = abs(q[1] - p[1]) > .5 * h or abs(q[0] - p[0]) > .5 * w
        out += [tuple(np.add(np.multiply(p, 1 - t), np.multiply(q, t))) for t in np.arange(side if long else 1) / (side if long else 1)]
    return np.array(out)


def foil(c, s, t, camber=.018):
    """Section height / chord. s is +1 for the upper surface, -1 for the lower."""
    c = np.asarray(c, float)
    yt = 5 * t * (.2969 * np.sqrt(np.clip(c, 0, 1)) - .126 * c - .3516 * c ** 2 + .2843 * c ** 3 - .1015 * c ** 4)
    return 4 * camber * c * (1 - c) + s * yt


class Airliner:
    def __init__(self, kind, lo=False):
        self.__dict__.update(TYPES[kind])
        self.kind, self.lo, self.k = kind, lo, TYPES[kind]['R'] / 2
        self.body, self.moving, self.lights = Part(), {}, {}
        R, L = self.R, self.L
        # Nose table in radii from the tip: crown with a windscreen break, chin, half width.
        d = [0, .012, .05, .13, .27, .48, .75, 1.0, 1.25, 1.5, 1.8, 2.2, 2.8, 3.5]
        top = [-.26, -.14, -.02, .09, .20, .325, .445, .54, .695, .825, .91, .965, .994, 1]
        bot = [-.26, -.385, -.50, -.60, -.70, -.79, -.87, -.915, -.945, -.965, -.98, -.99, -.998, -1]
        wid = [0, .13, .255, .385, .515, .645, .755, .825, .88, .92, .95, .977, .995, 1]
        # Tail cone: the belly sweeps up, the crown stays nearly level.
        t0 = L * .665
        u = np.array([.12, .3, .5, .7, .86, .96, 1])
        zs = np.concatenate([np.multiply(d, .88 * R), t0 + u * (L - t0)])
        self.top = pchip(zs, np.multiply(top + [1, 1, .985, .94, .87, .81, .77], R) + self.cy)
        self.bot = pchip(zs, np.multiply(bot + [-.985, -.86, -.55, -.12, .24, .45, .53], R) + self.cy)
        self.wid = pchip(zs, np.multiply(wid + [.998, .955, .81, .57, .345, .19, .12], R))
        self.tip_x = self.semi - .42 * self.wl

    # ---- surfaces that details are laid on ----

    def fus(self, z, th, off=0.0):
        """Fuselage skin at station z and angle th (0 starboard, pi/2 crown), moved `off` along its normal."""
        z, th = np.broadcast_arrays(np.asarray(z, float), np.asarray(th, float))

        def p(z, th):
            t, b = self.top(z), self.bot(z)
            return np.stack([self.wid(z) * np.cos(th), (t + b) / 2 + (t - b) / 2 * np.sin(th), z], -1)
        P = p(z, th)
        if np.any(off):
            n = np.cross(p(z, th + 1e-3) - p(z, th - 1e-3), p(z + 1e-3, th) - p(z - 1e-3, th))
            P = P + n / np.linalg.norm(n, axis=-1, keepdims=True) * np.asarray(off)[..., None]
        return P

    def side(self, z, y, s, off=0.0):
        """Fuselage skin at station z and height y; s is +1 starboard, -1 port."""
        t, b = self.top(z), self.bot(z)
        th = np.arcsin(np.clip((y - (t + b) / 2) / ((t - b) / 2), -1, 1))
        return self.fus(z, th if s > 0 else np.pi - th, off)

    def chord(self, x):
        return np.interp(x, [0, self.kx, self.tip_x], [self.c0, self.ck, self.ct])

    def thick(self, x):
        return np.interp(x, [0, self.kx, self.tip_x], [.15, .12, .105])

    def le(self, x):
        """Wing leading edge: height includes dihedral and a little bending in flight."""
        x = np.asarray(x, float)
        return self.cy - self.wy + .082 * x + .25 * self.k * (x / self.semi) ** 2, self.z0 + self.sw * x

    def wing(self, x, c, s, depth=0.0):
        """Wing skin at span x and chord fraction c, `depth` chords below the surface it belongs to."""
        x, c, s, depth = np.broadcast_arrays(*[np.asarray(a, float) for a in (x, c, s, depth)])
        ch, (y, z) = self.chord(x), self.le(x)
        h = (foil(c, s, self.thick(x)) - s * depth * self.thick(x) / .12) * ch
        i = np.radians(np.interp(x, [0, self.kx, self.tip_x], [3.6, 1.6, -.8]))
        a = (c - .25) * ch
        return np.stack([x, y + h * np.cos(i) - a * np.sin(i), z + .25 * ch + a * np.cos(i) + h * np.sin(i)], -1)

    # ---- fuselage ----

    def livery(self, th):
        """Station where the white body gives way to the navy tail: from the belly behind the wing up to the fin."""
        u = (1 - np.sin(th)) / 2
        return self.L * (.845 - .235 * u ** 1.35)

    def fuselage(self):
        b, R, L, lo = self.body, self.R, self.L, self.lo
        n = 20 if lo else 56
        th = np.linspace(-np.pi / 2, 1.5 * np.pi, n + 1)
        nose = R * 3.1 * np.linspace(0, 1, 9 if lo else 25) ** 1.8
        mid = np.linspace(nose[-1], L * .56, 3 if lo else 19)[1:]
        front = np.concatenate([nose, mid])
        cut = self.livery(th)
        s = np.linspace(0, 1, 3 if lo else 11)[1:, None]
        Z = np.concatenate([np.repeat(front[:, None], n + 1, 1), front[-1] + s * (cut - front[-1])])
        b.grid(self.fus(Z, th), 'skin')
        w = .15 * self.k * (1 + .9 * (1 - np.sin(th)) / 2)
        b.grid(self.fus(np.stack([cut, cut + w]), th), 'lamp')
        s = np.linspace(0, 1, 5 if lo else 17)[:, None]
        b.grid(self.fus(cut + w + s * (L - cut - w), th), 'navy')
        end = self.fus(np.full(n + 1, L), th)
        mid_ = end.mean(0)
        rim = mid_ + (end - mid_) * .72
        b.grid([end, rim], 'metal', toward=(0, 0, 1))
        b.grid([rim, mid_ + (rim - mid_) * .9 - [0, 0, .3 * self.k], mid_ + (rim - mid_) * 1e-4 - [0, 0, .3 * self.k]], 'dark', toward=(0, 0, 1))

    def decal(self, outline, at, mat, shade=1.0, rings=1):
        """A patch laid on a surface: `at` maps outline coordinates to points."""
        o = np.asarray(outline, float)
        c = o.mean(0)
        self.body.grid(at(np.stack([c + (o - c) * f for f in np.linspace(1, 1e-4, rings + 1)])), mat, loop=True,
                       toward=self._out(at, c))

    def _out(self, at, c):
        """Outward direction of the skin at a decal: away from the fuselage axis or from the nose."""
        p = at(np.asarray(c)[None])[0]
        return p - np.array([0, self.cy - .1 * self.R, max(p[2], 1.7 * self.R)])

    def frame(self, w, h, r, z, y, s, t=.022, mat='skin'):
        """Door or hatch outline as a groove."""
        a = rounded(w, h, r, 7)
        b = rounded(w - 2 * t, h - 2 * t, r - t, 7)
        P = np.stack([self.side(z + q[:, 0], y + q[:, 1], s, .009) for q in (a, b)])
        self.body.grid(P, mat, loop=True, toward=(s, 0, 0), seam_r=(0,))

    def cabin(self):
        b, R, k, L, cy = self.body, self.R, self.k, self.L, self.cy
        self.floor = floor = cy - .30 * R
        self.win_y = wy = cy + (.25 if R < 2.5 else .20) * R
        dh, dw = 1.86, (.84 if R < 2.5 else 1.07)
        d1 = 2.4 * R + .2
        doors = [d1, L * .795] + ([L * .30, L * .585] if R > 2.5 else [])
        exits = [] if R > 2.5 else [self.z0 + self.c0 * f for f in ((.42, .56) if R > 1.8 else (.5,))]
        self.win_z = set()
        for s in (1, -1):
            pitch = .53
            z = d1 + dw / 2 + .55
            while z < L * .795 - dw / 2 - .4:
                if all(abs(z - d) > dw / 2 + .22 for d in doors):
                    hw, hh = .125, .185
                    if self.lo:
                        P = self.side(np.array([[z - hw, z + hw]] * 2), np.array([[wy - hh] * 2, [wy + hh] * 2]), s, .012)
                    else:
                        rows = [(-1, .45), (-.8, .85), (-.35, 1), (.35, 1), (.8, .85), (1, .45)] if R < 2.5 else [(-1, .6), (-.55, 1), (.55, 1), (1, .6)]
                        hh_, ww = np.array(rows)[:, :1] * hh, np.array(rows)[:, 1:] * np.array([-hw, hw])
                        P = self.side(z + ww, wy + np.broadcast_to(hh_, ww.shape), s, .011)
                    b.grid(P, 'window', toward=(s, 0, 0))
                    self.win_z.add(z)
                z += pitch
            if self.lo:
                continue
            for d in doors:
                self.frame(dw, dh, .16, d, floor + dh / 2, s, .026)
                q = rounded(.16, .24, .07)
                self.decal(q, lambda p, d=d: self.side(d + p[..., 0], wy + .05 + p[..., 1], s, .011), 'window')
                b.grid(self.side(d + np.array([[.2, .34]] * 2) * dw, floor + np.array([[.93] * 2, [.99] * 2]), s, .011), 'metal', toward=(s, 0, 0))
            for d in exits:
                self.frame(.56, 1.0, .12, d, wy - .12, s, .018)
            if s > 0:
                for d in (L * .235, L * .70):
                    self.frame(1.25 * k + .5, 1.15 * k, .12, d, cy - .56 * R, s, .02)
        self.door = self.side(d1, floor, -1)
        if not self.lo:
            ring = self.fus(np.array([[.47 * R], [.47 * R + .014]]), np.linspace(-np.pi / 2, 1.5 * np.pi, 41), .009)
            b.grid(ring, 'skin', seam_r=(0,))

    def cockpit(self):
        """Six panes. The two windscreens are placed in the front view (angle, height), the side panes in the side view."""
        R, cy = self.R, self.cy
        zz = np.linspace(.6, 2.6, 400) * R

        def screen(p, s):
            th, y = np.radians(p[..., 0]), cy + p[..., 1] * R
            z = np.empty_like(th)
            for i in np.ndindex(th.shape):
                yy = (self.top(zz) + self.bot(zz)) / 2 + (self.top(zz) - self.bot(zz)) / 2 * math.sin(th[i])
                z[i] = np.interp(y[i], yy, zz)
            return self.fus(z, th if s > 0 else np.pi - th, off)

        def quad(c, n=5, r=.1):
            """Corner points to a rounded outline with subdivided edges."""
            c, out = np.asarray(c, float), []
            for i in range(4):
                p, q = c[i], c[(i + 1) % 4]
                out += [p + (q - p) * t for t in np.linspace(r, 1 - r, n)]
            return out
        rings = 1 if self.lo else 3
        n, off = (3, .035) if self.lo else (5, .012)
        f = min(1, (2 / R) ** .7)       # panes are much the same size on every type, so relatively smaller on a widebody
        near = lambda pts, a: [np.add(a, np.multiply(np.subtract(p, a), f)) for p in pts]
        for s in (1, -1):
            self.decal(quad(near([(88, .575), (88, .81), (57, .72), (52, .505)], (88, .72)), n, .06), lambda p: screen(p, s), 'glass', rings=rings)
            for q in ([(1.19, .435), (1.355, .685), (1.67, .67), (1.69, .41)], [(1.735, .41), (1.72, .665), (2.0, .60), (2.08, .45)]):
                self.decal(quad(near(q, (.83, .66)), n, .08), lambda p: self.side(p[..., 0] * R, cy + p[..., 1] * R, s, off), 'glass', rings=rings)

    def fairing(self):
        """Belly fairing around the wing box: a superellipse section that swells evenly out of the round fuselage."""
        R, cy, lo = self.R, self.cy, self.lo
        z1, z2 = self.z0 - .75 * R, self.z0 + self.c0 + 1.5 * R
        u = np.linspace(0, 1, 7 if lo else 25)
        e = np.minimum(np.clip(u / .26, 0, 1), np.clip((1 - u) / .5, 0, 1))
        e = (1 - (1 - e) ** 2.2)[:, None]        # steep at first, so that it leaves the skin along a clean line
        ph = np.linspace(np.radians(62), np.radians(-242), 13 if lo else 35)
        n = 2 / 3.0
        c, s = np.sign(np.cos(ph)) * np.abs(np.cos(ph)) ** n, np.sign(np.sin(ph)) * np.abs(np.sin(ph)) ** n
        full = np.stack([c * 1.11, -.56 + np.where(s > 0, s * .52, s * .545)], -1) * R
        under = full / np.linalg.norm(full, axis=1, keepdims=True) * .97 * R
        x, y = np.moveaxis(under + (full - under) * e[..., None], -1, 0)
        y = y + cy
        self.fair_w = 1.11 * R
        P = np.stack([x, y, np.broadcast_to((z1 + u * (z2 - z1))[:, None], x.shape)], -1)
        self.body.grid(P, 'skin')

    # ---- wing ----

    def zones(self):
        """Spanwise breaks shared by fixed structure and moving panels."""
        k, t = self.k, self.tip_x
        g = .012 + .004 * k
        self.x_root = self.fair_w + .30 * k
        self.x_out = .735 * self.semi
        self.x_ail = .925 * self.semi
        e = self.eng
        self.slats, a = [], self.x_root + .45 * k
        for x in e:
            self.slats.append((a, x - .26 * k))
            a = x + .26 * k
        n = 3 if len(e) == 1 else 2
        self.slats += [(a + (.955 * t - a) * i / n + g * (i > 0), a + (.955 * t - a) * (i + 1) / n - g * (i < n - 1)) for i in range(n)]
        self.gap = g

    def slat_c(self, x):
        """Slat width is linear in metres so that its back edge is a straight line over the whole span."""
        return np.interp(x, [0, self.tip_x], [.62 * self.k, .28 * self.k]) / self.chord(x)

    NOSE = np.array([1, .72, .46, .26, .12, .035, 0, .06, .22, .5, 1])  # around the leading edge, upper to lower

    def nose_curve(self, x, start=None):
        """Leading edge from the slat's back edge round to the lower skin; with `start`, the fixed nose hidden inside the slat."""
        cs, s = self.slat_c(x), np.where(np.arange(11) < 6, 1, -1)
        cl = .5 * cs
        c = self.NOSE * np.where(s > 0, cs, cl)
        if start is None:
            return self.wing(x, c, s)
        c = start * cs + c * (1 - start * np.where(s > 0, 1, cs / cl))
        full = foil(c, s, self.thick(x))
        mid = (foil(c, 1, self.thick(x)) + foil(c, -1, self.thick(x))) / 2
        want = mid + (full - mid) * np.sqrt(self.NOSE) ** .7
        return self.wing(x, c, s, s * (full - want) * .12 / self.thick(x))

    COVE = np.array([(.685, .0262), (.664, .036), (.656, .055)])
    FLAP = [(1, 0), (.93, 0), (.87, 0), (.81, .0002), (.785, .0018), (.762, .0066), (.74, .0175), (.72, .0262), (.70, .031), (.683, .040)]
    LIP = [(.762, .0), (.762, .0045), (.742, .0135), (.72, .0225)]

    def curve(self, x, pts, s=1):
        p = np.asarray(pts, float)
        return self.wing(x, p[:, 0], s, p[:, 1])

    def wing_fixed(self):
        b, k, lo = self.body, self.k, self.lo
        w = self.gap / 2
        tip, xr, xo, xa, kx = self.tip_x, self.x_root, self.x_out, self.x_ail, self.kx
        seams = [] if lo else [xr + .30 * (kx - xr), kx + .27 * (xo - kx), kx + .62 * (xo - kx), xo + .45 * (xa - xo)]
        breaks = [.55 * self.R, self.fair_w * .97, xr, kx, xo, xa, tip] + ([] if lo else [x for s in self.slats for x in s])
        X = set(breaks)
        for x in seams:
            X |= {x - w, x + w}
        for a, c in zip(sorted(breaks), sorted(breaks)[1:]):
            n = max(1, round((c - a) / ((3.2 if lo else .8) * k)))
            X |= {x for x in np.linspace(a, c, n + 1)[1:-1] if all(abs(x - y) > .15 * k for y in seams)}
        X = np.array(sorted(X))
        sr = {i for i, x in enumerate(X) if any(abs(x - (y - w)) < 1e-9 for y in seams)}

        def span(a, c):
            return [x for x in X if a - 1e-9 <= x <= c + 1e-9]

        def cols(x, s):
            """Chord fractions of the box between slat and flap, with seam strips."""
            cs, ch = self.slat_c(x), self.chord(x)
            if lo:
                return np.array([cs, .36, .58] if s > 0 else [cs * .5, .3, .66])
            q = w / ch
            f = cs + .06
            return np.array([cs, f - q, f + q, .31, .40, .475 - q, .475 + q, .53, .58] if s > 0 else [cs * .5, .14, .24, .35, .46, .56, .66])
        b.grid([self.wing(x, cols(x, 1), 1) for x in X], 'wing', toward=(0, 1, 0), seam_c=() if lo else (1, 5), seam_r=sr)
        b.grid([self.wing(x, cols(x, -1), -1) for x in X], 'wing', toward=(0, -1, 0))

        full_u, full_l = np.array([.58, .66, .762, .87, 1]), np.array([1, .87, .738, .66])
        if lo:
            b.grid([self.nose_curve(x)[::2] for x in X], 'metal', toward=(0, .2, -1))
            b.grid([self.wing(x, [.58, .8, 1], 1) for x in X], 'wing', toward=(0, 1, 0))
            b.grid([self.wing(x, [1, .66], -1) for x in X], 'wing', toward=(0, -1, 0))
            return
        # Leading edge: solid between the slats, a slimmer nose behind them.
        edge = [X[0]] + [x for s in self.slats for x in s] + [tip]
        for i, (a, c) in enumerate(zip(edge, edge[1:])):
            xs = span(a, c)
            if c - a < 1e-6:
                continue
            if i % 2 and c - a > .1 * k:
                b.grid([self.nose_curve(x, .10) for x in xs], 'wing', toward=(0, .2, -1))
                solid = [i > 0 and edge[i] - edge[i - 1] > .1 * k, edge[i + 2] - edge[i + 1] > .1 * k]
                for x, d in [w for w, on in zip(((a, 1), (c, -1)), solid) if on]:
                    b.grid([self.nose_curve(x), self.nose_curve(x, .10)], 'dark', toward=(d, 0, 0))
            else:
                b.grid([self.nose_curve(x, .10 if c - a < .1 * k else None) for x in xs], 'metal' if c - a > .1 * k else 'dark', toward=(0, .2, -1))
        # Trailing edge.
        up, dn = (0, 1, 0), (0, -1, 0)
        for a, c in ((X[0], xr), (xa, tip)):
            b.grid([np.concatenate([self.wing(x, full_u, 1), self.wing(x, full_l, -1)]) for x in span(a, c)], 'wing', loop=True)
        back = [(.656, .06), (.66, 0)]
        for a, c in ((xr, kx), (kx, xo)):
            xs = span(a, c)
            if a == xr:
                b.grid([self.wing(x, [.58, .66, .762], 1) for x in xs], 'wing', toward=up,
                       seam_r={i for i, x in enumerate(xs) if any(abs(x - (y - w)) < 1e-9 for y in seams)})
                roof = self.LIP
            else:
                b.grid([self.curve(x, [(.58, 0), (.58, .013), (.65, .0145), (.722, .0155)]) for x in xs], 'dark', toward=up)
                roof = [(.722, .0155), (.722, .0232)]
            b.grid([np.concatenate([self.curve(x, roof), self.curve(x, self.COVE), self.curve(x, back, -1)]) for x in xs], 'dark', toward=(0, -1, .3))
        c = np.array([.58, .62, .66, .70, .738, .762, .87, 1])
        for x, d, n in ((xr, 1, 8), (xo, -1, 5), (xa, -1, 8)):
            b.grid([self.wing(x, c[:n], 1), self.wing(x, c[:n], -1)], 'dark', toward=(d, 0, 0))
        b.grid([self.wing(kx, c[:6], 1), self.curve(kx, [(q, .0232 if q < .73 else .0045) for q in c[:6]])], 'dark', toward=(1, 0, 0))
        xs = span(xo, xa)
        b.grid([self.wing(x, [.58, .66, .738], 1) for x in xs], 'wing', toward=up,
               seam_r={i for i, x in enumerate(xs) if any(abs(x - (y - w)) < 1e-9 for y in seams)})
        b.grid([self.wing(x, [.738, .738], [1, -1]) for x in xs], 'dark', toward=(0, 0, 1))
        b.grid([self.wing(x, [.66, .738], -1) for x in xs], 'wing', toward=dn)

    def winglet(self):
        """Blended winglet: the tip section carried round an arc and up."""
        lo = self.lo
        x0, ct, h = self.tip_x, self.ct, self.wl
        cant = np.radians(77)
        r = (self.semi - .07 * ct - x0 - .62 * h * math.cos(cant)) / math.sin(cant)
        r = max(r, .2 * h)
        arc, line = np.linspace(0, 1, 3 if lo else 9), np.linspace(0, 1, 2 if lo else 5)[1:]
        up = h - r * (1 - math.cos(cant))
        secs = [(r * math.sin(a * cant), r * (1 - math.cos(a * cant)), a * cant, a * r * cant) for a in arc]
        ex, ey = secs[-1][:2]
        secs += [(ex + up * l / math.tan(cant), ey + up * l, cant, r * cant + up * l / math.sin(cant)) for l in line]
        total = secs[-1][3]
        y0, z0 = self.le(x0)
        cs = self.slat_c(x0)
        n = 5 if lo else 9
        cc = .5 - .5 * np.cos(np.linspace(0, np.pi, n))
        if not lo:
            cc, n = np.insert(cc, 1, .009), n + 1       # a rounder leading edge
        c = np.concatenate([cc[::-1], cc[1:]])
        s = np.concatenate([np.ones(n), -np.ones(n - 1)])
        rows = []
        base = self.wing(x0, c, s)
        for dx, dy, roll, d in secs:
            u = d / total
            ch = ct * (1 - .66 * u ** .85)
            z = self.sw * d + .55 * d * u          # sweeps back harder as it turns up
            q = (base - [x0, y0, z0]) * (ch / ct)
            q = np.stack([-q[:, 1] * math.sin(roll), q[:, 1] * math.cos(roll), q[:, 2]], -1)
            rows.append(q + [x0 + dx, y0 + dy, z0 + z])
        rows = np.array(rows)
        i = 1 if lo else 5
        self.body.grid(rows[:i + 1], 'wing', loop=True)
        self.body.grid(rows[i:], 'navy', loop=True)
        e = rows[-1]
        self.body.grid([e[:n], np.concatenate([e[n - 1:], e[-1:]])[:n][::-1]], 'navy', toward=(.2, 1, 0))
        self.wing_tip = np.array([x0 + r * .5, y0 + .06 * r, z0 + self.sw * .5 * r])

    def panel(self, name, part, pivot, axis, angle, slide=(0, 0, 0)):
        """Registers a starboard moving part and its port mirror image."""
        a = np.asarray(axis, float) / np.linalg.norm(axis)
        n = name.replace('_R', '_L')
        p = np.asarray(pivot, float)
        self.moving[name] = (part, p, a, angle, np.asarray(slide, float))
        self.moving[n] = (part.mirrored(), p * [-1, 1, 1], a * [1, -1, -1], angle, np.asarray(slide, float) * [-1, 1, 1])

    def canoe(self, part, x, c1, c2, rmax, nose, tail, mat='wing'):
        """Flap-track fairing between chord fractions; nose/tail are the end radii as fractions."""
        u = np.linspace(0, 1, 9)
        a, b = self.wing(x, c1, -1), self.wing(x, c2, -1)
        r = rmax * np.where(u < .4, nose + (1 - nose) * np.sqrt(np.clip(1 - (1 - u / .4) ** 2, 0, 1)), 1 - (1 - tail) * (np.clip(u - .4, 0, 1) / .6) ** 1.6)
        th = np.linspace(0, 2 * np.pi, 12, endpoint=False)
        ctr = a + (b - a) * u[:, None]
        ctr[:, 1] -= .55 * r
        ctr, r = np.concatenate([ctr[:1], ctr, ctr[-1:]]), np.concatenate([[1e-4], r, [1e-4]])    # closed ends
        P = np.stack([ctr[:, None, 0] + np.cos(th) * r[:, None] * .62, ctr[:, None, 1] + np.sin(th) * r[:, None] * 1.15, np.repeat(ctr[:, 2:], 12, 1)], -1)
        part.grid(P, mat, loop=True)

    def wing_moving(self):
        k, g, kx, xr, xo, xa = self.k, self.gap, self.kx, self.x_root, self.x_out, self.x_ail
        flap = self.FLAP
        lower = [(.672, .026), (.68, .008), (.70, 0), (.80, 0), (.90, 0), (1, 0)]
        for name, a, c, tracks in (('flap_R_in', xr + g, kx - g, [.52]), ('flap_R_out', kx + g, xo - g, [.27, .78])):
            p = Part()
            xs = np.linspace(a, c, 9)
            P = np.array([np.concatenate([self.curve(x, flap), self.curve(x, lower, -1)]) for x in xs])
            p.grid(P, 'wing', loop=True)
            for e, d in ((P[0], -1), (P[-1], 1)):
                p.grid([e[:8], e[8:][::-1]], 'wing', toward=(d, 0, 0))
            for t in tracks:
                x = a + (c - a) * t
                self.canoe(self.body, x, .40, .775, .17 * k, .0, .55)
                self.canoe(p, x, .70, 1.05, .15 * k, .5, .02)
            h0, h1 = self.wing(a, .69, -1, .03), self.wing(c, .69, -1, .03)
            self.panel(name, p, (h0 + h1) / 2, h1 - h0, math.radians(34), (0, -.085 * k, .29 * k))

        p = Part()
        xs = np.linspace(kx + g, xo - g, 5)
        cc = np.array([.586, .63, .69, .761])
        for a, c in zip(xs, xs[1:]):
            rows = np.linspace(a + g * .7, c - g * .7, 4)
            up = [self.wing(x, cc, 1) for x in rows]
            dn = [self.wing(x, cc[::-1], 1, [.0035, .005, .0065, .009]) for x in rows]
            P = np.concatenate([up, dn], 1)
            p.grid(P, 'wing', loop=True)
            for e, d in ((P[0], -1), (P[-1], 1)):
                p.grid([e[:4], e[4:][::-1]], 'wing', toward=(d, 0, 0))
        h0, h1 = self.wing(xs[0], .588, 1, .004), self.wing(xs[-1], .588, 1, .004)
        self.panel('spoiler_R', p, (h0 + h1) / 2, h0 - h1, math.radians(48))

        p = Part()
        up = [(1, 0), (.93, 0), (.86, 0), (.79, 0), (.755, 0), (.746, .006)]
        dn = [(.7435, .022), (.746, .006), (.755, 0), (.84, 0), (.92, 0), (1, 0)]
        P = np.array([np.concatenate([self.curve(x, up), self.curve(x, dn, -1)]) for x in np.linspace(xo + g, xa - g, 8)])
        p.grid(P, 'wing', loop=True)
        for e, d in ((P[0], -1), (P[-1], 1)):
            p.grid([e[:6], e[6:][::-1]], 'wing', toward=(d, 0, 0))
        for x in np.linspace(xo, xa, 5)[1:]:    # static wicks
            q = self.wing(x - 3 * g, 1, 1)
            p.tube(q - [0, 0, .02], q + [0, -.01, .16 * k], .006, 'dark', 3)
        h0, h1 = self.wing(xo + g, .765, 1, .02), self.wing(xa - g, .765, 1, .02)
        self.panel('aileron_R', p, (h0 + h1) / 2, h1 - h0, math.radians(20))

        p = Part()
        for a, c in self.slats:
            xs = np.linspace(a + g * .7, c - g * .7, max(3, round((c - a) / (.9 * k))))
            out, inn = np.array([self.nose_curve(x) for x in xs]), np.array([self.nose_curve(x, .045) for x in xs])
            p.grid(out, 'metal', toward=(0, .2, -1))
            p.grid(inn, 'dark', toward=(0, -.2, 1))
            for i, d in ((0, -1), (-1, 1)):
                p.grid([out[i], inn[i]], 'metal', toward=(d, 0, 0))
        a, c = self.slats[0][0], self.slats[-1][1]
        h0, h1 = self.wing(a, self.slat_c(a), 1), self.wing(c, self.slat_c(c), 1)
        self.panel('slat_R', p, (h0 + h1) / 2, h0 - h1, math.radians(20), (0, -.10 * k, -.27 * k))

    # ---- engines ----

    def engine(self, x):
        b, k, rn, ln, lo = self.body, self.k, self.rn, self.ln, self.lo
        n = 12 if lo else 38 if len(self.eng) == 1 else 24
        ly, lz = self.le(x)
        at = np.array([x, ly - 1.17 * rn, lz - .80 * ln])
        a = np.linspace(0, 1, 5 if lo else 12)
        lip = [(.045 * ln * (1 - math.sin(t)), rn * (.855 + .055 * math.cos(t))) for t in np.linspace(0, np.pi, 4 if lo else 7)]
        outer = pchip([.045, .12, .25, .42, .62, .82, 1.0], [.91, .957, .99, 1.0, .985, .925, .835])
        zo = np.linspace(.045, 1, 6 if lo else 12)

        def shell(prof, mat, **kw):
            """Revolved about the engine axis, with the intake drooped a little as on real nacelles."""
            q = np.asarray(prof, float)
            t = np.linspace(0, 2 * np.pi, n + 1)
            P = np.stack([q[:, 1:] * np.cos(t), q[:, 1:] * np.sin(t) - .035 * rn * np.clip(1 - q[:, :1] / (.35 * ln), 0, 1), np.repeat(q[:, :1], n + 1, 1)], -1)
            b.grid(P + at, mat, **kw)
        shell(lip, 'metal', toward=(0, 0, -1))
        o = np.stack([zo * ln, outer(zo) * rn], -1)
        if lo:
            shell(o, 'skin')
        else:
            for z in (.30, .66):      # cowl joints
                q = np.array([z * ln - .012, z * ln + .012])
                o = np.concatenate([o, np.stack([q, outer(q / ln) * rn], -1)])
            o = o[np.argsort(o[:, 0])]
            q = np.repeat(o[:, :1], n + 1, 1)
            t = np.linspace(0, 2 * np.pi, n + 1)
            P = np.stack([o[:, 1:] * np.cos(t), o[:, 1:] * np.sin(t) - .035 * rn * np.clip(1 - q / (.35 * ln), 0, 1), q], -1) + at
            b.grid(P, 'skin', seam_r={i for i in range(len(o) - 1) if o[i + 1, 0] - o[i, 0] < .03})
        zf = .27 * ln
        shell([(.045 * ln, .80 * rn), (.11 * ln, .775 * rn), (.19 * ln, .785 * rn), (zf + .05, .80 * rn)], 'metal', inside=True)
        shell([(zf + .02, .80 * rn), (zf + .42 * rn, .78 * rn), (zf + .42 * rn, .001)], 'dark', inside=True)
        # Bypass nozzle, core cowl, core nozzle and plug.
        e = outer(1) * rn
        shell([(ln, e), (ln, e - .02), (.80 * ln, e - .02), (.80 * ln, .1)], 'dark', toward=(0, 0, 1))
        shell([(.78 * ln, .66 * rn), (.92 * ln, .655 * rn), (1.04 * ln, .57 * rn), (1.17 * ln, .45 * rn)], 'metal')
        if lo:
            shell([(1.17 * ln, .45 * rn), (1.17 * ln - .01, .1)], 'dark', toward=(0, 0, 1))
        else:
            shell([(1.17 * ln, .45 * rn), (1.17 * ln, .43 * rn), (1.08 * ln, .43 * rn), (1.08 * ln, .1)], 'dark', toward=(0, 0, 1))
        shell([(1.07 * ln, .29 * rn), (1.18 * ln, .285 * rn), (1.28 * ln, .19 * rn), (1.40 * ln, .06 * rn), (1.42 * ln, .001)], 'metal')
        self.pylon(x, at)
        c = at + [0, 0, zf + .16 * rn]
        if lo:
            b.rev([(-.05, 1e-3), (0, .80 * rn)], c - [0, 0, .1], 'fan', n, toward=(0, 0, -1))
            return
        # Strake on the inboard shoulder of the cowl.
        t = np.radians(140)
        d, q = np.array([math.cos(t), math.sin(t), 0]), np.linspace(.17, .42, 4)
        base = at + d * (outer(q) * rn - .02)[:, None] + np.stack([0 * q, 0 * q, q * ln], -1)
        tipp = base + d * (np.array([.0, .17, .23, .20]) * rn)[:, None]
        off = np.array([-d[1], d[0], 0]) * .014
        b.grid([base + off, tipp], 'skin', toward=off)
        b.grid([base - off, tipp], 'skin', toward=-off)
        return c

    def pylon(self, x, at):
        b, rn, ln, k, lo = self.body, self.rn, self.ln, self.k, self.lo
        ch, (ly, lz) = self.chord(x), self.le(x)
        z1, z2 = at[2] + .20 * ln, lz + .60 * ch
        u = np.linspace(0, 1, 6 if lo else 22) ** 1.25
        Z = z1 + u * (z2 - z1)
        w = .155 * k * (rn / k / 1.14) ** .5 * np.sqrt(np.clip(1 - (1 - np.clip((Z - z1) / (.35 * ln), 0, 1)) ** 2, 0, 1)) * np.clip((z2 - Z) / (.35 * ch), 0, 1) ** .6 + .004
        c = np.clip((Z - lz) / ch, .0, 1)
        under = self.wing(x, c, -1)[:, 1]
        crest = at[1] + pchip([.2, .42, .62, .82, 1.0], [.90, .99, .985, .92, .83])((Z - at[2]) / ln) * rn
        ahead = np.clip((Z - z1) / (lz + .02 * ch - z1), 0, 1)
        top = np.where(Z < lz + .02 * ch, crest[0] + .02 + (ly + .05 * k - crest[0]) * ahead ** .8, under + .10 * k)
        aft = np.clip((Z - (at[2] + ln * 1.0)) / (z2 - at[2] - ln * 1.0), 0, 1)
        bottom = np.where(aft > 0, (at[1] + .60 * rn) * (1 - aft ** .8) + (under + .05) * aft ** .8, crest - .1 * rn)
        ph = np.linspace(0, np.pi, 5 if lo else 9)
        ring_x = np.concatenate([np.cos(ph), [-1, -.6, .6, 1]])
        P = np.empty((len(Z), len(ring_x), 3))
        for i in range(len(Z)):
            r = min(w[i] * 1.2, max(top[i] - bottom[i], .01) / 2)
            y = np.concatenate([top[i] - r + np.sin(ph) * r, [bottom[i] + .3 * r, bottom[i], bottom[i], bottom[i] + .3 * r]])
            P[i] = np.stack([x + ring_x * w[i], y, np.full(len(y), Z[i])], -1)
        b.grid(P, 'skin', loop=True)

    def fan(self):
        """One fan, shared by every engine: twisted blades and a spinner with the usual warning swirl."""
        p, r = Part(), self.rn * .79
        blades = 22 if len(self.eng) == 1 else 18
        for i in range(blades):
            a = 2 * np.pi * i / blades
            for bow, face in ((.064, -1), (.036, 1)):       # a lens section whose edges meet
                rows = []
                for u in np.linspace(0, 1, 4):
                    rad, st, c = r * (.27 + .72 * u), np.radians(28 + 34 * u), r * (.26 + .10 * math.sin(u * 2.6))
                    q, h = np.array([-.5, 0, .5]) * c, np.array([0, bow * r, 0])
                    t, z = q * math.sin(st) + h * math.cos(st), q * math.cos(st) - h * math.sin(st)
                    ang = a + t / rad + .10 * u * u
                    rows.append(np.stack([rad * np.cos(ang), rad * np.sin(ang), z], -1))
                p.grid(rows, 'fan', toward=(0, 0, face))
        sp = lambda s: np.stack([-r * .50 * (1 - s ** 1.7) - .02 * r, r * .30 * s], -1)
        p.rev(sp(np.linspace(1e-3, 1, 7)), (0, 0, 0), 'dark', 18, toward=(0, 0, -1))
        s = np.linspace(.12, .86, 16)
        a, wd = 1.3 * np.pi * s, .11 * np.sin(np.pi * np.linspace(.06, 1, 16)) ** .6 + .004
        P = []
        for sgn in (-1, 1):
            q = sp(np.clip(s + sgn * wd * .55, .02, 1))
            P.append(np.stack([(q[:, 1] + .006) * np.cos(a), (q[:, 1] + .006) * np.sin(a), q[:, 0] - .008], -1))
        p.grid(P, 'skin', toward=(0, 0, -1))
        return p

    # ---- tail ----

    def tail(self):
        b, R, L, k, lo = self.body, self.R, self.L, self.k, self.lo
        cy = self.cy
        q = .010
        cu = [0, .012, .045, .13, .28, .45, .62, .70 - q / 4, .70 + q / 4, .80, .90, 1] if not lo else [0, .05, .3, .7, 1]
        cu = np.array(cu)
        c = np.concatenate([cu[::-1], cu[1:]])
        s = np.concatenate([np.ones(len(cu)), -np.ones(len(cu) - 1)])
        m = len(cu) - 1
        seams = () if lo else (m - 8, m + 7)

        def loft(secs, thick_axis, mat, tipdir):
            rows = []
            for (x, y, z, ch, t) in secs:
                h = foil(c, s, t, 0) * ch
                P = np.stack([np.full_like(c, x), np.full_like(c, y), z + c * ch], -1)
                P[:, thick_axis] += h
                rows.append(P)
            lead = 1 if lo else 3
            mats = ['metal' if m - lead < j + 1 <= m + lead - 0 and not lo else mat for j in range(len(c) - 1)]
            b.grid(rows, mats + [mat], seam_c=seams, loop=True)
            e = rows[-1]
            b.grid([e[:m + 1], e[m:][::-1]], mat, toward=tipdir)
        # Fin with a dorsal fillet at its foot.
        cr, hf, cf = self.fin
        z_te = L - .055 * L
        y0 = self.top(L * .86) - .28 * R
        tan = (cr - cf + .16 * hf) / hf
        secs = []
        for u in np.concatenate([np.linspace(0, .16, 2 if lo else 6), np.linspace(.16, 1, 3 if lo else 10)[1:]]):
            le = z_te - cr + tan * hf * u
            fil = .85 * R * np.clip(1 - u / .16, 0, 1) ** 1.9
            te = z_te + .16 * hf * u
            ch = te - le + fil
            secs.append((0, y0 + (hf + .28 * R) * u, le - fil, ch, .105 * (te - le) / ch))
        x, y, z, ch, t = secs[-1]       # rounded tip cap
        secs += [(0, y + .06 * k, z + .05 * ch, ch * .94, t * .75), (0, y + .10 * k, z + .13 * ch, ch * .84, t * .3)]
        loft(secs, 0, 'navy', (0, 1, 0))
        self.fin_tip = np.array([0, y, z + ch])

        def on_fin(p, side):
            """Fin skin from (metres aft of the root leading edge, fraction of height)."""
            u = p[..., 1]
            le, te = z_te - cr + tan * hf * u, z_te + .16 * hf * u
            c_ = (z_te - cr + p[..., 0] - le) / (te - le)
            return np.stack([side * (foil(c_, 1, .105, 0) * (te - le) + .010), y0 + (hf + .28 * R) * u, le + c_ * (te - le)], -1)
        if not lo:
            # Kumoji's mark: a lamp-lit moon over three strokes of cloud road.
            H = hf + .28 * R
            t = np.linspace(0, 2 * np.pi, 32, endpoint=False)
            disc = np.stack([np.cos(t), np.sin(t) / H], -1) * .098 * hf
            mid = tan * hf * .69 + .40 * (cr + (.16 * hf - tan * hf) * .69)
            for side in (1, -1):
                b.grid(on_fin(np.stack([disc * f for f in (1, .55, 1e-3)]) + [mid, .69], side), 'lamp', loop=True, toward=(side, 0, 0))
                for u, dz, half in ((.53, -.05, .135), (.475, .035, .15), (.42, -.09, .125)):
                    h, l = .0155 * hf, half * hf
                    x = -np.cos(np.linspace(0, np.pi, 14)) * l
                    hw = np.sqrt(np.clip(h * h - np.clip(np.abs(x) - l + h, 0, h) ** 2, 1e-6, None)) / H
                    P = [np.stack([mid + dz * hf - .12 * hf + x, u + e * hw], -1) for e in (-1, 1)]
                    b.grid(on_fin(np.stack(P), side), 'skin', toward=(side, 0, 0))
        # Horizontal stabiliser.
        half, c1, c2 = self.tail_dim
        yh, zh = cy + .42 * R, L - .055 * L - c1 * 1.02
        side = Part()
        self.body, keep = side, self.body
        b = side
        secs = []
        for u in np.linspace(0, 1, 3 if lo else 10):
            secs.append((half * u, yh + .105 * half * u, zh + .62 * half * u, c1 + (c2 - c1) * u, .10))
        x, y, z, ch, t = secs[-1]
        secs += [(x + .06 * k, y, z + .07 * ch, ch * .91, t * .7), (x + .09 * k, y, z + .16 * ch, ch * .78, t * .3)]
        loft(secs, 1, 'wing', (1, 0, 0))
        self.body = keep
        self.body.join(side)
        self.body.join(side.mirrored())

    # ---- landing gear ----

    def wheel(self, p, at, r, w):
        n = 12 if self.lo else 24 if self.axles == 1 else 16     # a multiple of 4 puts a vertex on the ground
        t = [(-.5, .56), (-.5, .74), (-.42, .91), (-.22, 1), (.22, 1), (.42, .91), (.5, .74), (.5, .56)]
        if self.lo:
            t = [(-.5, .56), (-.42, 1), (.42, 1), (.5, .56)]
        prof = [(a * w, b * r) for a, b in t]
        p.rev(prof, at, 'tire', n, axis='x')
        for s in (-1, 1):
            hub = [(s * .5 * w, .57 * r), (s * .40 * w, .50 * r), (s * .30 * w, .26 * r), (s * .46 * w, .001)]
            p.rev(hub[::3] if self.lo else hub, at, 'metal', n, axis='x', toward=(s, 0, 0))

    def gear(self):
        k, R, r, lo = self.k, self.R, self.tyre, self.lo
        b = self.body
        # Main leg: hangs from the wing just ahead of the flap cove and folds inboard into the belly fairing.
        x = self.gx
        c = .575
        under = self.wing(x, c, -1)
        self.zg = zg = float(under[2])
        piv = np.array([x, under[1] + .16 * k, zg])
        p = Part()
        ax = [0] if self.axles == 1 else [-.86 * r * 1.28, .86 * r * 1.28]
        tw, off = .68 * r, .58 * r
        hub = np.array([x, r, zg])
        n = 6 if lo else 14
        p.tube(piv, piv + (hub - piv) * .58, .125 * k, 'skin', n)
        p.tube(piv + (hub - piv) * .5, hub + [0, 0, 0], .085 * k, 'metal', n)
        for dz in ax:
            p.tube(hub + [-off, 0, dz], hub + [off, 0, dz], .07 * k, 'metal', n)
            for s in (-1, 1):
                self.wheel(p, hub + [s * off, 0, dz], r, tw)
        if len(ax) > 1:
            p.tube(hub + [0, 0, ax[0]], hub + [0, 0, ax[1]], .10 * k, 'skin', n)
        if not lo:
            mid = piv + (hub - piv) * .55
            p.tube(mid + [0, .1, 0], piv + [-.85 * k, .02, .02], .05 * k, 'metal', 8)      # side brace
            for a, q in ((mid, mid + (hub - mid) * .5 + [0, 0, .28 * k]), (mid + (hub - mid) * .5 + [0, 0, .28 * k], hub + [0, .12 * k, 0])):
                p.tube(a, q, .035 * k, 'metal', 6)                                        # torque link
        # Leg door: laid on the wing's lower skin with the leg folded, then swung down with it.
        xi = self.fair_w * .99
        ang = math.pi / 2 - .02
        fold = Matrix.Rotation(-ang, 3, 'Z')

        def skin_patch(x1, x2, hw, off):
            zz = zg + np.linspace(-hw, hw, 4) * k
            return np.array([[self.wing(q, (z - self.le(q)[1]) / self.chord(q), -1) - [0, off, 0] for z in zz] for q in np.linspace(x1, x2, 5)])
        if not lo:
            b.grid(skin_patch(xi, x + .05 * k, .27, .009), 'dark', toward=(0, -1, 0))
            shut = [skin_patch(xi + .03, x + .10 * k, .32, o) for o in (.040, .018)]
            down, inner = [np.array([[fold.inverted() @ Vector(v - piv) for v in row] for row in P]) + piv for P in shut]
            p.grid(down, 'skin', toward=(1, 0, 0))
            p.grid(inner, 'dark', toward=(-1, 0, 0))
            p.grid([ring(down), ring(inner)], 'skin', loop=True)
        self.panel('gear_main_R', p, piv, (0, 0, -1), ang)

        # Nose leg folds forward; two clamshell doors close over it.
        rn, z = r * .72, 2.62 * R - .1
        belly = self.bot(z)
        piv = np.array([0, belly + .55 * k, z])
        hub = np.array([0, rn, z])
        p = Part()
        p.tube(piv, piv + (hub - piv) * .62, .085 * k, 'skin', n)
        p.tube(piv + (hub - piv) * .55, hub, .058 * k, 'metal', n)
        p.tube(hub - [.42 * rn + .10, 0, 0], hub + [.42 * rn + .10, 0, 0], .05 * k, 'metal', n)
        for s in (-1, 1):
            self.wheel(p, hub + [s * (.42 * rn + .06), 0, 0], rn, .62 * rn)
        if not lo:
            m = piv + (hub - piv) * .55
            p.tube(m, piv + [0, -.05, -.95 * k], .04 * k, 'metal', 8)
            p.tube(m, m + (hub - m) * .5 + [0, 0, .2 * k], .028 * k, 'metal', 6)
            p.tube(m + (hub - m) * .5 + [0, 0, .2 * k], hub + [0, .1 * k, 0], .028 * k, 'metal', 6)
            for s in (-1, 1):
                p.rev([(.051, .001), (.05, .05 * k), (-.04, .085 * k), (-.05, .075 * k), (-.051, .001)], m + [s * .13 * k, .05, -.05], 'glass', 10)
        self.moving['gear_nose'] = (p, piv, np.array([1., 0, 0]), math.radians(92), np.zeros(3))
        self.taxi = piv + (hub - piv) * .55 + [0, .05, -.14]
        hw, z1, z2 = .36 * k, z - (piv[1] - rn) - rn * 1.12, z + .24 * k
        zz = np.linspace(z1, z2, 9)
        if not lo:
            th = lambda x: -np.pi / 2 + np.arcsin(np.clip(x / self.wid(zz), -1, 1))
            b.grid([self.fus(zz, th(x), .009) for x in np.linspace(-hw, hw, 5)], 'dark', toward=(0, -1, 0))
            for name, s in (('gear_door_nose_R', 1), ('gear_door_nose_L', -1)):
                xs = np.linspace(.008, hw + .01, 4) * s
                shut = [np.array([self.fus(zz, th(x), o) for x in xs]) for o in (.019, .034)]
                h0, h1 = shut[0][-1][0], shut[0][-1][-1]
                pv, axis = (h0 + h1) / 2, (h1 - h0) / np.linalg.norm(h1 - h0)
                rot = Matrix.Rotation(math.radians(98) * s, 3, Vector(axis))
                q = [np.array([[rot @ Vector(v - pv) for v in row] for row in P]) + pv for P in shut]
                d = Part()
                # Built open: rest is gear down, full travel closes the bay.
                d.grid(q[1], 'skin', toward=(s, 0, 0))
                d.grid(q[0], 'dark', toward=(-s, 0, 0))
                d.grid([ring(q[1]), ring(q[0])], 'skin', loop=True)
                self.moving[name] = (d, pv, axis * -s, math.radians(98), np.zeros(3))

    # ---- everything ----

    def title(self):
        """Airline name on the crown side, cut into bands so that the letters follow the curve of the skin."""
        cu = bpy.data.curves.new('t', 'FONT')
        cu.body, cu.size, cu.space_character, cu.resolution_u, cu.offset = 'KUMOJI', 1, 1.22, 2, .022
        ob = bpy.data.objects.new('t', cu)
        me = ob.to_mesh()
        bm = bmesh.new()
        bm.from_mesh(me)
        for y in np.linspace(.1, .65, 6):
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, y, 0), plane_no=(0, 1, 0))
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bmesh.ops.join_triangles(bm, faces=bm.faces[:], angle_face_threshold=.1, angle_shape_threshold=3)
        bm.verts.index_update()
        v = np.array([p.co[:] for p in bm.verts])
        f = [[q.index for q in face.verts] for face in bm.faces]
        flip = sum(face.normal.z for face in bm.faces) < 0
        bm.free()
        h = .62 * self.k
        y0 = self.win_y + .185 + .22 * self.k
        length = v[:, 0].max() * h
        z0 = 3.6 * self.R + .3
        for s in (1, -1):
            z = z0 + length - v[:, 0] * h if s > 0 else z0 + v[:, 0] * h
            P = self.side(z, y0 + v[:, 1] * h, s, .011)
            self.body.faces(P, [q[::-1] if flip else q for q in f], 'navy')

    def details(self):
        b, R, L, k = self.body, self.R, self.L, self.k
        for z, up, h in ((L * .27, 1, .30), (L * .60, 1, .24), (L * .33, -1, .26)):       # blade aerials
            for s in (1, -1):
                y = (self.top if up > 0 else self.bot)(z) - .02 * up
                q = np.array([[(0, y, z), (0, y, z + .20), (0, y, z + .42)], [(0, y + up * h, z + .20), (0, y + up * h, z + .30), (0, y + up * h, z + .42)]], float)
                q[:, 1, 0] += np.array([.03, .008]) * s
                b.grid(q, 'skin', toward=(s, 0, 0))
        for name, z, f, s in (('light_beacon_top', L * .43, self.top, 1), ('light_beacon_bottom', self.z0 + .5 * self.c0, lambda z: self.cy - .56 * R - .545 * R, -1)):
            y = float(f(z))
            b.rev([(0, .10), (.05, .09), (.10, .05), (.115, .001)], (0, 0, 0), 'lamp', 12)
            m = len(b.v) - (12 + 1) * 4
            b.v[m:] = [(x, y + s * w, z - s * v) for x, v, w in b.v[m:]]
            self.lights[name] = (0, y + s * .16, z)

    def build(self):
        self.tail_dim = self.__dict__['tail_size']
        self.fuselage()
        self.cabin()
        self.cockpit()
        self.fairing()
        self.zones()
        whole, self.body = self.body, Part()
        self.wing_fixed()
        self.winglet()
        fans = [self.engine(x) for x in self.eng]
        if not self.lo:
            self.wing_moving()
        self.gear()
        half, self.body = self.body, whole
        # Nose bay lies across the centreline, so only the wing half is mirrored.
        self.body.join(half)
        self.body.join(self._starboard(half).mirrored())
        self.tail()
        if self.lo:
            for p, *_ in self.moving.values():
                self.body.join(p)
            self.moving = {}
        else:
            self.title()
            self.details()
            fan = self.fan()
            at = [c * [-1, 1, 1] for c in fans[::-1]] + fans
            for i, c in enumerate(at):
                self.moving[f'fan_{i + 1}'] = (fan, c, None, 0, None)
        self.points()
        return self

    @staticmethod
    def _starboard(p):
        """Drops faces that straddle the centreline (the nose-gear bay)."""
        q = Part()
        keep = [i for i, f in enumerate(p.f) if min(p.v[j][0] for j in f) > .3]
        q.v, q.f, q.m, q.shade = p.v, [p.f[i] for i in keep], [p.m[i] for i in keep], [p.shade[i] for i in keep]
        return q

    def points(self):
        R, k, L = self.R, self.k, self.L
        for s, n in ((1, 'R'), (-1, 'L')):
            m = np.array([s, 1, 1])
            self.lights[f'light_nav_{n}'] = (self.wing_tip + [.10, .05, 0]) * m
            self.lights[f'light_strobe_{n}'] = (self.wing_tip + [.10, .05, .55 * self.ct]) * m
            self.lights[f'light_landing_{n}'] = (self.wing(self.x_root + .2 * k, 0, 1) + [0, 0, -.06]) * m
            te = self.z0 + self.c0
            z = min(self.win_z, key=lambda w: abs(w - te - 5.2 * k ** .8))
            self.lights[f'window_{n}'] = self.side(z, self.win_y, s, .05)
        self.lights['light_tail'] = (0, float(self.top(L) + self.bot(L)) / 2, L + .08)
        self.lights['light_taxi'] = self.taxi
        self.lights['door_L'] = self.door


for t in TYPES.values():
    t['tail_size'] = t.pop('tail')      # `tail` is also the method that builds it


# ---- Blender side ----

def to_b(p):
    return (p[0], -p[2], p[1])


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.threads_mode, s.render.threads = 'FIXED', 4
    return s


def materials():
    out = {}
    for name, (hexa, rough, metal) in MATERIALS.items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        rgb = [int(hexa[i:i + 2], 16) / 255 for i in (0, 2, 4)]
        lin = [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb]
        bsdf = m.node_tree.nodes['Principled BSDF']
        bsdf.inputs['Base Color'].default_value = (*lin, 1)
        bsdf.inputs['Roughness'].default_value, bsdf.inputs['Metallic'].default_value = rough, metal
        m.use_backface_culling = True       # single-sided in glTF
        out[name] = m
    return out


def mesh_of(name, part, pivot, mats):
    bm = bmesh.new()
    vs = [bm.verts.new(to_b(np.subtract(v, pivot))) for v in part.v]
    used = sorted(set(part.m), key=list(MATERIALS).index)
    lay = bm.faces.layers.float.new('shade')
    for f, m, sh in zip(part.f, part.m, part.shade):
        try:
            face = bm.faces.new([vs[i] for i in dict.fromkeys(f)])
        except ValueError:
            continue
        face.material_index, face.smooth, face[lay] = used.index(m), True, sh
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-4)
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method='SHORT_EDGE')
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_area() < 1e-8], context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in used:
        me.materials.append(mats[m])
    me.set_sharp_from_angle(angle=math.radians(38))
    return me


def occlusion(items, tree_items, dist, rays=40):
    """Ambient occlusion by ray casting, one value per (vertex, split normal), written as a corner colour."""
    vs, fs = [], []
    for ob, M in tree_items:
        o = len(vs)
        vs += [M @ v.co for v in ob.data.vertices]
        fs += [tuple(o + i for i in p.vertices) for p in ob.data.polygons]
    tree = BVHTree.FromPolygons(vs, fs)
    i = np.arange(rays) + .5
    r, a = np.sqrt(i / rays), np.pi * (1 + 5 ** .5) * i
    hemi = [Vector(v) for v in np.stack([r * np.cos(a), r * np.sin(a), np.sqrt(1 - r * r)], -1)]
    up = Vector((0, 0, 1))
    for ob, M in items:
        me = ob.data
        if 'Color' in me.color_attributes:
            continue
        rot, cache = M.to_3x3(), {}
        shade = me.attributes['shade'].data
        normals = np.empty(len(me.loops) * 3, np.float32)
        me.corner_normals.foreach_get('vector', normals)
        normals = normals.reshape(-1, 3).tolist()
        col = me.color_attributes.new('Color', 'FLOAT_COLOR', 'CORNER')
        for p in me.polygons:
            for li in p.loop_indices:
                n = Vector(normals[li])
                key = (me.loops[li].vertex_index, round(n.x, 1), round(n.y, 1), round(n.z, 1))
                if key not in cache:
                    nn = (rot @ n).normalized()
                    at = M @ me.vertices[key[0]].co + nn * .025
                    q, hit = up.rotation_difference(nn), 0
                    for h in hemi:
                        d = tree.ray_cast(at, q @ h, dist)[3]
                        if d is not None:
                            hit += 1 - (d / dist) ** 1.5
                    v = min(1, (1 - hit / rays) * 1.12)
                    cache[key] = .35 + .65 * v ** 1.15
                c = cache[key] * shade[p.index].value
                col.data[li].color = (c, c, c, 1)
        me.color_attributes.active_color = col
        me.attributes.remove(me.attributes['shade'])


def pose(ob, k, props):
    """The app's rule: rest + slide*k, then rest rotation * axisAngle(axis, angle*k)."""
    ax, sl = Vector(to_b(props['axis'])), Vector(to_b(props['slide']))
    return Matrix.Translation(ob.location + sl * k) @ Matrix.Rotation(props['angle'] * k, 4, ax)


def export(kind):
    reset()
    low = kind == 'parked'
    a = Airliner('kamome' if low else kind, low).build()
    mats, org = materials(), np.array([0, 0, a.zg])
    link = bpy.context.scene.collection.objects.link
    objs = [bpy.data.objects.new('body', mesh_of('body', a.body, org, mats))]
    fan_mesh = None
    for name, (part, pivot, axis, angle, slide) in a.moving.items():
        if name.startswith('fan_'):
            fan_mesh = fan_mesh or mesh_of('fan', part, (0, 0, 0), mats)
            ob = bpy.data.objects.new(name, fan_mesh)
        else:
            ob = bpy.data.objects.new(name, mesh_of(name, part, pivot, mats))
            ob['axis'], ob['angle'], ob['slide'] = [float(v) for v in axis], float(angle), [float(v) for v in slide]
        ob.location = to_b(np.subtract(pivot, org))
        objs.append(ob)
    for ob in objs:
        link(ob)
    if not low:
        for name, p in a.lights.items():
            e = bpy.data.objects.new(name, None)
            e.location = to_b(np.subtract(p, org))
            link(e)
    # Panels are lit as they look when part-way out, so that what they uncover is not black.
    rest = [(o, Matrix.Translation(o.location)) for o in objs]
    slim = [o for o in objs if o.name.startswith(('flap', 'slat', 'spoiler', 'aileron'))]
    half = [(o, pose(o, .7, o)) for o in slim]
    others = [r for r in rest if r[0] not in slim]
    occlusion(others, rest, 3.0 * a.k ** .5)
    occlusion(half, others + half, 3.0 * a.k ** .5)

    OUT.mkdir(parents=True, exist_ok=True)
    raw, final = OUT / f'{kind}-raw.glb', ASSETS / f'{kind}.glb'
    bpy.ops.export_scene.gltf(filepath=str(raw), export_format='GLB', export_extras=True, export_yup=True, export_texcoords=False,
                              export_animations=False, export_vertex_color='ACTIVE', export_all_vertex_colors=False)
    # Only normals and colours: quantised positions would put a scale and an offset on the moving nodes.
    subprocess.run(f'npx --yes @gltf-transform/cli quantize "{raw}" "{final}" --pattern "{{NORMAL,COLOR_0}}" --quantize-normal 8 --quantize-color 8',
                   shell=True, check=True, stdout=subprocess.DEVNULL)
    return final


def check(kind):
    """Reads the final GLB back and asserts what the app relies on."""
    reset()
    path = ASSETS / f'{kind}.glb'
    bpy.ops.import_scene.gltf(filepath=str(path))
    obs = {o.name: o for o in bpy.data.objects}
    meshes = [o for o in obs.values() if o.type == 'MESH']
    tris = sum(len(o.data.polygons) for o in meshes)
    pts = np.array([(o.matrix_world @ v.co)[:] for o in meshes for v in o.data.vertices])
    lo, hi = pts.min(0), pts.max(0)
    mats = {m.name for o in meshes for m in o.data.materials}
    print(f'{kind}: {tris} tris, {path.stat().st_size / 1e6:.2f} MB, length {hi[1] - lo[1]:.2f} span {hi[0] - lo[0]:.2f} height {hi[2]:.2f} ground {lo[2]:.3f}, materials {sorted(mats)}')
    assert all(o.data.color_attributes for o in meshes), 'COLOR_0 missing'
    assert mats <= set(MATERIALS), mats
    assert abs(lo[2]) < .02
    if kind == 'parked':
        assert tris < 4200 and len(meshes) == 1
        return
    t = TYPES[kind]
    assert tris <= 45000 and path.stat().st_size <= 1.1e6
    assert abs(hi[0] - lo[0] - 2 * t['semi']) < .1 and hi[1] - lo[1] - t['L'] < .8
    n = 2 * len(t['eng'])
    want = [f'{a}_{b}' for a in ('slat', 'spoiler', 'aileron', 'gear_main') for b in 'LR'] + [f'flap_{a}_{b}' for a in 'LR' for b in ('in', 'out')] + ['gear_nose']
    for w in want:
        o = obs[w]
        assert abs(Vector(o['axis']).length - 1) < 1e-4 and o['angle'] > 0 and len(o['slide']) == 3, w
        assert (o.scale - Vector((1, 1, 1))).length < 1e-6 and abs(o.rotation_quaternion.angle) < 1e-6, w
    empties = ['light_nav_L', 'light_nav_R', 'light_tail', 'light_beacon_top', 'light_beacon_bottom', 'light_strobe_L', 'light_strobe_R',
               'light_landing_L', 'light_landing_R', 'light_taxi', 'door_L', 'window_L', 'window_R']
    assert all(obs[e].type == 'EMPTY' for e in empties)
    assert all(f'fan_{i + 1}' in obs for i in range(n)) and f'fan_{n + 1}' not in obs
    assert obs['window_L'].location.x < 0 < obs['window_R'].location.x
    # Gear down touches the ground on the origin; gear up is inside the airframe.
    wheels = np.array([(obs['gear_main_R'].matrix_world @ v.co)[:] for v in obs['gear_main_R'].data.vertices])
    assert abs(wheels[wheels[:, 2] < .02][:, 1].mean()) < .05 + (t['axles'] > 1)
    posed = [(o, pose(o, 1, o) if o.name.startswith('gear') else o.matrix_basis) for o in meshes if not o.name.startswith('fan')]
    vs, fs = [], []
    for o, M in posed:
        if not o.name.startswith(('gear_main', 'gear_nose')):
            fs += [tuple(len(vs) + i for i in p.vertices) for p in o.data.polygons]
            vs += [M @ v.co for v in o.data.vertices]
    shell = BVHTree.FromPolygons(vs, fs)
    for o, M in posed:
        if o.name.startswith(('gear_main', 'gear_nose')):
            tyre = [m.name for m in o.data.materials].index('tire')
            bad = sum(shell.ray_cast(M @ o.data.vertices[i].co, Vector((0, 0, -1)), 4)[0] is None for p in o.data.polygons if p.material_index == tyre for i in p.vertices)
            assert not bad, f'{o.name}: {bad} tyre corners hang out when retracted'
    for name in sorted(obs):
        o = obs[name]
        g = [round(v, 3) for v in (o.location.x, o.location.z, -o.location.y)]
        ex = {k: ([round(v, 4) for v in o[k]] if k != 'angle' else round(o[k], 4)) for k in ('axis', 'angle', 'slide') if k in o}
        print('  ', name, g, ex or '')


# ---- previews ----

SHOTS = {   # camera position in fuselage lengths from the main gear, target, lens (vertical fov), options
    'front34': ((-.52, .16, -.72), (0, .09, -.05), 34, {}),
    'side': ((-1.45, .11, .02), (0, .11, .02), 32, {}),
    'rear34': ((-.62, .42, .80), (0, .08, .04), 34, {'gear': 1, 'air': 1}),
    'front': ((0, .10, -1.3), (0, .10, 0), 40, {}),
    'top': ((0, 1.7, .03), (0, 0, .02), 34, {'air': 1, 'gear': 1}),
    'below': ((-.45, -.35, -.55), (0, .08, 0), 38, {'air': 1, 'gear': 1}),
    'belly': ((-.30, .015, -.25), (0, .07, .02), 45, {}),
    'landing': ((-.45, .10, .62), (0, .09, .03), 36, {'flap': 1, 'slat': 1, 'spoiler': 1}),
    'nose': ((-.17, .13, -.62), (0, .10, -.40), 34, {}),
    'nosegear': ((-.10, .02, -.42), (0, .045, -.335), 34, {}),
    'bays': ((-.16, -.22, -.12), (0, .06, -.02), 50, {'air': 1, 'gear': 1}),
    'gearshot': ((-.24, .045, .17), (-.07, .045, 0), 34, {}),
}


def render(kind, shots, size=(800, 500), samples=16):
    s = reset()
    bpy.ops.import_scene.gltf(filepath=str(ASSETS / f'{kind}.glb'))
    t = TYPES['kamome' if kind == 'parked' else kind]
    for m in bpy.data.materials:        # vertex colour as three.js applies it; back faces glow magenta
        nt = m.node_tree
        if not nt or 'Principled BSDF' not in nt.nodes:
            continue
        N, link, bsdf = nt.nodes, nt.links.new, nt.nodes['Principled BSDF']
        base = MATERIALS[m.name][0]
        mix, att, geo, emi, ms = N.new('ShaderNodeMix'), N.new('ShaderNodeVertexColor'), N.new('ShaderNodeNewGeometry'), N.new('ShaderNodeEmission'), N.new('ShaderNodeMixShader')
        mix.data_type, mix.blend_type = 'RGBA', 'MULTIPLY'
        mix.inputs[0].default_value = 1
        for l in list(bsdf.inputs['Base Color'].links):
            nt.links.remove(l)
        rgb = [int(base[i:i + 2], 16) / 255 for i in (0, 2, 4)]
        mix.inputs[6].default_value = (*[c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb], 1)
        att.layer_name = next(o.data.color_attributes[0].name for o in bpy.data.objects if o.type == 'MESH')
        link(att.outputs[0], mix.inputs[7])
        link(mix.outputs[2], bsdf.inputs['Base Color'])
        emi.inputs[0].default_value = (1, 0, 1, 1)
        ray, both = N.new('ShaderNodeLightPath'), N.new('ShaderNodeMath')
        both.operation = 'MULTIPLY'
        link(geo.outputs['Backfacing'], both.inputs[0]); link(ray.outputs['Is Camera Ray'], both.inputs[1]); link(both.outputs[0], ms.inputs[0]); link(bsdf.outputs[0], ms.inputs[1]); link(emi.outputs[0], ms.inputs[2])
        link(ms.outputs[0], N['Material Output'].inputs[0])
    w = bpy.data.worlds.new('w')
    s.world = w
    w.use_nodes = True
    nt = w.node_tree
    tc, sep, ramp = nt.nodes.new('ShaderNodeTexCoord'), nt.nodes.new('ShaderNodeSeparateXYZ'), nt.nodes.new('ShaderNodeValToRGB')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0]); nt.links.new(sep.outputs[2], ramp.inputs[0]); nt.links.new(ramp.outputs[0], nt.nodes['Background'].inputs[0])
    e = ramp.color_ramp.elements
    e[0].position, e[0].color, e[1].position, e[1].color = 0, (.62, .72, .84, 1), .6, (.10, .23, .52, 1)
    low = e.new(.0); low.color = (.42, .47, .52, 1); e[1].position = .015
    nt.nodes['Background'].inputs[1].default_value = .8
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy, sun.data.angle = 3.6, .01
    sun.rotation_euler = Vector((.55, -.35, -.62)).to_track_quat('-Z', 'Y').to_euler()
    s.collection.objects.link(sun)
    gm = bpy.data.materials.new('ground')
    gm.use_nodes = True
    gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.16, .165, .17, 1)
    gme = bpy.data.meshes.new('g')
    q = 900
    gme.from_pydata([(-q, -q, 0), (q, -q, 0), (q, q, 0), (-q, q, 0)], [], [(0, 1, 2, 3)])
    gme.materials.append(gm)
    ground = bpy.data.objects.new('g', gme)
    s.collection.objects.link(ground)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    s.collection.objects.link(cam)
    s.camera = cam
    cam.data.sensor_fit = 'VERTICAL'
    s.render.engine = 'CYCLES'
    s.cycles.samples, s.cycles.use_denoising, s.cycles.max_bounces = samples, True, 3
    s.render.resolution_x, s.render.resolution_y = size
    s.view_settings.view_transform = 'AgX'
    rest = {o.name: o.matrix_basis.copy() for o in bpy.data.objects}
    for shot in shots:
        L, name = t['L'], shot
        if shot.startswith('window'):   # window, window+flap+spoiler...
            eye = bpy.data.objects['window_L'].location.copy()
            yaw = math.radians(20)
            look, fov = Vector((-math.cos(yaw), math.sin(yaw), 0)), 50
            opts = {'air': 1, 'gear': 1, **{o: 1 for o in shot.split('+')[1:]}}
            if 'down' in opts:
                look.z = -math.tan(math.radians(opts['down'] * 9))
        elif shot.startswith('engine'):
            f = min((o for o in bpy.data.objects if o.name.startswith('fan_')), key=lambda o: (o.location.x > 0, abs(o.location.x)))
            r, fov, opts = t['rn'], 30, {}
            back = 'back' in shot
            eye = f.location + Vector((-3.0, -7 if back else 6.5, .9)) * r
            look = f.location + Vector((0, -1.6 if back else -1.0, .15)) * r - eye
        else:
            p, tgt, fov, opts = SHOTS[shot]
            eye = Vector(to_b(np.multiply(p, L)))
            look = Vector(to_b(np.multiply(tgt, L))) - eye
        for o in bpy.data.objects:
            o.matrix_basis = rest.get(o.name, o.matrix_basis)
        for o in [o for o in bpy.data.objects if 'axis' in o]:
            k = opts.get(o.name.split('_')[0], 0)
            o.matrix_basis = pose(o, k, o) if k else o.matrix_basis
        ground.hide_render = bool(opts.get('air'))
        cam.location, cam.rotation_euler, cam.data.angle = eye, look.to_track_quat('-Z', 'Y').to_euler(), math.radians(fov)
        cam.data.clip_start = .02
        s.render.filepath = str(OUT / f'{kind}-{name}.png')
        bpy.ops.render.render(write_still=True)
        print('rendered', s.render.filepath)


if __name__ == '__main__':
    mode, *names = sys.argv[1:]
    if mode == 'build':
        for kind in names or [*TYPES, 'parked']:
            export(kind)
            check(kind)
    else:
        render(names[0], names[1:])
