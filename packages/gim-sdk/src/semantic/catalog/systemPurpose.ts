export function systemPurpose(text: string) {
  if (
    /^(?:\d+(?:\.\d+)?(?:kv|千伏))?(?:主变(?:压器)?|变压器)(?:系统\d*|区域)$/.test(
      text,
    )
  )
    return "main";
  if (/无功补偿|无功系统|静止无功|并联电容器系统/.test(text)) return "reactive";
  if (
    /二次系统|直流系统|直流电源|直流配电|蓄电池|充电柜|继电保护系统|通信系统|控制保护系统|监控系统|测控.*(?:柜|屏)|保护.*(?:柜|屏)|录波柜/.test(
      text,
    )
  )
    return "secondary";
  if (/站用(?:电|交流|变压器)系统|所用电系统/.test(text)) return "auxiliary";
  if (/接地网|全站接地|防雷接地|^接地系统/.test(text)) return "ground";
  if (/电缆系统|电缆工程/.test(text)) return "cables";
  if (/消防|火灾报警|灭火/.test(text)) return "fire";
  if (/采暖|暖通|通风|空调|风管/.test(text)) return "hvac";
  if (/给排水|给水|排水|供水|雨水|污水|生活水/.test(text)) return "water";
  if (/照明|路灯/.test(text)) return "lighting";
  return null;
}
