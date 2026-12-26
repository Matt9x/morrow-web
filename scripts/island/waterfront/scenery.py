"""Small, handcrafted West Lake landmarks in Kit's local Y-up coordinates."""
from math import cos, pi, sin, sqrt


STONE = '#f5e6c6:stone'
STONE_LIGHT = '#ffedcf:stone'
WOOD = '#9a542e:wood'
WOOD_LIGHT = '#c27a3b:wood'
RED = '#c83d28:lacquer'
RED_LIGHT = '#ed6540:lacquer'
GOLD = '#e5ad47:gold'
TILE = '#285c72:tile'
TILE_LIGHT = '#3a8290:tile'
WINDOW = '#ffb344:window'
LAMP = '#ffbd4c:lamp'


def _compact(g):
    return bool(getattr(g, 'compact', False))


def _deck_height(x):
    t = (x + 1.575) / 3.15
    return .14 + .46 * sin(t * pi)


def _stone_lantern(g, x, z, y, scale=1):
    """A small square stone lantern with an amber opening and cap."""
    s = scale
    g.cyl((x, y + .025*s, z), .062*s, .05*s, STONE, 8, top=.055*s)
    g.cyl((x, y + .086*s, z), .021*s, .075*s, STONE_LIGHT, 7, top=.019*s)
    g.box((x, y + .151*s, z), (.092*s, .073*s, .088*s), WINDOW, .004*s)
    g.box((x, y + .153*s, z + .045*s), (.052*s, .046*s, .006*s), LAMP, .002*s)
    g.cyl((x, y + .198*s, z), .072*s, .025*s, STONE, 8, top=.052*s)
    g.ball((x, y + .221*s, z), (.028*s, .024*s, .028*s), STONE_LIGHT, 7)


def arched_bridge(g):
    """Low stone bridge; its open arch, deck and rails retain the original footprint."""
    compact = _compact(g)
    segments = 24 if compact else 36
    depth = .34

    # Short dressed-stone voussoirs form a real open arch instead of a solid block.
    for i in range(segments):
        a, b = i / segments, (i + 1) / segments
        x0, x1 = (a - .5) * 3.15, (b - .5) * 3.15
        h0, h1 = _deck_height(x0), _deck_height(x1)
        u0 = .424 * sqrt(max(0, 1 - (x0 / .92) ** 2))
        u1 = .424 * sqrt(max(0, 1 - (x1 / .92) ** 2))
        verts = [
            (x0, u0, -depth), (x1, u1, -depth), (x1, h1, -depth), (x0, h0, -depth),
            (x0, u0, depth), (x1, u1, depth), (x1, h1, depth), (x0, h0, depth),
        ]
        faces = [(4, 5, 6, 7), (3, 2, 1, 0), (7, 6, 2, 3),
                 (0, 1, 5, 4), (0, 4, 7, 3), (1, 2, 6, 5)]
        g.mesh(verts, faces, STONE_LIGHT if i % 4 else STONE)

    # Narrow paving stones follow the crown; joint rhythm is scaled down in compact mode.
    paving = 10 if compact else 14
    for i in range(paving):
        x = -1.47 + (i + .5) * 2.94 / paving
        color = (STONE_LIGHT, '#e8d5b1:stone', '#fff0d5:stone')[i % 3]
        g.box((x, _deck_height(x) + .014, 0), (2.94/paving - .008, .027, .62), color, .004)

    # Side coping and stone balusters follow the arch rather than drawing a flat railing.
    post_count = 4 if compact else 7
    for side in (-1, 1):
        z = side * .326
        posts = []
        for i in range(post_count + 1):
            x = -1.34 + 2.68 * i / post_count
            y = _deck_height(x)
            posts.append((x, y))
            g.cyl((x, y + .031, z), .050, .058, STONE, 8, top=.044)
            g.cyl((x, y + .129, z), .025, .159, STONE_LIGHT, 8, top=.021)
            g.cyl((x, y + .221, z), .040, .033, STONE, 8, top=.034)
            g.ball((x, y + .265, z), (.031, .039, .031), STONE_LIGHT, 7)
        for (x0, y0), (x1, y1) in zip(posts, posts[1:]):
            g.beam((x0, y0 + .096, z), (x1, y1 + .096, z), .018, STONE, 7)
            g.beam((x0, y0 + .226, z), (x1, y1 + .226, z), .026, STONE_LIGHT, 7)

    # Two low lamps sit at the edges of the crossing, outside the walking line.
    _stone_lantern(g, -1.14, -.205, _deck_height(-1.14) + .01, 1.22)
    _stone_lantern(g, 1.14, .205, _deck_height(1.14) + .01, 1.22)


def _boat_hull(g):
    compact = _compact(g)
    # z is the boat's length and positive z is its raised, forward prow.
    stations = [
        (-.305, .000, .035, .105, .235),
        (-.276, .075, .173, .078, .219),
        (-.190, .139, .245, .006, .195),
        (-.055, .158, .264, -.030, .188),
        (.105, .151, .255, .006, .196),
        (.231, .104, .184, .076, .230),
        (.285, .047, .122, .095, .287),
        (.305, .008, .057, .120, .324),
    ]
    for side in (-1, 1):
        verts = []
        for z, bottom_w, top_w, bottom_y, top_y in stations:
            verts.extend([(side*bottom_w, bottom_y, z), (side*top_w, top_y, z)])
        faces = []
        for i in range(len(stations) - 1):
            face = (2*i, 2*i+1, 2*i+3, 2*i+2)
            faces.append(tuple(reversed(face)) if side < 0 else face)
        g.mesh(verts, faces, '#a53522:lacquer', smooth=True)

    # Close the two ends and the varnished deck between the raised gunwales.
    for idx,side in [(0,-1),(-1,1)]:
        z,w,top,y,height=stations[idx]
        g.mesh([(-w,y,z),(w,y,z),(top,height,z),(-top,height,z)],
               [(0,1,2,3) if side>0 else (3,2,1,0)],WOOD)
    deck=[(side*w,h-.01,z) for z,_,w,_,h in stations for side in (-1,1)]
    g.mesh(deck,[(j,j+2,j+3,j+1) for j in range(0,len(deck)-2,2)],WOOD_LIGHT)
    bottom = []
    for z, width, _, y, _ in stations:
        bottom.extend([(-width, y, z), (width, y, z)])
    g.mesh(bottom, [(2*i, 2*i+1, 2*i+3, 2*i+2) for i in range(len(stations)-1)], '#7f3025:lacquer', smooth=True)

    # Warm strakes and the raised gunwales trace the hull's upturned ends.
    for side in (-1, 1):
        step = 2 if compact else 1
        for segment in range(0, len(stations)-1, step):
            first, second = stations[segment], stations[min(segment+step, len(stations)-1)]
            z0, _, w0, _, y0 = first
            z1, _, w1, _, y1 = second
            if segment == 0:
                z0 += .018
            if segment+step >= len(stations)-1:
                z1 -= .018
            if not compact and segment % 2 == 0:
                g.beam((side*(w0-.014), y0-.033, z0), (side*(w1-.014), y1-.033, z1), .012, GOLD, 7)
            g.beam((side*(w0-.018), y0, z0), (side*(w1-.018), y1, z1), .017, WOOD_LIGHT, 7)


def _boat_roof(g):
    compact = _compact(g)
    nx, nz = ((4, 3) if compact else (8, 6))
    verts = []
    for iz in range(nz + 1):
        z = -.205 + .385 * iz / nz
        for ix in range(nx + 1):
            x = -.218 + .436 * ix / nx
            across = max(0, 1 - (x/.218)**2)
            end_curl = (abs(z - .02) / .205) ** 5
            y = .418 + .056 * across + .016 * end_curl
            verts.append((x, y, z))
    faces = []
    for iz in range(nz):
        for ix in range(nx):
            a = iz * (nx + 1) + ix
            faces.append((a, a+nx+1, a+nx+2, a+1))
    g.mesh(verts, faces, TILE_LIGHT, smooth=True)
    g.beam((0, .491, -.205), (0, .491, .18), .017, GOLD, 7)

    # Turned eaves and the dark fascia make the canopy read as a curved tiled roof.
    for side in (-1, 1):
        step = 2 if compact else 1
        for iz in range(0, nz, step):
            next_iz = min(iz+step, nz)
            z0 = -.205 + .385 * iz / nz
            z1 = -.205 + .385 * next_iz / nz
            curl0 = .022 * (abs(z0-.02)/.205)**5
            curl1 = .022 * (abs(z1-.02)/.205)**5
            g.beam((side*.218, .418+curl0, z0), (side*.218, .418+curl1, z1), .014, RED, 7)


def boat(g):
    """A compact Hangzhou pleasure boat with its raised bow facing +Z."""
    compact = _compact(g)
    _boat_hull(g)

    # The open deck keeps the cabin readable as a little pavilion, not a solid box.
    g.box((0, .183, -.018), (.322, .030, .416), '#d9ac69:wood', .004)
    for side in (-1, 1):
        x = side * .151
        for z in (-.149, .108):
            g.beam((x, .198, z), (x, .391, z), .019, RED, 7)
        # Two framed lattice windows per side.
        for z in ((-.020,) if compact else (-.080, .040)):
            g.box((side*.156, .300, z), (.008, .084, .086), WINDOW, .001)
            for y in ((.253,) if compact else (.253, .348)):
                g.beam((side*.165, y, z-.048), (side*.165, y, z+.048), .012, WOOD_LIGHT, 6)
            for dz in (-.048, .048):
                g.beam((side*.165, .253, z+dz), (side*.165, .348, z+dz), .012, WOOD_LIGHT, 6)
            if not compact:
                g.beam((side*.168, .253, z), (side*.168, .348, z), .012, WOOD, 6)

    # A forward-facing screen and stern transom use the same fine lattice.
    g.box((0, .300, .111), (.212, .084, .008), WINDOW, .001)
    for x in (-.111, 0, .111):
        g.beam((x, .253, .116), (x, .348, .116), .012, WOOD_LIGHT, 6)
    for y in (.253, .348):
        g.beam((-.112, y, .116), (.112, y, .116), .012, WOOD_LIGHT, 6)
    g.beam((0, .200, -.149), (0, .385, -.149), .018, RED_LIGHT, 7)

    _boat_roof(g)
    for side in (-1, 1):
        # Small warm lanterns hang under the roof edge; the bow remains visibly +Z.
        x = side * .184
        g.beam((x, .431, .020), (x, .370, .020), .014, WOOD, 6)
        g.box((x, .348, .020), (.044, .058, .044), LAMP, .003)
        g.cyl((x, .382, .020), .030, .014, RED, 7, top=.030)
        g.cyl((x, .314, .020), .029, .013, GOLD, 7, top=.024)

    # A restrained prow ornament finishes the upturned front without widening the hull.
    g.ball((0, .326, .282), (.027, .030, .023), GOLD, 7)


def _hex_ring(radius, y, sides=6):
    return [(radius*sin(2*pi*i/sides), y, radius*cos(2*pi*i/sides)) for i in range(sides)]


def _pavilion_roof(g):
    compact = _compact(g)
    n = 12 if compact else 24
    # A pointed, gently concave sweep gives the six-sided roof a curved Chinese profile.
    levels = [(.795, .890), (.735, .925), (.655, .985), (.545, 1.055),
              (.415, 1.132), (.285, 1.207), (.165, 1.270), (.070, 1.312), (.008, 1.332)]
    if compact:
        levels = levels[::2]
    rings = []
    for radius, y in levels:
        row = []
        for i in range(n):
            angle = 2*pi*i/n
            corner = .143 * (max(0, radius/.795) ** 4) * (.5 + .5*cos(6*angle))
            shaped_radius = radius * (.925 + .075*cos(6*angle))
            row.append((shaped_radius*sin(angle), y+corner, shaped_radius*cos(angle)))
        rings.append(row)
    for j in range(len(rings)-1):
        lower, upper = rings[j], rings[j+1]
        verts = lower + upper
        faces = [(i, (i+1)%n, n+(i+1)%n, n+i) for i in range(n)]
        g.mesh(verts, faces, '#1b5065:tile' if j % 2 else '#285f73:tile', smooth=True)

    # A defined eave lip, raised hip ridges and dark tile valleys break the umbrella silhouette.
    edge = rings[0]
    inset = [(x*.974, y-.006, z*.974) for x, y, z in edge]
    g.mesh(edge + inset, [(i, (i+1)%n, n+(i+1)%n, n+i) for i in range(n)], RED)
    for i in range(0, n, n//6):
        for j in range(0,len(rings)-1,2):
            g.beam(rings[j][i],rings[min(j+2,len(rings)-1)][i],.022,GOLD,6)
        x,y,z=edge[i]
        g.ball((x,y+.018,z),(.042,.061,.042),GOLD,7)
    if not compact:
        for i in range(6):
            for j in range(0,len(rings)-1,2):
                k=i*(n//6)+n//12
                g.beam(rings[j][k],rings[j+2][k],.012,'#17485c:tile',5)
    g.cyl((0, 1.354, 0), .057, .079, GOLD, 8, top=.032)
    g.ball((0, 1.389, 0), (.024, .024, .024), GOLD, 7)


def _pavilion_lantern(g, x, z):
    g.beam((x, .970, z), (x, .856, z), .014, WOOD_LIGHT, 6)
    g.cyl((x, .850, z), .043, .013, RED, 7, top=.038)
    g.ball((x,.801,z),(.061,.083,.061),'#fe6438:lamp',9)
    for dx, dz in [(-.033, 0), (.033, 0), (0, -.033), (0, .033)]:
        g.beam((x+dx, .772, z+dz), (x+dx, .846, z+dz), .014, RED_LIGHT, 6)
    g.cyl((x, .722, z), .041, .013, GOLD, 7, top=.034)


def garden(g):
    """Open-sided lakeside pavilion with a curved, tiled six-eave roof."""
    compact = _compact(g)

    # Original circular plinth and its six column anchors stay fixed.
    g.cyl((0, .083, 0), .67, .166, STONE, 8, top=.625)
    g.cyl((0, .174, 0), .565, .046, STONE_LIGHT, 8, top=.548)
    for step in range(3):
        g.box((.185, .198 + .033*step, .467 + .064*step), (.30, .038, .095), STONE_LIGHT, .004)

    posts = _hex_ring(.427, .489)
    for x, _, z in posts:
        if compact:
            g.cyl((x, .489, z), .034, .620, RED, 8, top=.030)
        else:
            g.cyl((x, .174, z), .063, .064, STONE, 8, top=.056)
            g.cyl((x, .489, z), .036, .620, RED, 10, top=.031)
            g.cyl((x, .817, z), .058, .065, RED_LIGHT, 8, top=.050)
            g.cyl((x, .858, z), .071, .026, GOLD, 8, top=.061)

    # Low hexagonal handrails and thin balusters leave the pavilion centre fully open.
    for i, (a, b) in enumerate(zip(posts, posts[1:] + posts[:1])):
        if i == 0:  # entrance faces the short stair at the south-east corner
            continue
        rails = ((.555, .022, RED_LIGHT),) if compact else ((.365, .018, WOOD_LIGHT), (.555, .022, RED_LIGHT))
        for y, radius, color in rails:
            g.beam((a[0], y, a[2]), (b[0], y, b[2]), radius, color, 7)
        count = 0 if compact else 2
        for j in range(count):
            t = (j+1)/(count+1)
            x, z = a[0] + (b[0]-a[0])*t, a[2] + (b[2]-a[2])*t
            g.cyl((x, .459, z), .014, .181, WOOD_LIGHT, 7, top=.013)

    # Small brackets carry the overhanging eaves; the roof remains a thin curved shell.
    if not compact:
        for x, _, z in posts:
            g.beam((x*.88, .846, z*.88), (x*1.15, .887, z*1.15), .019, WOOD_LIGHT, 7)
            g.beam((x, .861, z), (x*1.10, .900, z*1.10), .014, RED_LIGHT, 6)

    _pavilion_roof(g)
    for i in range(0,6,2 if compact else 1):
        angle = i*pi/3
        _pavilion_lantern(g, .66*sin(angle), .66*cos(angle))
