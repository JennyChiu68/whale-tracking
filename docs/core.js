export const ASSETS = {
  GOLD: {name:'黄金',coin:'xyz:GOLD',unit:'合约单位',symbol:'XAUUSD',color:'#f6c66e'},
  SILVER: {name:'白银',coin:'xyz:SILVER',unit:'合约单位',symbol:'XAGUSD',color:'#ced9ea'},
  CL: {name:'WTI 原油',coin:'xyz:CL',unit:'合约单位',symbol:'USOIL',color:'#a9c4ff'},
  BRENTOIL: {name:'Brent 原油',coin:'xyz:BRENTOIL',unit:'合约单位',symbol:'UKOIL',color:'#b3d7ca'}
};
export const tradeKey = t => `${t.coin}:${t.time}:${t.tid}`;
export function normalizeTrade(t) {
  const price=Number(t.px), size=Number(t.sz), time=Number(t.time);
  if(!Number.isFinite(price)||price<=0||!Number.isFinite(size)||size<=0||!Number.isFinite(time)||time<=0||!['A','B'].includes(t.side)||t.tid==null) return null;
  const users=Array.isArray(t.users)?t.users:[];
  return {...t,price,size,time,notional:price*size,wallet:users[t.side==='B'?0:1]||null,key:tradeKey(t)};
}
export function mergeTrades(current,incoming,coin,max=10000) {
  const map=new Map(current.map(t=>[t.key,t]));
  for(const raw of incoming) {if(raw.coin!==coin)continue; const t=normalizeTrade(raw); if(t)map.set(t.key,t);}
  return [...map.values()].sort((a,b)=>a.time-b.time||a.tid-b.tid).slice(-max);
}
// Fixed 10-second buckets, same aggressor address and direction. This is a cluster,
// not proof of one order or one person. Unknown wallets are never combined.
export function clusterTrades(trades,threshold=100000) {
  const groups=new Map();
  for(const t of trades) {
    const id=`${t.coin}:${t.wallet||t.key}:${t.side}:${Math.floor(t.time/10000)}`;
    let e=groups.get(id);
    if(!e) {e={id,coin:t.coin,wallet:t.wallet,side:t.side,time:t.time,lastTime:t.time,notional:0,size:0,count:0,trades:[],demo:false};groups.set(id,e);}
    e.notional+=t.notional;e.size+=t.size;e.count++;e.time=Math.min(e.time,t.time);e.lastTime=Math.max(e.lastTime,t.time);e.trades.push(t);
  }
  return [...groups.values()].filter(e=>e.notional>=threshold).map(e=>({...e,price:e.notional/e.size})).sort((a,b)=>b.time-a.time);
}
export function aggregateCandles(candles,minutes=1) {
  const map=new Map(), span=minutes*60000;
  for(const c of [...candles].sort((a,b)=>a.t-b.t)) {
    const t=Math.floor(c.t/span)*span;
    if(!map.has(t)) map.set(t,{...c,t});
    else {const a=map.get(t);a.h=Math.max(+a.h,+c.h);a.l=Math.min(+a.l,+c.l);a.c=c.c;a.v=+a.v+ +c.v;}
  }
  return [...map.values()];
}
export function upsertCandle(candles,raw) {
  const c={t:+raw.t,o:+raw.o,h:+raw.h,l:+raw.l,c:+raw.c,v:+raw.v};
  if(!Object.values(c).every(Number.isFinite)||c.c<=0||c.h<c.l)return candles;
  const m=new Map(candles.map(c=>[c.t,c]));m.set(c.t,c);
  return [...m.values()].sort((a,b)=>a.t-b.t).slice(-1440);
}
export function classifyFills(fills,event) {
  const ids=new Set(event.trades.map(t=>String(t.tid)));
  return fills.filter(f=>f.coin===event.coin&&ids.has(String(f.tid))&&f.crossed===true).map(f=>({dir:f.dir,time:f.time,size:f.sz,price:f.px}));
}
