"""Guangzhou Haizhu low-floor tram, in Kit's local Y-up coordinates."""

from math import cos, pi, sin


RED = '#ef4226:lacquer'
CORAL = '#f15726:lacquer'
CREAM = '#fff1d8:porcelain'
PALE = '#f9dfbd:porcelain'
INK = '#17384a:tile'
GLASS = '#36a7b8:glass'
BLUE = '#71dce0:glass'
GOLD = '#ffc24b:gold'
RUBBER = '#253747:tile'
METAL = '#9eb4b4:stone'


def _wheel(g, x, z, radius=.047, half_width=.012):
    """Small tire and hub with its axle across the tram (the local Z axis)."""
    n = 7 if g.compact else 12
    # A shallow tire cylinder in XY, with the two end caps kept as separate swatches.
    rings = []
    for dz in (-half_width, half_width):
        rings.append([(x + radius*cos(2*pi*i/n), .073 + radius*sin(2*pi*i/n), z+dz)
                      for i in range(n)])
    verts = rings[0] + rings[1]
    faces = [(i, (i+1) % n, (i+1) % n+n, i+n) for i in range(n)]
    faces += [tuple(reversed(range(n))), tuple(range(n, 2*n))]
    g.mesh(verts, faces, RUBBER)
    # Hub disc on the outward face; small compact geometry keeps the undercarriage clear.
    side = 1 if z > 0 else -1
    hub_z = z + side*(half_width + .001)
    m = 6 if g.compact else 10
    ring = [(x + .021*cos(2*pi*i/m), .073 + .021*sin(2*pi*i/m), hub_z) for i in range(m)]
    g.mesh(ring + [(x, .073, hub_z)], [(i, (i+1) % m, m)[::side] for i in range(m)], METAL)


def _windscreen(g, x, outward):
    """Raked end glazing, mirrored for the bidirectional cab ends."""
    # The lower edge sits a little farther toward each nose than the top edge.
    x0 = x
    verts = [(x0-outward*.008, .326, -.129), (x0-outward*.008, .326, .129),
             (x0+outward*.008, .414, .119), (x0+outward*.008, .414, -.119)]
    g.mesh(verts, [(3, 2, 1, 0) if outward>0 else (0, 1, 2, 3)], BLUE)
    # A slim cream brow makes the incline readable against the red cab shell.
    g.beam((x0+outward*.003, .423, -.13), (x0+outward*.003, .423, .13), .006, CREAM, 7)


def tram(g):
    """Add a compact three-section, catenary-free Haizhu tram to Kit geometry."""
    compact = bool(g.compact)

    # Three joined low-floor modules: rounded cabs at both ends and a shared center car.
    # Their X extents reach exactly ±.925 m; the cream skirts stay clear of the wheels.
    for x, length in [(-.62, .61), (0, .61), (.62, .61)]:
        g.box((x, .158, 0), (length, .108, .302), INK, .035)
        g.box((x, .263, 0), (length, .155, .354), RED, .055)
        g.box((x, .363, 0), (length-.022, .107, .338), INK, .019)
        g.box((x, .421, 0), (length-.035, .035, .362), CREAM, .016)
        g.box((x, .448, 0), (length-.017, .023, .337), PALE, .014)

    # Soft red cab noses, mirrored so either direction can lead.
    for side in (-1, 1):
        g.ball((side*.744, .311, 0), (.181, .114, .164), RED, 12)
        _windscreen(g, side*.916, side)
        # Amber lamps and tiny cream bumpers are repeated at both ends.
        for z in (-.112, .112):
            g.box((side*.922, .257, z), (.016,.036,.049), '#ffcb5c:window', .008)
            g.box((side*.904, .198, z), (.025, .024, .045), CREAM, .008)
        g.box((side*.923, .225, 0), (.014, .021, .088), INK, .006)

    # Long continuous dark ribbon glazing, split into broad cyan panes on each flank.
    for side in (-1, 1):
        z = side*.179
        for x, width in [(-.62, .355), (-.205, .32), (.205, .32), (.62, .355)]:
            g.box((x, .337, z), (width, .088, .012), INK, .014)
            g.box((x, .341, z+side*.007), (width-.026, .064, .008), GLASS, .011)
            g.box((x, .365, z+side*.012), (width-.058, .015, .006), '#ffd08b:window')
        # A lighter upper glint across the window band.
        if not compact:
            g.box((0, .386, z+side*.006), (1.43, .009, .008), BLUE, .004)

        # Four sliding doors; cream panels and dark glazing remain legible at toy scale.
        for x in (-.43, .43):
            g.box((x, .276, side*.181), (.105, .116, .009), PALE, .014)
            g.box((x, .311, side*.188), (.067, .062, .008), GLASS, .009)
            if not compact:
                g.box((x+.042, .273, side*.188), (.008, .099, .006), GOLD, .003)
        # Red sill stripe and cream lower body line tie the three modules together.
        g.box((0, .217, side*.181), (1.55, .018, .011), CORAL, .006)
        g.box((0, .192, side*.18), (1.51, .012, .009), CREAM, .004)

    # Flexible dark bellows mark the two articulated joints without breaking the silhouette.
    for x in (-.31, .31):
        g.box((x, .305, 0), (.045, .177, .307), INK, .014)
        if not compact:
            for z in (-.157, .157):
                for y in (.245, .281, .317, .353, .389):
                    g.beam((x-.014, y, z), (x+.014, y, z), .0045, '#52717c:stone', 5)

    # Roof: ivory shoulders, blue HVAC housings, and fine vents; all remain below .565 m.
    for x in (-.48, .48):
        g.box((x, .492, 0), (.315, .061, .235), CREAM, .028)
        g.box((x, .525, 0), (.242, .012, .174), GLASS, .009)
        if not compact:
            for z in (-.054, -.018, .018, .054):
                g.box((x, .534, z), (.168, .006, .008), BLUE, .003)
    # Small flush roof vents and cab destination plaques, mirrored fore and aft.
    for side in (-1, 1):
        g.box((side*.81, .451, 0), (.12, .012, .18), RED, .009)
        g.box((side*.817, .46, 0), (.072, .009, .11), BLUE, .006)

    # Two wheelsets per module, at the specified transverse centers z = ±.12 m.
    for x in (-.69, -.43, -.13, .13, .43, .69):
        for z in (-.12, .12):
            _wheel(g, x, z)
        # Compact suspension blocks stay inside the body width.
        if not compact:
            g.box((x, .119, 0), (.078, .029, .194), '#465e68:stone', .009)

    # Door markers and gold pinstripes add a bright finish without adding track or wires.
    if not compact:
        for side in (-1, 1):
            for x in (-.43, .43):
                g.box((x, .352, side*.189), (.012, .009, .003), GOLD, .002)
            for x in (-.84, -.4, .4, .84):
                g.box((x, .241, side*.185), (.018, .011, .006), GOLD, .003)

