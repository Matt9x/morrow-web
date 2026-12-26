"""A traditional high springing stone arch over the narrowest part of the canal."""
from math import sin, cos, pi, sqrt

PALE='#efe7d0:stone'
SHADE='#b2b2a1:stone'
DARK='#818d84:stone'
GOLD='#c99746:gold'
GREEN='#6da654:leaf'
LIT='#ffcb72:window'


def arch(x):
    return -.066+1.01*sqrt(max(0,1-(x/1.21)**2))


def deck(x):
    return .067+1.064*max(0,cos(pi*x/3.62))**1.11


def bridge(g):
    # Keep the span hollow right through the abutments, including its soffit.
    points=[-1.81,-1.57,-1.39]+[-1.21*cos(i*pi/32) for i in range(33)]+[1.39,1.57,1.81]
    for a,b in zip(points,points[1:]):
        v=[(x,y,z) for z in [-.319,.319] for x in [a,b] for y in [arch(x),deck(x)]]
        g.mesh(v,[(0,1,3,2),(4,6,7,5),(0,2,6,4),(1,5,7,3)],SHADE)
    for x in (-1.54,1.54):
        g.box((x,-.032,0),(.562,.229,.754),DARK,.043)
    # Voussoirs. Stone wedges are laid perpendicular to the elliptical opening.
    for side in [-1,1]:
        for j in range(23):
            a,b=pi*(j+.035)/23,pi*(j+.965)/23
            size=.185 if j==11 else .133
            pts=[((1.21+r)*cos(t),-.066+(1.01+r)*sin(t),side*z)
                 for z in [.314,.359] for t in (a,b) for r in (0,size)]
            f=[(4,5,7,6),(1,0,2,3),(0,1,5,4),(2,6,7,3),(0,4,6,2),(1,3,7,5)]
            g.mesh(pts,[face[::side] for face in f],(PALE,'#d6d5c0:stone','#f1e0c1:stone')[j%3])
        for s in (-1,1):
            for i in range(4):
                x=s*(1.389+i*.087)
                g.box((x,.123,.328*side),(.078,.112,.052),DARK,.009)
            for i in range(5):
                x=s*(1.442+i*.054)
                g.ball((x,.103,.346*side),(.056,.081,.049),GREEN,8)
        # Twin rails over open stone balustrades.
        def p(x,h):
            return (x,deck(x)+h,.326*side)
        for k in range(20):
            x=-1.75+.175*k
            for h,r,c in [(.114,.026,SHADE),(.328,.038,PALE)]:
                g.beam(p(x,h),p(x+.175,h),r,c,8)
            g.beam(p(x+.088,.123),p(x+.088,.315),.021,'#d4d2b8:stone',6)
        for k in range(11):
            x=(k-5)*.35
            g.box(p(x,.211),(.077,.413,.078),PALE,.014)
            g.box(p(x,.391),(.11,.046,.113),SHADE,.014)
            g.ball(p(x,.449),(.056,.061,.056),GOLD if k%2 else PALE,9)
        for x in [-1.586,1.586]:
            g.cyl(p(x,.43),.034,.302,DARK,8)
            g.cyl(p(x,.617),.072,.133,LIT,8)
            g.cyl(p(x,.709),.121,.078,'#364b53:tile',8,top=.036)
            g.ball(p(x,.762),(.041,)*3,GOLD,8)
    # Paired steps descend to both quays.
    for i in range(-14,15):
        x=i*.125
        y=deck(max(0,abs(x)-.055))
        g.box((x,y-.024,0),(.129,.135,.658),PALE if i%3 else '#d3ceb9:stone',.014)
