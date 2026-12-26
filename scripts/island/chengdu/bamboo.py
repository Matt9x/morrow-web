"""A layered bamboo screen in world space. The browser bends the canes above their roots."""
from math import sin,cos,pi
from random import Random

CANES=['#4a8d43:leaf','#669d34:leaf','#82ab32:leaf','#389454:leaf']
LEAVES=['#197e53:leaf','#47a447:leaf','#61b733:leaf','#96cc35:leaf','#b4db3b:leaf']


def blade(g,p,a,k,lift,color):
    dx,dz=sin(a),cos(a)
    x,y,z=p
    v=[]
    for t,w in [(0,.007),(.39,.065),(.76,.045),(1,.002)]:
        px=x+k*t*dx
        pz=z+k*t*dz
        py=y+k*(t*lift+.124*sin(t*pi)-.215*t*t)
        w*=k/.361
        v.extend([(px-dz*w,py-w*.32,pz+dx*w),(px+dz*w,py+w*.32,pz-dx*w)])
    faces=[(j,j+2,j+3,j+1) for j in (0,2,4)]
    g.mesh(v,faces,color,True)
    g.mesh(v,[tuple(reversed(f)) for f in faces],color,True)


def bamboo(g,plan):
    rng=Random(322)
    for x,z,height,yaw in plan['groves']:
        for j in [0,-1,1]:
            a=yaw+j*2.23
            w=.209 if j else .019
            h=height*(1 if j==0 else rng.uniform(.63,.92))
            r=.042 if j==0 else .031
            def joint(t):
                reach=w+.152*t*t+.033*sin(t*4)
                return (x+reach*cos(a),.29+t*h,z+reach*sin(a))
            count=max(4,round(h/.412))
            for i in range(count):
                t=i/count
                g.beam(joint(t),joint(t+1/count),r*(1-.31*t),CANES[(j+1+i//4)%4],7)
                if i:
                    g.beam(joint(t-.012),joint(t+.008),r*(1.24-.21*t),'#bbd765:leaf',7)
            for i in ([-1,0,1] if g.compact else [-2,-1,0,1]):
                t=1-(1-i)*.144
                ox,oy,oz=joint(t)
                theta=a+2.18*i
                scale=min(1,h*.61)
                pt=(ox+.252*scale*sin(theta),oy+.153*scale,oz+.252*scale*cos(theta))
                g.beam((ox,oy,oz),pt,.016,'#528739:leaf',5)
                for b in ([-1,0,1] if g.compact else [-2,-1,0,1,2]):
                    angle=theta+b*.654
                    blade(g,pt,angle,scale*(.41-abs(b)*.05),.47-abs(b)*.35,LEAVES[(b+j+i)%5])
