"""A cutaway Huangpu river, tree-lined quays and a sandstone island rim."""
from math import atan, cos, sin, sqrt
from random import Random
from kit import TAU
from terrain import tree, turned

RX, RZ = 4.85, 4.38
PAVING = '#ffe3b4:stone'
EDGE = '#fff0d4:stone'
BRASS = '#ffaa40:gold'
GREEN = '#91ce4b:leaf'


def center(x):
    return .22-.67*sin(.82*x)


def width(x):
    return .94+.14*cos(.85*x)


def riverpoint(x,side,offset=0):
    return center(x)+side*(width(x)+offset)


def section(g, fn, color, start=-RX, end=RX, steps=144):
    # Run every surface through the same x samples so the jagged cut ends meet the rim.
    coords = []
    for j in range(steps+1):
        x=start+(end-start)*j/steps
        coords.extend((x,y,z) for y,z in fn(x))
    faces=[]
    for i in range(0,len(coords)-2,2):
        # At the two cut ends a bank tapers to zero. Do not export degenerate quads.
        face=[i]
        if coords[i]!=coords[i+1]: face.append(i+1)
        face.append(i+3)
        if coords[i+2]!=coords[i+3]: face.append(i+2)
        if len(face)>2: faces.append(tuple(face))
    g.mesh(coords,faces,color)


def cap(x):
    return RZ*sqrt(max(0,1-(x/RX)**2))


def edge(x,side):
    return max(-cap(x),min(cap(x),riverpoint(x,side)))


def water(g):
    section(g,lambda x: [(.218,edge(x,s)) for s in (-1,1)],'#1a9ac3')


def land(g):
    g.lawn_y=.31
    def rim(t,s,y):
        k=max(0,min(1,-y*1.13))
        r=s+k*(.017*cos(36*t+.7*sin(7*t))-.002*cos(72*t))
        return (RX*r*sin(t),y,RZ*r*cos(t))
    turned(g,rim,[(.81,-1.14),(.875,-1.09),(.94,-.92),(.992,-.45),(1,-.14),(.996,.01),(.986,.06)],
           [c+':stone' for c in ['#a7553c','#de8959','#ecaf7d','#ffdfac','#fff0c5','#f0b479','#cb905b']],120 if g.compact else 220)
    turned(g,rim,[(.985,.049),(1,.115),(1,.171),(.995,.201)],
           [c+':leaf' for c in ['#548d3c','#73b438','#8cc938','#a7dc4e']],144)
    for s in (-1,1):
        def ground(x):
            shore,limit=edge(x,s),s*cap(x)
            return [(.31,z) for z in sorted([shore,limit])]
        section(g,ground,GREEN)
        def embankment(x):
            z=edge(x,s)
            return [(.199,z),(.31,z)][::s]
        section(g,embankment,'#be9273:stone')
        # The circular lawn ends abruptly at the blue porcelain inlay of each river mouth.
        def wall(x):
            z=s*cap(x)
            blue=s*z < s*riverpoint(x,s)
            return [(.31,z),(.196,z)][::s] if not blue else [(.196,z)]*2
        section(g,wall,'#9bd545:leaf')
        def lip(x):
            z=s*cap(x)
            return [(.218,z),(-.06,z)][::s] if s*z <= s*riverpoint(x,s) else [(.196,z)]*2
        section(g,lip,'#37b9cf:glass')
        for lo,hi,y,color in [(0,.08,.339,EDGE),(.08,.36,.323,PAVING),(.36,.405,.32,'#d5996b:stone')]:
            def strip(x):
                return [(y,max(-cap(x),min(cap(x),riverpoint(x,s,j)))) for j in (lo,hi)[::s]]
            section(g,strip,color)
        for i in range(37):
            x=-4.32+i*.24
            z=riverpoint(x,s,.043)
            if abs(z)>cap(x)-.13 or (s==1 and abs(x+1.86)<.53): continue
            yaw=atan(.55*cos(.82*x)+s*.119*sin(.85*x))
            g.box((x,.302,z),(.225/cos(yaw),.107,.106),EDGE,.018,yaw)
            if i%4==0:
                g.cyl((x,.394,z),.047,.119,'#26596c:lacquer',8)
                g.cyl((x,.46,z),.062,.029,BRASS,8)
            if i%8==2:
                z=riverpoint(x,s,.18)
                g.cyl((x,.55,z),.024,.46,'#2d475a:lacquer',8)
                g.cyl((x,.376,z),.058,.103,'#34495b:tile',8)
                g.ball((x,.79,z),(.088,.096,.088),'#ffe198:window',12)
                g.cyl((x,.713,z),.067,.05,BRASS,8,top=.08)
            if not g.compact:
                g.box((x,.324,riverpoint(x,s,.215)),(.012,.004,.25),'#daab8d:stone',0,yaw)
    # Edge planting is broken by the two cut ends of the river.
    rng=Random(1212)
    for i in range(108):
        t=TAU*i/108
        x,z=RX*.97*sin(t),RZ*.97*cos(t)
        if abs(z-center(x)) < width(x)+.16: continue
        k=rng.uniform(.115,.216)
        g.ball((x,.301,z),(k*1.19,k*.8,k*1.08),rng.choice(['#5ab754:leaf','#b0dc3d:leaf','#68b83b:leaf']),9)
        if i%5==0:
            for j in range(4):
                g.ball((1.025*x+.047*sin(2*j),.216-.05*j,1.024*z+.041*cos(j)),(.08,.079,.073),'#75b938:leaf',8)
        if i%3==0 and not g.compact:
            for j in range(4):
                g.ball((x+.097*sin(2*j),.32+k*.78,z+.101*cos(2*j)),(.048,)*3,
                       '#ffa39a:leaf' if i%2 else '#ffdc50:leaf',7)
    boulevard(g)


def boulevard(g):
    # Two short broad avenues around the blocks.
    for side in (1,-1):
        for i in range(31):
            t=(i-15)*.067
            x=4.22*sin(t)
            z=side*3.86*cos(t)
            if abs(z-center(x))<width(x)+.24: continue
            g.box((x,.309,z),(.293,.025,.39),'#8796a7:stone',0,t*side)
            if i%2==0:
                g.box((x,.323,z),(.132,.006,.028),EDGE,0,t*side)
            for k in (-1,1):
                g.box((x+.22*k*sin(t),.316,z+.22*side*k*cos(t)),(.282+.02*k,.038,.078),PAVING,.014,t*side)
    for t,color in [(-.36,'#f55a46:lacquer'),(.20,'#ffc12d:lacquer'),(.59,'#37acb7:lacquer')]:
        x,z=4.22*sin(t),3.86*cos(t)
        g.box((x,.405,z),(.32,.105,.153),color,.043,t)
        g.box((x,.473,z),(.19,.079,.137),'#385474:glass',.027,t)
        g.box((x,.514,z),(.14,.022,.116),color,.017,t)
        for a in [-.101,.1]:
            for b in [-.078,.078]:
                g.ball((x+a*cos(t)+b*sin(t),.369,z+b*cos(t)-a*sin(t)),(.046,.046,.038),'#3b3948:tile',8)


def greenery(g):
    for i,(x,z,r,h,k) in enumerate([
        (-4.22,-.55,.26,.97,2),(-3.91,-1.71,.23,.93,1),(-3.37,-2.23,.25,1.06,4),
        (-2.09,-3.14,.27,1.04,0),(-1.54,-3.54,.26,.9,2),(-.65,-3.79,.24,.84,4),
        (.01,-3.96,.22,.72,1),(2.73,-2.93,.23,.86,0),(3.35,-2.42,.27,.96,4),
        (4.06,-1.37,.26,.72,1),(4.21,.46,.23,.74,4),(3.97,1.21,.24,.92,0),
        (2.81,2.35,.20,.74,2),(1.48,3.29,.18,.74,0),(.7,3.34,.19,.66,1),
        (-1.42,3.39,.23,.67,2),(-1.87,3.12,.19,.64,1),(-3.27,2.15,.22,.69,4),
        (-3.69,1.8,.17,.55,0),(-2.38,-.48,.18,.61,0),(-.64,-.82,.19,.61,2),
        (2.8,-1.87,.19,.78,1),(2.52,.89,.16,.59,2),(-1.38,2.33,.17,.51,0),
        (-2.14,-1.8,.18,.7,1),(-.74,-2.13,.19,.76,4),(-3.14,-.42,.16,.53,2),
    ]):
        tree(g,x,z,r,h,k,.31)
        for j in range(3):
            g.ball((x+.17*sin(2*j+i),.371,z+.168*cos(2*j+i)),(.12,.126,.12),
                   ['#52a846:leaf','#7ac246:leaf','#bbdd47:leaf'][j],8)


def pier(g):
    g.box((0,-.024,-.137),(.934,.126,.537),'#995439:wood',.033)
    for j in range(10):
        g.box((j*.092-.414,.053,-.149),(.086,.033,.552),'#e99e58:wood',.008)
    for x in (-.426,.426):
        for z in (-.395,.096):
            g.cyl((x,.023,z),.049,.357,'#663e37:wood',9)
            g.cyl((x,.203,z),.057,.046,EDGE,9)
    for x in [-.32,.32]:
        for z in [-.272,.042]:
            g.cyl((x,.24,z),.023,.36,'#285875:tile',8)
    g.box((0,.411,-.112),(.778,.068,.435),'#fff0cf:stone',.026)
    g.box((0,.469,-.112),(.699,.056,.395),'#278d9a:lacquer',.038)
    g.box((0,.361,.064),(.39,.082,.05),'#ffcf65:window',.012)
