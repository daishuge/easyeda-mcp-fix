"""The guard must reject disagreement even when both inputs parse successfully."""
from pathlib import Path
import unittest,tempfile,json,importlib.util
script=Path(__file__).resolve().parent.parent/'scripts/verify-sch-identity.py'
spec=importlib.util.spec_from_file_location('guard',script);guard=importlib.util.module_from_spec(spec);spec.loader.exec_module(guard)
class GuardTests(unittest.TestCase):
    def probe(self,ref='R31',netref='R31',supplier='C17560',netsupplier='C17560',empty=False):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t);source=p/'source.runtime';netlist=p/'netlist.json'
            props={'Unique ID':'gge86','Designator':ref,'Supplier Part':supplier,'Value':'22kΩ'}
            source.write_text('' if empty else '\n'.join(json.dumps({'type':'ATTR'})+'||'+json.dumps({'parentId':'part','key':k,'value':v})+'|' for k,v in props.items()),encoding='utf-8')
            netlist.write_text(json.dumps({'version':'2.0.0','components':{'gge86':{'props':{'Designator':netref,'Supplier Part':netsupplier,'Value':'22kΩ'}}}}),encoding='utf-8')
            return guard.verify(source,netlist)
    def test_equal(self):self.assertTrue(self.probe()['passed'])
    def test_stale_designator(self):self.assertFalse(self.probe(netref='R5')['passed'])
    def test_wrong_supplier(self):self.assertFalse(self.probe(netsupplier='C149504')['passed'])
    def test_empty_not_pass(self):self.assertFalse(self.probe(empty=True)['passed'])
    def test_inherited_null_is_explicitly_unverified(self):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t);a=p/'source.runtime';b=p/'netlist.json'
            props={'Unique ID':'gge86','Designator':'R31','Footprint':None}
            a.write_text('\n'.join(json.dumps({'type':'ATTR'})+'||'+json.dumps({'parentId':'part','key':k,'value':v})+'|' for k,v in props.items()),encoding='utf-8')
            b.write_text(json.dumps({'components':{'gge86':{'props':{'Designator':'R31','Footprint':'library-fp'}}}}),encoding='utf-8')
            result=guard.verify(a,b)
            self.assertTrue(result['passed']);self.assertEqual(result['inheritedFieldsNotCompared'],[{'uid':'gge86','field':'Footprint'}])
if __name__=='__main__':unittest.main()
