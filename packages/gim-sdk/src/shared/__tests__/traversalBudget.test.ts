import {expect,it} from 'vitest';
import {traversalBudget} from '../traversalBudget.js';
it('accepts zero and refuses non-finite, fractional, negative and unsafe traversal limits',()=>{
 expect(traversalBudget({maxDepth:0,maxOccurrences:0})).toEqual({maxDepth:0,maxOccurrences:0});
 for(const key of ['maxDepth','maxOccurrences'])for(const value of [NaN,Infinity,-Infinity,-1,0.3,Number.MAX_SAFE_INTEGER+1,null])
   expect(()=>traversalBudget({[key]:value})).toThrow(RangeError);
});
