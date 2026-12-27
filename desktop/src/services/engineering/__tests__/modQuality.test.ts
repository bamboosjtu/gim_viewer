import {expect,it} from 'vitest';
import {describeModQuality} from '../modQuality.js';
it('counts declarations, not repeated diagnostics, and shows the source ID and parameters',()=>{
 const rows=describeModQuality('<Device><Entities><Entity ID="7"><PorcelainBushing R="10" R1="25" R2="24" H="100" N="4"/></Entity><Entity ID="9"><Cuboid L="3" W="2" H="1"/></Entity></Entities></Device>','MOD/e.mod');
 expect(rows[0][1]).toContain('参数派生 1 · 近似或预览 1');
 expect(rows[1][0]).toContain('7 · PorcelainBushing');
 expect(rows[1][1]).toContain('R1=25');
});