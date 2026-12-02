import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeExecution,originalOpening,matchEventFills,loadExecutionHistory,preferVerifiedExecution} from '../docs/execution-details.js';
const fill=(extra={})=>({coin:'xyz:GOLD',time:100000,tid:1,px:'4000',sz:'2',side:'B',crossed:true,startPosition:'0',dir:'Open Long',fee:'2.5',feeToken:'USDC',closedPnl:'0',...extra});
const event=(fills)=>({coin:'xyz:GOLD',wallet:'0xexample',side:fills[0].side,time:Math.min(...fills.map(f=>f.time)),lastTime:Math.max(...fills.map(f=>f.time)),trades:fills});
test('an incomplete refresh preserves verified immutable trade facts, while a complete refresh replaces them',()=>{
 const f=fill(),e=event([f]),known=summarizeExecution([f],e),missing=summarizeExecution([],e),fresh=summarizeExecution([{...f,fee:'3'}],e);
 assert.equal(preferVerifiedExecution(missing,known),known);assert.equal(preferVerifiedExecution(fresh,known),fresh);assert.equal(preferVerifiedExecution(missing,null),missing);
});
test('fees and pnl are exact event sums; duplicates, unrelated fills and builder fee do not inflate totals',()=>{
 const a=fill({builderFee:'1'}),b=fill({tid:2,time:100001,startPosition:'2',fee:'1.2'}),e=event([a,b]);
 const d=summarizeExecution([a,a,b,fill({tid:3,fee:'999'}),fill({coin:'xyz:SILVER',fee:'999'})],e);
 assert.deepEqual(d.fees,[{token:'USDC',amount:3.7}]);assert.equal(d.realizedPnl,0);assert.equal(d.action.label,'开多');assert.equal(d.action.after,4);assert.deepEqual(d.opening,{price:4000,time:100000});
});
test('partial/mismatched records never masquerade as a complete fee, pnl or trading action',()=>{
 const a=fill(),b=fill({tid:2,time:100001,startPosition:'2'}),e=event([a,b]);
 for(const rows of [[a],[a,{...b,crossed:false}],[a,{...b,sz:'200'}],[a,{...b,time:100003}]]){
  const d=summarizeExecution(rows,e);assert.equal(d.complete,false);assert.equal(d.fees,null);assert.equal(d.realizedPnl,null);assert.equal(d.action,null);
 }
});
test('zero pnl, missing fields, different fee tokens and rebates stay distinct',()=>{
 const a=fill({fee:'-0.1'}),b=fill({tid:2,time:100001,startPosition:'2',fee:'0.2',feeToken:' USDH '});
 const d=summarizeExecution([a,b],event([a,b]));assert.deepEqual(d.fees,[{token:'USDC',amount:-.1},{token:'USDH',amount:.2}]);assert.equal(d.realizedPnl,0);
 assert.equal(summarizeExecution([{...a,closedPnl:null}],event([a])).realizedPnl,null);assert.equal(summarizeExecution([{...a,fee:''}],event([a])).fees,null);
});
test('buying to close a short is distinct from going long; realized pnl uses API value once',()=>{
 const open=fill({time:100,tid:8,side:'A',dir:'Open Short',px:'4050',sz:'5'}),close=fill({startPosition:'-5',sz:'5',dir:'Close Short',closedPnl:'250',fee:'3'});
 const d=summarizeExecution([open,close],event([close]));assert.equal(d.action.label,'平空');assert.equal(d.action.before,-5);assert.equal(d.action.after,0);assert.equal(d.realizedPnl,250);assert.deepEqual(d.opening,{price:4050,time:100});
});
test('first opening is not the current weighted entry; missing history or a gap remains unknown',()=>{
 const open=fill({time:100,tid:8,px:'3900',sz:'3'}),add=fill({time:200,tid:9,startPosition:'3',px:'4100'}),close=fill({time:300,side:'A',dir:'Close Long',startPosition:'5',sz:'1'}),e=event([close]);
 assert.equal(summarizeExecution([open,add,close],e).opening.price,3900);
 assert.equal(summarizeExecution([add,close],e).opening,null);assert.equal(summarizeExecution([open,close],e).opening,null);
});
test('flips start a new episode; unknown same-millisecond mixed-direction order fails closed',()=>{
 const a=fill({time:100,tid:8,sz:'3',px:'3900'}),flip=fill({time:200,tid:9,side:'A',startPosition:'3',sz:'5',dir:'Long > Short',px:'4200'}),close=fill({time:300,startPosition:'-2',sz:'2',dir:'Close Short'});
 const d=summarizeExecution([a,flip,close],event([close]));assert.equal(d.action.label,'平空');assert.equal(d.opening.price,4200);
 const mixed={...flip,time:100};assert.equal(originalOpening([a,mixed,close],event([close]),[close]),null);
});
test('same-side fills at one timestamp follow start positions, not arbitrary trade ids',()=>{
 const a=fill({tid:99}),b=fill({tid:1,startPosition:'2'}),c=fill({tid:2,startPosition:'4'}),e=event([a,b,c]);
 const d=summarizeExecution([c,b,a],e);assert.equal(d.action.label,'开多');assert.equal(d.action.after,6);assert.equal(d.opening.price,4000);
});
test('all eight simple position changes and both reversals get the correct user-facing action',()=>{
 const cases=[['B',0,2,'Open Long','开多'],['B',2,2,'Open Long','加多'],['A',2,1,'Close Long','减多'],['A',2,2,'Close Long','平多'],['A',0,2,'Open Short','开空'],['A',-2,2,'Open Short','加空'],['B',-2,1,'Close Short','减空'],['B',-2,2,'Close Short','平空'],['B',-2,3,'Short > Long','空转多'],['A',2,3,'Long > Short','多转空']];
 for(const [side,startPosition,sz,dir,label] of cases){const f=fill({side,startPosition:String(startPosition),sz:String(sz),dir});assert.equal(summarizeExecution([f],event([f])).action.label,label);}
});
test('time-window fallback recovers missing exact trades and an original opening',async()=>{
 const a=fill({time:100,tid:8,sz:'3',px:'3900'}),b=fill({time:100000,startPosition:'3'}),e=event([b]);let requests=0;
 const history=await loadExecutionHistory(e,async body=>{requests++;if(body.type==='userFills')return [];return body.startTime===e.time?[b]:[a,b];});
 assert.ok(requests<=3);assert.equal(matchEventFills(history.fills,e).length,1);assert.equal(originalOpening(history.tracing,e,[b]).price,3900);
});
test('truncated or failed history never produces an original price and requests are bounded',async()=>{
 const b=fill({startPosition:'5'}),e=event([b]);let requests=0;
 const d=await loadExecutionHistory(e,async body=>{requests++;return body.type==='userFills'?[b]:Array.from({length:2000},(_,i)=>fill({coin:'xyz:SILVER',time:1000+i,tid:100+i}));});
 assert.ok(requests<=2);assert.equal(originalOpening(d.tracing,e,[b]),null);
 const failed=await loadExecutionHistory(e,async()=>{throw Error('offline');});assert.equal(summarizeExecution(failed.fills,e).fees,null);
});
