"""Suzhou garden vignette: a moon gate and a lantern-lit hexagonal pavilion."""

from math import cos, pi, sin


PLASTER = '#F1E9D7:porcelain'
PLASTER_SHADE = '#D9CEB7:stone'
STONE = '#9C927D:stone'
STONE_LIGHT = '#C8B99A:stone'
WOOD = '#64372B:wood'
RED = '#A83E31:lacquer'
RED_LIGHT = '#C75A43:lacquer'
GOLD = '#D5A64E:gold'
TILE = ('#263C42:tile', '#304A4D:tile', '#3B5554:tile')
TILE_EDGE = '#536963:tile'
WINDOW = '#FFD17D:window'
LANTERN = '#F15B32:lamp'
LEAF = ('#456F52:leaf', '#5E895F:leaf', '#799B67:leaf')


def _wall_panel(g, x0, x1, y0, y1, z, color):
    """A shallow plaster panel facing the viewer (+Z)."""
    g.box(((x0+x1)/2, (y0+y1)/2, z), (x1-x0, y1-y0, .105), color, .018)


def _moon_gate(g):
    # Side panels and the cap leave an actual circular opening, not a painted disk.
    # The inner reveal is a curved tunnel surface through the thick wall.
    z = .55
    cx, cy, inner, outer = -.61, .677, .355, .445
    # Each ray meets the edge of the rectangle. This fills the four corners
    # around the circular opening while keeping the throat completely open.
    n=40 if not g.compact else 24
    for j in range(n):
        def rim(t,r,side,depth):
            a=2*pi*t/n
            return (cx+r*cos(a),cy+r*sin(a),z+side*depth)
        def wall(t,s):
            a=2*pi*t/n
            return rim(t,.516/max(abs(cos(a)),abs(sin(a))),s,.052)
        for s in [-1,1]:
            g.mesh([rim(j,inner,s,.074),rim(j,outer,s,.074),
                    rim(j+1,outer,s,.074),rim(j+1,inner,s,.074)],[(0,1,2,3)[::s]],STONE_LIGHT)
            g.mesh([rim(j,outer,s,.052),wall(j,s),wall(j+1,s),rim(j+1,outer,s,.052)],
                   [(0,1,2,3)[::s]],PLASTER)
            g.mesh([rim(j,outer,s,.052),rim(j+1,outer,s,.052),
                    rim(j+1,outer,s,.074),rim(j,outer,s,.074)],[(0,1,2,3)[::s]],STONE)
        g.mesh([rim(j,inner,-1,.074),rim(j,inner,1,.074),
                rim(j+1,inner,1,.074),rim(j+1,inner,-1,.074)],[(0,1,2,3)],STONE)
    _wall_panel(g,-1.31,cx-.513,.159,1.195,z,PLASTER)
    _wall_panel(g,cx+.513,.13,.159,1.195,z,PLASTER)
    _wall_panel(g,-1.31,.13,1.192,1.345,z,PLASTER)
    g.box((cx,.201,z),(.773,.079,.252),STONE_LIGHT,.018)
    g.box((cx,.259,z),(.632,.065,.184),STONE,.016)
    # Fine warm capstone and carved vertical jamb details.
    g.beam((-1.33,1.365,z),(.15,1.365,z),.042,TILE_EDGE,8)
    g.beam((cx-inner-.07,.26,z+.067),(cx-inner-.07,1.10,z+.067),.015,GOLD,6)
    g.beam((cx+inner+.07,.26,z+.067),(cx+inner+.07,1.10,z+.067),.015,GOLD,6)
    # Layered tiled coping, with lifted tips at the ends.
    for j in range(3):
        yy=1.398+j*.034
        g.box((-.59,yy,z), (1.62-j*.075,.043,.31-j*.045), TILE[j], .012)
    for side in (-1,1):
        g.beam((-.59+side*.72,1.42,z+.13),(-.59+side*.76,1.52,z+.13),.027,TILE_EDGE,7)
    # A narrow, pale path is visible through the circular doorway.
    g.box((cx,.116,.04),(.70,.032,1.06),STONE_LIGHT,.012)
    for i in range(4):
        g.box((cx,.137,-.39+i*.23),(.52,.018,.13),STONE if i%2 else STONE_LIGHT,.008)


def _hex_roof(g, cx, cy, cz, radius, rise, color_index=0):
    # Swept six-sided roof, with turned-up corners and individual tile ribs.
    n=6 if g.compact else 10
    rows=4 if g.compact else 6
    for i in range(6):
        def roof(t,u):
            a=i*pi/3+pi/6
            b=a+pi/3
            r=radius*(1-t)
            y=cy+rise*t**1.79+.154*(1-t)**2*(2*u-1)**4
            return (cx+r*((1-u)*cos(a)+u*cos(b)),y,cz+r*((1-u)*sin(a)+u*sin(b)))
        for j in range(n):
            u,w=j/n,(j+1)/n
            for k in range(rows):
                t,v=k/rows,(k+1)/rows
                pts=[roof(t,u),roof(v,u),roof(v,w),roof(t,w)]
                g.mesh(pts,[(0,1,2,3)] if k<rows-1 else [(0,1,3)],TILE[(j//2+i)%3])
                if j%2==0:
                    g.beam(pts[0],pts[1],.026 if j==0 else .013,TILE_EDGE,6)
            p,q=roof(0,u),roof(0,w)
            g.beam(p,q,.029,WOOD,7)
            g.beam((p[0],p[1]+.026,p[2]),(q[0],q[1]+.026,q[2]),.013,GOLD,6)
        g.ball(roof(0,0),(.046,.054,.046),GOLD,8)
    g.cyl((cx,cy+rise+.025,cz),.098,.142,GOLD,12,top=.046)
    g.ball((cx,cy+rise+.127,cz),(.064,.071,.064),GOLD,10)


def _lantern(g, x, y, z, scale=1):
    g.beam((x,y+.12*scale,z),(x,y+.07*scale,z),.012,WOOD,6)
    g.ball((x,y,z),(.085*scale,.115*scale,.085*scale),LANTERN,10)
    g.cyl((x,y+.055*scale,z),.045*scale,.016*scale,GOLD,n=8,top=.035*scale)
    g.cyl((x,y-.054*scale,z),.04*scale,.014*scale,RED,n=8,top=.03*scale)
    g.ball((x,y-.073*scale,z),(.012,.021,.012),GOLD,7)


def _pavilion(g):
    # Slightly behind and right of the moon wall, with an open six-post silhouette.
    cx, cz = .61, -.085
    g.box((cx,.10,cz),(.99,.16,.86),STONE,.028)
    g.box((cx,.188,cz),(.91,.035,.79),STONE_LIGHT,.012)
    post_y0, post_y1 = .225, 1.38
    corners=[]
    for i in range(6):
        a=2*pi*i/6+pi/6
        x,z=cx+.39*cos(a),cz+.34*sin(a)
        corners.append((x,z))
        g.box((x,(post_y0+post_y1)/2,z),(.075,post_y1-post_y0,.075),RED,.012)
        g.box((x,1.405,z),(.115,.075,.115),GOLD,.016)
        g.box((x,.245,z),(.12,.085,.12),STONE_LIGHT,.015)
    # Hexagonal lower and upper ring beams tie the posts without closing the pavilion.
    for i in range(6):
        a,b=corners[i],corners[(i+1)%6]
        for y,thick,col in ((.35,.075,RED),(.64,.055,RED),(1.18,.075,WOOD),(1.32,.09,RED_LIGHT)):
            g.beam((a[0],y,a[1]),(b[0],y,b[1]),thick/2,col,7)
    # Open guardrail with miniature balusters around the visible front half.
    if not g.compact:
        for i in range(6):
            a,b=corners[i],corners[(i+1)%6]
            for t in (.25,.5,.75):
                x,z=a[0]*(1-t)+b[0]*t,a[1]*(1-t)+b[1]*t
                g.beam((x,.37,z),(x,.63,z),.012,WOOD,5)
    # Warm paper panels hang between rear posts; leave the front completely open.
    for i in (3,4):
        a,b=corners[i],corners[(i+1)%6]
        mid=((a[0]+b[0])/2,.84,(a[1]+b[1])/2)
        g.box(mid,(.28,.46,.025),WINDOW,.009)
        for side in (-1,1):
            g.beam((mid[0]+side*.145,.60,mid[2]+.018),(mid[0]+side*.145,1.07,mid[2]+.018),.014,WOOD,5)
    # Eaves, timber bracket arms, and sixfold flying roof.
    g.box((cx,1.405,cz),(.99,.105,.86),WOOD,.024)
    for x,z in corners:
        g.beam((x,1.37,z),(cx+(x-cx)*1.18,1.54,cz+(z-cz)*1.18),.032,RED,7)
    _hex_roof(g,cx,1.47,cz,.733,.573)
    # Lanterns hang on the front-facing beams, clear of the wall silhouette.
    _lantern(g,cx,1.04,cz+.37,.82)
    _lantern(g,cx-.34,1.04,cz+.17,.63)
    # Short approach steps on the front side.
    for i in range(3):
        g.box((cx,.221-i*.042,cz+.48+i*.12),(.42,.055,.18),STONE_LIGHT,.012)


def _rocks_and_pines(g):
    # Pale Taihu stones sit at the wall foot; sculpted forms stay low and porous.
    g.ball((-1.12,.25,-.39),(.18,.24,.16),STONE_LIGHT,9)
    g.ball((-1.23,.34,-.42),(.11,.25,.12),STONE,8)
    g.ball((-.98,.31,-.47),(.10,.16,.11),STONE_LIGHT,8)
    for x,z,h in ((1.20,.48,.66),(-1.18,-.68,.52)):
        g.beam((x,.16,z),(x,.16+h,z),.025,WOOD,6)
        for k in range(3):
            y=.32+k*h*.24
            g.ball((x,y,z),(.22-k*.018,.13,.18-k*.012),LEAF[(k+int(x>0))%3],8)
            if k<2:
                g.beam((x,y,z),(x+(.15 if k%2==0 else -.14),y+.11,z+.025),.014,WOOD,5)


def garden(g):
    """Add a Suzhou garden vignette to a Kit; dimensions stay within its island parcel."""
    g.box((0,.045,0),(2.82,.09,1.67),'#9C927D:stone',.032)
    g.box((0,.095,0),(2.72,.045,1.58),'#C8B99A:stone',.02)
    # Small paving apron joins the gate and pavilion while keeping the doorway airy.
    g.box((-.23,.126,.22),(1.65,.025,.47),'#D6C8A9:stone',.01)
    _moon_gate(g)
    _pavilion(g)
    _rocks_and_pines(g)
    for j in range(8):
        a=j*2.4
        g.ball((-.549+.223*cos(a),.344+.084*sin(a*2),-.455+.136*sin(a)),(.177,.203,.139),
               ['#6bb243:leaf','#50a36a:leaf','#abcd48:leaf'][j%3],8)



__all__ = ['garden']
