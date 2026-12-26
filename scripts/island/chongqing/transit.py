"""Fixed transport infrastructure. Vehicles retain local pivots for the browser animation."""
from math import atan2, cos, sin, pi
from .hills import PAPER, GOLD, SLATE, STONE, LAMP

RED='#df4230:lacquer'
BONE='#f3edce:porcelain'
STEEL='#416584:tile'


def rail_point(plan,distance):
    station=plan['landmarks']['Liziba']
    return (station['x']+distance*cos(station['yaw']),
            station['y']+plan['track']['height'],
            station['z']-distance*sin(station['yaw']))


def viaduct(g,plan):
    track=plan['track']
    yaw=plan['landmarks']['Liziba']['yaw']
    start,end=track['start'],track['end']
    x,y,z=rail_point(plan,(start+end)/2)
    for dy,h,w,col in [(-.113,.093,.209,STEEL),(-.075,.082,.289,BONE),(-.022,.044,.144,SLATE)]:
        g.box((x,y+dy,z),(end-start,h,w),col,.012,yaw)
    for s in [start+.12,-4.42,-3.52,-2.46,-1.11,1.151,end-.11]:
        x,y,z=rail_point(plan,s)
        g.box((x,(y+.09)/2,z),(.175,y-.49,.176),'#acb5ab:stone',.037,yaw)
        g.box((x,.396,z),(.314,.215,.358),PAPER,.045,yaw)
        g.box((x,y-.218,z),(.381,.117,.337),BONE,.027,yaw)
        for side in [-1,1]:
            a,b,c=rail_point(plan,s+side*.189)
            g.beam((x,y-.52,z),(a,y-.199,c),.056,BONE)
    # The left terminus is sheltered by a tiled mountain gallery.
    for i in range(6):
        x,y,z=rail_point(plan,start+.143+i*.309)
        for side in [-1,1]:
            dx,dz=.335*side*sin(yaw),.335*side*cos(yaw)
            g.box((x+dx,y+.22,z+dz),(.089,.746,.094),RED,.016,yaw)
        g.box((x,y+.553,z),(.33,.105,.878),SLATE,.028,yaw)
        g.box((x,y+.613,z),(.327,.035,.891),GOLD,.012,yaw)
        for j in range(4):
            g.box((x,y+.644+.039*j,z),(.325,.051,.891-j*.208),SLATE,.014,yaw)
        g.box((x,y+.795,z),(.331,.041,.095),RED,.019,yaw)
    for s in (start,end):
        x,y,z=rail_point(plan,s)
        g.box((x,y+.074,z),(.048,.16,.23),RED,.017,yaw)


def rope_yaw(plan):
    a,b=plan['landmarks']['Pylon'],plan['farPylon']
    return atan2(a['z']-b['z'],b['x']-a['x'])


def on_rope(plan,t,lane):
    a,b,c=plan['landmarks']['Pylon'],plan['farPylon'],plan['cable']
    angle=rope_yaw(plan)
    def at(key):
        return a[key]+(b[key]-a[key])*t
    return (at('x')+lane*c['offset']*sin(angle),
            at('y')+c['height']-4*c['sag']*t*(1-t),
            at('z')+lane*c['offset']*cos(angle))


def cables(g,plan):
    n=plan['cable']['segments']
    for lane in (-1,1):
        for j in range(n):
            g.beam(on_rope(plan,j/n,lane),on_rope(plan,(j+1)/n,lane),.016,'#38435c:tile',7)


def crossing(g):
    # A vermilion split-pier cable-stayed bridge, spanning the river along local Z.
    span=1.282
    g.box((0,.262,0),(.461,.121,span*2),'#982835:lacquer',.023)
    g.box((0,.326,0),(.409,.046,span*2),'#516575:stone',.016)
    for i in range(14):
        g.box((0,.352,(i-6.5)*.181),(.021,.007,.089),PAPER)
    for end in (-1,1):
        g.box((0,.096,end*1.114),(.447,.268,.252),STONE,.037)
        for j in range(4):
            g.box((0,.131+j*.028,end*(1.419-j*.074)),(.441,.262-j*.023,.103),PAPER,.012)
    for s in (-1,1):
        x=s*.214
        g.box((x,.367,0),(.041,.103,2*span),RED,.013)
        g.box((x,.424,0),(.053,.021,2*span),GOLD,.007)
        for k in range(14):
            g.cyl((x,.446,(k-6.5)*.179),.022,.05,LAMP,6)
        g.box((x,.095,-.184),(.142,.392,.195),'#963735:stone',.024)
        g.beam((x,.293,-.184),(x*1.12,.953,-.184),.071,RED,9)
        g.beam((x*1.12,.953,-.184),(x*.51,1.693,-.184),.065,RED,9)
        g.ball((x*.51,1.693,-.184),(.067,)*3,'#ff8a5b:lamp',9)
        for i in range(5):
            h=1.12+i*.122
            xx=x*(1.12-.61*(h-.953)/.74)
            for direction in (-1,1):
                g.beam((xx,h,-.184),(x,.427,-.184+direction*(.283+i*(.181 if direction<0 else .253))),
                       .014,'#ffe5aa:porcelain',6)
    g.box((0,1.641,-.184),(.264,.083,.119),RED,.02)
    g.box((0,.881,-.184),(.459,.059,.073),RED,.015)
