import { createSampleTrip, validatePlan, exportBackup, importBackup } from '../packages/web-core/src/index.ts';
const cases=[];
for(const city of ['杭州','上海','成都'])for(const days of [1,3,7]){
  const document=createSampleTrip(city,days);
  const validation=validatePlan(document);
  const populated=document.core.days.length===days&&document.core.days.every(day=>day.visitIds.length>=2);
  const exported=exportBackup(document), imported=importBackup(exported);
  const independentCopy=imported.id!==document.id&&imported.core.visits.every(v=>!document.core.visits.some(old=>old.id===v.id));
  cases.push({city,days,source:'PUBLIC_SYNTHETIC',populated,independentCopy,status:validation.status,findings:validation.findings.map(f=>f.code),passed:populated&&independentCopy&&validation.status!=='FEASIBLE'});
}
console.log(JSON.stringify({kind:'deterministic synthetic contract evaluation',live:false,cases,passed:cases.filter(c=>c.passed).length,total:cases.length},null,2));
if(cases.some(c=>!c.passed))process.exitCode=1;
