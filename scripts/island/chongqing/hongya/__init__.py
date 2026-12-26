"""A riverfront village on stilts, with stepped balconies and swooping tiled eaves."""
INK='#173545:tile'
TILE='#265367:tile'
JADE='#307576:tile'
GILT='#ffb136:gold'
RED='#b53820:lacquer'
CEDAR='#844127:wood'
POST='#5e3020:wood'
LANTERN='#ff4421:lamp'
PAPER='#ffe5ad:stone'
HONEY='#ffa749:window'
PANE='#fed584:window'


def roof(g,x,y,z,w,d,rise,top=False):
    # Four flared slopes. Along each slope the eave curls up at both corners.
    a,b=w/2,d/2
    r=max(.026,a-b*.77) if not top else a*.425
    def position(t,u,side,end):
        xx=(a*(1-t)+t*r)*(1 if end else u)
        zz=b*(1-t)*(u if end else 1)
        h=rise*(t**1.6)+(.084 if top else .058)*(abs(u)**4)*(1-t)**1.8
        return (x+xx*side,y+h,z+zz*side)
    n=6 if g.compact else 10
    m=3 if g.compact else 4
    for side in [-1,1]:
        for end in [False,True]:
            def at(t,u):
                return position(t,u,side,end)
            v=[at(i/m,2*j/n-1) for i in range(m+1) for j in range(n+1)]
            f=[]
            for i in range(m):
                for j in range(n):
                    k=i*(n+1)+j
                    face=(k,k+1,k+n+2,k+n+1)
                    if i==m-1 and end: face=face[:3]
                    f.append(tuple(reversed(face)) if end else face)
            g.mesh(v,f,JADE if top else TILE,True)
            for j in range(n):
                a0,a1=v[j],v[j+1]
                g.beam(a0,a1,.021,INK,5)
                if not g.compact:
                    g.beam((a0[0],a0[1]-.022,a0[2]),(a1[0],a1[1]-.022,a1[2]),.012,GILT,5)
            for j in range(0,n,2 if not g.compact else n):
                for i in range(m):
                    k=i*(n+1)+j
                    g.beam(v[k],v[k+n+1],.013,INK if j else GILT,4)
        g.beam((x+side*r,y+rise,z),(x+side*(r+.071),y+rise+.042,z),.023,GILT,7)
    g.beam((x-r,y+rise,z),(x+r,y+rise,z),.028,INK,8)
    g.box((x,y-.036,z),(w*.83,.069,d*.819),RED,.015)


def lantern(g,x,y,z,s=1):
    g.cyl((x,y+.068*s,z),.014*s,.066*s,POST,7)
    g.ball((x,y,z),(.059*s,.069*s,.059*s),LANTERN,9)
    g.cyl((x,y-.067*s,z),.026*s,.022*s,GILT,8)
    g.cyl((x,y-.101*s,z),.014*s,.049*s,RED,6)


def house(g,x,z,w,d,y0,floors,dy,tone):
    body=w-.173
    depth=d-.243
    # Projecting galleries in front of an exposed timber frame.
    g.box((x,y0+dy*floors/2,z),(body,dy*floors,depth),tone,.014)
    bays=3 if w<1.051 else 4
    for i in range(floors):
        y=y0+i*dy
        g.box((x,y+.027,z),(w-.071,.061,d-.043),POST,.009)
        g.box((x,y+.057,z),(w-.065,.021,d-.05),GILT,.008)
        for side in (-1,1):
            front=z+side*depth*.5
            g.box((x,y+.242,front),(.944*body,.225,.038),POST)
            for j in range(bays):
                px=x+((j+.5)/bays-.5)*body
                g.box((px,y+.241,front+side*.023),(body/bays*.775,.167,.026),
                      PANE if (i+2*j)%4 else HONEY)
                if not g.compact:
                    g.box((px,y+.241,front+side*.041),(.016,.182,.014),RED)
                    g.box((px,y+.272,front+side*.042),(body/bays*.81,.011,.014),CEDAR)
            for j in range(bays+1):
                px=x+(j/bays-.5)*body
                g.box((px,y+.215,front+side*.069),(.042,dy-.012,.042),RED)
            g.box((x,y+.154,front+side*.097),(w-.112,.026,.039),RED,.008)
            if not g.compact and side==1:
                for j in range(bays*3+1):
                    px=x+(j/(bays*3)-.5)*body
                    g.box((px,y+.101,front+side*.097),(.013,.092,.016),CEDAR)
            g.box((x+side*body*.5,y+.237,z),(.023,.173,depth*.65),HONEY)
            g.box((x+side*(body*.5+.014),y+.237,z),(.025,.191,.025),POST)
        if i+1<floors:
            g.box((x,y+dy-.029,z),(w-.051,.064,d-.05),INK,.017)
            g.box((x,y+dy-.057,z),(w-.035,.014,d-.033),GILT)
        if i%2==0 or i==floors-1:
            for side in [-1,1]:
                lantern(g,x+side*(body*.5+.016),y+dy-.115,z+d*.5,.845)
    roof(g,x,y0+floors*dy,z,w,d,.192 if floors>=3 else .146,floors>=3)


def hongya(g):
    g.box((0,.057,0),(3.467,.116,1.426),'#b28159:stone',.043)
    # A deep recessed arcade below the two upper wings.
    for j in range(15):
        x=-1.596+j*.228
        g.cyl((x,.266,.43),.043,.374,POST,8)
        g.cyl((x,.141,.43),.067,.109,'#e1b787:stone',8)
        if j%2==0:
            g.beam((x,.154,.428),(x+.183,.428,.428),.019,CEDAR)
    g.box((0,.262,.023),(3.291,.301,.732),CEDAR,.027)
    for i in range(12):
        x=-1.441+i*.262
        g.box((x,.246,.393),(.118,.18,.022),HONEY)
    g.box((0,.456,0),(3.424,.108,1.309),RED,.015)
    g.box((0,.516,0),(3.453,.045,1.334),GILT,.01)
    # Spines of dark tiled roofs step up away from the water.
    house(g,-1.159,-.306,1.127,.934,.538,3,.429,'#d86c37:stone')
    house(g,-.03,-.288,1.22,.986,.538,4,.459,'#e18b4b:stone')
    house(g,1.131,-.287,1.152,.967,.538,3,.491,'#af4d2b:stone')
    for x,w,y,n in [(-1.277,.951,.538,1),(-.392,.86,.538,2),(.487,.923,.538,1),(1.364,.793,.538,2)]:
        house(g,x,.424,w,.682,y,n,.403,'#d9924d:stone')
    # Stairway to the entrance, paired lantern chains and a wooden gate.
    for j in range(4):
        g.box((.413,.067+j*.053,.692-j*.062),(.457,.067+j*.106,.178),PAPER,.01)
    g.box((.413,.267,.504),(.423,.297,.176),POST,.01)
    g.box((.413,.265,.6),(.248,.279,.026),RED)
    for x in (-1.677,1.674):
        for j in range(4):
            lantern(g,x,.699+j*.184,.339,1.03)
