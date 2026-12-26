"""Canton Tower: two staggered rings connected by a ruled hyperboloid lattice."""
from math import pi, sin, cos, sqrt
from kit import TAU

IVORY='#f8f1e4:porcelain'
FIN='#b1e3ed:porcelain'
FRAME='#387696:tile'
GILT='#eeb661:gold'
PANES='#7addec:glass'


def lattice_point(t,a,twist=1):
    # Each load-bearing member is straight, the envelope pinches at the waist.
    top=a+2.274*twist
    return ((1-t)*.673*sin(a)+t*.50*sin(top),.19+3.442*t,
            (1-t)*.673*cos(a)+t*.50*cos(top))


def radius(t):
    x,_,z=lattice_point(t,0)
    return sqrt(x*x+z*z)


def canton(g):
    n=24 if g.compact else 40
    bars=12 if g.compact else 20
    for y,r,h,top,color in [
        (.044,.847,.088,.837,'#d79963:stone'),(.105,.825,.056,.803,IVORY),
        (.143,.778,.027,.768,GILT),(.18,.767,.052,.731,FRAME),
        (.254,.545,.145,.497,PANES),(.327,.518,.025,.494,IVORY)
    ]:
        g.cyl((0,y,0),r,h,color,n,top=top)
    # Turquoise observation glazing underneath the light, open external steel cage.
    steps=16 if g.compact else 30
    def sleeve(t,k):
        r=radius(t)*k
        return [(r*sin(TAU*i/n),.19+3.442*t,r*cos(TAU*i/n)) for i in range(n)]
    faces=[(i,(i+1)%n,n+(i+1)%n,n+i) for i in range(n)]
    for j in range(steps):
        t=j/steps
        u=(j+1)/steps
        k=.71 if t<.38 or t>.68 else .63
        col=['#2978ab','#318ab1','#3b9fbc','#57bbd0','#98dfe4'][min(4,int(5*t))]
        g.mesh(sleeve(t,.692)+sleeve(u,.692),faces,col+':glass',True)
        if j%2==0 or not g.compact:
            g.mesh(sleeve(t,k+.064)+sleeve(t+.008,k+.064),faces,'#acdfef:glass',True)
    for j in range(bars):
        a=TAU*j/bars
        g.beam(lattice_point(0,a),lattice_point(1,a),.024,IVORY,7)
        g.beam(lattice_point(0,a,-1),lattice_point(1,a,-1),.0135,FIN,5)
        g.cyl(lattice_point(.012,a),.042,.114,GILT,9,top=.036)
    for j in range(1,19,2 if g.compact else 1):
        t=j/19
        g.mesh(sleeve(t,1.026)+sleeve(t+.006,1.026),faces,IVORY,True)
    # Three raised observation rings and a glass crown.
    for y,h,r,top,color in [
        (3.274,.092,.363,.401,FRAME),(3.336,.043,.415,.433,IVORY),
        (3.429,.143,.412,.447,'#195889:glass'),(3.513,.036,.468,.473,GILT),
        (3.572,.082,.463,.491,PANES),(3.652,.074,.529,.511,IVORY),
        (3.705,.046,.484,.462,FRAME),(3.753,.061,.369,.353,PANES),
        (3.79,.035,.344,.325,IVORY)
    ]:
        g.cyl((0,y,0),r,h,color,n,top=top)
    for i in range(12):
        a=TAU*i/12
        x,z=sin(a)*.431,cos(a)*.431
        g.ball((x,3.756,z),(.066,.072,.066),'#8cdbff:glass',10)
        if not g.compact:
            g.cyl((x,3.713,z),.052,.056,GILT,9)
            g.beam((.4*sin(a),3.35,.4*cos(a)),(.453*sin(a),3.51,.453*cos(a)),.012,FIN,6)
    for y,h,r,top,color in [
        (3.84,.092,.216,.162,FRAME),(3.952,.161,.127,.098,IVORY),
        (4.109,.211,.073,.053,FIN),(4.339,.311,.042,.025,IVORY),
        (4.542,.147,.021,.015,GILT)
    ]:
        g.cyl((0,y,0),r,h,color,12,top=top)
    for y,r in [(3.963,.133),(4.113,.082),(4.254,.065),(4.421,.049)]:
        g.cyl((0,y,0),r,.037,'#ef6261:lamp',12)
    g.ball((0,4.61,0),(.042,)*3,'#fc4942:lamp',9)
