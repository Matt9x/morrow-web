"""West Lake diorama. Positive Z faces the viewer, water is at y=.218."""
from math import sin, cos, pi
from random import Random
from kit import TAU, rgb

SEED=714
STONE='#ffedc7:stone'


def band(g, a, b, color, smooth=True):
    n=len(a)
    g.mesh(a+b,[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)],color,smooth)


def tree(g,x,z,r,h,i=0,y=.21):
    # Slightly eccentric canopies read as clustered leaves under a large soft light.
    i %= 5
    colors=[('#5a9f2f','#8acb32','#addf36'),('#89b31e','#acd637','#d0e84d'),
            ('#137858','#21a076','#59bd71'),('#e97386','#ff9e9a','#ffc0a6'),
            ('#176969','#218782','#36ac94')][i]
    wood='#925236:wood'
    g.cyl((x,y+h*.33,z),r*.19,h*.66,wood,7,top=r*.12)
    if i in (2,4):
        for j in range(3):
            k=1-j*.2
            g.ball((x+.025*j,y+h*(.51+.21*j),z),(r*k,h*.23*k,r*k),colors[j]+':leaf',10)
        return
    for dx,dz in ((1,-1),(-1,1)):
        g.beam((x,y+h*.36,z),(x+dx*r*.64,y+h*.65,z+dz*r*.31),r*.088,wood,6)
    for a,b,c,k,swatch in [(0,-.35,0,1.02,0),(.62,-.25,0,.76,1),(-.56,-.39,-.23,.76,1),
                            (-.28,-.32,.56,.76,1),(-.16,.17,-.14,.83,2)]:
        g.ball((x+a*r,y+h*.81+b*r,z+c*r),(k*r,k*r*.97,k*r),colors[swatch]+':leaf',10)
    if not g.compact and i==3:
        # Rounded flower clusters grow from the sides of the peach tree.
        for j in range(4):
            a=j*TAU/4+.34
            cx=x+1.035*r*sin(a)
            cz=z+1.01*r*cos(a)
            cy=y+h*.8+r*(.08+.16*cos(2*a))
            for k in range(5):
                u=k*TAU/5
                offset=.135*r*cos(u)
                petals=(cx+offset*cos(a), cy+.11*r*sin(u), cz-offset*sin(a))
                g.ball(petals,(r*.112,)*3,'#ffb8c6:leaf',6)
            g.ball((cx+.08*r*sin(a),cy,cz+.08*r*cos(a)),(r*.08,)*3,'#ffca43:gold',6)


def willow(g,x,z,s,rng):
    bark='#724227:wood'
    g.beam((x,.20,z),(x+.13*s,.21+s,z),.093*s,bark)
    for j in range(4):
        a=TAU*j/4+.4
        g.beam((x+.075*s,.68*s,z),(x+.38*s*cos(a),.21+s,z+.35*s*sin(a)),.045*s,bark,6)
    g.ball((x,.2+1.14*s,z),(.49*s,.31*s,.46*s),'#83c635:leaf',14)
    count=8 if g.compact else 17
    for i in range(count):
        a=i*TAU/count
        length=s*rng.uniform(.63,1.08)
        palette=['#8ec82d:leaf','#59b540:leaf','#abd72e:leaf','#72bf28:leaf']
        col=palette[i%4]
        n=5 if g.compact else 7
        rows=[]
        for t,width in [(0,.043),(.22,.128),(.52,.085),(.81,.038),(1,.007)]:
            radial=.29+.205*sin(t*pi*.93)+.026*sin(i*4.1)
            bend=.085*sin(t*4+i*.2)
            cx=x+s*radial*cos(a+bend)
            cz=z+s*radial*sin(a+bend)
            rows.append([(cx+s*width*sin(TAU*k/n),.21+1.34*s-length*t,cz+s*width*cos(TAU*k/n)) for k in range(n)])
        g.mesh([v for row in rows for v in row],[(j*n+k,(j+1)*n+k,(j+1)*n+(k+1)%n,j*n+(k+1)%n)
               for j in range(len(rows)-1) for k in range(n)],col,True)


def edge(t,scale,y):
    wobble=1+.026*sin(t*5+.6)+.021*cos(t*3)+.018*sin(t*8)
    return (scale*4.86*wobble*sin(t),y,scale*4.45*wobble*cos(t))


def lake(t,s,y):
    return (s*(2.54+.18*sin(3*t))*sin(t),y,s*(2.05+.17*cos(4*t))*cos(t)-.01)


def ring(fn,n,r,y):
    return [fn(i*TAU/n,r,y) for i in range(n)]


def turned(g,fn,levels,colors,n):
    """One soft silhouette per contour; contiguous rings share normals across a bevel."""
    verts=[p for r,y in levels for p in ring(fn,n,r,y)]
    sides=[(j*n+i,j*n+(i+1)%n,(j+1)*n+(i+1)%n,(j+1)*n+i) for j in range(len(levels)-1) for i in range(n)]
    g.mesh(verts,sides,colors[0],True)
    start=len(g.colors)-len(verts)
    for j,col in enumerate(colors):
        g.colors[start+j*n:start+(j+1)*n]=[rgb(col.partition(':')[0])]*n
    g.mesh(verts[-n:],[tuple(range(n))],colors[-1])
    g.mesh(verts[:n],[tuple(reversed(range(n)))],colors[0])


def terrace(g,x,z,w,d,y,h,color):
    def fn(t,r,level):
        q=1+.049*sin(t*3)
        return (x+w*r*q*sin(t),level,z+d*r*q*cos(t))
    turned(g,fn,[(1,y),(.985,y+h*.39),(.96,y+h*.75),(.91,y+h*.955),(.84,y+h)],
           [color,'#83ad39:leaf','#90c338:leaf','#a6d942:leaf','#a7d838:leaf'],28)


def mountain(g,x,z,r,h,angle):
    # Folded blue-jade silhouettes with shallow spurs rather than overlapping spheres.
    def ridge(t,rad,y):
        w=1+.088*cos(4*t+angle)+.032*sin(t*8)
        return (x+r*rad*w*sin(t)+.09*y*cos(angle), .19+h*y, z+r*.71*rad*w*cos(t)+.05*y)
    turned(g,ridge,[(1,0),(1,.27),(.92,.56),(.73,.76),(.48,.914),(.25,.973),(.09,1)],
           [c+':leaf' for c in ['#113d5b','#145675','#147690','#218ca0','#319fac','#49b9b4','#77c6b8']],18 if g.compact else 34)
    for j in range(0,5,2 if g.compact else 1):
        dx=(j-2)*r*.324
        tree(g,x+dx,z+r*.61,.142,.56+.087*(j%3),4,.42+h*(.18+.071*cos(j*3.4)))
    if not g.compact:
        for j in range(3):
            a=j*.47-.43
            for k in range(6):
                t=k/5
                g.ball((x+r*(a+.05*sin(3*k)),.41+h*(.19+.40*t-.18*abs(a)),z+r*(.65-.095*t-.39*a*a)),
                       (.093,.198,.115),['#2b8e8c:leaf','#24817f:leaf','#268382:leaf'][j],7)


def tea_row(g,radius,depth,y,i):
    # A trimmed hedgerow follows each terrace, with fresh shoots on the crown.
    n=14 if g.compact else 36
    sections=[]
    for k in range(n+1):
        a=(k/n-.5)*2.62
        x=-1.42+sin(a)*radius
        z=-2.81+cos(a)*depth
        w=(.94+.048*cos(4*k+i))*(.55 if k in [0,n] else 1)
        sections.append([(x+sin(a)*dx*w,y+h*w,z+cos(a)*dx*w) for dx,h in
                         [(.173,-.08),(.162,.058),(.117,.13),(0,.151),(-.114,.13),(-.16,.052),(-.165,-.09)]])
        if k%3==1 and not g.compact:
            g.ball((x+.025,y+.15,z),(.088,.063,.05),'#c7e04c:leaf',6)
            g.ball((x-.031,y+.174,z-.039),(.044,.068,.071),'#b1dc38:leaf',6)
    palette=['#509327','#5caa25','#84bf29','#a1da2d','#99cf31','#6bb321']
    for m,col in enumerate(palette):
        band_verts=[row[l] for row in sections for l in [m,m+1]]
        g.mesh(band_verts,[(k*2,k*2+2,k*2+3,k*2+1) for k in range(n)],col+':leaf',True)
    for k in [0,-1]:
        g.mesh(sections[k],[tuple(range(7) if k else reversed(range(7)))],'#71ac33:leaf')


def path_lamp(g,x,z,y=.213):
    stone='#736452:stone'
    g.cyl((x,y+.06,z),.097,.123,stone,6,top=.082)
    g.cyl((x,y+.225,z),.038,.25,stone,6)
    g.cyl((x,y+.394,z),.088,.132,'#ffbe67:window',6)
    g.cyl((x,y+.49,z),.14,.085,'#315370:tile',6,top=.035)
    g.ball((x,y+.555,z),(.044,.047,.044),'#ffb845:gold',7)


def land(g):
    rng=Random(SEED)
    # Carved sandstone plinth with continuous rounded rims, shallow scallops and moss.
    def foot(t,s,y):
        k=max(0,min(1, -y*1.14))
        flutes=(.004+.014*k)*(cos(37*t+.71*sin(9*t))-.12*cos(74*t))
        return edge(t,s+flutes,y)
    levels=[(.784,-1.18),(.844,-1.16),(.902,-1.08),(.934,-.97),(.974,-.67),(.998,-.245),
            (1,-.107),(.994,-.048),(.975,-.005)]
    turned(g,foot,levels,[c+':stone' for c in ['#b26849','#de9462','#ebae7c','#f5c18a','#ffdaad',
           '#ffebc8','#f6d8a4','#f5c996','#d0a674']],84 if g.compact else 224)
    turned(g,edge,[(.975,-.044),(.995,.023),(1,.083),(.989,.158),(.961,.204)],
           [c+':leaf' for c in ['#5f9328','#6fb22f','#8acc31','#a1d939','#a8da45']],96)
    for i in range(54):
        t=TAU*i/54
        if i%5 in [0,2,3]:
            x,_,z=edge(t,.979,0)
            r=rng.uniform(.105,.19)
            g.ball((x,.06,z),(r,r*.86,r*1.09),rng.choice(['#81b731:leaf','#8cc72a:leaf','#c7dc40:leaf']),8)
        if i%7==0:
            for k in range(5):
                x,_,z=edge(t+.018*sin(k*2.3),.993,0)
                g.ball((x,.018-.064*k,z),(.088-k*.008,.101-k*.01,.086-k*.009),'#70ad32:leaf',7)
    # Radial strips give the shoreline a light contact roll-off without extra objects.
    band(g,ring(edge,96,.961,.207),ring(lake,96,1.072,.207),'#a4d73d:leaf')
    band(g,ring(lake,96,1.072,.207),ring(lake,96,1.044,.262),'#b7da56:leaf')
    band(g,ring(lake,96,1.044,.262),ring(lake,96,1.022,.254),'#f8e1ac:stone')
    band(g,ring(lake,96,1.022,.254),ring(lake,96,.998,.188),STONE)
    # A pair of bank-side clumps on either shore keeps the plots free.
    for a in (1.37,1.53,1.69,1.88,4.37,4.71,4.91):
        x,_,z=lake(a,1.062,0)
        for j in range(3):
            g.ball((x+.08*j,.255+.025*j,z-.055*j),(.104,.084,.11),'#52ad4c:leaf',8)
        if not g.compact:
            for j in range(5):
                b=a+j*1.27
                g.beam((x,.26,z),(x+.071*sin(b),.47+.07*cos(j*1.5),z+.069*cos(b)),.014,'#8dbd44:leaf',5)
                g.ball((x+.071*sin(b),.49+.07*cos(j*1.5),z+.069*cos(b)),(.027,.044,.027),'#ffe197:leaf',7)
    steps=78 if g.compact else 100
    for i in range(steps):
        t=TAU*i/steps
        x,_,z=edge(t,.862,0)
        g.box((x,.21,z),(25.3/steps,.041,.31),rng.choice(['#ffe5b9:stone','#ffedbc:stone','#fff2d8:stone']),.027,t)
    for t in [.32,1.1,1.71,2,2.7,3.27,4,4.77,5.43,6.05]:
        x,_,z=edge(t,.902,0)
        path_lamp(g,x,z)
    # Low rocks in groups at the waterline.
    for a in [0,.31,1.18,1.84,2.15,3,3.32,4.16,4.6,5.18,5.75]:
        for _ in range(3):
            x,_,z=lake(a+rng.uniform(-.11,.11),1.024,0)
            k=rng.uniform(.09,.2)
            g.ball((x,.189,z),(k,k*.64,k*.85),rng.choice(['#fff4cc:stone','#c1bc98:stone','#f7daa8:stone']),8)
    for a in [0.16,.52,1.05,1.34,1.94,2.1,2.5,2.9,3.7,3.98,4.23,4.76,5.09,5.54,5.71,6.01]:
        x,_,z=edge(a,.935,0)
        tree(g,x,z,rng.uniform(.2,.37),rng.uniform(.58,1.18),rng.choice([0,1,2,3,4]))
    for a in [0.37,.9,1.55,2.02,2.25,2.73,3.6,4.34,4.83,5.3,5.85]:
        x,_,z=edge(a,.94,0)
        for j in range(3 if g.compact else 5):
            k=rng.uniform(.08,.16)
            g.ball((x+rng.uniform(-.32,.32),.22+k*.5,z+rng.uniform(-.25,.25)),(k,k,k),
                   rng.choice(['#56ad4e:leaf','#c1dd38:leaf','#ff9c9e:leaf','#56bb55:leaf']),8)
    for i,(x,z,r,h) in enumerate([(-2.12,-3.03,.78,1.92),(-1.08,-3.46,.95,2.50),(-.1,-3.52,.79,1.63)]):
        mountain(g,x,z,r,h,i+1)
    for i in range(4):
        terrace(g,-1.39,-2.77,1.64-i*.18,1.03-i*.128,.2+i*.215,.245,'#5a972a:leaf')
        tea_row(g,1.51-i*.18,.92-i*.13,.49+i*.215,i)
        for j in range(2):
            g.box((-2.535+i*.16+j*.08,.54+i*.215+j*.105,-2.15-i*.115-j*.057),(.23,.10,.137),STONE,.018,.18)
    terrace(g,1.95,-2.44,1.38,1.29,.205,.36,'#7eaf33:leaf')
    for x,z,r,h,p in [(.53,-3.31,.35,1.26,2),(1.09,-3.21,.28,.88,0),(2.81,-2.9,.29,1.33,4),
                       (3,-2.16,.31,.93,3),(1.19,-1.75,.24,.77,1),(-2.88,-2.8,.46,1.25,3)]:
        tree(g,x,z,r,h,p,.35)
    # Ground the foot of the tower and the stair with a landing and clipped evergreens.
    for j in range(4):
        g.box((1.58-j*.044,.52-.068*j,-1.301+j*.118),(.53,.131,.166),STONE,.026,-.33)
    for j in range(13):
        a=-1.55+j*.24
        if -.62<a<.05: continue
        x,z=1.95+1.168*sin(a),-2.44+1.117*cos(a)
        g.ball((x,.42+.034*cos(j*3.),z),(.199,.192,.198),['#599e36:leaf','#93ce41:leaf'][j%2],9)
    # Toy willows and flowering shrubs framing the tea rows.
    for a in range(40):
        t=a*TAU/40
        x,_,z=edge(t,.937,0)
        if .75< t <1.8 or 4.5<t<5.05 or 2.15<t<2.44 or t<.5 or t>5.85:
            k=rng.uniform(.12,.22)
            g.ball((x,.27,z),(k*1.26,k*1.06,k*1.12),rng.choice(['#54ae46','#9bd73a','#399e53']),9)
            if a%2==0 and not g.compact:
                for j in range(3):
                    g.ball((x+.078*cos(j*2.1),.27+k+.02,z+.074*sin(j*2.1)),(.048,.044,.045),'#ffc34c',7)
    # A stone walk between the two abutments.
    for side in [-1,1]:
        for j in range(6):
            g.box((side*(1.47+j*.236),.232,1.65+j*.053),(.23,.079,.42),STONE,.035,-side*.2)


def water(g):
    n=96
    verts=ring(lake,n,1.02,.218)+[(0,.218,0)]
    g.mesh(verts,[(n,i,(i+1)%n) for i in range(n)],'#039fc3')


def lotus(g):
    for i,(x,z,r) in enumerate([(0,0,.207),(-.202,.098,.154),(.198,.12,.117),(.072,-.212,.127)]):
        n=10 if g.compact else 16
        points=[(x,.022,z)]
        for k in range(n+1):
            a=(k/n*.915+.18*i)*TAU
            points.append((x+r*cos(a),.018+.026*(.66+.34*sin(3*a)),z+r*sin(a)))
        g.mesh(points,[(0,j+2,j+1) for j in range(n)],['#a7d945:leaf','#73bf36:leaf','#8ac738:leaf','#a2d939:leaf'][i],True)
        if i==0 and not g.compact:
            for j in range(1,n,4):
                g.beam(points[0],points[j],.007,'#cfed75:leaf',5)
    # Petals curl up from the pads instead of a rigid ring of balls.
    for count,r,h,col in [(7,.15,.125,'#ff689e'),(5,.09,.168,'#ffabc5')]:
        for i in range(count):
            t=TAU*i/count
            def polar(a,y,s):
                return (r*s*sin(a),y,r*s*cos(a))
            verts=[(0,.039,0),polar(t-.56,h*.66,.69),polar(t+.56,h*.66,.69),polar(t,h,1),polar(t,h*.53,.81)]
            g.mesh(verts,[(0,1,3,2),(0,4,1),(1,4,3),(3,4,2),(2,4,0)],col,True)
    g.ball((0,.128,0),(.059,.048,.059),'#ffd648:gold',8)
