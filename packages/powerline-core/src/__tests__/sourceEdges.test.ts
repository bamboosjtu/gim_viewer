import {it,expect} from 'vitest';
import {buildLineGimGraphFromTexts} from '../lineCbmParserCore.js';
it('line CBM traverses every list edge and preserves numbered-slot ambiguity',()=>{
 const graph=buildLineGimGraphFromTexts([{path:'Cbm/project.cbm',text:'ENTITYNAME=F1System\nSUBSYSTEM=a.cbm\nSUBSYSTEM=b.cbm\nSUBSYSTEMS.NUM=1\nSUBSYSTEM0=x.cbm\nSUBSYSTEM0=y.cbm'},
 {path:'a.cbm',text:'ENTITYNAME=F2System'},{path:'b.cbm',text:'ENTITYNAME=F2System'}]);
 expect(graph.root?.children.map(row=>row.path)).toEqual(['a.cbm','b.cbm']);
 expect(graph.root?.sourceDiagnostics?.[0]).toMatchObject({field:'SUBSYSTEM0',lines:[5,6],values:['x.cbm','y.cbm']});
 expect(graph.root?.refs.rawRefs.SUBSYSTEM0).toEqual(['x.cbm','y.cbm']);
});
