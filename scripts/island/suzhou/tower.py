"""Seven stepped brick storeys with a gentle lean, lantern windows and octagonal tile courses."""
from math import sin,cos,pi
from kit import TAU

GOLD='#d5a24b:gold'
TILE='#344f58:tile'
EAVE='#536468:tile'
OCHRE='#e6ba82:stone'
BONE='#f2d9ae:stone'
DEEP='#7f4f36:wood'
LAMP='#ffb75c:window'


def tower(g):
    for y,h,r,top,c in [(.061,.122,.97,.927,'#b4a083:stone'),(.147,.061,.913,.883,BONE),(.194,.053,.839,.816,DEEP)]:
        g.cyl((0,y,0),r,h,c,8,top=top,yaw=pi/8)
    start=len(g.verts)
    base=.214
    for j in range(7):
        unit=1-.055*j
        r=.782*unit
        h=.501*unit
        g.cyl((0,base+h*.408,0),r,.829*h,OCHRE if j%2 else '#e6ab76:stone',8,top=.949*r,yaw=pi/8)
        # Recessed arched windows follow each face and light up at dusk.
        for i in range(8):
            a=i*pi/4
            def p(x,y,z):
                return (x*cos(a)+z*sin(a),base+y,z*cos(a)-x*sin(a))
            for s in [-1,1]:
                g.box(p(s*.252*unit,h*.414,.89*r),(.055*unit,.82*h,.066*unit),BONE,.012,a)
            for w,d,z,color in [(.122,.279,.927,DEEP),(.078,.206,.938,LAMP if (i+j)%3 else '#714335:wood')]:
                k=9 if not g.compact else 5
                x,z=w*unit,r*z
                pts=[p(-x,h*.124,z),p(x,h*.124,z)]
                pts.extend(p(x*cos(q*pi/k),d*unit+x*sin(q*pi/k),z) for q in range(k+1))
                g.mesh(pts,[tuple(range(len(pts)))],color)
            if not g.compact:
                g.box(p(0,.288*unit,.941*r),(.018,.174*unit,.02),DEEP,.003,a)
                for k in [-2,-1,0,1,2]:
                    g.box(p(k*.104*unit,h*.735,.921*r),(.063*unit,.079*unit,.127*unit),DEEP,.004,a)
        for dy,r1,r2,thick,col in [(.044,1.019,1.038,.085,BONE),(.795,1.009,1.094,.091,DEEP),
                                   (.867,1.093,1.132,.072,BONE),(.941,1.16,1.154,.077,TILE),
                                   (1.012,1.154,.925,.094,EAVE),(1.077,.976,.951,.055,DEEP)]:
            g.cyl((0,base+h*dy,0),r*r1,h*thick,col,8,top=r*r2,yaw=pi/8)
        for k in range(8):
            a=k*pi/4+pi/8
            g.beam((r*.898*sin(a),base+h*1.06,r*.898*cos(a)),
                   (r*1.184*sin(a),base+h,r*1.184*cos(a)),.022,TILE,7)
            g.beam((r*1.114*sin(a),base+h*.975,r*1.114*cos(a)),
                   (r*1.189*sin(a),base+h*1.057,r*1.189*cos(a)),.023,EAVE,7)
            if not g.compact and j%2==0:
                g.ball((r*1.116*sin(a),base+h*.852,r*1.116*cos(a)),(.037,.046,.037),GOLD,8)
        base+=1.084*h
    g.cyl((0,base+.048,0),.419,.107,BONE,8,top=.411,yaw=pi/8)
    g.cyl((0,base+.113,0),.451,.047,TILE,8,yaw=pi/8)
    # A shallow octagonal cap and recessed masonry crown.
    g.cyl((0,base+.173,0),.444,.079,EAVE,8,top=.292,yaw=pi/8)
    g.cyl((0,base+.238,0),.275,.062,BONE,8,top=.268,yaw=pi/8)
    g.cyl((0,base+.276,0),.231,.031,TILE,8,yaw=pi/8)
    g.cyl((0,base+.294,0),.168,.025,'#9a8064:stone',8,yaw=pi/8)
    for k in range(8):
        a=k*pi/4+pi/8
        g.beam((.275*sin(a),base+.205,.275*cos(a)),(.442*sin(a),base+.152,.442*cos(a)),.022,TILE,7)
    for i in range(start,len(g.verts)):
        x,z,y=g.verts[i]
        g.verts[i]=(x-.057*(y-.215),z,y)
