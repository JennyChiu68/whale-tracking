import test from 'node:test';
import assert from 'node:assert/strict';
import {HISTORY_WINDOW,recentRecords,historyWallets,historicalFills,readRecentCache,writeRecentCache,createHistoryLoader} from '../docs/recent-history.js';
import {captureObservation,observationEvents,observationTotals} from '../docs/event-model.js';
import {createActionVerifier} from '../docs/action-verifier.js';
const coin='xyz:GOLD',a='0x'+'a'.repeat(40),b='0x'+'b'.repeat(40),c='0x'+'c'.repeat(40),now=10_000_000;
const raw=(extra={})=>({coin,time:now-10000,tid:1,px:'4000',sz:'3',side:'B',users:[a,b],...extra});
test('recent records merge historical and live executions once, trim expired/future/other assets',()=>{
 const rows=recentRecords([raw({source:'wallet-backfill'})],[raw(),raw({tid:2,time:now}),raw({tid:3,time:now-HISTORY_WINDOW-1}),raw({tid:4,time:now+1}),raw({tid:5,coin:'xyz:SILVER'})],coin,now);
 assert.deepEqual(rows.map(t=>t.tid),[1,2]);assert.equal(observationTotals(observationEvents(rows,10000,now+20000)).buy,24000);
 const live=captureObservation([],rows,coin,now-1000);assert.deepEqual(live.trades.map(t=>t.tid),[2]);
});
test('wallet candidates use known aggressor addresses, deduplicate and respect the request bound',()=>{
 assert.deepEqual(historyWallets([raw(),raw({tid:2,sz:'5'}),raw({tid:3,side:'A',sz:'4'}),raw({tid:4,users:[]}),raw({tid:5,users:[c,b],sz:'2'})],coin,new Set([b]),2),[a,c]);
});
test('history fills must be crossed, valid and inside the requested market/time range',()=>{
 const fills=[raw({crossed:true}),raw({tid:2,crossed:false}),raw({tid:3,crossed:true,coin:'xyz:CL'}),raw({tid:4,crossed:true,time:now+1}),raw({tid:5,crossed:true,sz:'bad'})];
 const rows=historicalFills(fills,a,coin,now-HISTORY_WINDOW,now);assert.equal(rows.length,1);assert.equal(rows[0].source,'wallet-backfill');assert.equal(rows[0].users[0],a);assert.equal(historicalFills(fills,'invalid',coin,0,now).length,0);
});
test('browser cache survives refresh with validation, expiry and storage failures',()=>{
 const map=new Map(),storage={setItem:(k,v)=>map.set(k,v),getItem:k=>map.get(k)};
 assert.equal(writeRecentCache(storage,coin,recentRecords([], [raw()],coin,now),now),true);assert.equal(readRecentCache(storage,coin,now).length,1);assert.equal(readRecentCache(storage,coin,now+HISTORY_WINDOW).length,0);
 storage.getItem=()=>'{broken';assert.deepEqual(readRecentCache(storage,coin,now),[]);storage.setItem=()=>{throw Error('Quota');};assert.equal(writeRecentCache(storage,coin,[],now),false);
});
test('older wallet fills survive a public-trade duplicate and refresh and resolve the action locally',()=>{
 const trade=raw({time:now-30*60000});
 const history=historicalFills([{...trade,crossed:true,dir:'Close Short',startPosition:'-5'}],a,coin,now-HISTORY_WINDOW,now);
 const merged=recentRecords(history,[trade],coin,now);
 assert.deepEqual(merged[0].users,[a,b]);
 let cached;
 const storage={setItem:(_,data)=>{cached=data;},getItem:()=>cached};
 assert.equal(writeRecentCache(storage,coin,merged,now),true);
 const [event]=observationEvents(readRecentCache(storage,coin,now),10000,now);
 const verifier=createActionVerifier(async()=>{throw Error('Local evidence is sufficient');});
 try{
  assert.equal(verifier.get(event)?.summary.action?.label,'减空');
  const [mismatch]=observationEvents(recentRecords(merged,[{...trade,sz:'4'}],coin,now),10000,now);
  assert.equal(verifier.get(mismatch),null);
 }finally{verifier.dispose();}
});
test('loader returns progressive real records, limits wallets and reports partial failures',async()=>{
 const calls=[],batches=[],states=[];const loader=createHistoryLoader({coin,cutoff:now,maxWallets:2,request:async body=>{calls.push(body);if(body.user===b)throw Error('Offline');return [raw({crossed:true})];},onBatch:rows=>batches.push(rows),onState:s=>states.push(s)});
 loader.enqueue([raw(),raw({tid:2,side:'A'}),raw({tid:3,users:[c,b]})]);loader.enqueue([raw()]);
 for(let i=0;i<20&&loader.state().loading;i++)await new Promise(r=>setTimeout(r,1));
 assert.equal(calls.length,2);assert.equal(calls[0].endTime,now-1);assert.equal(batches.flat().length,1);assert.equal(states.at(-1).success,1);assert.equal(states.at(-1).failed,1);assert.equal(states.at(-1).loading,false);
});
test('switching markets invalidates an in-flight history response',async()=>{
 let active=true,resolve,applied=false;const loader=createHistoryLoader({coin,cutoff:now,active:()=>active,request:()=>new Promise(r=>resolve=r),onBatch:()=>applied=true,onState:()=>{}});loader.enqueue([raw()]);active=false;resolve([raw({crossed:true})]);await new Promise(r=>setTimeout(r,1));assert.equal(applied,false);
});
