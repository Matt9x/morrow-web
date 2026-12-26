"""A low, colorful miniature lane inspired by Chengdu's Kuan-Zhai courtyards."""


WALL = '#e9dfc9:stone'
PLASTER = '#f2ead9:porcelain'
BRICK = '#747b78:stone'
BRICK_DARK = '#525c5d:stone'
WOOD = '#553a2c:wood'
WOOD_LIT = '#76513a:wood'
TILE = '#303e42:tile'
TILE_EDGE = '#48585a:tile'
RED = '#bd3025:lacquer'
GOLD = '#dfae50:gold'
WINDOW = '#ffd37a:window'
GLASS = '#94c9c6:glass'
LEAF = '#4f8c51:leaf'
LEAF_LIGHT = '#79ad5e:leaf'
STONE = '#a89a7e:stone'


def _gable(g, x, y, z, half_width, half_height, color):
    """Small triangular gable facing the lane (+Z)."""
    g.mesh([(x-half_width,y,z),(x+half_width,y,z),(x,y+half_height,z)],
           [(0,1,2)], color)


def _pitched_roof(g, x, eave_y, z, width, depth, rise, color=TILE):
    """Two thick roof planes; their ridge runs along the building depth."""
    half = width/2
    for side in (-1, 1):
        # A closed sloped slab, extruded along the ridge (world Z).
        ex, ey = x+side*half, eave_y
        rx, ry = x, eave_y+rise
        thick=.038
        v=[(ex,ey,z-depth/2),(rx,ry,z-depth/2),(rx,ry-thick,z-depth/2),(ex,ey-thick,z-depth/2),
           (ex,ey,z+depth/2),(rx,ry,z+depth/2),(rx,ry-thick,z+depth/2),(ex,ey-thick,z+depth/2)]
        f=[(0,1,2,3),(4,7,6,5),(0,4,5,1),(1,5,6,2),(2,6,7,3),(3,7,4,0)]
        g.mesh(v,[tuple(reversed(face)) for face in f] if side>0 else f,color)
        # Fine parallel roof seams follow the sloping plane.
        steps=5 if g.compact else 10
        for k in range(1,steps):
            zz=z-depth/2+depth*k/steps
            g.beam((ex,ey+.01,zz),(rx,ry+.01,zz),.014,TILE_EDGE,5)
    g.beam((x,eave_y+rise+.025,z-depth/2),(x,eave_y+rise+.025,z+depth/2),.033,WOOD,8)
    # Warm fascia and turned-up tips on the lane-facing eaves.
    for side in (-1,1):
        g.beam((x,eave_y,z+depth*.49),(x+side*half,eave_y,z+depth*.49),.028,WOOD_LIT,7)
        g.beam((x+side*half,eave_y,z+depth*.49),(x+side*(half+.09),eave_y+.085,z+depth*.49),.022,TILE_EDGE,6)


def _house(g, x, z, width, depth, height, *, accent=False):
    wall = WALL if accent else PLASTER
    front = z + depth/2
    base = .115
    wall_h = height - base - .18
    g.box((x,base/2,z),(width+.08,base,depth+.08),STONE,.025)
    g.box((x,base+wall_h/2,z),(width,wall_h,depth),wall,.018)
    # Dark timber frame, deliberately broad enough to read at miniature scale.
    for side in (-1,1):
        g.box((x+side*(width/2-.035),base+wall_h/2,front+.014),(.052,wall_h,.036),WOOD,.009)
    g.box((x,base+wall_h-.025,front+.014),(width,.062,.04),WOOD,.009)
    g.box((x,base+.035,front+.018),(width,.055,.046),WOOD,.008)

    # Courtyard-facing lattice windows glow gently, framed in dark wood.
    win_w = width*.21
    win_h = wall_h*.34
    win_y = base + wall_h*.56
    for dx in (-width*.25,width*.25):
        g.box((x+dx,win_y,front+.026),(win_w,win_h,.018),WINDOW,.006)
        for xx in (-1,0,1):
            g.box((x+dx+xx*win_w*.31,win_y,front+.041),(.012,win_h*.94,.014),WOOD_LIT,.003)
        for yy in (-1,1):
            g.box((x+dx,win_y+yy*win_h*.31,front+.041),(win_w*.94,.012,.014),WOOD_LIT,.003)

    # One glazed side opening adds a cool reflection when seen from above.
    g.box((x+width/2+.012,base+wall_h*.52,z),( .022,wall_h*.32,depth*.28),GLASS,.008)
    _gable(g,x,base+wall_h,front+.012,width*.54,.20,BRICK_DARK if accent else BRICK)
    _pitched_roof(g,x,base+wall_h+.02,z,width+.22,depth+.2,.22,
                  TILE if not accent else '#35484a:tile')
    # A short red lantern and vertical spring couplet flank the entrance.
    door_x = x - width*.08
    g.box((door_x,base+wall_h*.34,front+.032),(width*.25,wall_h*.68,.035),WOOD,.012)
    g.box((door_x,base+wall_h*.36,front+.054),(width*.18,wall_h*.6,.018),RED,.006)
    for side in (-1,1):
        g.box((x+side*(width*.36),base+wall_h*.53,front+.047),(.052,wall_h*.49,.022),RED,.006)
        g.box((x+side*(width*.36),base+wall_h*.53,front+.062),(.012,wall_h*.38,.009),GOLD,.002)
    g.beam((x+width*.39,height-.12,front+.09),(x+width*.39,height-.12,front+.17),.019,WOOD,6)
    g.ball((x+width*.39,height-.205,front+.17),(.064,.072,.064),'#ff6540:lamp',10)
    g.box((x+width*.39,height-.12,front+.17),(.09,.022,.085),RED,.009)


def lanes(g):
    """Build a compact, low-rise Chengdu lane group around the origin."""
    # A single shallow plinth keeps every piece within the requested footprint.
    g.box((0,.035,0),(2.99,.07,1.21),'#cbbd9f:stone',.035)
    g.box((0,.079,0),(2.78,.035,1.07),'#927f66:stone',.018)
    # Lane paving and stepping stones point toward the central gateway.
    g.box((0,.102,.355),(2.62,.026,.31),'#b8aa8d:stone',.012)
    for i in range(9):
        x=(i-4)*.285
        g.box((x,.121,.35),(.205,.018,.13), '#d1c4a8:stone' if i%2 else '#a99a7e:stone',.008)

    # Two-story entrance pavilion, kept low and broad rather than tower-like.
    gx, gz = 0, .23
    g.box((gx,.22,gz),(.79,.21,.50),BRICK,.025)
    g.box((gx,.395,gz+.27),(.88,.13,.055),STONE,.018)
    g.box((0,.371,.284),(.71,.584,.414),BRICK,.02)
    # Open central arch with stout stone jambs and a rounded lintel silhouette.
    for x in (-.31,.31):
        g.box((x,.405,gz+.295),(.105,.48,.105),BRICK_DARK,.018)
        g.box((x,.64,gz+.295),(.145,.07,.13),STONE,.018)
    g.box((0,.60,gz+.295),(.54,.11,.085),BRICK_DARK,.016)
    g.box((0,.51,gz+.344),(.30,.30,.026),WOOD,.012)
    g.box((0,.52,gz+.362),(.22,.25,.014),RED,.004)
    g.box((0,.721,.313),(.786,.238,.398),BRICK,.018)
    g.box((0,.752,gz+.29),(.69,.055,.11),STONE,.012)
    g.box((0,.802,gz+.29),(.55,.038,.12),WOOD_LIT,.01)
    _pitched_roof(g,0,.827,gz,.88,.67,.23,TILE)
    # Carved stone details on the gateway shoulders.
    for x in (-.39,.39):
        g.ball((x,.72,gz+.36),(.072,.055,.04),GOLD,8)

    # Two residential wings enclosing a paved courtyard behind the gate.
    _house(g,-.90,0,.82,.77,1.13,accent=True)
    _house(g,.90,0,.82,.78,1.18)
    g.box((0,.192,-.533),(.914,.252,.115),BRICK,.017)
    g.box((0,.336,-.533),(.931,.064,.176),TILE,.015)
    for x in (-.90,.90):
        g.box((x,.512,-.401),(.514,.228,.047),WOOD,.01)
        for k in [-1,0,1]:
            g.box((x+k*.151,.515,-.433),(.126,.169,.022),WINDOW,.008)

    # Low shared courtyard wall with tiled cap, leaving the lane visually open.
    for side in (-1,1):
        x=side*1.43
        g.box((x,.238,-.09),(.12,.31,.73),BRICK,.018)
        g.box((x,.411,-.09),(.17,.045,.78),TILE,.012)
        for z in (-.37,.18):
            g.box((x-side*.035,.29,z),(.055,.15,.06),STONE,.01)

    # Flower pots and leafy courtyard accents at the front corners.
    for x,z in ((-1.28,.43),(-.57,-.25),(.61,-.24),(1.29,.42)):
        g.cyl((x,.17,z),.095,.12,'#a75b3f:stone',9,top=.075)
        g.cyl((x,.24,z),.067,.045,'#4b7046:leaf',8)
        g.ball((x,.34,z),(.13,.16,.12),LEAF_LIGHT if x<0 else LEAF,8)
        g.ball((x+.09,.36,z+.015),(.09,.12,.09),LEAF,7)

