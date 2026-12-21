"""Shared triangle clipping and measured planar interface helpers for structural research."""
from collections import defaultdict
from dataclasses import dataclass

from mathutils import Vector


@dataclass
class Corner:
    position: Vector
    uv: tuple
    normal: Vector

    def lerp(self, other, t):
        return Corner(self.position.lerp(other.position, t),
                      tuple(a.lerp(b, t) for a, b in zip(self.uv, other.uv)),
                      self.normal.lerp(other.normal, t))


@dataclass
class Triangle:
    corners: tuple
    material: int
    island: str
    source_face: int | None

    @property
    def area(self):
        a, b, c = [v.position for v in self.corners]
        return (b-a).cross(c-a).length/2


def bounds(points):
    return [[min(p[i] for p in points) for i in range(3)],
            [max(p[i] for p in points) for i in range(3)]]


def crossing(a, b, plane):
    t = (plane-a.position.y)/(b.position.y-a.position.y)
    c = a.lerp(b, t)
    c.position.y = plane
    return c


def clip(tri, negative, plane):
    polygon = []
    for a, b in zip(tri.corners, tri.corners[1:]+tri.corners[:1]):
        inside_a = (a.position.y < plane) if negative else (a.position.y > plane)
        inside_b = (b.position.y < plane) if negative else (b.position.y > plane)
        if inside_a:
            polygon.append(a)
        if inside_a != inside_b:
            polygon.append(crossing(a, b, plane))
    return [(polygon[0], polygon[i], polygon[i+1]) for i in range(1, len(polygon)-1)]


def verify_interpolation(original, fragment):
    a, b, c = [v.position for v in original.corners]
    ab, ac = b-a, c-a
    d00, d01, d11 = ab.dot(ab), ab.dot(ac), ac.dot(ac)
    denom = d00*d11-d01*d01
    if denom <= 0:
        raise RuntimeError("Degenerate source barycentric basis")
    if (fragment.corners[1].position-fragment.corners[0].position).cross(
            fragment.corners[2].position-fragment.corners[0].position).dot(ab.cross(ac)) <= 0:
        raise RuntimeError("Winding changed")
    if fragment.material != original.material:
        raise RuntimeError("Material changed")
    for v in fragment.corners:
        delta = v.position-a
        t = (d11*delta.dot(ab)-d01*delta.dot(ac))/denom
        u = (d00*delta.dot(ac)-d01*delta.dot(ab))/denom
        w = 1-t-u
        if min(t, u, w) < -2e-4 or (w*a+t*b+u*c-v.position).length > 2e-5:
            raise RuntimeError("Clipped corner left source triangle")
        for i, uv in enumerate(v.uv):
            expected = original.corners[0].uv[i]*w+original.corners[1].uv[i]*t+original.corners[2].uv[i]*u
            if (uv-expected).length > 2e-4:
                raise RuntimeError("UV interpolation changed")


def ordered_loops(segments):
    adj = defaultdict(set)
    positions = {}
    for p, q in segments:
        a, b = (tuple(round(c, 5) for c in v) for v in (p, q))
        if a == b:
            raise RuntimeError("Collapsed cut edge")
        adj[a].add(b); adj[b].add(a)
        positions[a] = p; positions[b] = q
    if any(len(n) != 2 for n in adj.values()):
        raise RuntimeError("Cut boundary is not a closed manifold loop")
    loops = []
    remaining = set(adj)
    while remaining:
        start = min(remaining)
        path = [start]; previous = None; current = start
        while True:
            nxt = sorted(adj[current]-({previous} if previous else set()))[0]
            if nxt == start:
                break
            if nxt in path:
                raise RuntimeError("Self-intersecting cut path")
            path.append(nxt); previous, current = current, nxt
        remaining.difference_update(path)
        loops.append([positions[k] for k in path])
    return loops


def oriented_profile(loop):
    """Keep every measured cut vertex and orient the convex profile toward +Y."""
    centre = sum(loop, Vector())/len(loop)
    loop = list(loop)
    if sum((p-centre).cross(q-centre).y for p,q in zip(loop,loop[1:]+loop[:1])) < 0:
        loop.reverse()
    if any((p-centre).cross(q-centre).y <= 1e-9 for p,q in zip(loop,loop[1:]+loop[:1])):
        raise RuntimeError("Cut profile cannot be filled by a consistently oriented convex fan")
    if any((q-p).cross(r-q).y < -1e-6 for p,q,r in zip(loop,loop[1:]+loop[:1],loop[2:]+loop[:2])):
        raise RuntimeError("Non-convex mating profile")
    return centre, loop


def simplify_profile(loop, tolerance=1e-5):
    """Remove only collinear subdivision vertices, retaining the actual polygon boundary."""
    corners = [p for a,p,b in zip(loop[-1:]+loop[:-1],loop,loop[1:]+loop[:1])
               if (p-a).cross(b-p).length/max((b-a).length,1e-9)>tolerance]
    if len(corners)!=8:
        raise RuntimeError(f"Expected an octagonal profile, got {len(corners)} corners")
    _, corners = oriented_profile(corners)
    # Identical correspondence: start at the upper-left chamfer endpoint.
    start = min(range(len(corners)), key=lambda i: (round(-corners[i].z,5),corners[i].x))
    return corners[start:]+corners[:start]


def profile_error(actual, expected):
    """Symmetric maximum vertex-to-boundary deviation along coplanar rings."""
    def nearest(p, ring):
        distances = []
        for a,b in zip(ring,ring[1:]+ring[:1]):
            edge=b-a
            t=max(0,min(1,(p-a).dot(edge)/edge.length_squared))
            distances.append((p-(a+t*edge)).length)
        return min(distances)
    return max(max(nearest(p, expected) for p in actual),
               max(nearest(p, actual) for p in expected))
