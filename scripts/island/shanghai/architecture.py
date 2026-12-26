"""Glazed towers, Art Deco shopfronts and pocket gardens."""
from math import sin, cos, pi
from kit import TAU
from terrain import tree

STONE='#ffe2b5:stone'
IVORY='#fff1d4:porcelain'
DARK='#294263:tile'
TEAL='#1c7484:lacquer'
GOLD='#ebb741:gold'
GLASS='#4097c6:glass'
PANE='#ffcf7d:window'
SLATE='#517995:tile'


def shanghai_tower(g):
    # The taper and slow twist give the rounded triangular floorplates their silhouette.
    n=15 if g.compact else 36
    levels=13 if g.compact else 26
    def contour(t,dr=0):
        pts=[]
        for i in range(n):
            a=i*TAU/n
            angle=a+2*t-.23
            r=(.547-.216*t)*(.952+.095*cos(a*3))+dr
            pts.append((.071*t+r*sin(angle),.09+3.45*t,r*cos(angle)))
        return pts
    for j in range(levels):
        t=j/levels
        lower,upper=contour(t),contour((j+1)/levels)
        for k in range(n):
            b=(k+1)%n
            pigment=['#2e8daf','#469fc3','#4dadd1','#76c8df','#92dbe5'][int(2.43+2.37*sin(3*k*TAU/n+.9))]
            g.mesh([lower[k],lower[b],upper[b],upper[k]],[(0,1,2,3)],pigment+':glass')
        trim=contour(t,.009)
        g.mesh(trim+contour(t+.007,.006),[(k,(k+1)%n,n+(k+1)%n,n+k) for k in range(n)],
               '#cef6f6:glass' if j%4==0 else '#a7d2df:porcelain',True)
        for k in range(0,n,n//3):
            g.beam(lower[k],upper[k],.022,'#d1f6fb:glass',7)
        if j%2==1:
            for k in range(j%3,n,5 if not g.compact else 4):
                a,b=contour(t+.014,.006),contour(t+.026,.006)
                g.mesh([a[k],a[(k+1)%n],b[(k+1)%n],b[k]],[(0,1,2,3)],PANE)
    roof=contour(1,.01)
    g.mesh(roof,[tuple(range(n))],'#bbebf6:glass')
    g.cyl((.071,3.566,0),.249,.052,SLATE,24)
    g.cyl((.071,3.608,0),.221,.034,'#b6f9fa:glass',24)


def finance_center(g):
    # Splayed sides form the trapezoidal opening above the observation deck.
    x,z=1.036,.026
    def panel(y0,y1,x0,x1,w0,w1,d0,d1,color):
        rings=[[(x+cx+a*w,y,z+b*d) for a,b in ((-1,1),(1,1),(1,-1),(-1,-1))]
               for y,cx,w,d in [(y0,x0,w0,d0),(y1,x1,w1,d1)]]
        g.mesh(rings[0]+rings[1],[(i,(i+1)%4,4+(i+1)%4,i+4) for i in range(4)]+[(3,2,1,0),(4,5,6,7)],color)
    panel(.035,2.48,0,0,.445,.326,.368,.144,'#3975bc:glass')
    for s in (-1,1):
        panel(2.48,3.006,s*.22,s*.298,.107,.044,.145,.115,'#487ec4:glass')
        for side in (-1,1):
            g.beam((x+s*.445,.08,z+side*.368),(x+s*.325,2.48,z+side*.144),.024,'#a4daee:glass')
            g.beam((x+s*.325,2.48,z+side*.144),(x+s*.34,3.02,z+side*.117),.022,IVORY)
        for j in range(1,17,2 if g.compact else 1):
            t=j/17
            g.box((x,2.48*t,z+s*(.369-.224*t)),(.84-.24*t,.023,.019),
                  '#a8d8fb:glass' if j%3 else SLATE)
            if not g.compact:
                for k in [-1,0,1]:
                    if (j*5+k)%7<2:
                        g.box((x+.187*k,2.48*t+.042,z+s*(.37-.224*t)),(.099,.038,.014),PANE)
    panel(2.996,3.093,0,0,.345,.355,.127,.121,'#b4e9fa:glass')
    g.box((x,2.485,z),(.632,.042,.305),'#bbebff:glass',.011)


def jin_mao(g):
    x,z=-.902,-.445
    y=.08
    for i in range(9):
        r=.428-i*.031
        h=[.552,.409,.313,.245,.199,.162,.141,.13,.119][i]
        g.cyl((x,y+h/2,z),r,h,'#537ba3:glass',8,yaw=pi/8)
        for j in range(8):
            a=j*pi/4+pi/8
            g.box((x+sin(a)*r,y+h*.55,z+cos(a)*r),(.039,h*1.12,.047),IVORY,.011,a)
        g.cyl((x,y+h,z),r+.018,.046,'#fae6c0:stone',8,yaw=pi/8)
        g.cyl((x,y+h-.056,z),r+.004,.028,PANE,8,yaw=pi/8)
        y+=h
    g.cyl((x,y+.098,z),.169,.212,SLATE,8,top=.042)
    g.cyl((x,y+.311,z),.026,.275,GOLD,8)
    g.ball((x,y+.452,z),(.048,)*3,'#ff7464:lamp',9)


def skyline(g):
    g.box((.077,.053,-.156),(2.937,.106,1.52),STONE,.102)
    shanghai_tower(g)
    finance_center(g)
    jin_mao(g)
    for x,z,r,h in [(-.626,.227,.212,1.04),(.82,.651,.239,.79),(1.35,.625,.17,1.195)]:
        g.cyl((x,h/2,z),r,h,'#448b9a:glass',16)
        for i in range(1,6):
            g.cyl((x,i*h/5,z),r+.012,.042,'#b3edeb:glass' if i<5 else IVORY,16)
        g.cyl((x,h+.057,z),r*.79,.074,TEAL,16)


def neighborhood(g,model):
    g.box((0,.046,0),(.978,.094,.823),STONE,.049)
    if model=='Park':
        g.box((0,.101,0),(.906,.053,.761),'#acdb54:leaf',.029)
        tree(g,-.223,.012,.193,.62,0,.123)
        tree(g,.205,-.12,.165,.613,2,.123)
        g.cyl((.147,.155,.179),.198,.11,IVORY,20)
        g.cyl((.147,.217,.179),.169,.017,'#55d3d3:glass',20)
        g.cyl((.147,.27,.179),.031,.113,GOLD,10)
        g.ball((.147,.356,.179),(.056,.08,.056),'#b3f5ff:glass',10)
        return
    house=model=='Shikumen'
    gallery=model=='Gallery'
    cafe=model=='Cafe'
    paint='#da7351:stone' if house else '#ffcc80:stone' if cafe else IVORY
    h=.712 if house or gallery else .612
    g.box((0,.077+h*.5,0),(.84,h,.639),paint,.038)
    for s in (-1,1):
        for x in [-.29,0,.29]:
            for j in range(2):
                y=.264+j*h*.47
                g.box((x,y,s*.324),(.176,.196,.026),DARK,.012)
                g.box((x,y,s*.343),(.119,.158,.018),PANE if (x>0)==bool(j) else GLASS,.009)
                if not g.compact:
                    g.box((x,y,s*.36),(.018,.171,.019),IVORY)
                    g.box((x,y-.098,s*.341),(.189,.025,.054),STONE,.009)
        for j in range(2):
            g.box((s*.422,.272+j*h*.47,0),(.021,.144,.407),GLASS)
            g.box((s*.435,.272+j*h*.47,0),(.013,.166,.027),IVORY)
    g.box((0,.079+h,0),(.911,.059,.722),IVORY,.022)
    if house:
        # Glazed red roof tiles above a white stone portal.
        for s in (-1,1):
            points=[(x,y,z*s) for x in [-.464,.464] for y,z in [(.823,.387),(1.024,0),(.813,0)]]
            faces=[(0,3,4,1),(1,4,5,2),(0,1,2),(3,5,4)]
            g.mesh(points,faces if s>0 else [tuple(reversed(f)) for f in faces],'#c95137:tile')
            for j in range(9):
                x=-.44+j*.11
                g.beam((x,.826,.389*s),(x,1.029,0),.015,'#ee7543:tile',6)
            g.box((s*.118,.27,.354),(.046,.373,.063),IVORY,.011)
        g.box((0,.456,.364),(.337,.076,.097),IVORY,.019)
        g.box((0,.233,.354),(.181,.278,.033),'#503541:wood',.015)
    elif gallery:
        for i in range(4):
            g.cyl((-.325+i*.215,.428,.369),.038,.635,STONE,10)
        g.cyl((0,.874,0),.367,.158,TEAL,20)
        g.cyl((0,.951,0),.39,.059,GOLD,20)
        g.ball((0,.979,0),(.332,.154,.332),'#5bc6bb:glass',20)
    elif cafe:
        for j in range(9):
            g.box(((j-4)*.102,.448,.384),(.104,.079,.181),'#e84c38:lamp' if j%2 else IVORY,.014)
        g.box((0,.773,0),(.841,.11,.644),'#da554a:tile',.049)
        g.cyl((0,.857,0),.205,.082,IVORY,16)
    else:
        g.box((0,.755,0),(.859,.13,.661),TEAL,.048)
        g.box((0,.838,0),(.583,.124,.534),IVORY,.043)
        g.box((0,.919,0),(.455,.071,.391),GLASS,.023)
        g.box((0,.438,.361),(.875,.095,.151),TEAL,.024)
