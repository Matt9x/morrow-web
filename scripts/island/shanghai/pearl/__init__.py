"""Toy-scale Oriental Pearl Tower for the Shanghai island kit."""

from math import cos, pi, sin


def pearl(g):
    """Build a centered Shanghai landmark, with its foot at y=0."""
    compact = bool(getattr(g, "compact", False))
    sides = 20 if compact else 40
    latitude = 8 if compact else 18

    porcelain = "#F5F3EB:porcelain"
    silver = "#AEBFCB:porcelain"
    silver_dark = "#71899A:stone"
    red = "#E93E70:lamp"
    red_dark = "#B82158:lamp"
    coral = "#FC507D:lamp"
    blue = "#4BA8D1:glass"
    blue_light = "#8EE2F1:glass"
    amber = "#FFD074:window"
    gold = "#E6B85E:gold"

    def point(radius, y, angle):
        return (sin(angle) * radius, y, cos(angle) * radius)

    def sphere(center_y, radius, color):
        rings = []
        for j in range(1, latitude):
            t = -pi / 2 + pi * j / latitude
            scale = cos(t)
            y = center_y + radius * sin(t)
            rings.append([(radius * scale * sin(2 * pi * i / sides), y,
                           radius * scale * cos(2 * pi * i / sides))
                          for i in range(sides)])
        verts = [(0, center_y - radius, 0)]
        verts.extend(v for row in rings for v in row)
        top = len(verts)
        verts.append((0, center_y + radius, 0))
        faces = [(0, 1 + (i + 1) % sides, 1 + i) for i in range(sides)]
        for j in range(len(rings) - 1):
            for i in range(sides):
                a = 1 + j * sides + i
                b = 1 + j * sides + (i + 1) % sides
                c = 1 + (j + 1) * sides + (i + 1) % sides
                d = 1 + (j + 1) * sides + i
                faces.append((a, b, c, d))
        last = 1 + (len(rings) - 1) * sides
        faces.extend((last + i, last + (i + 1) % sides, top) for i in range(sides))
        g.mesh(verts, faces, color, smooth=True)

    def band(y, radius, thickness, color):
        low = [point(radius, y - thickness / 2, 2 * pi * i / sides) for i in range(sides)]
        high = [point(radius, y + thickness / 2, 2 * pi * i / sides) for i in range(sides)]
        faces = [(i, (i + 1) % sides, sides + (i + 1) % sides, sides + i)
                 for i in range(sides)]
        g.mesh(low + high, faces, color, smooth=True)

    # Stepped circular plinth. Its upper deck reaches the diagonal braces directly.
    g.cyl((0, .070, 0), .765, .140, silver_dark, n=sides, top=.742)
    g.cyl((0, .151, 0), .728, .042, porcelain, n=sides, top=.716)
    g.cyl((0, .188, 0), .690, .036, red_dark, n=sides, top=.676)
    g.cyl((0, .235, 0), .640, .060, silver, n=sides, top=.620)
    g.cyl((0, .286, 0), .536, .052, silver, n=sides, top=.510)

    # Three parallel white main tubes, set close to the center and continued through both globes.
    for i in range(3):
        a = 2 * pi * i / 3 + pi / 6
        shaft = point(.155, 0, a)
        g.beam((shaft[0], .275, shaft[2]), (shaft[0], 3.310, shaft[2]),
               .068, porcelain, n=12)
        g.cyl((shaft[0], .385, shaft[2]), .082, .055, silver, n=10, top=.076)
        g.cyl((shaft[0], 3.245, shaft[2]), .078, .052, gold, n=10, top=.069)

        # Three substantial splayed braces join the plinth to the underside of the lower globe.
        foot = point(.56, .249, a)
        shoulder = point(.370, .705, a)
        g.beam(foot, shoulder, .070, porcelain, n=10)
        g.cyl((foot[0], .375, foot[2]), .081, .065, silver, n=10, top=.072)
        g.beam(point(.500, .450, a), point(.155, .435, a), .021, silver, n=7)

    # Lower rose-pink globe: one shell, with its gallery rings proud of the surface.
    lower_y, lower_r = 1.040, .505
    sphere(lower_y, lower_r, red)
    band(lower_y, .511, .157, blue)
    for side in (-1, 1):
        g.cyl((0, lower_y + side*.083, 0), .533, .027, porcelain, n=sides)

    # Evenly spaced blue panes and a restrained warm window rhythm.
    lower_panes = 12 if compact else 24
    for i in range(lower_panes):
        a = 2 * pi * i / lower_panes
        x, _, z = point(lower_r + .010, lower_y, a)
        width = .052 if compact else .036
        g.box((x, lower_y, z), (width, .205, .018), blue_light, yaw=a)
        if not compact:
            g.box((x, lower_y, z + .004), (.009, .222, .022), porcelain, yaw=a)
        if i % 3 == 0:
            for offset in (-.155, .155):
                y = lower_y + offset
                panel_r = (lower_r * lower_r - offset * offset) ** .5 + .009
                px, _, pz = point(panel_r, y, a)
                g.box((px, y, pz), (.025, .034, .012), amber, yaw=a)

    # Three restrained waist bands connect the globes; the tube between them stays visible.
    g.cyl((0, 1.610, 0), .292, .090, silver, n=sides, top=.279)
    g.cyl((0, 1.735, 0), .268, .066, red_dark, n=sides, top=.256)
    g.cyl((0, 1.858, 0), .245, .090, silver, n=sides, top=.232)
    g.cyl((0, 2.105, 0), .246, .058, porcelain, n=sides, top=.24)
    g.cyl((0, 2.339, 0), .249, .079, porcelain, n=sides, top=.24)

    # Larger upper pearl with the same glazing language and an exposed equatorial band.
    upper_y, upper_r = 2.850, .380
    sphere(upper_y, upper_r, coral)
    band(upper_y, .385, .123, blue)
    for side in (-1, 1):
        g.cyl((0, upper_y + side*.071, 0), .405, .022, porcelain, n=sides)
    upper_panes = 10 if compact else 20
    for i in range(upper_panes):
        a = 2 * pi * i / upper_panes
        x, _, z = point(upper_r + .009, upper_y, a)
        width = .039 if compact else .028
        g.box((x, upper_y, z), (width, .156, .016), blue_light, yaw=a)
        if i % 2 == 0:
            y = upper_y + .120
            r = (upper_r * upper_r - .120 * .120) ** .5 + .008
            px, _, pz = point(r, y, a)
            g.box((px, y, pz), (.022, .026, .012), amber, yaw=a)

    # The mast clears the upper pearl and finishes at the same 4.415 m crown in both detail levels.
    g.cyl((0, 3.245, 0), .205, .095, porcelain, n=sides, top=.183)
    g.cyl((0, 3.301, 0), .166, .030, red, n=sides, top=.151)
    g.cyl((0, 3.365, 0), .105, .100, silver, n=12, top=.077)
    g.cyl((0, 3.455, 0), .074, .100, red, n=12, top=.055)
    g.beam((0, 3.490, 0), (0, 4.335, 0), .031, porcelain, n=10)
    for j, y in enumerate((3.62, 3.84, 4.06, 4.26)):
        r = .034 - (y - 3.62) * .008
        g.cyl((0, y, 0), r + .012, .036, red if j % 2 == 0 else gold,
              n=10, top=max(.012, r - .004))
    g.cyl((0, 4.325, 0), .045, .055, red, n=10, top=.033)
    g.ball((0,4.382,0),(.033,)*3,red,10)
