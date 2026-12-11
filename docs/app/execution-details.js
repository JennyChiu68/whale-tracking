const numeric=v=>v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v));
const near=(a,b)=>Math.abs(a-b)<=Math.max(1e-8,Math.max(Math.abs(a),Math.abs(b))*1e-12);
const key=f=>`${f.coin}:${f.time}:${f.tid}`;
const end=f=>Number(f.startPosition)+(f.side==='B'?1:-1)*Number(f.sz);
const zero=v=>near(v,0);
export function uniqueFills(fills){
 const map=new Map();for(const f of fills)if(f&&f.tid!=null&&numeric(f.time))map.set(key(f),f);return [...map.values()];
}
export function matchEventFills(history,event){
 const indexed=new Map(uniqueFills(history).map(f=>[key(f),f]));
 return event.trades.map(t=>indexed.get(key(t))).filter((f,i)=>{
  const t=event.trades[i];return f?.crossed===true&&f.side===event.side&&numeric(f.px)&&numeric(f.sz)&&near(+f.px,+t.px)&&near(+f.sz,+t.sz);
 });
}
function orderFills(history,coin){
 const groups=new Map();for(const f of uniqueFills(history).filter(f=>f.coin===coin)){
  if(!groups.has(+f.time))groups.set(+f.time,[]);groups.get(+f.time).push({...f});
 }
 return [...groups.entries()].sort((a,b)=>a[0]-b[0]).flatMap(([,group])=>{
  const sameSide=group.every(f=>f.side===group[0].side),positions=group.every(f=>numeric(f.startPosition));
  if(group.length>1&&(!sameSide||!positions))return group.map(f=>({...f,ambiguous:true}));
  return group.sort((a,b)=>(group[0].side==='B'?1:-1)*(+a.startPosition- +b.startPosition));
 });
}
function fillAction(f){
 if(!numeric(f.startPosition)||!numeric(f.sz)||+f.sz<=0||!numeric(f.px)||+f.px<=0||!['A','B'].includes(f.side))return null;
 const before=+f.startPosition,after=end(f),label=zero(before)?(after>0?'开多':'开空'):zero(after)?(before>0?'平多':'平空'):before<0&&after>0?'空转多':before>0&&after<0?'多转空':after>0?(after>before?'加多':'减多'):(after<before?'加空':'减空');
 const expected={开多:'Open Long',加多:'Open Long',开空:'Open Short',加空:'Open Short',平多:'Close Long',减多:'Close Long',平空:'Close Short',减空:'Close Short',空转多:'Short > Long',多转空:'Long > Short'};
 return f.dir===expected[label]?{label,before:zero(before)?0:before,after:zero(after)?0:after}:null;
}
export function originalOpening(history,event,matched){
 if(matched.length!==event.trades.length||!matched.length)return null;
 const ordered=orderFills(history,event.coin),targetKeys=new Set(matched.map(key)),first=ordered.findIndex(f=>targetKeys.has(key(f)));
 if(first<0)return null;
 let current=ordered[first];
 // Trace the position held before this event. A brand-new position starts here.
 if(!fillAction(current)||current.ambiguous)return null;
 if(zero(+current.startPosition))return {price:+current.px,time:+current.time};
 for(let i=first-1;i>=0;i--){
  const prior=ordered[i];
  if(prior.ambiguous||!fillAction(prior)||!near(end(prior),+current.startPosition))return null;
  const before=+prior.startPosition,after=end(prior);
  if(zero(before)||before*after<0)return {price:+prior.px,time:+prior.time};
  current=prior;
 }
 return null;
}
export function summarizeExecution(history,event){
 const matched=matchEventFills(history,event),complete=event.trades.length>0&&matched.length===event.trades.length;
 const result={matched:matched.length,total:event.trades.length,complete,fees:null,realizedPnl:null,opening:null,action:null};
 if(!complete)return result;
 if(matched.every(f=>numeric(f.fee)&&typeof f.feeToken==='string'&&f.feeToken.trim())){
  const fees=new Map();for(const f of matched){const token=f.feeToken.trim();fees.set(token,(fees.get(token)||0)+ +f.fee);}result.fees=[...fees].map(([token,amount])=>({token,amount}));
 }
 // Keep the exchange's closedPnl field as returned; never subtract fees twice.
 if(matched.every(f=>numeric(f.closedPnl)))result.realizedPnl=matched.reduce((sum,f)=>sum+ +f.closedPnl,0);
 const ordered=orderFills(matched,event.coin),actions=ordered.map(fillAction);
 if(actions.every(Boolean)&&!ordered.some(f=>f.ambiguous)){
  const continuous=actions.every((a,i)=>!i||near(actions[i-1].after,a.before));
  if(continuous){
   const first=actions[0],last=actions.at(-1),synthetic={...ordered[0],startPosition:first.before,sz:Math.abs(last.after-first.before)};
   // A cluster can close and then reverse a position; name that full transition.
   const before=first.before,after=last.after;
   synthetic.dir=before<0&&after>0?'Short > Long':before>0&&after<0?'Long > Short':before<=0&&after<=0?(after<before?'Open Short':'Close Short'):(after>before?'Open Long':'Close Long');
   const combined=fillAction(synthetic);if(combined)result.action=combined;
  }else result.action={label:[...new Set(actions.map(a=>a.label))].join(' / '),before:null,after:null};
 }
 result.opening=originalOpening(history,event,matched);return result;
}

// Trades are immutable observations. A failed refresh must not erase an exact,
// previously verified group; a complete fresh result still takes precedence.
export function preferVerifiedExecution(fresh,known){return !fresh.complete&&known?.complete?known:fresh;}

// Only complete, overlapping time windows extend history used to trace an opening.
// Truncated windows can supply exact trade matches, but cannot bridge a history gap.
export async function loadExecutionHistory(event,request,isCurrent=()=>true,onProgress=()=>{}){
 const endTime=(event.lastTime||event.time)+1;let fills=[],tracing=[],lastError=null;
 const progress=()=>{if(isCurrent())onProgress({fills,tracing});};
 try{
  const recent=await request({type:'userFills',user:event.wallet,aggregateByTime:false});if(!Array.isArray(recent))throw Error('Invalid fills');fills=uniqueFills(recent);
  const oldest=Math.min(...recent.map(f=>+f.time));tracing=recent.length>=2000?recent.filter(f=>+f.time>oldest):recent;
 }catch(error){lastError=error;}
 if(!isCurrent())return {fills:[],tracing:[]};
 progress();
 if(!summarizeExecution(fills,event).complete){
  try{const exact=await request({type:'userFillsByTime',user:event.wallet,startTime:event.time,endTime,aggregateByTime:false});if(Array.isArray(exact))fills=uniqueFills([...fills,...exact]);}catch(error){lastError=error;}
  progress();
 }
 if(summarizeExecution(fills,event).complete&&originalOpening(tracing,event,matchEventFills(fills,event)))return {fills,tracing};
 for(const hours of [1,24,168]){
  if(!isCurrent())break;
  try{
   const startTime=Math.max(0,event.time-hours*3600000),window=await request({type:'userFillsByTime',user:event.wallet,startTime,endTime,aggregateByTime:false});
   if(!Array.isArray(window))throw Error('Invalid fills');fills=uniqueFills([...fills,...window]);
   if(window.length<2000){tracing=uniqueFills([...tracing.filter(f=>+f.time>=startTime),...window]);progress();if(originalOpening(tracing,event,matchEventFills(fills,event)))break;}
   // A fuller older window will hit the same cap; keep a clear unknown result.
   else break;
  }catch(error){lastError=error;break;}
 }
 return {fills,tracing,error:lastError};
}
