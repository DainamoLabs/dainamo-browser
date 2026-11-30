"""Generates the Dainamo turbine-D logo SVGs from a parametric description.

Geometry was fitted to the original emblem (resources/brand/dainamo-logo-source.png):
a D outline (straight left side, elliptical right arc), a hub ring, and one crescent blade
bounded by three circular edges, rotated 8 times around the hub.

Usage: python3 scripts/brand/generate-logo.py [span]   then   npm run brand:icons
"""
import math, sys, os
ORANGE='#fc8f01'
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'resources', 'brand') + os.sep
# ---- parametric description, in source-pixel units (1254px canvas) ----
HUB=(626.5,639.3); HUB_RO=110.5; HUB_RI=68.0
BLADE_RIN=126.0
# blade edges as circles in blade-local frame (origin=hub centre, x right, y down)
L_C=(147.9,-262.2,312.8)   # leading (concave) edge
H_C=(291.9,-102.9,257.5)   # trailing (convex) edge
O_C=(85.1,-12.1,284.1)     # outer edge
D_X0=125.0; D_Y0=125.0; D_Y1=1136.0
D_OUT=(684.0,469.5)        # straight top/bottom end here, then elliptical arc (cx, rx); ry from height
D_IN=(196.5,189.5,1071.5,669.5,412.0)  # inner x0,y0,y1,cx,rx
# ---- target frame ----
VB=256; SPAN=float(sys.argv[1]) if len(sys.argv)>1 else 224.0
W=1153.5-D_X0; Hh=D_Y1-D_Y0
S=SPAN/W
OX=VB/2-S*(D_X0+W/2); OY=VB/2-S*(D_Y0+Hh/2)
def T(x,y): return (OX+S*x, OY+S*y)
def f(v):
    s='%.1f'%v
    s=s.rstrip('0').rstrip('.') if '.' in s else s
    return '0' if s=='-0' else s
def pt(p): return f(p[0])+' '+f(p[1])
def cc_int(c1,r1,c2,r2):
    dx,dy=c2[0]-c1[0],c2[1]-c1[1]; d=math.hypot(dx,dy)
    a=(r1*r1-r2*r2+d*d)/(2*d); h=math.sqrt(max(r1*r1-a*a,0))
    mx,my=c1[0]+a*dx/d,c1[1]+a*dy/d
    return [(mx-h*dy/d,my+h*dx/d),(mx+h*dy/d,my-h*dx/d)]
def pick(cands,near):
    return min(cands,key=lambda p:math.hypot(p[0]-near[0],p[1]-near[1]))
def pol(r,deg): return (r*math.cos(math.radians(deg)), r*math.sin(math.radians(deg)))
O=(0,0)
P1=pick(cc_int(O,BLADE_RIN,L_C[:2],L_C[2]),pol(126,23))
P2=pick(cc_int(L_C[:2],L_C[2],O_C[:2],O_C[2]),pol(369,-5))
P3=pick(cc_int(O_C[:2],O_C[2],H_C[:2],H_C[2]),pol(345,26))
P4=pick(cc_int(H_C[:2],H_C[2],O,BLADE_RIN),pol(126,34))
def sweep(c,a,m,b):
    ang=lambda p: math.atan2(p[1]-c[1],p[0]-c[0])
    da=(ang(m)-ang(a))%(2*math.pi); db=(ang(b)-ang(a))%(2*math.pi)
    return 1 if da<db else 0
SW=[sweep(L_C,P1,pol(240,9.2),P2), sweep(O_C,P2,pol(363,12),P3), sweep(H_C,P3,pol(240,34.8),P4), sweep(O,P4,pol(126,28),P1)]
def rot(p,k):
    a=math.radians(45*k); x,y=p
    return (HUB[0]+x*math.cos(a)-y*math.sin(a), HUB[1]+x*math.sin(a)+y*math.cos(a))
d=[]
# D outline (outer + inner, evenodd)
ry_o=Hh/2; cyd=D_Y0+ry_o
a=T(D_X0,D_Y0); b=T(D_OUT[0],D_Y0); c=T(D_OUT[0],D_Y1); e=T(D_X0,D_Y1)
d.append('M%sH%sA%s %s 0 0 1 %sH%sZ'%(pt(a),f(b[0]),f(S*D_OUT[1]),f(S*ry_o),pt(c),f(a[0])))
x0,y0,y1,icx,irx=D_IN; iry=(y1-y0)/2
a=T(x0,y0); b=T(icx,y0); c=T(icx,y1)
d.append('M%sH%sA%s %s 0 0 1 %sH%sZ'%(pt(a),f(b[0]),f(S*irx),f(S*iry),pt(c),f(a[0])))
# hub ring
for r in (HUB_RO,HUB_RI):
    l=T(HUB[0]-r,HUB[1]); R=f(S*r)
    d.append('M%sa%s %s 0 1 0 %s 0a%s %s 0 1 0 -%s 0Z'%(pt(l),R,R,f(2*S*r),R,R,f(2*S*r)))
# blades
radii=[L_C[2],O_C[2],H_C[2],BLADE_RIN]
for k in range(8):
    pts=[T(*rot(p,k)) for p in (P1,P2,P3,P4)]
    s='M'+pt(pts[0])
    for i in range(4):
        R=f(S*radii[i]); s+='A%s %s 0 0 %d %s'%(R,R,SW[i],pt(pts[(i+1)%4]))
    d.append(s+'Z')
D=''.join(d)
D=D.replace(' -','-')
def svg(fill,extra=''):
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">'
            '<path fill="%s" fill-rule="evenodd" d="%s"/></svg>\n'%(fill,D))
open(OUT+'dainamo-logo.svg','w').write(svg(ORANGE))
open(OUT+'dainamo-logo-mono.svg','w').write(svg('currentColor'))
# app icon: Apple macOS grid: 824px tile centred on 1024 canvas, corner radius 22.5% of tile; mark spans ~70% of tile
TILE=824; TO=(1024-TILE)/2; RX=TILE*0.225
MARK=TILE*0.70  # width of D
sc=MARK/SPAN; off=512-128*sc
icon=('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">'
      '<rect x="%s" y="%s" width="%d" height="%d" rx="%s" fill="#111113"/>'
      '<path transform="translate(%s %s) scale(%s)" fill="%s" fill-rule="evenodd" d="%s"/></svg>\n')%(
      f(TO),f(TO),TILE,TILE,f(RX),f(off),f(off),'%.4f'%sc,ORANGE,D)
open(OUT+'dainamo-app-icon.svg','w').write(icon)
print('P',P1,P2,P3,P4,'SW',SW)
for n in ('dainamo-logo.svg','dainamo-logo-mono.svg','dainamo-app-icon.svg'): print(n,os.path.getsize(OUT+n))
