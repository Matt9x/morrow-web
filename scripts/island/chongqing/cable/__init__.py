"""Twin tapered trestles and a suspended Yangtze cable car. The origin is at the rope."""

def pylon(g):
    steel='#213e51:tile'
    red='#da492f:lacquer'
    pale='#ffeace:porcelain'
    g.box((0,.067,0),(.712,.134,.946),'#ddae74:stone',.044)
    for s in [-1,1]:
        for j in [-1,1]:
            g.box((s*.251,.163,j*.321),(.16,.138,.151),steel,.019)
            g.beam((s*.251,.184,j*.321),(s*.098,1.76,j*.123),.045,red,8)
            for k in range(4):
                t=k/4; t1=(k+1)/4
                def post(t,a,b):
                    return (s*a*(.251-.153*t),.184+t*1.576,j*b*(.321-.198*t))
                g.beam(post(t,1,1),post(t1,-1,1),.017,pale,6)
                g.beam(post(t,1,1),post(t1,1,-1),.017,red,6)
    for i in range(4):
        t=(i+1)/4
        g.box((0,.184+t*1.576,0),(.595-.306*t,.043,.728-.396*t),red,.01)
    g.box((0,1.819,0),(.353,.092,.97),pale,.029)
    g.box((0,1.892,0),(.394,.077,.998),red,.02)
    for i in range(5):
        g.box((0,1.939,(i-2)*.082),(.265,.023,.035),pale,.009)
    for side in [-1,1]:
        g.box((0,1.797,side*.286),(.359,.074,.106),steel,.021)
        g.ball((0,1.977,side*.413),(.044,)*3,'#ff5a3a:lamp',8)
        g.cyl((0,1.937,side*.413),.042,.07,steel,8)

def cabin(g):
    metal='#283f50:tile'
    white='#fff1d2:porcelain'
    red='#df3225:lacquer'
    g.box((0,-.016,0),(.216,.078,.093),metal,.017)
    for x in [-.071,.071]:
        g.beam((x,-.009,-.056),(x,-.009,.056),.042,metal,12)
        g.beam((x,-.009,-.063),(x,-.009,.063),.023,'#e5a935:gold',10)
    for s in [-1,1]:
        g.beam((s*.083,-.056,0),(s*.172,-.287,0),.024,metal)
    g.box((0,-.519,0),(.726,.476,.419),white,.061)
    g.box((0,-.664,0),(.746,.178,.439),red,.035)
    g.box((0,-.763,0),(.676,.054,.402),metal,.023)
    g.box((0,-.322,0),(.76,.064,.443),red,.019)
    for j in [-1,1]:
        g.box((j*.231,-.279,0),(.191,.039,.271),white,.014)
        g.box((j*.231,-.257,0),(.141,.012,.22),'#3e636a:tile',.006)
    for s in [-1,1]:
        g.box((s*.364,-.464,0),(.024,.204,.327),'#16516b:glass',.009)
        g.box((0,-.57,s*.214),(.715,.044,.025),'#fdb11c:gold')
        for i in range(5):
            g.box(((i-2)*.136,-.461,s*.21),(.112,.183,.029),'#164961:glass',.009)
        g.box((s*.373,-.67,0),(.016,.061,.172),'#ffad36:window',.008)
        g.box((0,-.66,s*.219),(.014,.159,.008),metal)
        for x in [-.27,.27]:
            g.box((x,-.672,s*.217),(.076,.038,.017),white)
