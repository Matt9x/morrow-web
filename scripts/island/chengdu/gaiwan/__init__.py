"""A bright, toy-scale Sichuan outdoor tea table with two bamboo chairs."""
from math import cos, pi, sin


def gaiwan(g):
    """Add a compact Chengdu sidewalk-tea vignette to an island Kit."""
    wood = '#96613B:wood'
    dark_wood = '#65432F:wood'
    bamboo = '#F5C845:gold'
    bamboo_light = '#FFE16B:gold'
    porcelain = '#FFF9E9:porcelain'
    blue = '#315F9B:porcelain'
    tea = '#D78A2E:porcelain'
    snack = '#E8B96D:stone'

    # Square western-Sichuan tea table: four sturdy legs, aprons and a framed top.
    g.box((0,.626,0),(1.12,.072,.76),wood,.025)
    g.box((0,.669,0),(1.055,.018,.695),'#C18A52:wood',.006)
    for x in (-.466,.466):
        for z in (-.292,.292):
            g.box((x,.324,z),(.075,.594,.075),dark_wood,.012)
            g.box((x,.029,z),(.102,.057,.102),wood,.009)
    for z in (-.292,.292):
        g.box((0,.399,z),(1.0,.084,.05),wood,.01)
    for x in (-.466,.466):
        g.box((x,.399,0),(.05,.084,.56),wood,.01)
    # Bamboo joints and end caps lend the little furniture a crafted toy finish.
    if not g.compact:
        for x in (-.466,.466):
            for z in (-.292,.292):
                g.box((x,.165,z),(.081,.018,.081),bamboo,.004)
        for z in (-.292,.292):
            g.beam((-.47,.626,z),(.47,.626,z),.009,'#D9A65C:wood',5)

    # Matched chairs, staggered so their silhouettes frame the table and cups.
    # Each chair faces inward along Z; their outermost feet stay within +/- .565.
    for cx,cz,front in ((-.615,.235,1),(.615,-.235,-1)):
        seat_y=.405
        g.box((cx,seat_y,cz),(.39,.068,.34),bamboo,.022)
        g.box((cx,seat_y+.039,cz),(.346,.012,.296),bamboo_light,.005)
        for sx in (-1,1):
            for sz in (-1,1):
                px=cx+sx*.151
                pz=cz+sz*.126
                g.beam((px,.015,pz),(px,.424,pz),.024,bamboo,7)
                g.box((px,.016,pz),(.054,.032,.054),bamboo_light,.007)
        # Back rails and five slim slats; bright yellow reads clearly at toy scale.
        back_z=cz+front*.151
        g.beam((cx-.158,.835,back_z),(cx+.158,.835,back_z),.027,bamboo,8)
        g.beam((cx-.158,.478,back_z),(cx+.158,.478,back_z),.022,bamboo,8)
        for i in range(5):
            sx=cx+(i-2)*.069
            g.beam((sx,.49,back_z),(sx,.817,back_z),.012,bamboo_light,5)
        # Side arm rails terminate behind the seat edge, clear of the tabletop.
        for sx in (-1,1):
            px=cx+sx*.151
            g.beam((px,.408,back_z),(px,.832,back_z),.019,bamboo,7)
            g.beam((px,.408,cz-front*.093),(px,.609,cz-front*.093),.019,bamboo,6)
            g.beam((px,.611,cz-front*.093),(px,.611,back_z),.019,bamboo,6)

    # White saucer with a low blue rim and shallow foot ring.
    g.cyl((0,.694,0),.253,.025,porcelain,32,top=.253)
    g.cyl((0,.710,0),.218,.012,blue,32,top=.218)
    g.cyl((0,.718,0),.203,.012,porcelain,32,top=.203)
    # The open gaiwan wall is a thin lathed shell. Its inner wall stops at the tea;
    # the visible liquid is a flat, uncovered disk centred exactly at (0,.77,0).
    n=32 if not g.compact else 16
    profile=((.108,.724),(.139,.735),(.177,.764),(.213,.813),(.235,.855),
             (.226,.866),(.204,.825),(.172,.785),(.142,.761),(.108,.757))
    verts=[]
    for radius,y in profile:
        verts.extend((radius*cos(2*pi*i/n),y,radius*sin(2*pi*i/n)) for i in range(n))
    faces=[]
    for ring in range(len(profile)-1):
        for i in range(n):
            a=ring*n+i; b=ring*n+(i+1)%n
            faces.append((a,a+n,b+n,b))
    g.mesh(verts,faces,porcelain,True)
    # Blue bands follow the outside at the foot and under the flared lip.
    for y,r in ((.744,.155),(.841,.232)):
        ring=[(s*cos(2*pi*i/n),yy,s*sin(2*pi*i/n)) for yy,s in [(y-.008,r-.004),(y+.009,r+.005)]
              for i in range(n)]
        g.mesh(ring,[(i,n+i,n+(i+1)%n,(i+1)%n) for i in range(n)],blue,True)
    tea_verts=[(0,.770,0)]+[(.161*cos(2*pi*i/n),.770,.161*sin(2*pi*i/n)) for i in range(n)]
    tea_faces=[(0,1+(i+1)%n,1+i) for i in range(n)]
    g.mesh(tea_verts,tea_faces,tea)
    # A flat glint keeps the surface and vapor origin clear of solid geometry.
    glint=[(-.055+.042*sin(2*pi*i/12),.7705,.041+.011*cos(2*pi*i/12)) for i in range(12)]
    g.mesh(glint,[tuple(range(12))],'#fff4b5:porcelain')
    for j in range(12):
        a=2*pi*j/12
        g.box((.2*sin(a),.79,.2*cos(a)),(.024,.027,.018),blue,.009,a)
    # Small porcelain knob and a blue-ringed lid rest beside the uncovered bowl.
    lid_x=.333
    g.cyl((lid_x,.697,-.015),.102,.019,porcelain,24,top=.102)
    g.cyl((lid_x,.709,-.015),.084,.009,blue,24,top=.084)
    g.ball((lid_x,.728,-.015),(.048,.014,.048),porcelain,10)
    g.cyl((lid_x,.747,-.015),.024,.032,blue,12,top=.032)

    # A neat snack dish with a few distinct, low pastries/seeds, kept away from the cup.
    snack_x=-.355
    g.cyl((snack_x,.696,-.012),.112,.018,porcelain,24,top=.112)
    g.cyl((snack_x,.707,-.012),.092,.008,'#557EAF:porcelain',24,top=.092)
    for i in range(5):
        angle=2*pi*i/5
        x=snack_x+.052*cos(angle)
        z=-.012+.052*sin(angle)
        g.ball((x,.727,z),(.027,.018,.022),snack,8)

