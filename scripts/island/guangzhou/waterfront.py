"""A green river island with a broad sweep of double rail and the Haizhu promenade."""
from math import cos, sin, pi, atan
from random import Random
from kit import TAU
from terrain import tree, turned
from shanghai.riverfront import section, cap, RX, RZ
from .city import CREAM, LIMESTONE, SLATE, MINT, LIT, GOLD
from .tram import tram


def center(x):
    return .55-.045*x*x+.15*sin(.82*x)


def bank(x,side,extra=0):
    return max(-cap(x),min(cap(x),center(x)+side*(.89+extra)))


def water(g):
    section(g,lambda x:[(.218,bank(x,s)) for s in [-1,1]],'#2fbeca')


def position(track,t,offset=0):
    r=track['radius']+offset
    return r*sin(t),track['centerZ']+r*cos(t)


def streetcar(g,track):
    tram(g)
    # The three rigid cars sit on tangent frames. Transform Kit's stored X,-Z,Y coordinates.
    for i,(x,minus_z,y) in enumerate(g.verts):
        pivot=.62 if x>.31 else -.62 if x<-.31 else 0
        angle=pivot/track['radius']
        a,b=position(track,angle)
        px=a+(x-pivot)*cos(angle)-minus_z*sin(angle)
        pz=b-(track['radius']+track['centerZ'])-(x-pivot)*sin(angle)-minus_z*cos(angle)
        g.verts[i]=(px,-pz,y-.026)


def rails(g,track):
    n=58 if g.compact else 98
    extent=track['limit']
    def point(i,offset,y):
        t=(2*i/n-1)*extent
        x,z=position(track,t,offset)
        return (x,y,z)
    def strip(r1,r2,y1,y2,col):
        coords=[point(i,r,y) for i in range(n+1) for r,y in [(r1,y1),(r2,y2)]]
        g.mesh(coords,[(k,k+1,k+3,k+2) for k in range(0,n*2,2)],col)
    strip(-.32,.32,.32,.32,'#accb63:leaf')
    h=track['height']
    for side in [-1,1]:
        r=side*track['gauge']/2
        strip(r-.021,r+.021,h,h,'#dde4e5:porcelain')
        strip(r-.021,r-.021,.329,h,'#536879:tile')
        strip(r+.021,r+.021,h,.329,'#658296:tile')
        strip(.312*side-.021,.312*side+.021,.322,.322,LIMESTONE)
    for i in range(47):
        t=(2*i/46-1)*(extent-.004)
        x,z=position(track,t)
        g.box((x,.341,z),(.076,.036,.359),'#a27750:wood',.008,t)
    for side in [-1,1]:
        a=side*(extent-.006)
        x,z=position(track,a)
        g.box((x,.451,z),(.072,.182,.321),SLATE,.018,a)
        g.box((x,.549,z),(.079,.043,.386),'#ea5231:lacquer',.017,a)


def stop(g):
    g.box((0,.048,0),(1.269,.096,.375),LIMESTONE,.031)
    g.box((0,.099,0),(1.26,.012,.339),CREAM,.01)
    for x in [-.503,.503]:
        g.cyl((x,.364,-.095),.026,.554,SLATE,10)
        g.box((x,.504,-.077),(.072,.16,.065),GOLD,.014)
    g.box((0,.294,-.134),(1.015,.269,.025),'#58bab8:glass',.018)
    g.box((0,.204,-.034),(.716,.057,.137),'#e58044:wood',.018)
    g.box((0,.576,.012),(1.271,.061,.39),CREAM,.02)
    g.box((0,.638,.012),(1.319,.085,.431),MINT,.037)
    g.box((0,.688,.012),(1.206,.029,.361),'#5bd1c0:glass',.023)
    g.box((0,.537,.157),(.497,.106,.041),SLATE,.013)
    for j in range(4):
        g.box((.109*(j-1.5),.536,.184),(.072,.049,.018),LIT,.009)
    for x in [-.34,.34]:
        g.box((x,.127,.16),(.437,.017,.034),GOLD)


def land(g,plan):
    rng=Random(1709)
    g.lawn_y=.31
    def rim(t,r,y):
        q=r+min(1,max(0,-y))*.018*cos(32*t+.39*sin(t*7))
        return RX*q*sin(t),y,RZ*q*cos(t)
    turned(g,rim,[(.785,-1.143),(.841,-1.098),(.92,-.952),(.96,-.764),(.991,-.486),
                  (1,-.19),(.995,-.079),(.986,.012),(.998,.128),(.996,.198)],
           [c+':stone' for c in ['#ac624c','#d7875f','#eeac77','#f6bf86','#ffdaab',
                                 '#ffebc8','#f9d49b','#e5b171','#b27c44','#b48b4b']],112 if g.compact else 192)
    for s in (-1,1):
        section(g,lambda x:[(.31,z) for z in sorted([bank(x,s),s*cap(x)])],'#97d23e:leaf')
        section(g,lambda x:[(.165,bank(x,s)),(.338,bank(x,s))][::s],LIMESTONE)
        def wall(x):
            z=s*cap(x)
            return [(.215 if abs(z-center(x))<.89 else .31,z),(.136,z)][::s]
        section(g,wall,'#70b73e:leaf')
        for a,b,y,c in [(0,.107,.328,'#f3b980:stone'),(.107,.318,.319,'#ffe3b5:stone'),(.318,.349,.321,'#f0ad75:stone')]:
            section(g,lambda x:[(y,bank(x,s,k)) for k in (a,b)[::s]],c)
        for i in range(37):
            x=-4.35+.242*i
            z=bank(x,s,.062)
            if abs(z)>cap(x)-.124 or abs(x-(3.03-s*.353))<.34: continue
            angle=atan(.09*x-.123*cos(.82*x))
            g.box((x,.315,z),(.231/cos(angle),.094,.116),CREAM,.018,angle)
            if i%3==0:
                g.cyl((x,.419,z),.038,.139,SLATE,8)
                g.cyl((x,.491,z),.049,.029,GOLD,8)
            if i%7==1:
                g.cyl((x,.567,z),.021,.48,SLATE,9)
                g.cyl((x,.419,z),.049,.113,SLATE,8)
                g.ball((x,.856,z),(.081,.096,.081),LIT,10)
                g.cyl((x,.956,z),.093,.049,MINT,9,top=.021)
            if not g.compact:
                g.box((x,.321,bank(x,s,.218)),(.012,.007,.218),'#dcad85:stone',0,angle)
    # A tiled promenade turns from the bridge around the base of the tower.
    for i in range(31):
        a=-.44+.121*i
        x,z=1.506+1.184*cos(a),-1.154-1.161*sin(a)
        g.box((x,.311,z),(.281,.038,.129),CREAM if i%3 else LIMESTONE,.016,a)
        if i%3==0 and a<2.58:
            g.ball((1.506+1.366*cos(a),.397,-1.154-1.34*sin(a)),(.129,.107,.124),
                   '#50af51:leaf' if i%2 else '#98c63b:leaf',8)
    # The crimson verge is scattered with fallen kapok, not a separate texture.
    for i in range(112):
        t=TAU*i/112
        x,z=RX*.965*sin(t),RZ*.965*cos(t)
        if abs(z-center(x))<1 or abs((x*x+(z+8.42)**2)**.5-10.85)<.37: continue
        k=rng.uniform(.134,.233)
        g.ball((x,.32,z),(k,k*.7,k*1.01),rng.choice([
            '#64b531:leaf','#87c531:leaf','#abd83d:leaf','#42a650:leaf']),8)
        if i%6==0:
            for j in range(4):
                g.ball((x*1.032+.05*sin(j*2),.23-.059*j,z*1.031+.05*cos(j*2)),(.09,.092,.079),'#65ad35:leaf',7)
        if i%3==0:
            for j in range(3 if not g.compact else 1):
                g.ball((x+.111*sin(2*j),.314+.68*k,z+.105*cos(2*j)),(.053,.046,.05),
                       ['#ff692e:leaf','#ffb335:leaf','#ff5539:leaf'][j],7)
    for p in plan['trees']:
        x,z=p['x'],p['z']
        g.cyl((x,.327,z),.298,.066,'#b87950:stone',16)
        g.cyl((x,.365,z),.278,.031,'#66a540:leaf',16)
        for j in range(8):
            a=TAU*j/8
            g.ball((x+.221*sin(a),.383,z+.221*cos(a)),(.061,.038,.051),'#e95131:leaf',7)
    for p in plan['plots']:
        if 'model' in p:
            g.box((p['x'],.315,p['z']),(.859,.036,.706),'#ffdba2:stone',.036,p['yaw'])
    rails(g,plan['track'])


def palm(g,x,z,h,seed):
    angle=seed*1.745
    x1,z1=x+.092*sin(angle),z+.092*cos(angle)
    crown=(x1,.31+h,z1)
    g.beam((x,.31,z),crown,.062,'#925437:wood',9)
    for i in range(1,6):
        g.cyl((x+(x1-x)*i/6,.31+h*i/6,z+(z1-z)*i/6),.067,.029,'#bb8054:wood',8)
    for j in range(9):
        a=angle+j*2.39996
        span=h*(.452+.08*cos(j*3.1))
        v=[]
        for k in range(7):
            t=k/6
            w=.103*h*sin(.02+3.1*t)**.74
            dx,dz=sin(a),cos(a)
            px,pz=x1+dx*span*t,z1+dz*span*t
            y=crown[1]+h*(.218*sin(t*pi*.986)-.089*t*t+.128*t*cos(2.4*j))
            v.extend([(px-w*dz,y-.036,pz+w*dx),(px,y,pz),(px+w*dz,y-.036,pz-w*dx)])
        faces=[(3*i+k,3*i+3+k,3*i+4+k,3*i+1+k) for i in range(6) for k in (0,1)]
        g.mesh(v,faces,['#4eb34f:leaf','#27a772:leaf','#88c645:leaf'][j%3],True)
        g.mesh(v,[tuple(reversed(f)) for f in faces],'#29834f:leaf',True)
    for j in range(3):
        g.ball((x1+.081*sin(j*2),crown[1]-.042,z1+.081*cos(j*2)),(.062,.076,.062),GOLD,8)


def greenery(g):
    for i,(x,z,h) in enumerate([(-3.159,-2.472,1.051),(-2.95,-.973,.76),(-.292,-.686,.766),
               (2.427,-.706,.822),(3.841,-1.849,1.063),(1.069,-2.464,.86),
               (-1.875,3.378,.877),(.654,3.625,.631),(3.78,1.234,.635)]):
        palm(g,x,z,h,i)
    for i,(x,z,r,h,k) in enumerate([(-4.203,-1.181,.182,.626,2),(-3.143,-2.746,.189,.774,1),
            (-2.879,-2.949,.226,.82,4),(-1.677,-3.715,.257,.974,2),(-1.151,-3.912,.202,.807,0),
            (.81,-3.769,.23,.976,4),(2.186,-3.176,.245,.813,0),(3.239,-2.37,.19,.803,2),
            (4.011,-1.026,.188,.705,1),(2.25,-1.954,.174,.642,2),(.516,-1.782,.161,.611,1),
            (-.677,3.493,.163,.559,0),(1.909,3.247,.197,.717,4),(2.977,2.822,.166,.595,2),
            (-3.071,2.812,.22,.707,0),(-2.411,1.426,.139,.473,1),(2.287,1.436,.157,.558,4)]):
        tree(g,x,z,r,h,k,.31)
        for j in range(3):
            g.ball((x+.127*sin(j*2+i),.387,z+.127*cos(j*2+i)),(.112,.105,.112),
                   ['#50a94c:leaf','#a8d13c:leaf','#6cbc3e:leaf'][j],8)
