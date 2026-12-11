import {matchEventFills,summarizeExecution} from './execution-details.js';
import {eventSignature} from './event-model.js';

// One worker and a rolling request budget. Heavy
// opening-price reconstruction is reserved for an explicit details request.
export function createActionVerifier(request,onUpdate=()=>{},options={}){
 const now=options.now||Date.now,budget=options.budget||16,windowMs=options.windowMs||60000;
 const results=new Map(),wallets=new Map(),queue=new Map(),calls=[];let busy=false,stopped=false,timer=null;
 function embeddedFills(event){
  if(!event.wallet)return [];
  return event.trades.map(trade=>trade.walletFill).filter(fill=>fill?.wallet===event.wallet);
 }
 function remember(event,summary){
  const result={signature:eventSignature(event),summary,state:summary.action?'verified':'unknown',at:now()};
  results.set(event.id,result);
  if(results.size>300)results.delete(results.keys().next().value);
  return result;
 }
 function get(event){
  const saved=results.get(event.id);
  const current=saved?.signature===eventSignature(event)?saved:null;
  if(current?.state==='verified'||!event.settled)return current;
  const fills=embeddedFills(event);
  if(!fills.length||fills.length!==event.trades.length)return current;
  const summary=summarizeExecution(fills,event);
  return summary.action?remember(event,summary):current;
 }
 function publish(event,summary,fills=[]){
  if(stopped||(!summary.action&&get(event)?.state==='verified'))return;
  remember(event,summary);
  const matched=summary.action?matchEventFills(fills,event):[];
  onUpdate(event,matched.length===event.trades.length?matched:[]);
 }
 async function call(body){while(calls.length&&now()-calls[0]>=windowMs)calls.shift();if(calls.length>=budget)throw Object.assign(Error('budget'),{deferred:true});calls.push(now());const data=await request(body);if(!Array.isArray(data))throw Error('Invalid fills response');return data;}
 async function pump(){
  if(busy||timer||stopped||!queue.size)return;busy=true;
  const [id,event]=queue.entries().next().value;queue.delete(id);
  try{
   const existing=get(event);if(existing&&(existing.state==='verified'||now()-existing.at<60000))return;
   const cached=wallets.get(event.wallet);let rows;
   if(cached&&now()-cached.at<20000)rows=cached.rows;
   else{rows=await call({type:'userFills',user:event.wallet,aggregateByTime:false});wallets.set(event.wallet,{rows,at:now()});if(wallets.size>20)wallets.delete(wallets.keys().next().value);}
   if(stopped)return;
   const fills=[...embeddedFills(event),...rows];
   let summary=summarizeExecution(fills,event);
   if(!summary.complete){
    const exact=await call({type:'userFillsByTime',user:event.wallet,startTime:event.time,endTime:event.lastTime+1,aggregateByTime:false});
    fills.push(...exact);
    summary=summarizeExecution(fills,event);
   }
   publish(event,summary,fills);
  }catch(error){
   if(error.deferred){queue.set(id,event);clearTimeout(timer);timer=setTimeout(()=>{timer=null;pump();},Math.max(1000,windowMs-(now()-calls[0])+10));}
   else publish(event,summarizeExecution([],event));
  }finally{busy=false;if(!stopped&&queue.size&&!timer)timer=setTimeout(()=>{timer=null;pump();},options.pauseMs??350);}
 }
 return {get,publish,enqueue(events){
  if(stopped)return;
  for(const event of events){
   if(!event.settled||!event.wallet)continue;const r=get(event);
   if(r&&(r.state==='verified'||now()-r.at<60000))continue;
   queue.set(event.id,event);
  }
  // Drop obsolete work when the view or thresholds change.
  const valid=new Set(events.map(e=>e.id));for(const id of queue.keys())if(!valid.has(id))queue.delete(id);
  pump();
 },dispose(){stopped=true;clearTimeout(timer);queue.clear();}};
}
