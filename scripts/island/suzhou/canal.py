"""A slim jade canal. Positive Z points downstream; both banks share the same profile."""
from math import sin,cos,pi,sqrt,atan2
from random import Random
from kit import TAU
from terrain import turned,tree,willow

RX,RZ=4.85,4.38
IVORY='#fff0cf:stone'
MOSS='#8bcb4b:leaf'
ROCK='#a1ad9b:stone'
BRONZE='#eead4b:gold'
TILE='#374e58:tile'
WOOD='#883929:wood'
LANTERN='#ffbd68:window'


def center(c,z):
    return c['bend']*sin(c['frequency']*z)+c['slope']*z


def width(c,z):
    return c['halfWidth']+c['widen']*sin(c['bankFrequency']*z)**2


def cap(z):
    return RX*sqrt(max(0,1-(z/RZ)**2))


def bank(c,z,s,offset=0):
    return max(-cap(z),min(cap(z),center(c,z)+s*(width(c,z)+offset)))


def strip(g,fn,color):
    # A cosine grid puts more vertices at the two tight curves on the edge.
    n=116 if g.compact else 196
    vertices=[]
    for i in range(n+1):
        z=-RZ*cos(pi*i/n)
        vertices.extend((x,y,z) for x,y in fn(z))
    faces=[]
    for i in range(0,2*n,2):
        face=[i,i+2]
        if vertices[i+2]!=vertices[i+3]: face.append(i+3)
        if vertices[i]!=vertices[i+1]: face.append(i+1)
        if len(face)>2: faces.append(tuple(face))
    g.mesh(vertices,faces,color)


def water(g,plan):
    c=plan['canal']
    strip(g,lambda z:[(bank(c,z,s),plan['voyage']['waterY']) for s in [-1,1]],'#219a9d')


def cruise(plan,a):
    c,v=plan['canal'],plan['voyage']
    phase=a-v['ease']*sin(2*a)
    s,k=sin(phase),cos(phase)
    z=v['length']*s
    half=v['lane']+v['turn']*s**4
    x=center(c,z)+half*k
    dz=v['length']*k
    dx=(c['bend']*c['frequency']*cos(c['frequency']*z)+c['slope'])*dz
    dx+=4*v['turn']*s**3*k*k-half*s
    return x,v['waterY']+.006*cos(7*a),z,atan2(dx,dz),.022*sin(6*a)


def lantern(g,x,z):
    g.cyl((x,.394,z),.091,.143,ROCK,8,top=.076)
    g.cyl((x,.555,z),.027,.252,WOOD,8)
    g.box((x,.73,z),(.139,.174,.139),LANTERN,.018)
    g.cyl((x,.84,z),.155,.097,TILE,4,top=.035,yaw=pi/4)
    g.ball((x,.909,z),(.042,.056,.042),BRONZE,9)


def land(g,plan):
    g.lawn_y=.31
    c=plan['canal']
    rng=Random(2026)
    def rim(t,r,y):
        f=r+.017*min(1,max(0,-y))*cos(35*t+.32*sin(t*5))
        return (RX*f*sin(t),y,RZ*f*cos(t))
    turned(g,rim,[(.788,-1.16),(.835,-1.118),(.912,-.98),(.958,-.796),(.99,-.485),
                  (1,-.222),(.992,-.074),(.988,-.025),(.998,.043),(.997,.088)],
           [s+':stone' for s in ['#a75e3e','#c57d54','#e4a575','#f9c297','#ffdfb7',
                                 '#fff1cf','#e1b885','#ac905e','#78b93c','#8ed446']],104 if g.compact else 206)
    for s in (-1,1):
        strip(g,lambda z:[(x,.31) for x in sorted([bank(c,z,s),s*cap(z)])],MOSS)
        strip(g,lambda z:[(bank(c,z,s),h) for h in (.073,.321)[::s]],ROCK)
        def lip(z):
            x=s*cap(z)
            return [(x,.218 if abs(x-center(c,z))<=width(c,z) else .31),(x,.071)][::s]
        strip(g,lip,'#6aa842:leaf')
        for a,b,h,col in [(0,.124,.331,'#c7ba9d:stone'),(.124,.409,.322,'#eddec7:stone'),
                          (.409,.45,.319,'#bcb09b:stone')]:
            strip(g,lambda z:[(bank(c,z,s,r),h) for r in (a,b)[::s]],col)
        for j in range(31):
            z=(j-15)*.266
            x=bank(c,z,s,.064)
            if abs(x)>cap(z)-.13: continue
            angle=atan2(bank(c,z+.005,s)-bank(c,z-.005,s),.01)
            if abs(z-.035+.389*x)<.475 or (s==1 and abs(z-1.59)<.62): continue
            g.box((x,.274,z),(.145,.158,.253/cos(angle)),rng.choice([
                '#dad4bd:stone','#c6c2b1:stone','#f3deb0:stone']),.023,angle)
            if j%5==2:
                g.cyl((x,.397,z),.041,.112,WOOD,8)
                g.cyl((x,.463,z),.052,.028,BRONZE,8)
            if j%4==0:
                for k in (-1,0,1):
                    g.ball((x-s*.077,.325,z+k*.062),(.067,.061,.067),
                           ['#67a84a:leaf','#9ac438:leaf','#539d50:leaf'][k+1],7)
            if not g.compact:
                g.box((bank(c,z,s,.262),.323,z),(.273,.003,.009),'#aea592:stone',0,angle)
    # Stepped garden terrace and the rocky mound under the brick pagoda.
    p=plan['landmarks']['GardenCourt']
    for y,h,w,d,col in [(.324,.127,2.79,1.621,ROCK),(.39,.042,2.748,1.594,IVORY)]:
        g.box((p['x'],y,p['z']),(w,h,d),col,.036,p['yaw'])
    p=plan['landmarks']['Yunyan']
    def mound(t,r,y):
        k=r*(1+.03*sin(5*t)+.019*cos(7*t))
        return (p['x']+1.318*k*sin(t),y,p['z']+1.298*k*cos(t))
    turned(g,mound,[(1,.257),(.993,.368),(.937,.451),(.928,.54),(.873,.623),(.812,p['y'])],
           [ROCK,'#afa58e:stone','#c7bda8:stone','#79ae3d:leaf','#9bd343:leaf','#b1d954:leaf'],38)
    for i in range(4):
        g.box((p['x']+.385-i*.034,.335+i*.091,-.189-i*.149),(.48,.126,.209),IVORY,.021,.207)
    for i in range(98):
        t=i*TAU/98
        x,z=RX*.966*sin(t),RZ*.966*cos(t)
        if abs(x-center(c,z))<width(c,z)+.247: continue
        r=rng.uniform(.112,.232)
        g.ball((x,.302,z),(r*1.04,r*.822,r),rng.choice([
            '#6eba37:leaf','#4da35a:leaf','#91cc32:leaf','#b1de54:leaf']),8)
        if i%6==0:
            for k in range(4):
                g.ball((x*1.026+.042*sin(2*k),.212-k*.054,z*1.026+.03*cos(k)),(.074,.088,.071),'#74b934:leaf',7)
        if i%3==0 and not g.compact:
            for k in range(4):
                g.ball((x+.087*cos(k*1.56),.332+r*.729,z+.081*sin(k*1.56)),(.047,.041,.051),
                       '#ff94a1:leaf' if i%2 else '#fff6aa:leaf',7)
    for x,z in [(-1.53,1.065),(-1.235,2.792),(-1.958,-1.002),(-1.932,-2.716),
                (.94,-2.875),(1.344,-.628),(3.126,-.617),(1.895,1.024),(1.69,2.646),(3.286,1.985)]:
        lantern(g,x,z)
    for s in [-1,1]:
        for i in range(38):
            t=(.48+i*.059)*s
            x,z=4.15*sin(t),3.72*cos(t)
            if abs(x-center(c,z))<width(c,z)+.205:continue
            g.box((x,.31,z),(.26,.031,.219),rng.choice([IVORY,'#e8cfa6:stone','#ffe5ba:stone']),.018,t)


def vegetation(g,plan):
    rng=Random(1999)
    for x,z,size in [(-3.88,.45,.963),(-.95,3.038,.742),(1.879,3.102,.897),
                     (.962,-2.714,.933),(-1.974,-2.667,.825),(3.719,-.763,1.084)]:
        willow(g,x,z,size,rng)
    for i,(x,z,r,h,k) in enumerate([
        (-4.205,-1.247,.219,.914,4),(-3.525,-2.439,.275,1.236,2),
        (-2.868,-3.126,.226,1.14,1),(-2.269,-2.965,.26,.867,0),
        (-3.53,-.621,.272,.921,3),(-1.41,1.697,.167,.732,2),
        (-3.711,2.053,.247,.794,3),(-2.882,2.573,.169,.604,4),
        (-1.973,3.31,.223,.741,1),(-1.326,3.349,.169,.553,2),
        (2.852,2.894,.224,.892,3),(3.155,2.354,.197,.945,2),
        (4.12,.885,.235,.87,0),(4.118,-1.319,.248,.844,2),
        (3.383,-2.558,.274,1.307,1),(2.883,-2.976,.237,1.082,3),
        (2.318,-3.244,.28,1.273,4),(1.865,-3.483,.229,1.146,2),
        (1.066,-.806,.205,.683,0),(3.91,.21,.211,.851,3),
    ]):
        tree(g,x,z,r,h,k,.31)
        for j in range(3):
            g.ball((x+.164*cos(j*2+i),.369,z+.172*sin(j*2+i)),(.109,.106,.112),
                   ['#9dd244:leaf','#6fbe49:leaf','#50a457:leaf'][j],8)
    for i in range(20):
        a=i*.314
        if .014<a<.65:continue
        x,z=-2.696+1.095*sin(a),-1.681+1.067*cos(a)
        g.ball((x,.562,z),(.157,.172,.156),'#79bd44:leaf' if i%2 else '#95cb4a:leaf',8)
    # Wisteria over the waterside walk.
    for x in [2.377,3.224]:
        for z in [.147,.652]:
            g.cyl((x,.743,z),.043,.874,WOOD,8)
            g.cyl((x,.386,z),.076,.151,ROCK,8)
        g.box((x,1.19,.40),(.074,.076,.789),WOOD,.013)
    for i in range(6):
        g.box((2.798,1.237,.031+.149*i),(1.237,.061,.062),'#a65e39:wood',.012)
    for i in range(31):
        x=2.313+.966*rng.random()
        z=.051+.665*rng.random()
        r=rng.uniform(.108,.191)
        g.ball((x,1.278+.063*sin(i*2.44),z),(r*1.31,r*.672,r),
               ['#50a45b:leaf','#72bc45:leaf','#b4d346:leaf'][i%3],7)
    for k in range(17 if g.compact else 25):
        a=k*2.39996
        x,z=2.80+.565*cos(a),.385+.394*sin(a)
        length=.223+.28*rng.random()
        g.beam((x,1.282,z),(x,1.222-length,z),.013,'#449460:leaf',5)
        for i in range(4):
            r=.082-.012*i
            g.ball((x+.027*cos(i*2),1.216-i*length/3,z+.032*sin(i*2)),
                   (r,r*1.41,r),['#8657b8:leaf','#ab83d9:leaf','#d598f9:leaf','#e3c1ff:leaf'][i],7)
    # Water lilies hug the recessed edges of the canal.
    c=plan['canal']
    for i,(s,z) in enumerate([(-1,1.28),(-1,1.883),(1,-1.344),(1,-2.19),(1,2.318),(-1,-1.21)]):
        x=bank(c,z,s)-s*.164
        for k in range(3):
            r=.121-.014*k
            g.cyl((x+.067*cos(k*2.1),.231+k*.007,z+.124*sin(k*2.1)),r,.015,
                  ['#71b746:leaf','#9fd450:leaf','#65ab5c:leaf'][k],13)
        for k in range(5):
            g.ball((x+.058*cos(1.257*k),.306,z+.061*sin(1.257*k)),(.046,.074,.045),'#ff8fa8:leaf',8)
        g.ball((x,.326,z),(.047,.039,.049),'#ffdc58:gold',8)


def quay(g):
    g.box((0,.027,0),(.934,.121,1.052),WOOD,.038)
    for j in range(9):
        g.box((j*.102-.408,.095,0),(.097,.035,1.021),'#d49759:wood',.012)
    for s in [-1,1]:
        for x in [-.421,.417]:
            g.cyl((x,.116,s*.468),.054,.409,'#804230:wood',9)
            g.cyl((x,.33,s*.468),.067,.04,IVORY,9)
        g.cyl((.248,.408,s*.399),.027,.603,WOOD,8)
        g.beam((.248,.65,s*.399),(-.169,.678,s*.399),.026,WOOD,8)
        g.ball((-.138,.506,s*.399),(.086,.122,.088),'#ee4b32:lamp',10)
        g.cyl((-.138,.599,s*.399),.049,.132,BRONZE,8)
    for j in range(5):
        g.box((.014+j*.056,.683+j*.026,0),(.569-j*.105,.043,.991),TILE,.011)
    g.box((.054,.219,.064),(.24,.183,.482),'#8c4427:wood',.019)
    g.box((.051,.329,.064),(.282,.048,.546),IVORY,.014)


def local_plot(g,model):
    g.box((0,.039,0),(.684,.078,.562),IVORY,.025)
    if model=='Grove':
        tree(g,-.064,-.032,.176,.634,0,.06)
        g.cyl((.139,.118,.115),.129,.087,ROCK,14)
        g.ball((.161,.222,.112),(.122,.135,.104),'#5ca546:leaf',9)
        return
    g.box((0,.322,0),(.564,.504,.443),'#faf5de:porcelain',.025)
    for s in (-1,1):
        for j in (-1,1):
            g.box((j*.136,.345,s*.223),(.156,.241,.042),WOOD,.01)
            g.box((j*.136,.345,s*.247),(.121,.182,.019),LANTERN,.009)
            g.box((j*.136,.351,s*.26),(.019,.197,.011),WOOD)
        g.box((s*.279,.33,0),(.022,.151,.245),TILE,.009)
    for i in range(5):
        g.box((0,.564+.044*i,0),(.691-.033*i,.075,.588-.117*i),TILE if i%2 else '#445e68:tile',.014)
    for s in (-1,1):
        g.box((s*.276,.722,0),(.061,.244,.394),IVORY,.01)
        g.box((s*.276,.854,0),(.086,.031,.421),TILE,.013)
    if model=='SilkHall':
        g.box((0,.834,0),(.418,.115,.265),'#913627:lacquer',.018)
    if model=='TeaShop':
        for i in range(7):
            g.box(((i-3)*.091,.465,.243),(.089,.069,.122),'#ca5235:lacquer' if i%2 else IVORY,.008)
