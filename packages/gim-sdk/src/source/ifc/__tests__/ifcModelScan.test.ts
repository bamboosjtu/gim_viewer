import { describe, expect, it, vi } from "vitest";
import { parseIfcModel } from "../ifcModelScan.js";

const entry = { modelId: "Models\\HALL.IFC", path: "Models/HALL.IFC" };

describe("single-model IFC source scan", () => {
  it("distinguishes direct, nested, hosted and boundary membership using source IDs", () => {
    const text = `
      #1=IFCPROJECT('project',$,'Site project',$,$,$,$,$,$);
      #2=IFCSITE('site',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,30.);
      #3=IFCBUILDING('building',$,'Building',$,$,$,$,$,.ELEMENT.,12.);
      #4=IFCBUILDINGSTOREY('storey',$,'--','Description','Floor type',$,$,'First floor',.ELEMENT.,4.);
      #5=IFCSPACE('space',$,'Room',$,$,$,$,$,.ELEMENT.,4.);
      #10=IFCWALL('wall',$,'--','Panel','Wall type',$,#80,'W-1',.STANDARD.);
      #11=IFCOPENINGELEMENT('opening',$,'Opening',$,$,$,$,$);
      #12=IFCDOOR('door',$,'Door',$,$,$,$,$);
      #13=IFCDISTRIBUTIONPORT('port',$,'Port',$,$,$,$,$);
      #14=IFCWALL('partition',$,'Partition',$,$,$,$,$);
      #15=IFCPLATE('plate',$,'Plate',$,$,$,$,$);
      #16=IFCWALL('free',$,$,$,$,$,$,$);
      #20=IFCRELAGGREGATES('r1',$,$,$,#1,(#2));
      #21=IFCRELAGGREGATES('r2',$,$,$,#2,(#3));
      #22=IFCRELAGGREGATES('r3',$,$,$,#3,(#4));
      #23=IFCRELAGGREGATES('r4',$,$,$,#4,(#5));
      #24=IFCRELCONTAINEDINSPATIALSTRUCTURE('r5',$,$,$,(#10),#4);
      #25=IFCRELVOIDSELEMENT('r6',$,$,$,#10,#11);
      #26=IFCRELFILLSELEMENT('r7',$,$,$,#11,#12);
      #27=IFCRELCONNECTSPORTTOELEMENT('r8',$,$,$,#13,#10);
      #28=IFCRELSPACEBOUNDARY('r9',$,$,$,#5,#14,$,.PHYSICAL.,.INTERNAL.);
      #29=IFCRELNESTS('r10',$,$,$,#10,(#15));
    `;
    const { objects, spatialEntities, summary } = parseIfcModel(entry, text);
    const floor = spatialEntities.find((node) => node.expressId === 4)!;
    const room = spatialEntities.find((node) => node.expressId === 5)!;
    const object = (id: number) => objects.find((item) => item.expressId === id)!;
    expect(floor).toMatchObject({
      name: "First floor", elevation: 4, childKeys: [room.key],
      directObjectKeys: [object(10).key], decompositionObjectKeys: [object(15).key],
    });
    expect(new Set(floor.hostObjectKeys)).toEqual(new Set([object(11).key, object(12).key, object(13).key]));
    expect(object(10)).toMatchObject({
      key: "ifc:hall:object:10", modelId: entry.modelId, sourcePath: entry.path,
      globalId: "wall", name: "Panel", sourceName: "--", geometryStatus: "represented",
      tag: "W-1", representationRef: "#80", spatialContainment: "direct",
    });
    expect(object(12)).toMatchObject({ hostObjectKey: object(11).key, spatialKey: floor.key });
    expect(object(15)).toMatchObject({ parentObjectKey: object(10).key, spatialContainment: "inherited" });
    expect(room.boundaryObjectKeys).toEqual([object(14).key]);
    expect(object(14)).toMatchObject({ spatialContainment: "boundary", spatialKey: room.key });
    expect(object(16)).toMatchObject({ name: "IFCWALL #16", spatialKey: null });
    expect(summary).toMatchObject({ objectCount: 7, spatialEntityCount: 5, directContainedObjectCount: 1, spatialObjectCount: 6 });
  });

  it("composes relative placements and materializes only the referenced closure", () => {
    const text = `
      #1=IFCWALL('wall',$,'Wall',$,$,#40,$,$);
      #2=IFCBUILDINGSTOREY('storey',$,'Floor',$,$,#41,$,$,.ELEMENT.,0.);
      #40=IFCLOCALPLACEMENT(#41,#42);
      #41=IFCLOCALPLACEMENT($,#43);
      #42=IFCAXIS2PLACEMENT2D(#44,$);
      #43=IFCAXIS2PLACEMENT3D(#45,#46,#47);
      #44=IFCCARTESIANPOINT((25.,0.,0.));
      #45=IFCCARTESIANPOINT((100.,200.,300.));
      #46=IFCDIRECTION((0.,0.,1.));
      #47=IFCDIRECTION((0.,1.,0.));
      #48=IFCCARTESIANPOINT((900.,900.,900.));
      #49=IFCSIUNIT(.LENGTHUNIT.,.MILLI.,.METRE.,$);
    `;
    const onStepScan = vi.fn();
    const { objects, spatialEntities, profile, summary } = parseIfcModel(entry, text, 1000, { onStepScan });
    expect(spatialEntities[0].placement?.position).toEqual([100, 200, 300]);
    expect(objects[0].placement).toMatchObject({
      position: [100, 225, 300], unit: "MILLI METRE", unitScaleToMetres: 0.001,
    });
    expect(summary.lengthUnitScaleToMetres).toBe(0.001);
    const counts = { rawEntityCount: 12, placementCandidateCount: 9, placementEntityCount: 8, sourceBytes: 1000 };
    expect(profile).toMatchObject(counts);
    expect(onStepScan).toHaveBeenCalledWith(expect.objectContaining(counts));
  });

  it("projects requested instance and type fields across forward and backward references", () => {
    const text = `
      #1=IFCPROTECTIVEDEVICE('device',$,'Breaker',$,$,$,$,'B1');
      #31=IFCPROPERTYSINGLEVALUE('Category',$,IFCLABEL('Protection'),$);
      #40=IFCPROPERTYSET('tset',$,'Type fields',$,(#31));
      #12=IFCRELDEFINESBYPROPERTIES('i',$,$,$,(#1),#41);
      #11=IFCRELDEFINESBYTYPE('t',$,$,$,(#1),#10);
      #10=IFCPROTECTIVEDEVICETYPE('type',$,'Breaker type',$,$,(#40),$,$,$,.CIRCUITBREAKER.);
      #41=IFCPROPERTYSET('iset',$,'Instance fields',$,(#32,#33));
      #32=IFCPROPERTYSINGLEVALUE('Voltage',$,IFCREAL(110.),$);
      #33=IFCPROPERTYSINGLEVALUE('Description',$,IFCTEXT('Full property panel'),$);
      #34=IFCPROPERTYSINGLEVALUE('Voltage',$,IFCREAL(220.),$);
      #50=IFCQUANTITYLENGTH('Length',$,$,10.);
    `;
    const model = parseIfcModel(entry, text, undefined, undefined, ["Voltage"]);
    expect(model.objects).toHaveLength(1);
    expect(model.objects[0].propertyDataDeferred).toBe(true);
    expect(model.objects[0].propertySets).toMatchObject([
      { applicability: "type", values: [{ name: "IFC.PredefinedType", value: "CIRCUITBREAKER" }] },
      { applicability: "type", name: "Type fields", values: [{ name: "Category", value: "Protection" }] },
      { applicability: "instance", name: "Instance fields", values: [{ name: "Voltage", value: "110.", dataType: "IFCREAL" }] },
    ]);
    expect(model.summary).toMatchObject({ propertyValueCount: 3, objectsWithProperties: 1, quantityValueCount: 0 });
    expect(model.summary.resourceTypeCounts?.IFCQUANTITYLENGTH).toBe(1);
  });
});

it('resolves the project length unit instead of a property unit in STEP declaration order', () => {
 const text = `
 #1=IFCPROJECT('project',$,'Project',$,$,$,$,$,#9);
 #3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
 #4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
 #9=IFCUNITASSIGNMENT((#4));
 `;
 expect(parseIfcModel(entry,text).summary.lengthUnitScaleToMetres).toBe(0.001);
 expect(parseIfcModel(entry,text.replace('((#4))','((#3,#4))')).summary.lengthUnitScaleToMetres).toBeUndefined();
});