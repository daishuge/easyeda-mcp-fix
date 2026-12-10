"""Read-only guard: compare saved runtime part identity with raw JLCEDA netlist.

Do not infer persistence from a mutation response or DRC. Export both inputs
from the same project/page after saving; this tool never renumbers the design.
"""
from pathlib import Path
import argparse,json,hashlib

FIELDS=('Designator','Value','Supplier Part','Manufacturer Part','Device','Symbol','Footprint')
def source_parts(path):
    attributes={}
    for n,line in enumerate(Path(path).read_text(encoding='utf-8').splitlines(),1):
        if not line.strip():continue
        if '||' not in line:raise ValueError(f'Expected runtime records at line{n}')
        h,payload=line.split('||',1);head=json.loads(h);data=json.loads(payload.rstrip('|'))
        if head.get('type')=='ATTR' and data.get('parentId'):
            attributes.setdefault(data['parentId'],{})[data.get('key')]=data.get('value')
    out={}
    for primitive,props in attributes.items():
        uid=props.get('Unique ID');ref=props.get('Designator')
        if not uid or not ref:continue
        if str(props.get('Convert to PCB','yes')).lower()=='no':continue
        if uid in out:
            for key in FIELDS:
                if key in props and key in out[uid]['props'] and props[key]!=out[uid]['props'][key]:
                    raise ValueError(f'Conflicting multipart identity {uid}: {key}')
        else:out[uid]={'primitive':primitive,'props':props}
    return out

def verify(runtime,netlist,uids=None):
    expected=source_parts(runtime);data=json.loads(Path(netlist).read_text(encoding='utf-8-sig'))
    if isinstance(data,str):data=json.loads(data)
    actual=data.get('components',data);errors=[];checks=0;inherited=[]
    wanted=set(uids) if uids else set(expected)
    if not wanted:errors.append('No native part identities were read; empty input cannot pass')
    for uid in sorted(wanted):
        checks+=1
        if uid not in expected or uid not in actual:
            errors.append(f'{uid}: missing in saved source or netlist');continue
        props=expected[uid]['props'];netprops=actual[uid].get('props',{})
        for key in FIELDS:
            if key not in props:continue
            if props[key] is None:
                # Runtime null inherits the library value; it is not a literal
                # null footprint. Do not invent a comparison from this export.
                inherited.append({'uid':uid,'field':key});continue
            checks+=1
            if props[key]!=netprops.get(key):
                errors.append(f'{uid} {key}: source={props[key]!r} netlist={netprops.get(key)!r}')
    return {'passed':not errors,'checks':checks,'partsCompared':len(wanted),'errors':errors,'inheritedFieldsNotCompared':inherited,
      'scope':'Explicit saved-source/netlist identity only; inherited fields require separate native/library verification. Not electrical, geometry, PCB or physical acceptance.',
      'inputSha256':{str(p):hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in [runtime,netlist]}}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',required=True,type=Path)
    parser.add_argument('--netlist',required=True,type=Path)
    parser.add_argument('--uid',action='append')
    args=parser.parse_args();result=verify(args.source,args.netlist,args.uid)
    print(json.dumps(result,ensure_ascii=False,indent=2))
    raise SystemExit(0 if result['passed'] else 1)
