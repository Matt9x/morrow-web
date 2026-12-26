"""A freestanding two-storey western Sichuan teahouse, facing +Z."""



WALL = '#EBD9B6:stone'
WALL_SHADE = '#D3BD96:stone'
PLINTH = '#8D806A:stone'
WOOD = '#74402D:wood'
WOOD_DARK = '#4D3029:wood'
RED = '#A9382B:lacquer'
RED_LIGHT = '#C74A36:lacquer'
GOLD = '#D9A94F:gold'
ROOF = ('#173D49:tile', '#20505A:tile', '#2B6065:tile')
RIDGE = '#78918A:tile'
WINDOW = '#FFD482:window'
GLASS = '#8CC9C7:glass'
LANTERN = '#F34B2F:lamp'


def _roof(g):
    # The long ridge faces the river. The outer roof courses turn up at both corners.
    n=10 if g.compact else 22
    m=4 if g.compact else 7
    for s in [-1,1]:
        def at(i,j):
            t=i/m
            u=2*j/n-1
            x=u*(1.183-.176*t)
            y=1.779+.423*t**1.56+(.164-.096*t)*abs(u)**4
            z=s*.905*(1-t)
            return (x,y,z)
        v=[at(i,j) for i in range(m+1) for j in range(n+1)]
        for i in range(m):
            for j in range(n):
                k=i*(n+1)+j
                g.mesh([v[k],v[k+1],v[k+n+2],v[k+n+1]],[(0,1,2,3)[::s]],ROOF[(j//2)%3])
        for j in range(n+1):
            for i in range(m):
                g.beam(at(i,j),at(i+1,j),.015 if j not in (0,n) else .03,ROOF[0] if j%2 else RIDGE,6)
        for j in range(n):
            g.beam(at(0,j),at(0,j+1),.033,WOOD_DARK,7)
            a,b=at(0,j),at(0,j+1)
            g.beam((a[0],a[1]-.033,a[2]),(b[0],b[1]-.033,b[2]),.014,GOLD,6)
        for j in (0,n):
            for i in range(m):
                a,b=at(i,j),at(i+1,j)
                side=1 if j==n else -1
                g.mesh([a,b,(b[0],1.731,b[2]),(a[0],1.731,a[2])],
                       [(0,1,2,3)[::-s*side]],WOOD_DARK)
    g.box((0,1.712,0),(2.286,.106,1.731),WOOD_DARK,.023)
    g.box((0,1.766,0),(2.319,.036,1.758),GOLD,.011)
    for s in [-1,1]:
        for i in range(5):
            a,b=i/5,(i+1)/5
            g.beam((s*a,2.21+.07*a**4,0),(s*b,2.21+.07*b**4,0),.047,RIDGE,9)
        g.beam((s*.96,2.26,0),(s*1.106,2.374,0),.036,GOLD,8)
        g.ball((s*1.107,2.38,0),(.047,.052,.052),GOLD,10)
    # Lower eave on the open gallery.
    for i in range(4):
        g.box((0,1.004+.036*i,.891-.064*i),(2.276-.051*i,.052,.156),ROOF[i%3],.012)
    for s in [-1,1]:
        g.beam((s*1.054,1.011,.913),(s*1.192,1.113,.908),.025,GOLD,8)


def _lantern(g,x,y,z,scale=1):
    g.beam((x,y+.115*scale,z),(x,y+.075*scale,z),.012,WOOD_DARK,n=6)
    g.ball((x,y,z),(.106*scale,.127*scale,.106*scale),LANTERN,12)
    g.cyl((x,y+.061*scale,z),.052*scale,.016*scale,GOLD,n=9,top=.043*scale)
    g.cyl((x,y-.058*scale,z),.045*scale,.014*scale,RED,n=9,top=.035*scale)
    g.ball((x,y-.078*scale,z),(.012,.022,.012),GOLD,n=7)


def _frame(g):
    # Warm plaster infill set behind an exposed post-and-beam timber frame.
    g.box((0,.855,-.035),(2.00,1.49,1.45),WALL,.024)
    # Front and rear posts, with visible story bands and corner braces.
    for z in (-.79,.735):
        for x in (-1.015,-.52,0,.52,1.015):
            g.box((x,.89,z),(.085,1.57,.09),RED,.012)
            g.box((x,1.735,z),(.13,.075,.13),GOLD,.018)
            if not g.compact:
                g.beam((x,.99,z),(x+(.14 if x<0 else -.14),1.22,z),.021,WOOD_DARK,n=6)
        for y in (.16,.91,1.64):
            g.box((0,y,z),(2.18,.092,.105),WOOD_DARK,.018)
            g.box((0,y+.052,z+.012),(2.16,.027,.11),RED_LIGHT,.008)
    # Side frame posts and cross ties make the building coherent from an orbiting view.
    for x in (-1.015,1.015):
        for z in (-.79,-.25,.28,.735):
            g.box((x,.89,z),(.085,1.57,.085),RED,.012)
        for y in (.16,.91,1.64):
            g.box((x,y,-.03),(.105,.09,1.60),WOOD_DARK,.016)
    # Projecting floor ledges and a broad second-floor gallery.
    g.box((0,.20,0),(2.18,.14,1.67),PLINTH,.032)
    g.box((0,.285,0),(2.12,.045,1.62),GOLD,.012)
    g.box((0,.965,.825),(2.24,.095,.19),RED,.018)
    g.box((0,1.015,.839),(2.24,.028,.19),GOLD,.009)
    # Upper open tasting balcony: stout rails, inset teal panels and vertical balusters.
    g.box((0,1.161,.843),(1.83,.119,.04),WOOD_DARK,.012)
    g.box((0,1.164,.868),(1.66,.081,.018),GLASS,.006)
    for x in (-.95,.95):
        g.box((x,1.31,.878),(.085,.48,.085),RED,.012)
        g.box((x,1.54,.878),(.12,.055,.12),GOLD,.012)
    g.box((0,1.535,.878),(2.03,.075,.085),RED,.014)
    g.box((0,1.572,.884),(2.05,.025,.09),GOLD,.007)
    if not g.compact:
        for i in range(13):
            x=-.82+i*.137
            g.box((x,1.178,.879),(.018,.176,.025),WOOD,.003)
        # Bracket arms carry the balcony and eaves into the timber frame.
        for x in (-.88,-.44,0,.44,.88):
            g.beam((x,1.00,.79),(x,1.24,.875),.025,WOOD_DARK,n=7)


def _openings(g):
    compact=bool(getattr(g,'compact',False))
    # First floor: three recessed, bright lattice bays under a covered red colonnade.
    for i,x in enumerate((-.64,0,.64)):
        g.box((x,.585,.704),(.45,.49,.045),WOOD_DARK,.012)
        g.box((x,.60,.734),(.355,.365,.018),WINDOW if i != 1 else GLASS,.006)
        if not compact:
            for dx in (-.17,0,.17):
                g.box((x+dx,.60,.751),(.018,.39,.02),RED,.003)
            for y in (.43,.60,.77):
                g.box((x,y,.751),(.36,.018,.02),RED,.003)
    # Second floor remains open as a lounge, backed by luminous window paper.
    for x in (-.70,0,.70):
        g.box((x,1.31,.712),(.40,.42,.026),WOOD_DARK,.009)
        g.box((x,1.32,.733),(.33,.33,.013),WINDOW,.004)
        if not compact:
            for dx in (-.10,0,.10):
                g.box((x+dx,1.32,.746),(.014,.35,.014),RED,.002)
            for y in (1.17,1.32,1.47):
                g.box((x,y,.747),(.34,.014,.014),RED,.002)
    # Side and rear paper windows are visible from three-quarter views.
    for side in (-1,1):
        for z in (-.51,.38):
            g.box((side*1.022,.60,z),(.025,.40,.34),WOOD_DARK,.009)
            g.box((side*1.039,.61,z),(.012,.30,.25),GLASS,.004)
            g.box((side*1.041,1.31,z),(.014,.38,.31),WINDOW,.004)
        g.box((side*1.045,.94,-.03),(.07,.07,1.55),RED,.012)
    # Red lantern pair flanks the entry; compact version keeps the signature glow.
    for x in (-.91,.91):
        _lantern(g,x,.778,.879,.97)
        _lantern(g,x,1.47,.82,.72)
    # Small counter and two low guest tables/stools, all grounded on the first-floor deck.
    g.box((-.63,.48,.13),(.48,.25,.29),'#8B573A:wood',.018)
    g.box((-.63,.62,.13),(.53,.045,.34),GOLD,.012)
    if not compact:
        for x in (.30,.72):
            g.cyl((x,.49,.18),.16,.042,WOOD,n=10,top=.14)
            for dx,dz in ((-.07,-.06),(.07,-.06),(-.07,.06),(.07,.06)):
                g.beam((x+dx,.46,.18+dz),(x+dx,.30,.18+dz),.012,WOOD_DARK,n=5)
            for sx in (-.14,.14):
                g.box((x+sx,.36,.18),(.105,.11,.11),WOOD,.01)


def teahouse(g):
    """Add a centered, freestanding Sichuan teahouse to a scripts.island.kit Kit."""
    start = len(g.verts)
    g.box((0,.055,0),(2.35,.11,1.78),'#B7A17E:stone',.035)
    g.box((0,.12,0),(2.27,.045,1.72),'#E3D1AD:stone',.018)
    _frame(g)
    _openings(g)
    # Carved beam ends, roof brackets, and layered curved roof complete the silhouette.
    if not g.compact:
        for x in (-1.02,-.76,-.50,-.25,0,.25,.50,.76,1.02):
            g.box((x,1.70,.82),(.035,.07,.12),GOLD,.006)
            g.beam((x,1.69,.77),(x,1.84,.88),.016,RED,n=5)
    _roof(g)
    # Keep projecting trim inside the specified 1.82 m front-to-back envelope.
    for i in range(start, len(g.verts)):
        x, z, y = g.verts[i]
        g.verts[i] = (x, z * .984, y)






