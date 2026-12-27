import {expect,it,vi} from 'vitest';
import {detectGimProjectType} from '../../../gim/projectType.js';
import {probePackedTexts} from '../packedTypeProbe.js';
const pack=vi.hoisted(()=>vi.fn());
vi.mock('../../../infrastructure/native/projectFiles.js',()=>({readLineSemanticPack:pack}));
vi.mock('../../../infrastructure/native/gimExtract.js',()=>({isSemanticPackBackedFile:()=>true}));
it('preserves uppercase line and hybrid classification with bounded pack reads and individual fallback',async()=>{
 const text=vi.fn(async()=>'IFC.NUM=1');
 const encoded=new TextEncoder().encode('ENTITYNAME=WIRE');
 const files=new Map<string,File>();
 for(let i=0;i<8200;i++)files.set('CBM/'+i+'.cbm',{size:encoded.length,text} as unknown as File);
 pack.mockImplementation(async(_id:number,paths:string[])=>new Map(paths.map(p=>[p,encoded])));
 const scan=()=>detectGimProjectType(files,rows=>probePackedTexts(rows,1,()=>true));
 expect((await scan()).type).toBe('transmission_line');
 expect(pack).toHaveBeenCalledTimes(2);expect(text).not.toHaveBeenCalled();
 pack.mockImplementationOnce(async()=>new Map([['CBM/0.cbm',encoded]]));
 expect((await scan()).type).toBe('hybrid');
 expect(text).toHaveBeenCalledTimes(1);
 expect(pack).toHaveBeenCalledTimes(3);
});
it('discards a stale probe before it reaches detection',async()=>{
 const file={size:0} as File;
 let active=true;
 pack.mockImplementationOnce(async()=>{active=false;return new Map()});
 const next=await probePackedTexts([{path:'a.cbm',file}],1,()=>active).next();
 expect(next.done).toBe(true);
});
