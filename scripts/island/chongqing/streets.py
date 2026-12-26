"""Small infill buildings and a scale model of the Liberation Monument."""
from math import pi,cos,sin
from terrain import tree
from .hills import GOLD, SLATE, PAPER, LAMP, STONE

TILE='#244357:tile'
GLASS='#5eabbd:glass'
RED='#bb3824:lacquer'
BRICK='#ea854d:stone'


def neighborhood(g,model):
    g.box((0,.04,0),(.84,.085,.708),PAPER,.041)
    if model=='Garden':
        g.cyl((0,.091,0),.348,.068,'#8aca33:leaf',16)
        tree(g,-.139,-.036,.191,.653,0,.127)
        tree(g,.153,-.105,.147,.562,4,.127)
        g.box((.152,.171,.179),(.332,.105,.124),'#b55726:wood',.018)
        g.box((.152,.244,.114),(.331,.132,.044),'#de943a:wood',.013)
        return
    if model=='Monument':
        for y,r,h,c in [(.102,.349,.081,STONE),(.164,.28,.047,PAPER),(.216,.226,.067,STONE),
                         (.467,.199,.479,PAPER),(.713,.206,.071,GOLD),(.84,.177,.224,PAPER),
                         (.98,.186,.062,SLATE),(1.046,.151,.077,GOLD),(1.134,.065,.105,PAPER)]:
            g.cyl((0,y,0),r,h,c,8,yaw=pi/8)
        for i in range(4):
            a=pi*i/2
            g.box((.164*sin(a),.836,.164*cos(a)),(.129,.135,.014),SLATE,.014,a)
            g.ball((.173*sin(a),.837,.173*cos(a)),(.058,.058,.058),LAMP,12)
            g.box((.19*sin(a),.456,.19*cos(a)),(.083,.288,.014),RED,.008,a)
        g.cyl((0,1.199,0),.045,.107,GOLD,8,top=.012)
        return
    tea=model=='TeaHouse'
    h=.611 if tea else .683
    g.box((0,.349,0),(.665,.54,.52),BRICK if tea else '#f4c983:stone',.022)
    for s in (-1,1):
        for j in range(3):
            x=(j-1)*.197
            for k in range(2):
                g.box((x,.222+k*.244,s*.269),(.135,.149,.023),LAMP if (k+j)%2 else GLASS,.013)
                g.box((x,.222+k*.244,s*.284),(.013,.15,.013),SLATE)
        g.box((s*.338,.381,0),(.019,.198,.345),GLASS)
        for t in (-1,1):
            g.cyl((s*.342,.345,t*.275),.029,.573,RED,8)
        g.box((0,.345,s*.282),(.737,.049,.071),RED,.01)
    if tea:
        for j in range(7):
            g.box(((j-3)*.106,.348,.311),(.106,.062,.144),PAPER if j%2 else RED,.01)
    for i in range(5):
        g.box((0,h+i*.044,0),(.831-.048*i,.069,.688-.143*i),TILE if i%2==0 else SLATE,.021)
    g.box((0,h+.214,0),(.772,.046,.072),GOLD,.018)
    for s in (-1,1):
        g.beam((s*.348,h+.214,0),(s*.399,h+.259,0),.025,SLATE,7)
        g.ball((s*.317,h-.115,.312),(.049,.074,.049),'#ff4a25:lamp',10)
