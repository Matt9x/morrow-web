"""Liziba. The actual train runs through the clear story, in local X."""
from math import pi, sin, cos

CREAM='#fff2d7:porcelain'
OCHRE='#f3ae68:stone'
SUN='#ffbf62:window'
JADE='#2b8b93:lacquer'
GLAZING='#25607b:glass'
RED='#f34927:lacquer'
BLACK='#20374d:tile'


def train(g):
    # Glazed red and cream three-car train with a raked windscreen at each end.
    for i in (-1,0,1):
        x=.63*i
        g.box((x,.054,0),(.49,.103,.181),BLACK,.025)
        g.box((x,.105,0),(.604,.076,.295),BLACK,.026)
        g.box((x,.163,0),(.616,.102,.337),RED,.031)
        g.box((x,.264,0),(.592,.163,.33),CREAM,.032)
        g.box((x,.357,0),(.578,.073,.335),RED,.035)
        g.box((x,.395,0),(.284,.022,.218),'#efebd2:porcelain',.013)
        if i:
            g.box((i*.314,.226,0),(.049,.237,.25),BLACK,.01)
            g.box((x+i*.295,.269,0),(.031,.124,.259),BLACK,.011)
            g.box((x+i*.31,.277,0),(.013,.096,.217),GLAZING,.01)
            for side in (-1,1):
                g.ball((x+i*.309,.157,side*.091),(.009,.019,.024),SUN,8)
        for side in (-1,1):
            for j in range(4):
                a=x+(j-1.5)*.138
                g.box((a,.261,side*.163),(.117,.116,.021),GLAZING,.009)
                if not g.compact:
                    g.box((a,.311,side*.176),(.102,.011,.008),SUN if j==1 else '#8fd7e8:glass')
            g.box((x,.185,side*.169),(.567,.019,.012),'#ffdb63:gold',.007)
            if not g.compact:
                for k in (-1,1):
                    g.box((x+k*.17,.047,side*.094),(.092,.072,.027),'#596773:tile',.017)
                g.box((x,.213,side*.174),(.011,.211,.01),BLACK)


def liziba(g):
    # A three-storey base, a glazed rear gallery, and the stepped residential tower.
    for y,h,n,w,d,col in [(0,.959,3,1.434,1.038,OCHRE),(1.745,1.056,4,1.384,1.021,'#efbb7d:stone')]:
        g.box((0,y+h/2,0),(w,h,d),col,.041)
        for i in range(n):
            floor=y+h*i/n
            mid=floor+h*.51/n
            for side in (-1,1):
                z=side*d*.5
                for k in range(5):
                    x=(k-2)*.263
                    g.box((x,mid,z),(.181,.169,.051),CREAM)
                    g.box((x,mid,z+side*.026),(.139,.132,.023),SUN if (k+i*3+side)%4==0 else GLAZING)
                    if not g.compact:
                        g.box((x,mid,z+side*.039),(.011,.138,.012),CREAM)
                        g.box((x,mid-.09,z+side*.03),(.194,.024,.077),CREAM)
                for j in (-1,0,1):
                    g.box((side*w*.5,mid,j*.269),(.038,.165,.177),CREAM)
                    g.box((side*(w*.5+.017),mid,j*.269),(.022,.124,.138),SUN if (i-j)%3==2 else GLAZING)
                g.box((0,floor+.019,z), (w+.031,.032,.092),CREAM,.01)
                # Sea-green projecting bay balconies on one end.
                x=side*.525
                g.box((x,mid-.06,z+side*.047),(.247,.061,.051),JADE,.012)
                if not g.compact:
                    for px in (-.092,0,.092):
                        g.box((x+px,mid-.008,z+side*.067),(.013,.069,.012),JADE)
                    g.box((x,mid+.029,z+side*.067),(.247,.016,.012),JADE)
    g.box((0,.157,.544),(.395,.298,.038),GLAZING,.015)
    g.box((0,.329,.556),(.48,.078,.121),JADE,.015)
    # The opening has an uninterrupted clearance from Y=1.00 through 1.71, Z=±.245.
    g.box((0,.958,0),(1.548,.081,1.151),JADE,.026)
    g.box((0,1.344,-.471),(1.429,.708,.148),BLACK,.019)
    for j in range(7):
        g.box(((j-3)*.203,1.385,-.385),(.167,.435,.019),GLAZING)
    for x in [-.692,.692]:
        for z in [-.466,.466]:
            g.box((x,1.355,z),(.105,.75,.112),CREAM,.018)
            g.box((x,1.611,z),(.164,.212,.144),OCHRE,.023)
    g.box((0,1.751,0),(1.556,.076,1.155),JADE,.02)
    g.box((0,1.756,.581),(1.26,.087,.028),'#ffc642:gold',.012)
    g.box((0,1.759,.607),(.65,.123,.038),JADE,.016)
    for i in range(4):
        g.box(((i-1.5)*.132,1.761,.63),(.072,.049,.014),SUN,.01)
    g.box((0,2.805,0),(1.457,.073,1.097),CREAM,.021)
    g.box((0,2.849,0),(1.353,.037,.981),'#497b82:tile',.012)
    g.box((-.246,2.94,.077),(.672,.161,.603),OCHRE,.021)
    g.box((-.246,3.021,.077),(.692,.051,.629),CREAM,.016)
    for i in [-1,1]:
        g.cyl((.366,2.927,.197*i),.155,.121,CREAM,12)
        g.cyl((.366,2.998,.197*i),.121,.028,BLACK,12)
        g.cyl((.366,3.014,.197*i),.046,.03,JADE,10)
        if not g.compact:
            for j in range(5):
                a=j*pi*.4
                g.box((.366+.073*sin(a),3.011,.197*i+.073*cos(a)),(.049,.012,.075),JADE,0,a)
