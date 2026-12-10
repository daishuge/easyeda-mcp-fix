import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { parseSchematic } from '../src/lib/schematic-reader';

test('multipart instances expose only the selected unit pins', () => {
 const sym = [
  ['DOCTYPE','SYMBOL','1.1'],['HEAD',{symbolType:2}],
  ['PART','DUAL.1',{}],['PIN','p1',1,null,-40,0,20,0,null,0,0],
  ['ATTR','a1','p1','NUMBER','1',0,0,null,null,0,'s',0],
  ['PART','DUAL.2',{}],['PIN','p2',1,null,40,0,20,180,null,0,0],
  ['ATTR','a2','p2','NUMBER','7',0,0,null,null,0,'s',0],
 ].map(row=>JSON.stringify(row)).join('\n');
 const source = [
  ['DOCTYPE','SCH','1.1'],['HEAD',{}],
  ['COMPONENT','e1','DUAL.1',100,200,0,0,{},0],
  ['ATTR','e2','e1','Symbol','sym',0,0,null,null,0,'s',0],
  ['COMPONENT','e3','DUAL.2',300,400,0,0,{},0],
  ['ATTR','e4','e3','Symbol','sym',0,0,null,null,0,'s',0],
 ].map(row=>JSON.stringify(row)).join('\n');
 const m = parseSchematic(source,{sym});
 assert.deepEqual(m.components[0].pins.map(p=>p.number),['1']);
 assert.deepEqual(m.components[1].pins.map(p=>p.number),['7']);
 assert.equal(m.components[1].pins[0].worldX,340);
});
