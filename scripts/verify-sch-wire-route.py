"""Preflight orthogonal routes against foreign native component-pin contacts.

Input pin units: array of {primitiveId, designator, pins:[{x,y,net,...}]}.
Input routes: array of {ref,pin,net,line:[x0,y0,x1,y1,...]} polylines.
Use pin geometry/nets from the accepted source, including replaced pin anchors
whose old wires remain. This checks pin contacts, NOT arbitrary wire vertices,
wire crossings, library identity, connectivity, DRC, or electrical suitability.
"""
import argparse,json,math
from pathlib import Path

def verify(units,routes):
    errors=[];contacts=0
    pins=[p for unit in units for p in unit['pins'] if p.get('net')]
    for index,route in enumerate(routes):
        name=str(route.get('ref','?'))+'.'+str(route.get('pin','?'))
        line=route.get('line',[]);net=route.get('net')
        if not net or len(line)<4 or len(line)%2 or not all(isinstance(v,(int,float)) and math.isfinite(v) for v in line):
            errors.append({'route':name,'kind':'invalid route syntax or intended net'});continue
        points=list(zip(line[::2],line[1::2]))
        for a,b in zip(points,points[1:]):
            if a==b or (a[0]!=b[0] and a[1]!=b[1]):
                errors.append({'route':name,'kind':'zero or nonorthogonal segment','segment':[a,b]});continue
            for p in pins:
                x,y=p['x'],p['y']
                on=abs((b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]))<1e-6 and min(a[0],b[0])-1e-6<=x<=max(a[0],b[0])+1e-6 and min(a[1],b[1])-1e-6<=y<=max(a[1],b[1])+1e-6
                if on and p['net']!=net:
                    contacts+=1;errors.append({'route':name,'kind':'foreign pin contact','intendedNet':net,'foreignNet':p['net'],'xy':[x,y],'segment':[a,b]})
    return {'passed':not errors,'routes':len(routes),'pins':len(pins),'foreignContacts':contacts,'errors':errors,'scope':'Pin contacts and route syntax only; whole-source geometry, native pin-net comparison and strict DRC remain mandatory.'}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pin-units',type=Path,required=True)
    parser.add_argument('--routes',type=Path,required=True)
    parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    out=verify(json.loads(args.pin_units.read_text(encoding='utf-8')),json.loads(args.routes.read_text(encoding='utf-8')))
    text=json.dumps(out,indent=2)+'\n'
    if args.output:args.output.write_text(text,encoding='utf-8')
    print(text,end='');raise SystemExit(0 if out['passed'] else 1)
