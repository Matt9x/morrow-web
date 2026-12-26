"""Shanghai double-deck river ferry, in Kit's local Y-up coordinates."""
from math import cos, pi, sin

WHITE = '#fff3df:porcelain'
IVORY = '#f6dfbb:porcelain'
NAVY = '#123b59:tile'
DEEP = '#0b2b45:tile'
TEAL = '#168ba0:glass'
AQUA = '#55c8c4:glass'
ORANGE = '#f45135:lacquer'
CORAL = '#ff7654:lamp'
GOLD = '#ffc34e:gold'
DARK = '#174158:wood'
WINDOW = '#ffc56a:window'
GLASS = '#6dd5e1:glass'


def _ring(g, x, y, z, radius, tube, color, segments=12):
    """A closed vertical ring, useful for the bright, readable life buoys."""
    n = 7 if g.compact else segments
    points = [(x, y + radius*cos(2*pi*i/n), z + radius*sin(2*pi*i/n)) for i in range(n+1)]
    for a, b in zip(points, points[1:]):
        g.beam(a, b, tube, color, 6 if g.compact else 8)


def ferry(g):
    """Build a small two-deck Shanghai ferry with bow toward +Z; adds geometry only."""
    compact = bool(g.compact)

    # Eight-point transverse sections keep the chine crisp while the stations soften
    # the lengthwise silhouette into a pointed bow and a rounded stern.
    stations = [(-.58, .035), (-.53, .105), (-.43, .165), (-.26, .202),
                (.04, .215), (.31, .201), (.48, .158), (.55, .105), (.58, .025)]
    profile = [(-1.00, .12), (-.98, .055), (-.72, -.015), (-.42, -.07),
               (.42, -.07), (.72, -.015), (.98, .055), (1.00, .12)]

    # Port and starboard upper shell and blue lower hull are separate color swatches.
    upper_edges = {0, 1, 6, 7}
    for edge in range(8):
        verts = []
        faces = []
        for z, half in stations:
            for side in (0, 1):
                px, py = profile[(edge + side) % 8]
                verts.append((px * half, py, z))
        for i in range(len(stations)-1):
            a = 2*i
            faces.append((a, a+1, a+3, a+2))
        color = WHITE if edge in upper_edges else (TEAL if edge in (2, 5) else NAVY)
        g.mesh(verts, faces, color, smooth=edge in (1, 2, 4, 5))

    # Narrow deck and rub rail cap the open hull; the flat deck stays above the waterline.
    g.box((0, .112, 0), (.365, .025, 1.035), IVORY, .012)
    for side in (-1, 1):
        g.beam((side*.183, .119, -.48), (side*.183, .119, .43), .012, AQUA, 8)
    # Bright bow cap and stern band make orientation easy to read from every angle.
    g.box((0, .128, .541), (.12, .018, .028), ORANGE, .006)
    g.box((0, .129, -.535), (.205, .018, .035), CORAL, .006)

    # Main passenger deck: navy sill, ivory walls and long warm-lit side windows.
    g.box((0, .166, -.018), (.328, .065, .735), NAVY, .012)
    g.box((0, .221, -.018), (.312, .115, .692), WHITE, .018)
    for side in (-1, 1):
        x = side*.158
        # Continuous glazing split into broad panes, with orange framing at the ends.
        n = 3 if compact else 5
        for i in range(n):
            z = -.285 + i*(.535/max(1, n-1))
            g.box((x, .224, z), (.008, .071, .078), WINDOW, .003)
            if not compact:
                g.beam((side*.164, .184, z-.043), (side*.164, .264, z-.043), .008, ORANGE, 5)
        g.box((side*.169, .214, -.018), (.012, .113, .018), ORANGE, .003)
    # Bow and stern glazing are visible from +Z and -Z as well as the sides.
    g.box((0, .224, .333), (.175, .069, .008), GLASS, .003)
    g.box((0, .224, -.369), (.19, .069, .008), WINDOW, .003)
    g.box((0, .286, -.018), (.35, .026, .777), WHITE, .012)

    # Upper passenger saloon is narrower, leaving an airy walk-around balcony.
    g.box((0, .309, -.034), (.255, .032, .484), DEEP, .008)
    g.box((0, .365, -.034), (.243, .091, .452), IVORY, .012)
    for side in (-1, 1):
        x = side*.124
        for i in range(4 if compact else 5):
            z = -.205 + i*(.345/(3 if compact else 4))
            g.box((x, .365, z), (.008, .058, .055), GLASS if i % 2 else WINDOW, .002)
        g.box((side*.131, .355, -.034), (.01, .082, .012), ORANGE, .002)
    g.box((0, .365, .199), (.148, .055, .008), GLASS, .002)
    g.box((0, .365, -.267), (.172, .055, .008), WINDOW, .002)

    # Eaves are a vivid orange-red slab with a raised white pilot cabin on top.
    g.box((0, .421, -.034), (.282, .022, .514), ORANGE, .012)
    g.box((0, .438, -.11), (.104, .041, .148), WHITE, .009)
    for side in (-1, 1):
        g.box((side*.054, .439, -.11), (.006, .024, .075), GLASS, .002)
    g.box((0, .463, -.034), (.218, .018, .418), CORAL, .009)
    g.box((0, .476, -.034), (.15, .012, .318), ORANGE, .006)

    # Fine railings enclose the upper walkaround deck and the exposed lower bow.
    # Posts and two rails keep a legible silhouette without cluttering the glazing.
    if compact:
        z_sides = (-.26, .21)
    else:
        z_sides = (-.275, -.16, -.045, .07, .185, .27)
    for side in (-1, 1):
        x = side*.145
        post_z = list(z_sides)
        for z in post_z:
            g.cyl((x, .329, z), .008, .078, GOLD, 6, top=.007)
        for y in (.316, .371):
            for a, b in zip(post_z, post_z[1:]):
                g.beam((x, y, a), (x, y, b), .009, WHITE, 6)
        # Short return rails at the open bow, kept inside the .43 m beam.
        for z in (-.32, .30):
            g.beam((side*.12, .316, z), (side*.12, .371, z), .009, WHITE, 6)
            g.beam((side*.12, .371, z), (side*.145, .371, z), .009, WHITE, 6)

    # Lower foredeck guard rails and little amber bollards.
    for side in (-1, 1):
        for z in (.37, .48):
            g.cyl((side*.137, .169, z), .009, .074, ORANGE, 6, top=.008)
        g.beam((side*.137, .205, .37), (side*.137, .205, .48), .009, WHITE, 6)
        g.cyl((side*.174, .159, -.43), .018, .027, GOLD, 7, top=.014)

    # Shanghai-red life rings sit on both hull sides, slightly above the water.
    for side in (-1, 1):
        for z in (-.35, .31):
            _ring(g, side*.174, .106, z, .034, .009, ORANGE, 12)
            if not compact:
                # White quarter marks lift the orange ring from the navy hull.
                for angle in (0, pi):
                    x = side*.177
                    a = (x, .106 + .029*cos(angle), z + .029*sin(angle))
                    b = (x, .106 + .038*cos(angle), z + .038*sin(angle))
                    g.beam(a, b, .006, WHITE, 5)

    # Tiny cabin lamps and a forward marker cap the toy-like color accents.
    for side in (-1, 1):
        g.box((side*.146, .285, -.341), (.018, .022, .025), CORAL, .004)
    g.ball((0, .494, -.034), (.022, .010, .022), GOLD, 7)
