"""River terraces and the mountain skyline. All heights are relative to the same water plane."""
from math import cos, sin, atan, pi
from random import Random
from kit import TAU
from terrain import tree, turned
from shanghai.riverfront import section, cap, RX, RZ

LEAF='#8ecc42:leaf'
STONE='#f0bf8b:stone'
PAPER='#ffe4b4:stone'
GOLD='#ffb94e:gold'
SLATE='#29566a:tile'
LAMP='#ffcb67:window'


def center(x):
    return 1.34+.44*cos((x+1.15)*.83)


def bank(x,s,extra=0):
    return max(-cap(x),min(cap(x),center(x)+s*(.84+extra)))


def water(g):
    section(g,lambda x:[(.218,bank(x,s)) for s in [-1,1]],'#14a69e')


def plinth(g,x,y,z,w,d,angle=0,green=True):
    def block(y0,y1,width,depth,c,b):
        g.box((x,(y0+y1)/2,z),(width,y1-y0,depth),c,b,angle)
    block(.238,y-.054,w,d,'#bb8259:stone',.065)
    block(y-.116,y-.035,w+.024,d+.024,STONE,.032)
    block(y-.069,y,w+.05,d+.05,LEAF if green else PAPER,.034)


def rock(g,x,z,w,d,h,seed):
    # Warm lower strata, a shaded blue-green ridge, then broad patches of moss.
    def shape(t,r,y):
        k=r*(1+.046*sin(5*t+seed)+.035*cos(3*t))
        return x+k*w*sin(t)+y*.055,.27+h*y,z+d*k*cos(t)
    levels=[(.947,0),(1,.136),(.974,.395),(.93,.44),(.948,.63),(.918,.67),(.855,.86),(.79,.948),(.687,1)]
    colors=['#925641:stone','#af7350:stone','#c38f61:stone','#b57d56:stone','#c19368:stone',
            '#997153:stone','#699442:leaf','#81bb3e:leaf','#a1d34a:leaf']
    turned(g,shape,levels,colors,13 if g.compact else 24)


def steps(g,x,z,y,n,w,angle):
    for i in range(n):
        t=(i+.5)/n
        k=i*.112
        level=.329+(y-.329)*t
        g.box((x-k*sin(angle),(level+.276)/2,z-k*cos(angle)),(w,level-.276,.154),PAPER,.022,angle)
        if not g.compact:
            g.box((x-k*sin(angle),level+.005,z-k*cos(angle)),(w*.91,.012,.032),STONE,.004,angle)
    for s in (-1,1):
        def point(i):
            return (x+s*w*.49*cos(angle)-i*.112*sin(angle),.47+(y-.329)*i/n,
                    z-s*w*.49*sin(angle)-i*.112*cos(angle))
        for i in range(0,n,2):
            a,b,c=point(i)
            g.cyl((a,b-.075,c),.021,.183,'#914633:wood',7)
        g.beam(point(0),point(n-1),.019,'#a0472c:lacquer',7)


def land(g,plan):
    g.lawn_y=.31
    def rim(t,r,y):
        q=r+.014*min(1,max(0,-y))*sin(39*t+.65*sin(6*t))
        return RX*q*sin(t),y,RZ*q*cos(t)
    turned(g,rim,[(.762,-1.22),(.828,-1.181),(.916,-1.014),(.957,-.857),(.989,-.484),
          (1,-.185),(.997,-.067),(.987,.02),(1,.125),(.995,.191)],
          [c+':stone' for c in ['#964e40','#bf6947','#db8959','#ebaa71','#ffce91',
                                 '#ffdfaa','#ffebc4','#dda76f','#b87950','#c88858']],108 if g.compact else 200)
    for s in (-1,1):
        section(g,lambda x:[(.31,z) for z in sorted([bank(x,s),s*cap(x)])],LEAF)
        section(g,lambda x:[(.168,bank(x,s)),(.317,bank(x,s))][::s],STONE)
        def side(x):
            z=s*cap(x)
            if abs(z-center(x))<.84:
                return [(.218,z),(.154,z)][::s]
            return [(.31,z),(.15,z)][::s]
        section(g,side,'#7eb841:leaf')
        for a,b,y,col in [(0,.084,.332,'#d89659:stone'),(.084,.29,.325,PAPER),(.29,.326,.32,'#cd996b:stone')]:
            section(g,lambda x:[(y,bank(x,s,j)) for j in (a,b)[::s]],col)
        for i in range(39):
            x=-4.37+.23*i
            z=bank(x,s,.059)
            if abs(z)>cap(x)-.095 or abs(x+3.47)<.29 or (s<0 and x>3.03): continue
            yaw=atan(.3652*sin((x+1.15)*.83))
            g.box((x,.304,z),(.213/cos(yaw),.119,.112),PAPER,.022,yaw)
            if i%3==0:
                g.cyl((x,.408,z),.034,.105,SLATE,8)
                g.cyl((x,.478,z),.048,.037,GOLD,8)
            if i%8==5:
                g.cyl((x,.553,z),.017,.391,SLATE,8)
                g.cyl((x,.374,z),.055,.089,SLATE,8)
                g.cyl((x,.733,z),.082,.135,LAMP,8)
                g.cyl((x,.822,z),.115,.059,SLATE,8,top=.04)
                g.ball((x,.867,z),(.036,)*3,GOLD,7)
    # Staggered retaining walls under the north bank, with stairs down to the pier.
    h=plan['landmarks']['Hongya']
    plinth(g,h['x'],h['y'],h['z'],3.65,1.714,green=False)
    for k in range(16):
        x=h['x']-1.711+k*.228
        g.box((x,.544,.394),(.219,.332,.073),'#db9567:stone' if k%3 else '#d5ac78:stone',.025)
        if k%4==0:
            g.box((x,.545,.443),(.08,.419,.094),'#b26746:stone',.019)
    steps(g,-1.36,.85,.801,5,.608,0)
    steps(g,.641,.25,.803,8,.322,0)
    l=plan['landmarks']['Liziba']
    plinth(g,l['x'],l['y'],l['z'],1.75,1.37,l['yaw'],False)
    steps(g,2.092,.017,.792,7,.635,-.27)
    p=plan['landmarks']['Pylon']
    f=plan['farPylon']
    for a in [p,f]:
        plinth(g,a['x'],a['y'],a['z'],1.04,1.15,.452,False)
    for plot in plan['plots']:
        plinth(g,plot['x'],plot['y'],plot['z'],.878,.772,plot['yaw'])
    # Successive levels rise behind the shopfronts and viaduct.
    for i,(x,z,w,d,h) in enumerate([
        (-3.04,-1.62,.726,.665,.897),(-1.78,-2.79,1.16,.903,1.25),
        (-.26,-2.62,1.02,.896,1.14),(1.39,-2.66,1.42,.972,.892),
        (3.35,-1.57,.681,.566,.651),(3.8,-.81,.628,.572,.52),
        (-.64,-3.52,1.1,.56,1.43),(-2.46,-2.13,.894,.714,1.193),
    ]):
        rock(g,x,z,w,d,h,i)
    for a,b,c,d in [(3.3,.439,.304,.243),(3.15,.31,.254,.211),(3.854,.408,.43,.213),
                    (4.044,.293,.372,.212),(-3.041,.32,.373,.173),(-2.807,.363,.487,.209),
                    (.328,.32,.419,.141),(.424,.31,.362,.132)]:
        g.ball((a,b,c),(d,d*1.12,d*1.08),'#679e41:leaf',9)
    for j in range(19):
        t=-.82+j*.092
        x,z=4.18*sin(t),3.912*cos(t)
        if abs(z-center(x))<1.03: continue
        g.box((x,.306,z),(.359,.062,.218),PAPER,.021,t)
    rng=Random(821)
    for i in range(108):
        t=TAU*i/108
        x,z=RX*.968*sin(t),RZ*.968*cos(t)
        if abs(z-center(x))<.92: continue
        radius=rng.uniform(.117,.207)
        g.ball((x,.31,z),(radius*1.23,radius*.81,radius*1.07),rng.choice([
            '#95cd2f:leaf','#5eb63b:leaf','#94c934:leaf','#4ea255:leaf']),8)
        if i%4==0:
            for j in range(4):
                g.ball((x*1.025+.043*sin(j*2),.261-j*.064,z*1.026+.032*cos(j*1.3)),
                       (.082-j*.007,.094,.088),'#6cb738:leaf',7)
        if i%3==0 and not g.compact:
            for j in range(4):
                g.ball((x+.112*sin(2*j),.33+.77*radius,z+.095*cos(2*j)),(.051,)*3,
                        '#ff7d65:leaf' if i%2 else '#ffcc3d:leaf',7)


def garden(g):
    # A skyline with a glazed, gently curved skybridge above the rocky spine.
    for i in range(4):
        x=-.69+i*.466
        z=-3.22-.086*cos((i-1.5)*.8)
        base=1.12
        top=3.492+.043*cos((i-1.5)*1.38)
        g.box((x,(top+base)*.5,z),(.398,top-base,.493),'#4489ab:glass',.052)
        for side in (-1,1):
            g.box((x+side*.176,(top+base)/2,z+.232),(.04,top-base,.07),'#ceddec:porcelain',.014)
        for j in range(1,13,2 if g.compact else 1):
            y=base+j*(top-base)/13
            g.box((x,y,z),(.417,.025,.504),'#9dd0db:glass',.009)
            if (i+j)%3==1:
                g.box((x-.03,y+.052,z+.252),(.185,.047,.013),LAMP)
        g.box((x,top+.012,z),(.413,.094,.515),'#8ed6eb:glass',.026)
    # Elliptical tube with a separate bronze rib at every second panel.
    n=12 if g.compact else 24
    def vault(x,r):
        return [(x,3.535+.17*r*sin(TAU*k/n),-3.25+.17*x*x+.347*r*cos(TAU*k/n)) for k in range(n)]
    for i in range(20):
        x=.107*(i-10)
        sides=[(k,k+n,(k+1)%n+n,(k+1)%n) for k in range(n)]
        g.mesh(vault(x,1)+vault(x+.107,1),sides,'#81cfdb:glass',True)
        if i%2==0:
            g.mesh(vault(x,1.045)+vault(x+.026,1.045),sides,'#f2ca77:gold',True)
    for s in [-1,1]:
        g.mesh(vault(1.07*s,1),[tuple(range(n))[::-s]],'#346e82:glass')
        for i in range(20):
            x=.107*(i-10)
            g.beam((x,3.512,-3.25+.17*x*x+s*.346),(x+.107,3.512,-3.25+.17*(x+.107)**2+s*.346),
                   .015,'#c0f1fc:glass',6)
    for x,z,y,r,h,k in [
        (-4.36,.05,.309,.22,.85,4),(-4.14,-.54,.309,.198,.69,1),
        (-3.18,-.84,.31,.199,.77,2),(-3.169,-1.55,1.03,.245,.881,4),
        (-3.68,-1.98,.31,.267,1.12,2),(-2.29,-3.33,.31,.315,1.37,4),
        (-1.46,-3.78,.31,.254,1,0),(-1.02,-3.41,1.41,.23,.917,4),
        (1.21,-3.64,.31,.261,1.02,2),(1.665,-3.37,.748,.294,1.09,0),
        (2.31,-3.18,.31,.269,.978,4),(3.89,-1.94,.31,.191,.898,0),
        (4.36,-1.02,.31,.165,.78,2),(4.28,.083,.31,.215,.728,1),
        (2.792,-.31,.31,.213,.847,4),(.565,-1.23,.31,.187,.713,2),
        (-3.017,.285,.766,.145,.518,2),(-.07,.37,.31,.174,.552,0),
        (-3.06,2.54,.31,.14,.601,0),(-1.73,3.497,.31,.153,.563,2),
        (-.66,3.102,.31,.15,.58,1),(.709,3.62,.31,.177,.716,0),
        (1.931,3.354,.31,.177,.729,2),(2.969,2.642,.31,.162,.692,4),
        (3.997,1.85,.31,.169,.731,1),(1.633,2.441,.31,.119,.446,0),
        (1.515,-.329,.31,.139,.566,0),(2.352,-.338,.31,.165,.806,4),
        (-3.887,-.049,.31,.192,.988,0),(-3.489,-.71,.31,.178,.771,4),
    ]:
        tree(g,x,z,r,h,k,y)
        for j in range(3):
            g.ball((x+.128*sin(2*j),y+.059,z+.129*cos(2*j)),(.111,.09,.111),
                   ['#69b236:leaf','#a2d331:leaf','#30875b:leaf'][j],8)


def ridge(g):
    # Backdrop of soft crags. These start behind the carved monorail tunnel.
    for i,(x,z,w,h) in enumerate([(-2.46,-3.33,.54,2.715),(-1.971,-3.199,.76,3.48),
                                   (-1.18,-3.51,.508,2.66),(1.511,-3.05,.585,2.64),(2.03,-2.953,.546,2.047)]):
        def shape(t,r,y):
            k=w*r*(1+.072*cos(t*4+i))
            return (x+k*sin(t)+.091*y,.305+y*h,z+.57*k*cos(t)-.079*y)
        turned(g,shape,[(1,0),(.981,.36),(.851,.68),(.704,.863),(.54,.949),(.31,.99),(.11,1)],
               [c+':leaf' for c in ['#164a61','#146866','#208983','#26a48d','#46b28b','#71c883','#9bd666']],
               14 if g.compact else 28)
