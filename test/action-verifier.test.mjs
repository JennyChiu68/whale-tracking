import test from 'node:test';
import assert from 'node:assert/strict';
import {createActionVerifier} from '../docs/action-verifier.js';
const fill=(extra={})=>({coin:'xyz:GOLD',time:100000,tid:1,px:'4000',sz:'2',side:'B',crossed:true,startPosition:'0',dir:'Open Long',fee:'1',feeToken:'USDC',closedPnl:'0',...extra});
const event=(f=fill(),extra={})=>({id:'e'+f.tid,wallet:'0xwallet',coin:f.coin,side:f.side,time:f.time,lastTime:f.time,count:1,size:+f.sz,notional:+f.px*+f.sz,trades:[f],settled:true,...extra});
const until=async predicate=>{const end=Date.now()+1000;while(!predicate()){if(Date.now()>end)throw Error('timed out');await new Promise(r=>setTimeout(r,5));}};
test('background verification waits for settled events, caches a wallet and preserves exact actions',async()=>{
 const a=fill(),b=fill({tid:2,time:100001,startPosition:'2'}),ea=event(a),eb=event(b);let requests=0;
 const v=createActionVerifier(async()=>{requests++;return [a,b];},()=>{},{pauseMs:0});
 v.enqueue([{...ea,settled:false}]);await new Promise(r=>setTimeout(r,10));assert.equal(requests,0);
 v.enqueue([ea,eb]);await until(()=>v.get(ea)&&v.get(eb));assert.equal(requests,1);assert.equal(v.get(ea).summary.action.label,'开多');assert.equal(v.get(eb).summary.action.label,'加多');v.dispose();
});
test('an incomplete recent window gets an exact-event fallback; failures stay unknown',async()=>{
 const f=fill(),e=event(f);
 const types=[];
 let matched;
 const v=createActionVerifier(async body=>{
  types.push(body.type);
  return body.type==='userFills'?[]:[f];
 },(_,fills)=>{matched=fills;},{pauseMs:0});
 v.enqueue([e]);
 await until(()=>v.get(e));
 assert.deepEqual(types,['userFills','userFillsByTime']);
 assert.equal(v.get(e).state,'verified');
 assert.deepEqual(matched,[f]);
 v.dispose();
 const failed=createActionVerifier(async()=>{throw Error('offline');},()=>{},{pauseMs:0});failed.enqueue([e]);await until(()=>failed.get(e));assert.equal(failed.get(e).state,'unknown');assert.equal(failed.get(e).summary.action,null);failed.dispose();
});
test('request budget defers work without inventing a result, and disposal cancels queued work',async()=>{
 const a=fill(),b=fill({tid:2,time:100001}),ea=event(a),eb=event(b,{wallet:'0xother'});let requests=0;
 const v=createActionVerifier(async()=>{requests++;return [a,b];},()=>{},{budget:1,pauseMs:0});v.enqueue([ea,eb]);await until(()=>v.get(ea));await new Promise(r=>setTimeout(r,25));assert.equal(requests,1);assert.equal(v.get(eb),null);v.dispose();
});
test('changed event contents invalidate previous verification',async()=>{
 const f=fill(),e=event(f),v=createActionVerifier(async()=>[f],()=>{},{pauseMs:0});v.enqueue([e]);await until(()=>v.get(e));assert.equal(v.get({...e,count:2}),null);v.dispose();
});
test('older displayed events also enter verification, reusing a wallet response',async()=>{
 const fills=Array.from({length:15},(_,i)=>fill({tid:i+1,time:100000+i*10000}));
 const events=fills.map(f=>event(f)).reverse();
 let requests=0;
 const verifier=createActionVerifier(async()=>{requests++;return fills;},()=>{},{pauseMs:0});
 try{
  verifier.enqueue(events);
  await until(()=>verifier.get(events.at(-1))?.state==='verified');
  assert.equal(requests,1);
 }finally{verifier.dispose();}
});
