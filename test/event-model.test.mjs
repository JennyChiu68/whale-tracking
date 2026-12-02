import test from 'node:test';
import assert from 'node:assert/strict';
import {captureObservation,createEventPresentation,observationEvents,observationTotals,latestTradeQuote,eventTrackGroups} from '../docs/event-model.js';
const raw=(extra={})=>({coin:'xyz:GOLD',time:100001,tid:1,px:'4000',sz:'3',side:'B',users:['0xbuyer','0xseller'],...extra});
test('only confirmed actions enter the main list and other events remain available until verified',()=>{
 const [newer,older]=observationEvents(captureObservation([],[raw(),raw({time:120001,tid:2,side:'A'})],'xyz:GOLD',0).trades,10000,150000);
 const presentation=createEventPresentation();
 const actions=new Map([[newer.id,'开空']]);
 const actionFor=event=>actions.get(event.id);
 const first=presentation.update([newer,older],actionFor);
 assert.deepEqual(first.events.map(event=>event.displayLabel),['开空']);
 assert.deepEqual(first.otherEvents.map(event=>event.displayLabel),['主动买入']);
 actions.set(older.id,'减空');
 actions.set(newer.id,'加空');
 const second=presentation.update([newer,older],actionFor);
 assert.deepEqual(second.events.map(event=>event.displayLabel),['开空','减空']);
 assert.deepEqual(second.otherEvents,[]);
});
test('an unsettled group is withheld and a revised group needs its own confirmed action',()=>{
 const [event]=observationEvents(captureObservation([],[raw()],'xyz:GOLD',0).trades,10000,150000);
 const presentation=createEventPresentation();
 const actionFor=e=>e.count===1?'开多':undefined;
 assert.equal(presentation.update([{...event,settled:false}],actionFor).pending,true);
 assert.equal(presentation.update([event],actionFor).events[0].displayLabel,'开多');
 const result=presentation.update([{...event,count:2,notional:24000}],actionFor);
 assert.equal(result.events.length,0);
 assert.equal(result.otherEvents[0].notional,24000);
});
test('observation excludes pre-start bootstrap trades and any wallet history',()=>{
 const c=captureObservation([],[raw({time:99999}),raw({tid:2}),raw({tid:3,source:'wallet-backfill'})],'xyz:GOLD',100000);
 assert.equal(c.trades.length,1);assert.equal(c.trades[0].tid,2);const total=observationTotals(observationEvents(c.trades,10000,120000));assert.deepEqual(total,{count:1,buy:12000,sell:0,difference:12000});
});
test('retention advances past a partial bucket and totals reflect the displayed window',()=>{
 const c=captureObservation([],[raw(),raw({tid:2,time:100002}),raw({tid:3,time:110001}),raw({tid:4,time:110002})],'xyz:GOLD',90000,3);
 assert.equal(c.since,110000);assert.equal(c.trades.length,2);assert.ok(c.trades.every(t=>t.time>=c.since));
 const burst=captureObservation([],[raw(),raw({tid:2,time:100002}),raw({tid:3,time:100003})],'xyz:GOLD',90000,2);assert.equal(burst.since,100004);assert.equal(burst.trades.length,0);
});
test('events settle after their actual fixed aggregation window plus delivery grace',()=>{
 const c=captureObservation([],[raw()],'xyz:GOLD',100000);assert.equal(observationEvents(c.trades,10000,111999)[0].settled,false);assert.equal(observationEvents(c.trades,10000,112000)[0].settled,true);
});
test('latest execution quotes reject old, invalid and other-asset data without using mark price',()=>{
 const q=latestTradeQuote([raw({time:10,px:'4050'}),raw({time:11,px:'NaN'}),raw({coin:'xyz:SILVER',time:12,px:'50'})],'xyz:GOLD',{price:4040,time:9});assert.deepEqual(q,{price:4050,time:10});assert.deepEqual(latestTradeQuote([raw({time:8})],'xyz:GOLD',q),q);assert.equal(latestTradeQuote([],'xyz:GOLD'),null);
});
const geometry={bars:[{t:100000},{t:160000}],span:60000,left:40,step:60,collisionPx:42};
const event=(extra={})=>({id:'one',time:100000,lastTime:105000,price:4000,notional:12000,side:'B',...extra});
test('event rail aligns with candle timestamp anchors and has no dependence on price or side',()=>{
 const a=eventTrackGroups([event()],geometry),b=eventTrackGroups([event({price:999999,side:'A'})],geometry);assert.equal(a[0].x,70);assert.equal(a[0].endX,75);assert.deepEqual(a.map(g=>[g.x,g.endX]),b.map(g=>[g.x,g.endX]));
});
test('mixed nearby events preserve all members, time extent, event count and gross sum',()=>{
 const rows=[event(),event({id:'two',time:130000,lastTime:135000,side:'A',notional:15000}),event({id:'three',time:160000,lastTime:161000})];const groups=eventTrackGroups(rows,geometry);assert.equal(groups.length,2);assert.equal(groups[0].events.length,2);assert.equal(groups[0].notional,27000);assert.equal(groups[0].start,100000);assert.equal(groups[0].end,135000);assert.equal(groups.flatMap(g=>g.events).length,3);
});
test('uncovered timestamps never clamp onto the last candle or cross a missing candle',()=>{
 assert.equal(eventTrackGroups([event({time:99999}),event({time:220000,lastTime:220001})],geometry).length,0);
 assert.equal(eventTrackGroups([event({time:170000})],{...geometry,bars:[{t:100000},{t:220000}]}).length,0);
});
