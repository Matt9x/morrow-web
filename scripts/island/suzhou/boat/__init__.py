"""A small Jiangnan covered boat, facing +Z."""

from math import cos, pi, sin


HULL = '#6D3028:wood'
HULL_TRIM = '#A34B35:lacquer'
DECK = '#A86A42:wood'
SEAT = '#C18A54:wood'
CANOPY = '#183B40:tile'
CANOPY_SHADE = '#245158:tile'
BAMBOO = '#B79452:wood'
GOLD = '#E7B94F:gold'
LAMP = '#F05432:lamp'
GLASS = '#62BFC0:glass'


def _hull(g):
    # A tapered, open-top shell. Stations run stern (-Z) to the pointed bow (+Z).
    stations = (-.73, -.61, -.39, 0, .39, .61, .73)
    profile = ((-.196, -.082), (-.265, -.015), (-.239, .075),
               (.239, .075), (.265, -.015), (.196, -.082), (0, -.085))
    rings = []
    for z in stations:
        t = abs(z) / .73
        width = max(.093, 1 - t ** 3.8)
        rings.append([(x * width, y+.071*t**5, z) for x, y in profile])
    verts = [p for ring in rings for p in ring]
    faces = []
    n = len(profile)
    for j in range(len(stations) - 1):
        for i in range(n):
            # The profile winds around the hull; reverse the quad order so its
            # normals face the exterior after the +Z station sweep.
            a = j * n + i
            nxt = j * n + (i + 1) % n
            faces.append((a, a + n, ((j + 1) * n + (i + 1) % n), nxt))
    faces.extend([tuple(range(n)),tuple(reversed(range(len(verts)-n,len(verts))))])
    g.mesh(verts, faces, HULL)
    # Fine raised gunwales trace the lifted bow and stern.
    for side in (-1, 1):
        for i, (a, b) in enumerate(zip(rings, rings[1:])):
            z0 = a[2][2] + (.01 if i == 0 else 0)
            z1 = b[2][2] - (.01 if i == len(rings) - 2 else 0)
            g.beam((side * a[2][0], a[2][1]+.008, z0),
                   (side * b[2][0], b[2][1]+.008, z1), .015, HULL_TRIM, n=5)


def _canopy_section(g, z0, z1, width, rise, ribs):
    # A continuous curved roof sheet, sampled across a semicircular arch.
    across = 8 if g.compact else 14
    v = []
    for z in (z0, z1):
        for i in range(across + 1):
            a = pi * i / across
            v.append((width * .5 * cos(a), .105 + rise * sin(a), z))
    faces = []
    for i in range(across):
        # +Y-facing roof surface.
        faces.append((i, i + 1, across + 2 + i, across + 1 + i))
    g.mesh(v, faces, CANOPY)
    g.mesh(v,[tuple(reversed(face)) for face in faces],CANOPY_SHADE)
    # End caps and subtle alternating roof bands add readable woven depth.
    for z in (z0, z1):
        for i in range(across):
            a = pi * i / across
            b = pi * (i + 1) / across
            g.beam((width * .5 * cos(a), .105 + rise * sin(a), z),
                   (width * .5 * cos(b), .105 + rise * sin(b), z),
                   .018, CANOPY_SHADE, n=6)
    for j in range(ribs):
        z = z0 + (z1 - z0) * (j + 1) / (ribs + 1)
        for i in range(across):
            a, b = pi * i / across, pi * (i + 1) / across
            g.beam((width * .5 * cos(a), .105 + rise * sin(a), z),
                   (width * .5 * cos(b), .105 + rise * sin(b), z),
                   .013, BAMBOO, n=5)


def _lantern(g, x, y, z, scale=1):
    g.beam((x, y + .066 * scale, z), (x, y + .043 * scale, z),
           .008, GOLD, n=5)
    g.ball((x, y, z), (.035 * scale, .045 * scale, .035 * scale), LAMP, 9)
    g.cyl((x, y - .025 * scale, z), .022 * scale, .009 * scale,
          GOLD, n=8, top=.017 * scale)


def boat(g):
    """Add a lacquered Suzhou wupeng boat to a scripts.island.kit Kit."""
    _hull(g)
    # Inset floorboards and cross benches remain visible through the cabin gap.
    g.box((0, .077, 0), (.305, .014, .96), DECK, .008)
    for i in range(7):
        z = -.49 + i * .16
        g.box((0, .085, z), (.287, .012, .012), HULL_TRIM, .002)
    for z in (-.34, .30):
        g.box((0, .094, z), (.39, .038, .105), SEAT, .012)
        for x in (-.15, .15):
            g.box((x, .061, z), (.025, .07, .026), HULL, .005)

    # The two arched awnings leave a clear, believable passenger cabin opening.
    if g.compact:
        _canopy_section(g, -.48, .48, .43, .292, 3)
    else:
        _canopy_section(g, -.48, -.045, .43, .292, 3)
        _canopy_section(g, .045, .48, .43, .292, 3)
    # Eaves rest on the hull rim; layered red-gold trim defines the cabin edges.
    for z in (-.49, -.04, .04, .49):
        g.beam((-.218, .106, z), (.218, .106, z), .015, HULL_TRIM, n=7)
    # Small bright prow badge and a warm red bow lantern, both within the hull.
    g.ball((0, .066, .655), (.052, .025, .045), GOLD, 8)
    g.beam((0,.078,.567),(0,.413,.546),.014,HULL_TRIM,6)
    g.beam((0,.411,.546),(0,.405,.638),.016,GOLD,6)
    _lantern(g, 0, .305, .631, 1.55)
    # A cool glazed panel and a gold hanging lamp bring color inside the cabin.
    g.box((0, .214, -.025), (.105, .105, .012), GLASS, .012)
    g.beam((0, .351, -.015), (0, .318, -.015), .007, GOLD, n=5)
    g.cyl((0,.298,-.016),.044,.096,'#FFD16A:window',9)


__all__ = ['boat']
