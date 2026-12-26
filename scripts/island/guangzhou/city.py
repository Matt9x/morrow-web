"""Pearl River skyline, the curved Haixin footbridge, and Lingnan infill."""
from math import pi,cos,sin
from kit import TAU
from terrain import tree

CREAM='#fff1d6:porcelain'
LIMESTONE='#f3c990:stone'
BLUE='#308bab:glass'
SLATE='#28536a:tile'
MINT='#3aa89f:lacquer'
GOLD='#daa04c:gold'
RED='#ce4930:lacquer'
LIT='#ffcf73:window'


def skyline(g):
    # Rounded triangular glass tower and an ascending stepped neighbor.
    for x,z,h,w,d in [(-.89,-3.074,2.548,.628,.51),(.05,-3.256,2.99,.706,.588),
                      (.892,-2.923,1.79,.498,.476),(-1.686,-2.851,1.623,.451,.432)]:
        if x==-.89:
            n=15 if g.compact else 30
            def ring(t,k=1):
                def point(a):
                    r=.383*k*(1-.162*t+.105*cos(3*a))
                    return (x+r*sin(a),.31+t*h,z+r*cos(a))
                return [point(TAU*i/n) for i in range(n)]
            faces=[(i,(i+1)%n,n+(i+1)%n,n+i) for i in range(n)]
            g.mesh(ring(0)+ring(1),faces,'#246989:glass',True)
            g.mesh(ring(1),[tuple(range(n))],SLATE)
            for j in range(16):
                t=j/16
                g.mesh(ring(t,1.016)+ring(t+.012,1.016),faces,
                       '#a1e2ed:glass' if j%5 else CREAM,True)
            for j in range(3):
                i=j*n//3
                g.beam(ring(0)[i],ring(1)[i],.021,'#a3e7e6:glass',7)
                if not g.compact:
                    for k in range(3):
                        a=ring(k/3,1.022)
                        b=ring((k+1)/3,1.022)
                        g.beam(a[i],b[(i+5)%n],.012,'#a3cfda:glass',5)
                        g.beam(a[(i+5)%n],b[i],.012,'#a3cfda:glass',5)
            continue
        for j in range(3):
            t=[0,.59,.84,1][j]
            u=[0,.59,.84,1][j+1]
            width=w*(1-.153*j)
            depth=d*(1-.088*j)
            cx=x-.043*j
            g.box((cx,.31+h*(t+u)/2,z),(width,h*(u-t),depth),'#508cae:glass',.035)
            for s in [-1,1]:
                g.box((cx+width*s*.465,.31+h*(t+u)/2,z),(.039,h*(u-t),depth+.019),CREAM,.011)
            g.box((cx,.31+u*h,z),(width+.008,.049,depth+.014),'#b8def2:glass',.019)
            floors=max(2,round(h*(u-t)*6))
            for f in range(floors):
                y=.31+h*(t+(u-t)*(f+.35)/floors)
                g.box((cx,y,z),(width+.011,.026,depth+.023),'#99cad6:glass')
                if (j+f)%3==1:
                    for s in [-1,1]:
                        g.box((cx+width*.16*s,y+.043,z+depth*.51),(.115,.043,.018),LIT)
    g.box((-.435,.361,-3.07),(3.37,.107,.904),LIMESTONE,.051)


def haixin(g):
    # A single leaning bow supports the curving pedestrian deck.
    def center(t):
        return -.145*sin(t*pi),.096+.258*sin(t*pi),(t-.5)*2.563
    def bow(t):
        x,y,z=center(t)
        return x+.155+.162*sin(pi*t),y+.796*sin(pi*t),z
    n=14 if g.compact else 28
    for j in range(n):
        t,u=j/n,(j+1)/n
        a,b=center(t),center(u)
        g.beam(bow(t),bow(u),.052,CREAM,8)
        for side in [-1,1]:
            def p(point,h,delta):
                return (point[0]+side*delta,point[1]+h,point[2])
            g.beam(p(a,0,.158),p(b,0,.158),.036,LIMESTONE,6)
            g.beam(p(a,.126,.173),p(b,.126,.173),.017,CREAM,6)
            if j%2==0:
                g.beam(p(a,0,.163),p(a,.129,.173),.016,GOLD,6)
        if j%2==1:
            g.beam((a[0]+.147,a[1],a[2]),bow(t),.013,CREAM,6)
        x,y,z=a
        xx,yy,zz=b
        vertices=[(ax+dx,ay,az) for ax,ay,az in (a,b) for dx in (-.169,.169)]
        g.mesh(vertices,[(0,2,3,1)],'#f2b370:wood')
        g.mesh([(vx,vy-.032,vz) for vx,vy,vz in vertices],[(1,3,2,0)],CREAM)
        if j%4==1: g.ball((x-.166,y+.137,z),(.038,.036,.039),LIT,8)
    for i in [-1,1]:
        g.box((0,.042,1.242*i),(.426,.109,.276),CREAM,.035)
        g.cyl((0,.013,i*.966),.116,.317,LIMESTONE,12)


def building(g,model):
    g.box((0,.037,0),(.799,.074,.62),LIMESTONE,.031)
    if model=='Banyan':
        g.cyl((0,.09,0),.305,.057,'#92cc50:leaf',14)
        tree(g,-.079,-.021,.238,.695,0,.106)
        g.box((.113,.165,.191),(.31,.102,.125),'#b06032:wood',.013)
        return
    if model=='Museum':
        g.box((0,.196,0),(.625,.267,.54),SLATE,.03)
        g.box((0,.513,0),(.779,.482,.61),'#d75d3b:stone',.043)
        for i in range(3):
            for j in range(4):
                if (i+j)%3!=0:
                    g.box(((j-1.5)*.166,.364+.139*i,.304),(.115,.079,.015),LIT if i==j else SLATE)
        g.box((0,.771,0),(.625,.053,.469),RED,.017)
        return
    cafe=model=='DimSum'
    g.box((0,.34,0),(.678,.534,.477),('#f5aa53:stone' if cafe else '#86b3b5:stone'),.026)
    for s in [-1,1]:
        for k in range(3):
            x=(k-1)*.201
            g.box((x,.361,s*.247),(.154,.344,.041),CREAM,.017)
            g.box((x,.364,s*.267),(.123,.293,.021),LIT if k!=1 else BLUE,.012)
            g.box((x,.392,s*.281),(.133,.023,.029),SLATE)
            g.box((x,.322,s*.283),(.012,.191,.018),SLATE)
        g.box((s*.335,.335,0),(.03,.239,.304),BLUE,.012)
    if cafe:
        for j in range(7):
            g.box(((j-3)*.1,.493,.305),(.098,.074,.148),CREAM if j%2 else RED,.012)
    for j in range(5):
        g.box((0,.604+.05*j,0),(.78-.017*j,.064,.636-.131*j),SLATE if j%2 else '#416276:tile',.014)
    for s in [-1,1]:
        g.box((s*.324,.764,0),(.074,.143,.36),CREAM,.014)
        g.box((s*.324,.846,0),(.104,.039,.365),SLATE,.012)
        g.ball((s*.309,.472,.304),(.055,.079,.055),'#f64a26:lamp',9)
