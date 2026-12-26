"""A pair of intimate Suzhou canal lanes with white walls and dark tiled roofs."""

from math import pi


PLASTER = "#FFFDF5:porcelain"
WARM = "#FFFAE9:stone"
BASE = "#A99B83:stone"
WOOD = "#433A32:wood"
WOOD_LIT = "#6C5742:wood"
TILE = "#303B3D:tile"
TILE_LIGHT = "#485354:tile"
WINDOW = "#FFD589:window"
GLASS = "#9CCBCB:glass"
RED = "#B72D25:lacquer"
GOLD = "#D8AD65:gold"


def _gable(g, x, y, z, half_width, peak, color):
    """Triangular plaster gable on either side of a house."""
    g.mesh([(x-half_width, y, z), (x+half_width, y, z), (x, y+peak, z)],
           [(0, 1, 2)], color)


def _roof(g, x, eave_y, z, width, depth, rise):
    """Two closed, upward-facing roof slopes, ridges, and fine tile battens."""
    half = width / 2
    thick = .045
    for side in (-1, 1):
        ex, rx = x + side * half, x
        # The surface ordering gives both pitches an upward normal.
        top = [(ex, eave_y, z-depth/2), (rx, eave_y+rise, z-depth/2),
               (rx, eave_y+rise, z+depth/2), (ex, eave_y, z+depth/2)]
        under = [(px, py-thick, pz) for px, py, pz in top]
        verts = top + under
        faces = [(0,1,2,3), (7,6,5,4), (0,4,5,1), (1,5,6,2),
                 (2,6,7,3), (3,7,4,0)]
        if side < 0:
            faces = [tuple(reversed(face)) for face in faces]
        g.mesh(verts, faces, TILE)
        ribs = 5 if g.compact else 11
        for i in range(1, ribs):
            zz = z - depth*.48 + depth*.96*i/ribs
            g.beam((ex, eave_y+.013, zz), (rx, eave_y+rise+.013, zz),
                   .014, TILE_LIGHT, 5)
    g.beam((x, eave_y+rise+.005, z-depth/2-.015),
           (x, eave_y+rise+.005, z+depth/2+.015), .018, WOOD, 7)
    # Eave fascia, raised tips and end caps make the roof silhouette read clearly.
    for side in (-1, 1):
        g.beam((x+side*half, eave_y, z-depth*.49),
               (x+side*half, eave_y, z+depth*.49), .027, WOOD_LIT, 7)
        for end in (-1, 1):
            g.beam((x+side*half, eave_y, z+end*depth*.47),
                   (x+side*(half+.075), eave_y+.075, z+end*depth*.47), .020, TILE_LIGHT, 6)


def _window(g, x, y, z, side, width, height):
    """Dark timber lattice around a softly glowing paper window."""
    out = side * .018
    g.box((x, y, z), (width+.055, height+.055, .025), WOOD, .006)
    g.box((x, y, z+side*.016), (width, height, .012), WINDOW, .002)
    # Every bay keeps a readable frame; compact mode reduces the lattice to a cross.
    g.box((x-width*.48, y, z+side*.027), (.018, height+.018, .018), WOOD_LIT, .003)
    g.box((x+width*.48, y, z+side*.027), (.018, height+.018, .018), WOOD_LIT, .003)
    g.box((x, y-height*.48, z+side*.027), (width+.018, .018, .018), WOOD_LIT, .003)
    g.box((x, y+height*.48, z+side*.027), (width+.018, .018, .018), WOOD_LIT, .003)
    if not g.compact:
        for dx in (-width*.22, width*.22):
            g.box((x+dx, y, z+side*.029), (.012, height*.88, .012), WOOD_LIT, .002)
        for dy in (-height*.20, height*.20):
            g.box((x, y+dy, z+side*.029), (width*.88, .012, .012), WOOD_LIT, .002)
    g.box((x, y-height*.58, z+side*.025), (width+.08, .025, .045), WARM, .005)


def _door(g, x, y, z, side, width, height):
    g.box((x, y, z), (width+.045, height+.035, .036), WOOD, .006)
    g.box((x, y, z+side*.022), (width, height, .016), WOOD_LIT, .003)
    g.box((x, y, z+side*.033), (width*.76, height*.88, .012), "#764231:wood", .002)
    if not g.compact:
        for dx in (-width*.22, width*.22):
            g.box((x+dx, y, z+side*.042), (.012, height*.82, .01), GOLD, .002)
        g.box((x, y, z+side*.042), (width*.70, .012, .01), GOLD, .002)
    g.ball((x+side*width*.31, y, z+side*.052), (.012,.012,.009), GOLD, 6)


def _lantern(g, x, y, z, side):
    g.beam((x, y+.09, z), (x, y+.015, z), .012, WOOD, 6)
    g.box((x, y-.045, z), (.095,.13,.085), RED, .018)
    g.ball((x,y-.049,z+side*.044),(.074,.099,.074),"#F74B2A:lamp",10)
    g.box((x, y+.028, z), (.112,.022,.098), WOOD, .008)
    g.box((x, y-.119, z), (.108,.018,.094), WOOD, .007)
    g.beam((x, y-.128, z), (x, y-.16, z), .008, GOLD, 5)


def _house(g, x, z, width, depth, height, *, accent=False):
    base = .12
    wall_h = height - base - .27
    front, rear = z + depth/2, z-depth/2
    plaster = WARM if accent else PLASTER
    g.box((x, base/2, z), (width+.10,.12,depth+.10), BASE, .018)
    for s in (-1,1):
        for j in range(3):
            g.box((x+s*(width/2+.006),base+.369,z+(j-1)*.168),(.019,.187,.082),TILE_LIGHT,.01)
            g.box((x+s*(width/2+.018),base+.369,z+(j-1)*.168),(.015,.139,.047),WINDOW)
    g.box((x, base+wall_h/2, z), (width,wall_h,depth), plaster, .012)
    # Plinth course and broad dark timber corner posts frame the white plaster.
    for side in (-1, 1):
        px = x + side*(width/2-.028)
        g.box((px, base+wall_h/2, front+.012), (.042,wall_h,.032), WOOD, .006)
        g.box((px, base+wall_h/2, rear-.012), (.042,wall_h,.032), WOOD, .006)
        g.box((x+side*(width/2+.012), base+.055,z), (.026,.045,depth+.04), WOOD_LIT, .004)
    for side, face in ((1,front),(-1,rear)):
        g.box((x,base+wall_h-.025,face+side*.012),(width,.052,.038),WOOD,.007)
        # Two bright paper windows and a centered timber door on both river sides.
        win_y = base + wall_h*.58
        win_w = min(.19,width*.22)
        for dx in (-width*.28,width*.28):
            _window(g,x+dx,win_y,face+side*.014,side,win_w,.22 if not g.compact else .19)
        _door(g,x,base+wall_h*.34,face+side*.018,side,width*.22,wall_h*.63)
        if not g.compact:
            # Shallow canopy and brackets give the quay-facing entrance depth.
            g.box((x,base+wall_h*.68,face+side*.105),(width*.38,.045,.20),TILE,.012)
            for dx in (-width*.17,width*.17):
                g.beam((x+dx,base+wall_h*.55,face+side*.02),
                       (x+dx,base+wall_h*.68,face+side*.17),.014,WOOD_LIT,5)
        _lantern(g,x+width*.39,base+wall_h*.62,face+side*.045,side)
    for side in (-1,1):
        g.box((x+side*(width/2+.012),base+wall_h*.51,z),(.023,.321,.365),WOOD,.009)
        for k in (-1,0,1):
            g.box((x+side*(width/2+.029),base+wall_h*.51,z+k*.101),(.015,.264,.079),WINDOW)
    # Stepped fire walls on the two gable ends, with individual dark coping tiles.
    for side in (-1,1):
        face=z+side*(depth*.5+.007)
        for j in range(-2,3):
            w=width/5
            h=.302-.072*abs(j)
            px=x+j*w
            g.box((px,base+wall_h+h/2-.006,face),(w+.005,h+.024,.052),PLASTER)
            g.box((px,base+wall_h+h+.019,face),(w+.037,.037,.135),TILE,.01)
        for dx in [-.28,0,.28]:
            g.box((x+dx*width,base+wall_h+.078,face+side*.031),(.058,.068,.021),TILE_LIGHT,.009)
    _roof(g,x,base+wall_h+.02,z,width+.20,depth+.20,.24 if accent else .27)
    # Decorative ridge ends and tiny curved corner finials.
    for side in (-1,1):
        for end in (-1,1):
            g.ball((x+side*(width/2+.11),base+wall_h+.045,z+end*(depth/2+.09)),
                   (.027,.032,.027),TILE_LIGHT,7)


def houses(g):
    """Three stepped Suzhou canal houses, detailed on both the lane and river sides."""
    # A dry stone quay court anchors the group without introducing a water plane.
    g.box((0,.035,0),(3.26,.07,1.30),"#BFB39D:stone",.025)
    g.box((0,.076,0),(3.12,.025,1.18),"#E3D8C1:stone",.012)
    # Narrow paving ribbons and individually set stones suggest the waterside lane.
    g.box((0,.096,.48),(2.88,.022,.20),"#C3B69E:stone",.008)
    g.box((0,.096,-.48),(2.88,.022,.18),"#C3B69E:stone",.008)
    for i in range(13):
        x=(i-6)*.22
        g.box((x,.112,.48),(.16,.014,.12),"#F0E8D7:stone" if i%2 else "#A89B84:stone",.006)
        g.box((x,.112,-.48),(.16,.014,.11),"#F0E8D7:stone" if i%2 else "#A89B84:stone",.006)

    # Staggered footprints leave visible alleys and layered roof silhouettes.
    _house(g,-1.03,-.115,.94,.91,1.38,accent=True)
    _house(g,.10,.105,1.04,.98,1.64)
    _house(g,1.10,-.10,.79,.83,1.39,accent=True)

    # A short open timber corridor bridges the two near façades at human scale.
    if not g.compact:
        for x in (-.55,.53):
            for z in (.30,.56):
                g.beam((x,.14,z),(x,.67,z),.022,WOOD,7)
        for z in (.30,.56):
            g.beam((-.55,.66,z),(.53,.66,z),.025,WOOD_LIT,7)
        g.beam((-.55,.68,.30),(-.55,.68,.56),.022,TILE,6)
        g.beam((.53,.68,.30),(.53,.68,.56),.022,TILE,6)
        g.beam((-.58,.70,.28),(.56,.70,.28),.018,TILE_LIGHT,6)
        g.beam((-.58,.70,.58),(.56,.70,.58),.018,TILE_LIGHT,6)

    # Low white boundary walls with charcoal caps soften the cluster edges.
    for side in (-1,1):
        x=side*1.48
        g.box((x,.24,-.02),(.10,.27,.68),PLASTER,.012)
        g.box((x,.39,-.02),(.15,.035,.74),TILE,.008)
        if not g.compact:
            for z in (-.26,.22):
                g.box((x-side*.015,.25,z),(.12,.035,.11),WARM,.006)

    # Keep small eave, lantern and edge details inside the shared prop envelope.
    # Kit stores converted coordinates as (X, -Z, Y).
    g.verts[:] = [(x*.97, depth*.85, y) for x,depth,y in g.verts]
