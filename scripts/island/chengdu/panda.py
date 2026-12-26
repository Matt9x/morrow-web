"""Seated panda holding a fresh bamboo shoot. The eye layer has its own blink pivot."""
from math import cos, sin, pi
from mathutils import Euler, Vector
from kit import TAU

FUR='#fff7e5:stone'
MILK='#fffceb:porcelain'
INK='#222638:stone'
SOFT='#343748:stone'
NOSE='#231f2e:lacquer'
BEAN='#965f62:stone'


def oval(g,p,size,c,n=16,angles=(0,0,0)):
    # Preserve the round silhouette and tiny catchlights in the compact kit.
    if g.compact:
        n=max(7,int(n*.61))
    m=max(4,n//2)
    a,b,d=size
    rot=Euler(angles,'ZYX').to_matrix()
    def point(x,y,z):
        return tuple(Vector(p)+rot@Vector((x*a,y*b,z*d)))
    v=[point(0,-1,0)]
    for j in range(1,m):
        t=pi*j/m
        v.extend(point(sin(t)*sin(i*TAU/n),-cos(t),sin(t)*cos(i*TAU/n)) for i in range(n))
    v.append(point(0,1,0))
    faces=[]
    for i in range(n):
        k,q=i+1,1+(i+1)%n
        faces.append((0,q,k))
        for _ in range(m-2):
            faces.append((k,q,q+n,k+n))
            k,q=k+n,q+n
        faces.append((k,q,len(v)-1))
    g.mesh(v,faces,c,True)


def face(g,pitch):
    # Facial features are built in a plane gently tipped towards the visitor.
    start=len(g.verts)
    oval(g,(0,0,0),(1.047,.876,.853),FUR,36)
    for s in [-1,1]:
        oval(g,(s*.736,.614,-.059),(.331,.352,.257),INK,22,(0,s*.29,-s*.19))
        oval(g,(s*.753,.638,.126),(.198,.199,.069),SOFT,16,(0,s*.32,0))
        oval(g,(s*.451,.016,.753),(.237,.344,.092),INK,24,(.018,s*.39,s*.51))
        oval(g,(s*.623,-.219,.629),(.117,.047,.043),'#f6aa94:stone',14,(.13,s*.53,s*.08))
    oval(g,(0,-.177,.792),(.351,.224,.144),MILK,22)
    oval(g,(0,-.077,.93),(.125,.077,.062),NOSE,18)
    oval(g,(0,-.115,.923),(.075,.063,.059),NOSE,16)
    oval(g,(-.041,-.047,.981),(.029,.012,.009),'#b29d97:stone',10)
    g.beam((0,-.129,.941),(0,-.213,.938),.015,NOSE,6)
    for s in [-1,1]:
        points=[(0,-.212,.936),(.037*s,-.25,.928),(.094*s,-.256,.918),(.148*s,-.222,.91)]
        for a,b in zip(points,points[1:]):
            g.beam(a,b,.017,NOSE,7)
    for i in range(start,len(g.verts)):
        x,nz,y=g.verts[i]
        z=-nz
        g.verts[i]=(x,-(.08+sin(pitch)*y+cos(pitch)*z),2.025+y*cos(pitch)-z*sin(pitch))


def eyes(g):
    for s in [-1,1]:
        # Sleeved by the dark patches, this mesh can compress without exposing white fur.
        oval(g,(s*.408,0,-.014),(.117,.141,.067),'#996139:wood',18,(0,s*.315,0))
        oval(g,(s*.405,.009,.014),(.107,.122,.06),'#141421:lacquer',18,(0,s*.315,0))
        oval(g,(s*.405-.03,.054,.072),(.043,.045,.018),'#ffffff:porcelain',12)
        oval(g,(s*.405+.043,-.03,.071),(.019,.021,.011),'#d4efff:porcelain',9)


def panda(g,plan):
    oval(g,(0,.78,-.099),(.827,.806,.695),FUR,28)
    oval(g,(0,1.238,-.047),(.813,.414,.655),INK,24)
    oval(g,(0,.759,.268),(.665,.651,.446),FUR,24)
    oval(g,(0,.427,-.759),(.209,.192,.149),MILK,12)
    for s in [-1,1]:
        # Splayed haunches and pads face slightly up, with toes following the paw arc.
        oval(g,(s*.596,.349,.301),(.423,.337,.465),INK,20,(-.19,s*.13,s*.12))
        oval(g,(s*.646,.365,.657),(.337,.379,.213),SOFT,18,(-.37,s*.09,-s*.21))
        oval(g,(s*.647,.37,.855),(.156,.119,.028),BEAN,14,(-.31,s*.10,0))
        for j in [-1,0,1]:
            oval(g,(s*.647+j*.129,.561-.041*abs(j),.815),(.05,.059,.032),BEAN,10,(-.43,0,j*-.29))
        oval(g,(s*.681,1.057,.278),(.26,.457,.281),INK,20,(.44,s*.32,s*.31))
        oval(g,(s*.561,.946,.561),(.236,.229,.346),INK,18,(-.235,-s*.69,0))
    # The cane passes between the forepaws with a small leafy fork at its far end.
    def cane(t):
        return (-.916+1.833*t,.81+.443*t,.745+.038*sin(t*pi))
    for i in range(5):
        g.beam(cane(i/5),cane((i+1)/5),.051,'#86c73d:leaf',10)
        g.beam(cane(i/5),cane(i/5+.017),.06,'#4d9334:leaf',10)
    g.beam(cane(1),cane(1.013),.053,'#dded79:leaf',10)
    for p,angle,r in [((1.04,1.346,.744),-.82,.204),((1.061,1.228,.746),-1.90,.195),
                      ((.904,1.425,.742),.14,.186)]:
        oval(g,p,(.064,r,.024),'#60ac39:leaf',10,(.1,0,angle))
    for s in [-1,1]:
        oval(g,(s*.459,1.024+s*.107,.725),(.187,.157,.126),INK,16)
    face(g,plan['eyes']['pitch'])
