import {mergeTrades,clusterTrades,normalizeTrade} from './core.js';

// An observation has one start timestamp. Bootstrap quotes and wallet history
// cannot enter its totals. Retention advances by complete ten-second buckets.
export function captureObservation(current,incoming,coin,since,limit=10000){
 let trades=mergeTrades(current,incoming.filter(t=>t.source!=='wallet-backfill'&&+t.time>=since),coin,limit);
 if(trades.length===limit&&trades[0].time>since){const boundary=(Math.floor(trades[0].time/10000)+1)*10000;since=Math.max(since,boundary<=trades.at(-1).time?boundary:trades.at(-1).time+1);}
 trades=trades.filter(t=>t.time>=since&&t.source!=='wallet-backfill');return {trades,since};
}
export function observationEvents(trades,threshold,now=Date.now()){
 return clusterTrades(trades,threshold).map(e=>({...e,settled:now>=Math.floor(e.time/10000)*10000+12000}));
}
export function eventSignature(e){return `${e.id}:${e.count}:${e.size}:${e.notional}:${e.lastTime}`;}
export function createEventPresentation(){
 const published=new Map();
 return {
  update(candidates,actionFor){
   const active=new Set(candidates.map(event=>event.id));
   for(const id of published.keys())if(!active.has(id))published.delete(id);
   const events=[],otherEvents=[];
   for(const event of candidates){
    if(!event.settled)continue;
    const signature=eventSignature(event);
    const known=published.get(event.id);
    if(known?.signature===signature){
     events.push(known.event);
     continue;
    }
    const action=actionFor(event);
    if(!action){
     otherEvents.push({...event,displayLabel:event.side==='B'?'主动买入':'主动卖出'});
     continue;
    }
    const displayLabel=action.includes(' / ')?'组合操作':action;
    const confirmed={...event,displayLabel};
    published.set(event.id,{signature,event:confirmed});
    events.push(confirmed);
   }
   return {events,otherEvents,pending:candidates.some(event=>!event.settled)};
  }
 };
}
export function latestTradeQuote(raw,coin,previous=null){
 let quote=previous;
 for(const t of raw){if(t.coin!==coin)continue;const n=normalizeTrade(t);if(n&&(!quote||n.time>quote.time))quote={price:n.price,time:n.time};}
 return quote;
}
export function observationTotals(events){
 const buy=events.filter(e=>e.side==='B').reduce((s,e)=>s+e.notional,0),sell=events.filter(e=>e.side==='A').reduce((s,e)=>s+e.notional,0);
 return {count:events.length,buy,sell,difference:buy-sell};
}
// The event rail is a time axis. No price value enters its geometry.
export function eventTrackGroups(events,{bars,span,left,step,collisionPx=42}){
 const at=t=>{const i=bars.findIndex(b=>t>=b.t&&t<b.t+span);return i<0?null:left+(i+.5+(t-bars[i].t)/span)*step;};
 const points=events.map(e=>({event:e,x:at(e.time),endX:at(e.lastTime)})).filter(p=>p.x!==null).sort((a,b)=>a.x-b.x||a.event.time-b.event.time);
 const groups=[];
 for(const p of points){let group=groups.at(-1);if(!group||p.x-group.x>=collisionPx){group={key:p.event.id,x:p.x,endX:p.endX??p.x,start:p.event.time,end:p.event.lastTime,notional:0,events:[]};groups.push(group);}
  group.events.push(p.event);group.end=Math.max(group.end,p.event.lastTime);group.endX=Math.max(group.endX,p.endX??p.x);group.notional+=p.event.notional;
 }
 return groups;
}
