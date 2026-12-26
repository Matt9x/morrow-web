"""Guangzhou kapok tree and a single floating kapok blossom."""
from math import cos, pi, sin


FLOWER_RED = '#E84432:leaf'
FLOWER_LIGHT = '#F45A3D:leaf'
FLOWER_DARK = '#C9312E:leaf'
HEART_GOLD = '#FFC83D:gold'
WOOD = '#68402F:wood'
WOOD_LIGHT = '#80503A:wood'
LEAF = '#5E9B4A:leaf'
LEAF_LIGHT = '#83B94D:leaf'


def _flower(g, p, scale=1.0):
    """Make five cupped, scalloped petals around an upright golden heart."""
    x, y, z = p
    verts = []
    faces = []
    colors = (FLOWER_RED, FLOWER_LIGHT, FLOWER_RED, FLOWER_DARK, FLOWER_LIGHT)
    # Each petal is a shallow bowl, opening upward. The fan center is low and
    # its rim rises, which keeps the corolla legible even from above.
    for k in range(5):
        a = 2*pi*k/5 + .12
        radial = (cos(a), sin(a))  # X/Z plane
        tangent = (-sin(a), cos(a))

        def point(r, side, h):
            return (x + (radial[0]*r + tangent[0]*side)*scale,
                    y + h*scale,
                    z + (radial[1]*r + tangent[1]*side)*scale)

        base = len(verts)
        verts.extend((
            point(.008, 0, .003),
            point(.012, -.014, .009),
            point(.044, -.032, .024),
            point(.078, 0, .043),
            point(.044, .032, .024),
            point(.012, .014, .009),
            point(.043, 0, .004),
        ))
        faces.extend(((base, base+1, base+6), (base+1, base+2, base+6),
                      (base+2, base+3, base+6), (base+3, base+4, base+6),
                      (base+4, base+5, base+6), (base+5, base, base+6)))
        # Separate windings keep both the upper cup and the underside visible as it tumbles.
        g.mesh(verts, [tuple(reversed(f)) for f in faces], colors[k])
        g.mesh(verts, faces, FLOWER_DARK)
        verts, faces = [], []
    # A small gold cup sits at the center; Kit.cyl remains present in compact mode.
    g.cyl((x, y + .022*scale, z), .017*scale, .035*scale,
          HEART_GOLD, n=10)


def blossom(g):
    """One open kapok flower, heart at local origin, facing upward."""
    _flower(g, (0, 0, 0), 1.06)


def kapok(g):
    """A flowering Guangzhou kapok with a sturdy trunk and spreading limbs."""
    # The trunk begins exactly at the local origin and tapers into the crown.
    g.cyl((0, .33, 0), .073, .66, WOOD, n=12, top=.051)
    g.cyl((0, .635, 0), .052, .19, WOOD_LIGHT, n=10, top=.039, yaw=.18)

    # Long, irregular limbs make the silhouette read as a branching deciduous
    # tree rather than a rounded orchard tree. Tips disappear into flower masses.
    branches = [
        ((0, .47, 0), (-.29, .82, .02), .045),
        ((-.16, .66, .01), (-.48, .96, -.04), .031),
        ((-.31, .83, -.01), (-.43, 1.11, .03), .022),
        ((-.39, .91, -.03), (-.55, 1.12, -.10), .019),
        ((-.05, .55, 0), (.27, .80, -.03), .042),
        ((.17, .71, -.02), (.46, .96, .04), .029),
        ((.31, .84, -.01), (.40, 1.12, -.02), .021),
        ((.37, .91, .02), (.55, 1.09, .11), .018),
        ((-.03, .60, 0), (-.08, .99, .08), .034),
        ((-.08, .91, .05), (-.19, 1.22, .02), .019),
        ((.04, .62, 0), (.08, 1.02, -.07), .032),
        ((.08, .94, -.05), (.20, 1.20, -.02), .019),
        ((-.21, .75, .01), (-.21, 1.04, -.22), .021),
        ((.22, .77, -.02), (.26, 1.02, .22), .021),
    ]
    for a, b, radius in branches:
        g.beam(a, b, radius, WOOD if radius > .022 else WOOD_LIGHT, n=7)

    # Sparse fresh leaves frame the red-orange bloom clusters. Their modest
    # separation leaves visible dark branch lines through the canopy.
    leaves = [
        (-.48, 1.01, -.06, .075), (-.43, 1.17, .02, .067),
        (-.54, 1.16, -.10, .061), (-.31, 1.25, .06, .060),
        (.47, 1.02, .06, .070), (.42, 1.17, -.03, .066),
        (.54, 1.13, .10, .059), (.28, 1.25, -.05, .061),
        (-.18, 1.29, -.12, .057), (.17, 1.28, .11, .059),
        (-.51, .93, .16, .052), (.51, .94, -.16, .053),
    ]
    if g.compact:
        leaves = leaves[::2]
    for i, (x, y, z, r) in enumerate(leaves):
        g.ball((x, y, z), (r, r*.82, r*.9), LEAF_LIGHT if i % 3 == 0 else LEAF, n=8)

    blooms = [
        (-.49, 1.10, .10), (-.42, 1.25, -.06), (-.31, 1.13, .17),
        (-.27, 1.31, -.16), (-.16, 1.18, -.04), (-.12, 1.34, .10),
        (0, 1.16, .18), (0, 1.32, -.12), (.13, 1.19, -.18),
        (.16, 1.34, .08), (.29, 1.15, .12), (.31, 1.29, -.13),
        (.43, 1.12, -.08), (.48, 1.24, .12),
        (-.50, .99, -.17), (-.34, 1.00, -.24), (-.20, 1.06, .25),
        (-.04, 1.02, -.25), (.12, 1.07, .25), (.32, 1.01, .22),
        (.50, 1.00, -.16), (-.04, 1.355, .0),
    ]
    if g.compact:
        blooms = blooms[::2]
    for i,p in enumerate(blooms):
        x,y,z=p
        root=min((b for _,b,_ in branches),key=lambda b:sum((a-c)**2 for a,c in zip(p,b)))
        g.beam(root,p,.014,WOOD_LIGHT,6)
        # Short clusters of calyces give the red crown depth from a low viewing angle.
        g.ball((x,y-.028,z),(.077,.054,.073),FLOWER_DARK,8)
        _flower(g,(x,y-.004,z),1.57)
        if not g.compact and i%2==0:
            _flower(g,(x+.053,y-.037,z+.078),1.12)
