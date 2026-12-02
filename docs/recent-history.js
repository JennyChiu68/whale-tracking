import {mergeTrades,normalizeTrade,tradeKey} from './core.js';
export const HISTORY_WINDOW=3600000;
const walletPattern=/^0x[\da-f]{40}$/i;
const cacheKey=coin=>'whale-recent-v1:'+coin;
export function recentRecords(current,incoming,coin,now=Date.now(),limit=10000){
 const records=[...current,...incoming];
 const fills=new Map(records.filter(trade=>trade.walletFill).map(trade=>[tradeKey(trade),trade.walletFill]));
 return mergeTrades([],records,coin,limit)
  .filter(trade=>trade.time>=now-HISTORY_WINDOW&&trade.time<=now)
  .map(trade=>{
   const fill=fills.get(trade.key);
   return fill&&fill.wallet===trade.wallet?{...trade,walletFill:fill}:trade;
  });
}
export function historyWallets(trades,coin,excluded=new Set(),limit=6){
 if(limit<=0)return [];
 const candidates=mergeTrades([],trades,coin).filter(t=>walletPattern.test(t.wallet||'')).sort((a,b)=>b.notional-a.notional);
 const wallets=[];for(const t of candidates){const key=t.wallet.toLowerCase();if(!excluded.has(key)&&!wallets.some(w=>w.toLowerCase()===key))wallets.push(t.wallet);if(wallets.length>=limit)break;}return wallets;
}
export function historicalFills(fills,wallet,coin,start,end){
 if(!walletPattern.test(wallet)||!Array.isArray(fills))return [];
 return fills.filter(f=>f.coin===coin&&f.crossed===true&&+f.time>=start&&+f.time<=end)
  .map(f=>{
   const {coin,time,tid,side,px,sz,crossed,dir,startPosition,fee,feeToken,closedPnl}=f;
   return {
    ...f,users:side==='B'?[wallet,null]:[null,wallet],source:'wallet-backfill',
    walletFill:{wallet,coin,time,tid,side,px,sz,crossed,dir,startPosition,fee,feeToken,closedPnl}
   };
  }).filter(t=>normalizeTrade(t));
}
export function readRecentCache(storage,coin,now=Date.now()){
 try{const data=JSON.parse(storage.getItem(cacheKey(coin)));return data?.version===1&&Array.isArray(data.trades)?recentRecords([],data.trades,coin,now):[];}catch{return [];}
}
export function writeRecentCache(storage,coin,trades,now=Date.now()){
 try{
  const rows=recentRecords([],trades,coin,now,5000).map(t=>({
   coin:t.coin,time:t.time,tid:t.tid,px:String(t.price),sz:String(t.size),side:t.side,
   users:t.users,source:t.source||'public-trade',hash:t.hash,walletFill:t.walletFill
  }));
  storage.setItem(cacheKey(coin),JSON.stringify({version:1,trades:rows}));
  return true;
 }catch{return false;}
}
// Bounded, sampled-wallet backfill. It is deliberately never described as a
// complete market time series; a capped or failed response stays explicit.
export function createHistoryLoader({coin,cutoff,request,onBatch,onState,active=()=>true,maxWallets=6}){
 const queried=new Set(),queue=[];let running=false,finished=false,success=0,failed=0,capped=false;
 const state=()=>({loading:running||queue.length>0,queried:queried.size,success,failed,capped});
 async function pump(){if(running||!active())return;running=true;onState(state());while(queue.length&&active()){
   const wallet=queue.shift();try{const fills=await request({type:'userFillsByTime',user:wallet,startTime:cutoff-HISTORY_WINDOW,endTime:cutoff-1});if(!active())return;if(!Array.isArray(fills))throw Error('Invalid history');success++;capped ||= fills.length>=2000;onBatch(historicalFills(fills,wallet,coin,cutoff-HISTORY_WINDOW,cutoff-1));}catch{if(!active())return;failed++;}onState(state());
  }running=false;finished=true;if(active())onState(state());}
 return {enqueue(raw){if(!active())return;const wallets=historyWallets(raw,coin,queried,Math.max(0,maxWallets-queried.size));for(const wallet of wallets){if(queried.size>=maxWallets)break;queried.add(wallet.toLowerCase());queue.push(wallet);}if(queue.length)void pump();else if(!running&&!finished)onState(state());},state};
}
