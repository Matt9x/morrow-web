import test from 'node:test';
import assert from 'node:assert/strict';
import { createTripDocument, applyChanges, applyProposal } from '@morrow/web-core';
import { runGatewayPlanner } from '../src/planner.ts';
import { factKey } from '../src/route-query.ts';
import { createApp, loadConfig, runMapRequestCap } from '../src/app.ts';
import { StreamValidator } from '@morrow/protocol';

const date = '2030-02-03';
const at = clock => date + 'T' + clock + ':00+08:00';
const config = { apiKey: 'fixture', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model' };

function makeTrip() {
  const metadata = { provenance: 'AMAP', estimated: false, applicableDate: date, retrievedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  const places = new Map(['start', 'breakfast', 'garden', 'lunch', 'gallery', 'train', 'end'].map(id =>
    [id, { ...metadata, id, name: id, coordinate: null, address: null, adcode: null }]));
  const route = (from, to, departureTime, durationMinutes) => ({
    ...metadata, fromPlaceId: from, toPlaceId: to, mode: 'transit', departureTime, durationMinutes,
    walkingMeters: 50, fareMinor: 0, transfers: 0, distanceMeters: 800,
  });
  const original = createTripDocument({ city: '苏州', startDate: date, dayCount: 1, people: 3, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 240000, dailyStart: '08:00', dailyEnd: '18:00', maxWalkMeters: 4000, maxTransfers: 8, mustVisit: [], preferences: [], naturalLanguage: '' });
  const dayId = original.core.days[0].id;
  const schedule = [['breakfast','08:30','09:00'], ['garden','09:30','11:15'], ['lunch','12:00','13:00'],
    ['gallery','13:30','15:20'], ['train','16:30','16:31']];
  const legs = ['08:00',...schedule.map(row => row[2])].map((depart,i) =>
    route(i === 0 ? 'start' : schedule[i-1][0], i === schedule.length ? 'end' : schedule[i][0], depart, 10));
  const result = applyChanges(original, [
    ...schedule.map(([name, arrival, depart]) => ({ kind:'addVisit', dayId, place:places.get(name), title:name,
      timing:{arrival:at(arrival), depart:at(depart)}, minimumStayMinutes:0, costMinor:0, internalWalkMeters:20, openingWindow:{start:'08:00',end:'18:00'} })),
    {kind:'setAnchor',dayId,anchor:places.get('start'),endAnchor:places.get('end')},{kind:'replaceDayRoutes',dayId,legs}
  ]);
  assert.equal(result.ok, true);
  const doc = result.document;
  for (const visit of doc.core.visits.filter(v => v.placeId !== 'gallery')) {
    doc.visitDetails[visit.id].protection = visit.placeId === 'train' ? 'fixed' : 'completed';
    doc.visitDetails[visit.id].bufferBeforeMinutes = visit.placeId === 'train' ? 20 : 0;
  }
  return {doc, places, legs, route, dayId, gallery:doc.core.visits.find(v=>v.placeId==='gallery')};
}

function fixtureProvider(next) {
  let turn = 0;
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    const turnNumber = ++turn;
    const actions = next(turnNumber, body);
    const calls = actions.map(([name, args], i) => ({id:'t'+turnNumber+'-'+i, type:'function', function:{name, arguments:JSON.stringify(args)}}));
    return Response.json({id:'fixture-'+turnNumber,object:'chat.completion',created:1,model:'fixture-model',
      choices:[{index:0,finish_reason:calls.length?'tool_calls':'stop',message:{role:'assistant',content:calls.length?null:'完成',...(calls.length?{tool_calls:calls}:{})}}],
      usage:{prompt_tokens:2, completion_tokens:1,total_tokens:3}});
  };
}

async function runRepair(outcome) {
  const {doc, places, legs, route, dayId, gallery} = makeTrip();
  const original = structuredClone(doc), stages=[], turns=[], queries=[];
  const signal = new AbortController();
  const routeQuery = time => ['get_route',{fromPlaceId:'gallery',toPlaceId:'train',mode:'transit',date,departureTime:time}];
  const submit = (time, length) => ['submit_plan', { summary:'按核过的路线保留返程', changes:[
    {kind:'updateVisit',visitId:gallery.id,timing:{arrival:at('13:30'),depart:at(time)}},
    {kind:'replaceDayRoutes',dayId,routeKeys: legs.map(r=>factKey(r.fromPlaceId==='gallery' ? route('gallery','train',time,length) : r))}],
    routeSourceKeys:[] }];
  const fetch = fixtureProvider((turn, request) => {
    assert.equal(request.model,'fixture-model');
    turns.push(turn);
    if (turn===1) return [['search_places',{city:'苏州',query:'没有的候选'}]];
    if (turn===2) return [routeQuery('15:50')];
    if (turn===3) return [submit('15:50',30)];
    if (turn===4 && outcome==='ask') return [['ask_clarification',{question:'能否换到近馆？',choices:['换馆','保留原计划']}]];
    if (turn===4) return [routeQuery('15:15')];
    if (turn>=5 && outcome==='never-submit') return [['search_places',{city:'苏州',query:'备选'+turn}]];
    if (outcome==='missing') {
      const [name,args]=submit('15:15',25);
      args.changes[1].routeKeys = legs.filter(r=>r.fromPlaceId!=='gallery').map(factKey);
      return [[name,args]];
    }
    return [submit('15:15',outcome==='second-conflict' ? 80 : 25)];
  });
  const input = { document:doc, prompt:'天气变化，需要确认新的展馆离开时刻；返程已订。', mode:'adjust', places,
    routes:new Map(legs.map(r=>[factKey(r),r])), signal:signal.signal, searchPlaces: async()=>[],
    estimateRoutes:async(from,to,_mode,_day,_signal,time)=>{ queries.push(time);return outcome==='missing'&&time==='15:15'?[]:[route(from.id,to.id,time,time==='15:50'?30:outcome==='second-conflict'?80:25)]; },
    onStatus: (status,message)=>{stages.push({status,message});if(outcome==='cancel'&&status==='first_proposal_rejected')signal.abort(new Error('cancel fixture'));} };
  const result = await runGatewayPlanner(input,{...config,maxSteps:{adjust:6},repairSteps:3,fetch});
  assert.deepEqual(doc,original);
  return {result, doc, stages, turns,queries};
}

test('timed repair rejects a missed train, queries an alternative, then validates one revision-bound preview', async()=>{
  const {result,doc,stages,turns,queries}=await runRepair('correct');
  assert.deepEqual(queries,['15:50','15:15']);
  assert.deepEqual(stages.map(s=>s.status),['first_proposal_rejected','repair_lookup','repair_finished']);
  assert.equal(result.validation.status,'FEASIBLE');
  assert.match(stages[0].message,/16:20.*20.*16:40.*16:30/);
  assert.deepEqual(turns,[1,2,3,4,5]);
  assert.equal(result.proposal.baseRevision,doc.revision);
  const applied=applyProposal(doc,result.proposal);
  assert.equal(applied.ok,true);
  for(const visit of doc.core.visits.filter(v=>doc.visitDetails[v.id].protection)) {
    assert.deepEqual(applied.document.core.visits.find(v=>v.id===visit.id),visit);
  }
});

test('repair stops after the second evaluated conflict or the configured step budget',async()=>{
  for(const [outcome,limit] of [['second-conflict',5],['never-submit',6]]) {
    const {result,turns,stages}=await runRepair(outcome);
    assert.equal(result.validation.status,'CONFLICT');
    assert.equal(turns.length,limit);
    assert.equal(stages.filter(s=>s.status==='first_proposal_rejected').length,1);
  }
});

test('cancelling a run after the initial rejection interrupts the model loop',async()=>{
  await assert.rejects(runRepair('cancel'), /cancel fixture/);
});

test('missing evidence on a selected leg remains a draft, and a requested concession stops for a user decision',async()=>{
  const missing = await runRepair('missing');
  assert.equal(missing.result.validation.status,'DRAFT');
  assert.ok(missing.result.validation.findings.some(f=>f.code==='ROUTE_COVERAGE_UNKNOWN'));
  const ask = await runRepair('ask');
  assert.deepEqual(ask.result.proposal.changes,[]);
  assert.ok(ask.result.validation.findings.some(f=>f.code==='USER_CHOICE_REQUIRED'));
  assert.equal(ask.turns.length,4);
});

test('switching to a new model endpoint does not reuse a different provider credential',()=>{
  const switched = loadConfig({}, {AGNES_API_KEY:'old-test-key', MORROW_MODEL_BASE_URL:'https://new.invalid/v1'});
  assert.equal(switched.modelApiKey,undefined);
  const incomplete = loadConfig({}, { MORROW_MODEL_API_KEY: 'new-test-key' });
  assert.equal(incomplete.modelBaseUrl, undefined);
});

test('a cold planning session streams conflict as a terminal status without an actionable proposal',async()=>{
  const {doc}=makeTrip();
  const settings=loadConfig({}, {MORROW_MODEL_API_KEY:'test',MORROW_MODEL_BASE_URL:'https://model.invalid/v1',MORROW_MODEL_ID:'test-id'});
  assert.equal(settings.modelId,'test-id');assert.equal(settings.modelApiKey,'test');assert.equal(settings.modelBaseUrl,'https://model.invalid/v1');
  const app = await createApp({logger:false,...settings,liveEnabled:true,quotaConfirmed:true,amapWebKey:'test-map'},{
    runPlanner:async input=>{
      assert.ok(input.places.size >= 5, 'cold session places are prewarmed from document placeDetails/anchors');
      input.onStatus('first_proposal_rejected','首案赶不上车');
      return {proposal:{changes:[{}]},validation:{status:'CONFLICT',findings:[{code:'CONNECTION_TOO_LATE',severity:'FAIL',message:'仍然赶不上车'}]}};
    }
  });
  try {
    const headers={host:'localhost:3000',origin:'http://localhost:3000','content-type':'application/json'};
    const session=await app.inject({method:'POST',url:'/api/session',headers,payload:{}});
    const response=await app.inject({method:'POST',url:'/api/plan-runs',headers:{...headers,cookie:session.headers['set-cookie'].split(';')[0],
      'x-csrf-token':session.json().csrfToken},payload:{document:doc,prompt:'雨天改程',mode:'adjust'}});
    assert.equal(response.statusCode,200);
    const events=response.body.trim().split(/\r?\n\r?\n/).map(s=>JSON.parse(s.replace(/^data: /,''))).filter(Boolean);
    const validator = new StreamValidator(); for (const event of events) validator.accept(event); validator.finish();
    assert.ok(events.every(e=>!(e.type==='card'&&e.card.kind==='plan'))); assert.equal(events.at(-1).outcome,'conflict');
    assert.equal(events.filter(e=>e.status==='first_proposal_rejected').length,1);
  } finally {await app.close();}
});

test('map spending is shared across rejection and repair within the same run',async()=>{
  const {doc}=makeTrip();
  let calls=0;
  const cap = runMapRequestCap('adjust');
  const app=await createApp({logger:false,liveEnabled:true,quotaConfirmed:true,modelApiKey:config.apiKey,modelBaseUrl:config.baseURL,amapWebKey:'fixture',mapSessionLimit:cap+10},{
    searchPlaces:async()=>{ calls++; return []; },
    runPlanner:async input=>{
      for(let i=0;i<cap-1;i++) await input.searchPlaces('苏州','原方案地点'+i,input.signal);
      input.onStatus('first_proposal_rejected','首案冲突');
      await input.searchPlaces('苏州','替代地点',input.signal);
      await assert.rejects(input.searchPlaces('苏州','额外地点',input.signal),/REQUEST_CAP/);
      return {proposal:{changes:[]},validation:{status:'DRAFT',findings:[]}};
    }
  });
  try {
    const headers={host:'localhost:3000',origin:'http://localhost:3000','content-type':'application/json'};
    const session=await app.inject({method:'POST',url:'/api/session',headers,payload:{}});
    const response=await app.inject({method:'POST',url:'/api/plan-runs',headers:{...headers,cookie:session.headers['set-cookie'].split(';')[0],
      'x-csrf-token':session.json().csrfToken},payload:{document:doc,prompt:'比较替代安排',mode:'adjust'}});
    assert.equal(calls,cap); assert.match(response.body,/"outcome":"incomplete"/);
  } finally {await app.close();}
});

test('adjustment timeout stays at 90 seconds across the repair boundary',async t=>{
  const {doc}=makeTrip();
  let report, started;
  const entered = new Promise(resolve=>{started=resolve;});
  const app=await createApp({logger:false,liveEnabled:true,quotaConfirmed:true,modelApiKey:config.apiKey,modelBaseUrl:config.baseURL,amapWebKey:'fixture'},{
    runPlanner:async input=>{
      report=input.onStatus;
      started();
      return new Promise(()=>{}); // Even a provider that ignores abort cannot keep the HTTP stream open.
    }
  });
  try {
    const headers={host:'localhost:3000',origin:'http://localhost:3000','content-type':'application/json'};
    const session=await app.inject({method:'POST',url:'/api/session',headers,payload:{}});
    t.mock.timers.enable({apis:['setTimeout']});
    const result=app.inject({method:'POST',url:'/api/plan-runs',headers:{...headers,cookie:session.headers['set-cookie'].split(';')[0],
      'x-csrf-token':session.json().csrfToken},payload:{document:doc,prompt:'检查返程时间',mode:'adjust'}});
    await entered;
    t.mock.timers.tick(89_000);
    report('first_proposal_rejected','首案冲突');
    t.mock.timers.tick(1_000);
    const response=await result;
    assert.match(response.body,/"errorCode":"TIMEOUT"/);
    assert.match(response.body,/"code":"timeout"/);
    assert.doesNotMatch(response.body,/"kind":"plan"/);
  } finally {t.mock.timers.reset();await app.close();}
});
