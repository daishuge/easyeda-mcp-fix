"""Regression for the observed GVS branch-input error; no live mutations."""
import importlib.util,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('wirepaths',Path(__file__).resolve().parents[1]/'scripts/wire-segment-paths.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def edge(a,b):return tuple(sorted((tuple(a),tuple(b))))
def original_edges(xs):return {edge(xs[i:i+2],xs[i+2:i+4]) for i in range(0,len(xs),4) if xs[i:i+2]!=xs[i+2:i+4]}
def path_edges(xs):return {edge(xs[i:i+2],xs[i+2:i+4]) for i in range(0,len(xs)-2,2) if xs[i:i+2]!=xs[i+2:i+4]}
class WirePaths(unittest.TestCase):
    def test_branch_has_no_invented_bridge(self):
        xs=[0,0,10,0,10,0,10,10,10,0,20,0]
        p=m.one_modify_path(xs);self.assertEqual(path_edges(p),original_edges(xs))
        self.assertTrue(all(p[i]==p[i+2] or p[i+1]==p[i+3] for i in range(0,len(p)-2,2)))
    def test_cycle(self):
        xs=[0,0,10,0,10,0,10,10,10,10,0,10,0,10,0,0]
        self.assertEqual(path_edges(m.one_modify_path(xs)),original_edges(xs))
    def test_disconnected_refuses_modify(self):
        xs=[0,0,10,0,20,0,30,0]
        self.assertEqual(len(m.continuous_paths(xs)),2)
        with self.assertRaises(ValueError):m.one_modify_path(xs)
    def test_zero_duplicate(self):
        self.assertEqual(path_edges(m.one_modify_path([0,0,0,0,0,0,1,0,1,0,0,0])),{edge([0,0],[1,0])})
    def test_invalid_values(self):
        for xs in [[0,1],[0,0,float('nan'),2],[0,0,True,1]]:
            with self.assertRaises(ValueError):m.continuous_paths(xs)
    def test_empty(self):
        self.assertEqual(m.continuous_paths([]),[])
        with self.assertRaises(ValueError):m.one_modify_path([])
if __name__=='__main__':unittest.main()
