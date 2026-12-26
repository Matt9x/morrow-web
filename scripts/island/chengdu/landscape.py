"""Jin River, the tea garden and the bamboo banks."""
from math import pi, sin, cos, atan
from random import Random
from kit import TAU
from terrain import tree, turned
from shanghai.riverfront import section, cap, RX, RZ

GREEN='#94cf4d:leaf'
IVORY='#ffe9bc:stone'
BANK='#c59361:stone'
GOLD='#ffc15e:gold'
TEAL='#205567:tile'
WOOD='#7e4029:wood'
RED='#ce3722:lacquer'
LIGHT='#ffbd58:window'


def center(x):
    return .542+.39*sin(.86*x)-.034*x*x


def width(x):
    return .738+.151*cos(.806*x)


def bank(x,s,off=0):
    return max(-cap(x),min(cap(x),center(x)+s*(width(x)+off)))


def water(g):
    section(g,lambda x:[(.218,bank(x,s)) for s in [-1,1]],'#3aad90')


def foundation(g,p,w,d,green=False):
    y=p['y']
    x,z=p['x'],p['z']
    if green:
        def shape(t,r,h):
            q=1+.035*sin(4*t)+.027*cos(7*t)
            return x+w*r*sin(t)*q,h,z+d*r*cos(t)*q
        levels=[(1,.178),(.974,.413),(.905,.476),(.874,.641),(.834,.703),(.851,.772),(.788,.858),(.72,y)]
        colors=['#986144:stone','#c58c5e:stone','#dba977:stone','#e9b781:stone',
                '#9cc051:leaf','#73ab3d:leaf','#93c939:leaf','#aada52:leaf']
        turned(g,shape,levels,colors,25 if g.compact else 42)
        return
    # A short stone apron rises gently above the riverside paving.
    g.box((x,(y+.194)/2,z),(w,y-.194,d),BANK,.072,p['yaw'])
    g.box((x,y-.035,z),(w+.046,.07,d+.048),IVORY,.023,p['yaw'])


def lamp(g,x,z):
    g.cyl((x,.377,z),.088,.129,BANK,8,top=.07)
    g.cyl((x,.523,z),.033,.213,WOOD,7)
    g.cyl((x,.666,z),.085,.148,LIGHT,6,top=.093)
    g.cyl((x,.766,z),.134,.077,TEAL,8,top=.059)
    g.ball((x,.828,z),(.038,.053,.038),GOLD,8)


def land(g,plan):
    rng=Random(511)
    g.lawn_y=.31
    def rim(t,r,y):
        k=r+min(1,max(0,-y))*.023*cos(34*t+.53*sin(8*t))
        return RX*k*sin(t),y,RZ*k*cos(t)
    turned(g,rim,[(.777,-1.213),(.832,-1.168),(.919,-.994),(.954,-.768),(.994,-.407),
                  (1,-.176),(.994,-.028),(.981,.051),(.999,.145),(.996,.201)],
           [c+':stone' for c in ['#974e42','#c8794b','#e69661','#ffc28e','#ffdfaf',
                                 '#ffe5bc','#ffd596','#ba9652','#77b334','#8ccd45']],100 if g.compact else 216)
    for s in [-1,1]:
        section(g,lambda x:[(.31,z) for z in sorted([bank(x,s),s*cap(x)])],GREEN)
        section(g,lambda x:[(.188,bank(x,s)),(.316,bank(x,s))][::s],BANK)
        def wall(x):
            z=s*cap(x)
            return [(.218 if abs(z-center(x))<width(x) else .31,z),(.141,z)][::s]
        section(g,wall,'#74b940:leaf')
        for i in range(46):
            x=-4.53+i*.201
            z=bank(x,s,.059)
            if abs(z)>cap(x)-.123 or abs(x-.34)<.373: continue
            k=rng.uniform(.073,.132)
            g.ball((x,.297,z),(k*1.23,k*.78,k),rng.choice([
                '#ffd6a2:stone','#b5bf88:stone','#a5d145:leaf','#66be59:leaf','#f4d5a8:stone']),9)
            if i%3==0:
                for j in range(4):
                    dx,dz=.105*cos(j*2),.079*sin(j*2)
                    g.ball((x+dx,.367,z+dz),(.057,.071,.051),'#52a74f:leaf',7)
                g.ball((x,.412,z),(.053,.044,.049),'#ffc631:leaf',7)
    p=plan['landmarks']
    foundation(g,p['Panda'],1.512,1.39,True)
    foundation(g,p['Teahouse'],2.44,1.89)
    foundation(g,p['Lanes'],3.068,1.262)
    foundation(g,p['Gaiwan'],2.015,1.182)
    # Entrance steps up to the teahouse verandah.
    for i in range(4):
        g.box((1.485+i*.031,.331+i*.061,-.318-i*.123),(.844,.098,.173),IVORY,.024,-.24)
    for i in range(17):
        a=-1.3+i*.147
        x=-1.54+1.184*sin(a)
        z=-1.82+1.072*cos(a)
        g.ball((x,.764,z),(.164,.157,.154),['#639f37:leaf','#85c93e:leaf','#bcdf59:leaf'][i%3],9)
    for x,z in [(-3.39,.873),(-.17,1.777),(.892,1.905),(3.082,2.028),(-3.567,-1.066),
                (.91,-.26),(2.24,-.283),(-.226,-.477),(3.142,-.515),(-.242,3.688)]:
        lamp(g,x,z)
    for i in range(99):
        a=TAU*i/99
        x,z=RX*.96*sin(a),RZ*.96*cos(a)
        if abs(z-center(x))<width(x)+.137:continue
        r=rng.uniform(.128,.227)
        g.ball((x,.29,z),(r,r*.855,r),rng.choice(['#82bd3f:leaf','#b1d749:leaf','#43b273:leaf','#639f44:leaf']),8)
        if i%4==0:
            for j in range(4):
                g.ball((x*1.035+.031*cos(2*j),.265-.059*j,z*1.035+.019*sin(j)),(.081,.096,.078),'#78b934:leaf',7)
        if i%3==0 and not g.compact:
            for j in range(3):
                g.ball((x+.104*sin(j*2),.318+r*.753,z+.092*cos(j*2)),(.047,.048,.05),
                       ['#ff867d:leaf','#ffcf47:leaf','#fff1bc:leaf'][j],7)
    for i in range(32):
        a=(i-16)*.067
        x,z=4.141*sin(a),3.766*cos(a)
        if abs(z-center(x))<width(x)+.17: continue
        g.box((x,.311,z),(.236,.045,.282),rng.choice([IVORY,'#e7bc83:stone','#fff2d6:stone']),.033,a)


def scenery(g):
    for i,(x,z,r,h,k) in enumerate([
        (-4.11,-1.18,.212,.772,2),(-4.34,.36,.232,.836,0),(-3.36,.672,.168,.53,4),
        (-3.563,1.882,.244,.859,3),(-2.845,2.791,.193,.758,0),(-1.341,3.163,.203,.719,4),
        (.871,3.341,.186,.698,1),(2.013,3.429,.216,.786,0),(3.005,2.7,.251,.913,3),
        (3.888,1.615,.203,.776,2),(4.324,-.282,.232,.883,1),(3.154,-1.437,.31,1.129,3),
        (-.052,-2.353,.228,.723,0),(.531,-1.304,.217,.84,2),(-.22,-.906,.195,.71,3),
        (2.712,-.378,.183,.736,1),(-2.901,-.833,.182,.479,0),(-1.01,-3.807,.219,.812,4),
        (1.813,-3.772,.256,.934,1),(-2.831,-2.598,.236,.94,2),(-2.9,-3.024,.18,.67,1)
    ]):
        tree(g,x,z,r,h,k,.31)
        for j in range(3):
            g.ball((x+.148*sin(j*2+i),.371,z+.137*cos(j*2+i)),(.118,.121,.114),
                   ['#78c343:leaf','#aad337:leaf','#41a948:leaf'][j],8)
    # Floating lily pads and small lotus blooms.
    for j,(x,z) in enumerate([(-3.72,-.59),(-2.842,-.278),(-2.119,.368),(-1.163,.538),
                               (-.294,-.135),(.819,1.316),(2.562,.487),(3.636,.387)]):
        for k in range(3):
            a=x+.146*cos(k*2.1)
            b=z+.132*sin(k*2.1)
            r=.125+.022*cos(6*j+k)
            g.cyl((a,.229,b),r,.014,'#69b74f:leaf' if k%2 else '#98ce45:leaf',13)
        if j%2==0:
            for k in range(6):
                a=TAU*k/6
                g.ball((x+.079*cos(a),.279,z+.079*sin(a)),(.066,.078,.062),'#ff969a:leaf',8)
            g.ball((x,.331,z),(.067,.049,.069),'#ffc72f:gold',8)
    # Paired teahouse lanterns tucked under the front corners.
    for x,z in [(.78,-.354),(2.31,-.328)]:
        g.cyl((x,.376,z),.123,.089,'#b06a3f:wood',10)
        g.ball((x,.489,z),(.157,.149,.164),'#80bd36:leaf',9)


def bridge(g):
    # Narrow vermilion footbridge. Five curved beams support the actual deck planks.
    def point(t,s,h):
        return (.287*s,.041+h+.324*sin(pi*t),(t-.5)*2.34)
    for j in range(21):
        t=(j+.5)/21
        g.box(point(t,0,0),(.645,.068,.114),WOOD if j%2 else '#ae6438:wood',.015)
    for s in [-1,1]:
        for j in range(14):
            for h,r,c in [(-.053,.046,RED),(.24,.019,RED),(.366,.032,RED)]:
                g.beam(point(j/14,s,h),point((j+1)/14,s,h),r,c,7)
        for j in range(8):
            g.beam(point(j/7,s,-.07),point(j/7,s,.406),.033,RED,8)
            g.ball(point(j/7,s,.424),(.048,)*3,GOLD if j%3 else LIGHT,8)
    for z in (-1.024,1.024):
        g.box((0,-.006,z),(.68,.186,.221),BANK,.03)


def local_plot(g,model):
    g.box((0,.035,0),(.691,.07,.573),IVORY,.034)
    if model=='Park':
        tree(g,-.093,.014,.171,.623,0,.061)
        g.cyl((.152,.097,.106),.135,.077,BANK,14)
        g.ball((.154,.217,.107),(.112,.148,.111),'#6db846:leaf',10)
        return
    wall='#d47038:stone' if model=='Inn' else '#f7ddaa:stone'
    g.box((0,.318,0),(.59,.506,.447),wall,.02)
    for s in [-1,1]:
        g.box((0,.31,s*.227),(.209,.447,.025),RED,.011)
        for x in [-.204,.204]:
            g.box((x,.347,s*.231),(.128,.229,.032),WOOD)
            g.box((x,.347,s*.249),(.086,.188,.012),LIGHT)
            g.box((x,.347,s*.258),(.012,.192,.01),WOOD)
        g.box((s*.298,.337,0),(.021,.18,.27),TEAL)
        for t in [-1,1]:
            g.cyl((t*.279,.314,s*.24),.022,.512,RED,7)
    for i in range(5):
        g.box((0,.563+i*.043,0),(.708-.027*i,.057,.574-.116*i),TEAL,.014)
    g.beam((-.332,.775,0),(.332,.775,0),.019,GOLD)
    if model=='Hall':
        for x in [-.257,0,.257]:
            g.cyl((x,.304,.267),.027,.481,IVORY,8)
        g.box((0,.828,0),(.436,.076,.222),RED,.016)
    for x in (-.249,.249):
        g.ball((x,.484,.279),(.048,.069,.048),'#ef3728:lamp',9)
