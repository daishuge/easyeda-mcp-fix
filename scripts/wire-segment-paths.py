"""Convert SDK independent segment quadruples to explicit continuous polylines.

Every edge is retraced on return, so branching never invents a diagonal bridge.
Disconnected components require separate creates; one modify must be connected.
"""
from collections import defaultdict
import json,sys

def continuous_paths(line):
    if not isinstance(line,list) or len(line)%4:
        raise ValueError('Expected a flat independent-segment list, length multiple of4')
    import math
    if any(not isinstance(x,(int,float)) or isinstance(x,bool) or not math.isfinite(x) for x in line):
        raise ValueError('Coordinates must be finite numbers')
    edges=set()
    for i in range(0,len(line),4):
        a=tuple(line[i:i+2]);b=tuple(line[i+2:i+4])
        if a!=b:edges.add(tuple(sorted((a,b))))
    adj=defaultdict(set)
    for a,b in edges:adj[a].add(b);adj[b].add(a)
    visited=set();paths=[]
    for start in sorted(adj):
        if all(tuple(sorted((start,n))) in visited for n in adj[start]):continue
        path=[start]
        def walk(a):
            for b in sorted(adj[a]):
                e=tuple(sorted((a,b)))
                if e in visited:continue
                visited.add(e);path.append(b);walk(b);path.append(a)
        walk(start);paths.append([x for p in path for x in p])
    return paths

def one_modify_path(line):
    paths=continuous_paths(line)
    if len(paths)!=1:raise ValueError('One modify needs exactly one connected component; use separate creates')
    return paths[0]

if __name__=='__main__':
    data=json.load(sys.stdin)
    print(json.dumps({'continuousPolylines':continuous_paths(data)}))
