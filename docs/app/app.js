import {ASSETS,aggregateCandles,upsertCandle} from './core.js';
import {HISTORY_WINDOW,recentRecords,historicalFills,readRecentCache,writeRecentCache,createHistoryLoader} from './recent-history.js';
import {loadExecutionHistory,summarizeExecution,originalOpening,matchEventFills,preferVerifiedExecution} from './execution-details.js';
import {createEventPresentation,observationEvents,observationTotals,latestTradeQuote,eventTrackGroups} from './event-model.js';
import {createActionVerifier} from './action-verifier.js';
import {mainIndicator,secondaryIndicator} from './indicators.js';
import {renderReferencePanels} from './reference-panels.js';
const $=id=>document.getElementById(id),local=['localhost','127.0.0.1'].includes(location.hostname),infoURL=local?'/api/info':'https://api.hyperliquid.xyz/info';
const number=(n,d=2)=>Number(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const quoteNumber=n=>Number(n).toFixed(2);
const money=(n,compact=false)=>!Number.isFinite(n)?'—':compact&&Math.abs(n)>=1e6?`$${number(n/1e6)}M`:compact&&Math.abs(n)>=1e3?`$${number(n/1e3,1)}K`:`$${number(n)}`;
const time=t=>new Date(t).toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour12:false}),dateTime=t=>new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const short=a=>a?`${a.slice(0,6)}…${a.slice(-4)}`:'地址未提供',escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const colors={rise:'#c9464f',fall:'#60a47b',flat:'#85868a'},directionClass=v=>v>0?'positive':v<0?'negative':'';
const signedMoney=v=>(v>0?'+':'')+money(v),positionText=n=>n===0?'空仓':`${n>0?'多头':'空头'} ${number(Math.abs(n),4)}`;
const precise=n=>Math.abs(n)>0&&Math.abs(n)<.0001?(n<0?'> -0.0001':'< 0.0001'):Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});
const eventRange=e=>time(e.time)+(time(e.lastTime)!==time(e.time)?'–'+time(e.lastTime):'');
const params=new URLSearchParams(location.search);
const requested=params.get('asset');
let asset=ASSETS[requested]?requested:'GOLD',period=60,threshold=10000,filter='all',generation=0;
let candles=[],trades=[],events=[],otherEvents=[],contexts={},quotes={};
let periodHistory={},book=null;
const periodRequests=new Set(),extendedIntervals={60:'1h',240:'4h',1440:'1d'};
let historyLoader=null,historyCoverage={loading:false,queried:0,success:0,failed:0,capped:false},lastPersist=0;
let selected=null,geometry=null,viewOffset=0,verifier=null,ws=null,retry=null,pollTimer=null,heartbeat=null,peerTimer=null,clockTimer=null;
let wsHealthy=false,lastMessage=0,lastHttp=0,reconnectCount=0,pendingUI=false,pendingChart=false,detailToken=0;
let trackGroups=[],hoverKey=null,stopped=false;
const FEED_LIMIT=100;
const FEED_PREVIEW=3;
let isVip=params.get('role')!=='guest',feedExpanded=false,lineView=false,marketStarted=0;
let mainStudy='off',subStudy='off',showMarkers=true;
let presentation=createEventPresentation(),eventsPending=false;
let lastFeedMarkup='',lastMarkerMarkup='';
const requestCache=new Map();
async function info(body){
 const cacheable=body.type==='userFills',key=JSON.stringify(body),entry=requestCache.get(key);
 if(cacheable&&entry&&Date.now()-entry.at<10000)return entry.promise;
 const promise=(async()=>{const r=await fetch(infoURL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error(`行情接口 HTTP ${r.status}`);return r.json();})();
 if(cacheable){requestCache.set(key,{at:Date.now(),promise});if(requestCache.size>40)requestCache.delete(requestCache.keys().next().value);promise.catch(()=>requestCache.delete(key));}
 return promise;
}
function matchesDirection(event){return filter==='all'||event.side===filter;}
function visibleEvents(){return events.filter(matchesDirection);}
function persistRecent(force=false){if(!force&&Date.now()-lastPersist<5000)return;lastPersist=Date.now();try{writeRecentCache(localStorage,ASSETS[asset].coin,trades);}catch{}}
function renderCoverageDetails(){
 const coverage=historyCoverage;
 const state=coverage.loading?'正在补充历史':
  coverage.failed&&!coverage.success?'历史回查失败':
  coverage.failed?'部分回查失败':
  coverage.capped?'接口返回有上限':'';
 $('backfillStatus').textContent=
  `近 1 小时已加载 ${trades.length} 笔原始成交${state?` · ${state}`:''}。成交地址回查成功 ${coverage.success} 个，失败 ${coverage.failed} 个。`;
}
function proof(event){return verifier?.get(event);}
const nativeInstrumentNames={GOLD:'现货黄金',SILVER:'现货白银',CL:'WTI 原油',BRENTOIL:'布伦特原油'};
const quoteDate=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
const utcPlusEight=8*3600000;
const tradingDay=24*3600000;
const assetList=$('assets');
assetList.innerHTML=Object.entries(ASSETS).map(([key,a])=>`
 <button type="button" class="asset-tab" data-asset="${key}" aria-pressed="false">
  <span class="tab-name"><b>${nativeInstrumentNames[key]}</b><small>${a.symbol} · 演示 ${a.coin}</small></span>
  <span class="tab-price"><b>—</b><small>—</small></span>
 </button>`).join('');
const assetButtons=[...assetList.querySelectorAll('[data-asset]')];
function renderTabs(){
 for(const button of assetButtons){
  const key=button.dataset.asset,coin=ASSETS[key].coin,q=quotes[coin],ctx=contexts[coin];
  const change=q&&+ctx?.prevDayPx>0?(q.price/+ctx.prevDayPx-1)*100:null;
  button.classList.toggle('active',asset===key);
  button.setAttribute('aria-pressed',String(asset===key));
  const [price,pct]=button.querySelector('.tab-price').children;
  price.textContent=q?number(q.price):'—';
  pct.textContent=change===null?'—':`${change>=0?'+':''}${number(change)}%`;
  pct.className=directionClass(change);
 }
}
function renderQuote(){
 const a=ASSETS[asset],q=quotes[a.coin],ctx=contexts[a.coin],prev=+ctx?.prevDayPx;
 const priceText=q?quoteNumber(q.price):'—';
 const diff=q&&prev>0?q.price-prev:null;
 const percent=diff===null?null:diff/prev*100;
 const changeText=diff===null?'—':`${percent>=0?'+':''}${number(percent)}%  ${diff>=0?'+':''}${number(diff)}`;
 const sign=diff>0?'↑':diff<0?'↓':'';
 $('assetName').innerHTML=`${nativeInstrumentNames[asset]} <small>${a.symbol}</small>`;
 $('coinLabel').textContent=a.coin+' · 永续';
 $('price').textContent=priceText+sign;
 $('quoteTime').textContent=q?`${quoteDate.format(q.time)} ${time(q.time)}`:'等待最新成交';
 $('change').textContent=changeText;
 $('compactQuote').textContent=priceText+sign+'  '+changeText;
 for(const element of [$('price'),$('change'),$('compactQuote')]){
  element.classList.toggle('positive',diff>0);
  element.classList.toggle('negative',diff<0);
 }
 $('prevPrice').textContent=prev>0?quoteNumber(prev):'—';
 const midnight=Math.floor((Date.now()+utcPlusEight)/tradingDay)*tradingDay-utcPlusEight;
 const today=candles.find(bar=>bar.t>=midnight);
 $('openPrice').textContent=today?quoteNumber(today.o):'—';
 const recentBook=book&&Date.now()-book.time<20000?book:null;
 $('bidPrice').textContent=recentBook?.bbo[0]?.px?quoteNumber(recentBook.bbo[0].px):'—';
 $('askPrice').textContent=recentBook?.bbo[1]?.px?quoteNumber(recentBook.bbo[1].px):'—';
 $('relatedQuotes').hidden=asset!=='GOLD';
 $('snapshotPanels').hidden=asset!=='GOLD';
 $('volume').textContent=ctx?money(+ctx.dayNtlVlm,true):'—';$('high').textContent=candles.length?quoteNumber(Math.max(...candles.map(c=>c.h))):'—';$('low').textContent=candles.length?quoteNumber(Math.min(...candles.map(c=>c.l))):'—';
}
function updateStatus(){
 const now=Date.now(),s=$('connection');if(wsHealthy&&now-lastMessage<30000){s.className='connection live';s.innerHTML='<i></i>实时行情';}else if(now-lastHttp<20000){s.className='connection warn';s.innerHTML='<i></i>行情更新中';}else{s.className='connection offline';s.innerHTML=now-marketStarted<12000?'<i></i>正在连接':'<i></i>连接中断 · 重试中';}
 $('clock').textContent='北京时间 '+time(now);
 const range=trades.length?`${time(trades[0].time)}–${time(trades.at(-1).time)}`:'';
 $('loadedRange').textContent=range?`已加载时段 ${range}（北京时间 UTC+8）`:'等待近期成交';
}
function processTrades(raw){
 const coin=ASSETS[asset].coin;
 quotes[coin]=latestTradeQuote(raw,coin,quotes[coin]);
 trades=recentRecords(trades,raw,coin);
 historyLoader?.enqueue(raw);
 persistRecent();
 scheduleUI();
}
function scheduleUI(){if(pendingUI||stopped)return;pendingUI=true;requestAnimationFrame(()=>{
 pendingUI=false;
 const now=Date.now();
 trades=trades.filter(trade=>trade.time>=now-HISTORY_WINDOW);
 const candidates=observationEvents(trades,threshold,now);
 if(isVip)verifier?.enqueue(candidates.slice(0,FEED_LIMIT));
 const next=presentation.update(candidates,event=>proof(event)?.summary.action?.label);
 events=next.events;
 otherEvents=next.otherEvents;
 eventsPending=next.pending;
 renderCoverageDetails();
 renderTabs();renderQuote();renderStats();renderFeed();updateStatus();scheduleChart();
 });}
function renderStats(){const s=observationTotals(events);$('eventCount').textContent=`${s.count} 个`;$('buyTotal').textContent=money(s.buy,true);$('sellTotal').textContent=money(s.sell,true);$('delta').textContent=(s.difference>0?'+':'')+money(s.difference,true);}
function row(event,attribute='data-event'){
 return `<button class="event-row ${selected?.id===event.id?'selected':''}" ${attribute}="${escape(event.id)}">
  <span class="event-symbol" aria-hidden="true">◆</span>
  <span class="event-summary">
   <b>${escape(event.displayLabel)}</b>
   <small>${eventRange(event)} · ${escape(short(event.wallet))}</small>
  </span>
  <span class="event-value">${money(event.notional,true)}<small>${event.count} 笔合并 · ${number(event.price)}</small></span>
 </button>`;
}
function renderFeed(){
 const list=visibleEvents().slice(0,FEED_LIMIT);
 const other=otherEvents.filter(matchesDirection);
 const otherButton=$('otherEvents');
 otherButton.hidden=!other.length;
 otherButton.textContent='其他成交 · '+other.length+' 个';
 otherButton.onclick=()=>{
  ++detailToken;
  renderPicker(other,'其他大额成交','可查看成交方向与明细');
  $('detailDialog').showModal();
 };
 const more=$('expandEvents');
 more.hidden=list.length<=FEED_PREVIEW;
 more.setAttribute('aria-expanded',String(feedExpanded));
 more.textContent=feedExpanded?'收起成交':`展开全部 ${list.length} 个事件`;
 const emptyText=other.length?'暂无已确认的仓位动作':
  historyCoverage.loading||eventsPending?'正在加载近期成交':
  !trades.length&&!wsHealthy&&Date.now()-lastHttp>=20000?'暂未连接成交数据':'暂无达标成交';
 const markup=list.length?list.slice(0,feedExpanded?FEED_LIMIT:FEED_PREVIEW).map(e=>row(e)).join(''):`<div class="empty-state"><b>${emptyText}</b><p>≥ ${money(threshold,true)}</p>${threshold>1000&&trades.length?'<button type="button" id="lowerThreshold">降低门槛</button>':''}</div>`;
 if(markup!==lastFeedMarkup){
  lastFeedMarkup=markup;
  const feed=$('eventList');
  feed.innerHTML=markup;
  for(const button of feed.querySelectorAll('[data-event]'))button.onclick=()=>selectEvent(button.dataset.event,true);
  const lower=$('lowerThreshold');
  if(lower)lower.onclick=()=>{threshold=1000;$('threshold').value='1000';scheduleUI();};
 }
}
function scheduleChart(){if(pendingChart||stopped)return;pendingChart=true;requestAnimationFrame(()=>{pendingChart=false;drawChart();});}
function chartCapacity(width){return Math.max(20,Math.floor((width-77)/(lineView?4:7)));}
function markersEnabled(){return isVip&&showMarkers;}
function currentBars(){
 const localBars=aggregateCandles(candles,period);
 const history=periodHistory[period];
 if(!history?.length)return localBars;
 const joined=new Map(history.map(bar=>[bar.t,bar]));
 const latest=localBars.at(-1);
 if(latest){
  const base=joined.get(latest.t);
  joined.set(latest.t,base?{
   ...base, h:Math.max(base.h,latest.h), l:Math.min(base.l,latest.l),
   c:latest.c, v:Math.max(base.v,latest.v)
  }:latest);
 }
 return [...joined.values()].sort((a,b)=>a.t-b.t);
}
async function loadExtendedPeriod(selectedPeriod,tail=false){
 const interval=extendedIntervals[selectedPeriod],g=generation,coin=ASSETS[asset].coin;
 const key=`${g}:${interval}`;
 if(!interval||periodRequests.has(key)||(!tail&&periodHistory[selectedPeriod]?.length))return;
 const endTime=Date.now(),count=tail&&periodHistory[selectedPeriod]?.length?3:120;
 periodRequests.add(key);
 try{
  const raw=await info({type:'candleSnapshot',req:{coin,interval,startTime:endTime-count*selectedPeriod*60000,endTime}});
  if(g!==generation||!Array.isArray(raw))return;
  periodHistory[selectedPeriod]=raw.reduce(upsertCandle,periodHistory[selectedPeriod]??[]);
  if(period===selectedPeriod)scheduleChart();
 }catch{
  // Minute candles remain available for the most recent intervals.
 }finally{periodRequests.delete(key);}
}
function tickText(t){
 return period>=1440?quoteDate.format(t).replace('/','-'):
  period>=30?quoteDate.format(t).replace('/','-')+' '+time(t).slice(0,5):time(t).slice(0,5);
}
function rangeValues(lines){
 return lines.flatMap(line=>line.values.filter(Number.isFinite));
}
function shownLines(lines,start,end){
 return lines.map(line=>({...line,values:line.values.slice(start,end)}));
}
function drawLines(ctx,lines,x,y){
 ctx.lineWidth=1.05;
 for(const line of lines){
  ctx.strokeStyle=line.color;
  ctx.beginPath();
  let started=false;
  line.values.forEach((value,index)=>{
   if(!Number.isFinite(value)){started=false;return;}
   if(started)ctx.lineTo(x(index),y(value));
   else ctx.moveTo(x(index),y(value));
   started=true;
  });
  ctx.stroke();
 }
}
function drawLegend(ctx,lines,left,top,right){
 ctx.font='10px -apple-system, sans-serif';
 for(const line of lines){
  const last=line.values.at(-1);
  const label=`${line.name} ${Number.isFinite(last)?number(last):'—'}`;
  const width=ctx.measureText(label).width;
  if(left+width>right)break;
  ctx.fillStyle=line.color;
  ctx.fillText(label,left,top);
  left+=width+10;
 }
}
function drawSecondary(ctx,study,shown,start,end,x,left,right,top,bottom){
 const lines=shownLines(study.lines,start,end);
 const histogram=study.histogram?.slice(start,end)??[];
 const values=[...study.anchors,...rangeValues(lines),...histogram];
 const min=Math.min(...values),max=Math.max(...values);
 const y=value=>bottom-(value-min)/(max-min||1)*(bottom-top);
 ctx.lineWidth=1;
 ctx.strokeStyle='#e5ebf4';
 for(const level of study.anchors){
  const yy=y(level);
  ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();
 }
 const barWidth=Math.max(1,(right-left)/(shown.length+1)*.55);
 histogram.forEach((value,index)=>{
  if(!value)return;
  const bar=shown[index];
  const rising=subStudy==='volume'?bar.c>=bar.o:value>0;
  ctx.fillStyle=rising?colors.rise:colors.fall;
  ctx.globalAlpha=.45;
  ctx.fillRect(x(index)-barWidth/2,Math.min(y(value),y(0)),barWidth,Math.max(1,Math.abs(y(value)-y(0))));
 });
 ctx.globalAlpha=1;
 drawLines(ctx,lines,x,y);
 ctx.font='10px -apple-system, sans-serif';
 ctx.fillStyle='#546279';
 ctx.fillText(study.title,left,top-8);
 drawLegend(ctx,lines,left+ctx.measureText(study.title).width+11,top-8,right);
}
function drawIntradayLine(ctx,shown,x,y,bottom){
 const gradient=ctx.createLinearGradient(0,y(Math.max(...shown.map(bar=>bar.c))),0,bottom);
 gradient.addColorStop(0,'#4e84dd2b');
 gradient.addColorStop(1,'#4e84dd05');
 ctx.beginPath();
 ctx.moveTo(x(0),bottom);
 shown.forEach((bar,index)=>ctx.lineTo(x(index),y(bar.c)));
 ctx.lineTo(x(shown.length-1),bottom);
 ctx.closePath();
 ctx.fillStyle=gradient;
 ctx.fill();
 ctx.beginPath();
 shown.forEach((bar,index)=>index===0?ctx.moveTo(x(index),y(bar.c)):ctx.lineTo(x(index),y(bar.c)));
 ctx.strokeStyle='#4779cc';
 ctx.lineWidth=1.5;
 ctx.stroke();
}
function drawChart(){
 const canvas=$('candles'),r=$('chart').getBoundingClientRect(),w=r.width,h=r.height,dpr=devicePixelRatio||1;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);
 const hasSubStudy=subStudy!=='off',left=7,right=w-49,top=23,bottom=h-45-(hasSubStudy?58:0);
 const subTop=h-86,subBottom=h-46,span=period*60000;
 const all=currentBars();
 const cap=chartCapacity(w);
 const maxOffset=Math.max(0,all.length-cap);
 viewOffset=Math.min(viewOffset,maxOffset);
 const end=Math.max(1,all.length-viewOffset),start=Math.max(0,end-cap),shown=all.slice(start,end);
 $('chartLoading').hidden=!!shown.length;
 if(!shown.length){geometry=null;renderMarkers();return;}
 const mainLines=shownLines(mainIndicator(mainStudy,all),start,end),overlays=rangeValues(mainLines);
 let min=Math.min(...shown.map(c=>lineView?c.c:c.l),...overlays),max=Math.max(...shown.map(c=>lineView?c.c:c.h),...overlays);const pad=(max-min||max*.0005)*.16;min-=pad;max+=pad;
 const step=(right-left)/(shown.length+1),x=i=>left+(i+.5)*step,y=p=>top+(max-p)/(max-min)*(bottom-top);geometry={shown,left,right,top,bottom,step,x,y,span,w,h,maxOffset};
 const selectedBar=selected?eventBarIndex(shown,selected):-1;
 if(selectedBar>=0){
  const center=x(selectedBar);
  ctx.fillStyle='#326bcc1a';
  ctx.fillRect(center-step/2,top,step,(hasSubStudy?subBottom:bottom)-top);
  ctx.strokeStyle='#326bcc70';
  ctx.strokeRect(center-step/2,top,step,(hasSubStudy?subBottom:bottom)-top);
 }
 ctx.font='10px ui-monospace,monospace';ctx.textBaseline='middle';ctx.lineWidth=1;
 for(let i=0;i<=4;i++){const yy=top+(bottom-top)*i/4;ctx.strokeStyle='#e7e7e7';ctx.beginPath();ctx.moveTo(0,yy);ctx.lineTo(w,yy);ctx.stroke();ctx.fillStyle='#777';ctx.fillText(number(max-(max-min)*i/4),right+4,yy,w-right-6);}
 if(lineView)drawIntradayLine(ctx,shown,x,y,bottom);
 else for(let i=0;i<shown.length;i++){
  const c=shown[i],xx=x(i),cw=Math.max(1.5,step*.58);
  ctx.fillStyle=c.c>c.o?colors.rise:c.c<c.o?colors.fall:colors.flat;
  ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(xx,y(c.h));ctx.lineTo(xx,y(c.l));ctx.stroke();
  ctx.fillRect(xx-cw/2,Math.min(y(c.o),y(c.c)),cw,Math.max(1,Math.abs(y(c.o)-y(c.c))));
 }
 drawLines(ctx,mainLines,x,y);
 if(hasSubStudy)drawSecondary(ctx,secondaryIndicator(subStudy,all),shown,start,end,x,left,right,subTop,subBottom);
 const timeTicks=Math.min(shown.length,period>=30?3:4);
 ctx.font='10px ui-monospace,monospace';
 ctx.fillStyle='#607087';
 for(let i=0;i<timeTicks;i++){
  const ix=timeTicks===1?0:Math.floor(i*(shown.length-1)/(timeTicks-1));
  const label=tickText(shown[ix].t);
  const labelWidth=ctx.measureText(label).width;
  const xx=Math.max(left,Math.min(x(ix)-labelWidth/2,right-labelWidth));
  ctx.fillText(label,xx,h-10);
 }
 const last=shown.at(-1),direction=Math.sign(last.c-last.o),color=direction>0?colors.rise:direction<0?colors.fall:colors.flat,yy=y(last.c);
 ctx.strokeStyle=color+'80';ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();ctx.setLineDash([]);
 ctx.fillStyle=lineView?'#5875c9':color;ctx.fillRect(right+1,yy-8,w-right-1,17);ctx.fillStyle='#fff';ctx.fillText(number(last.c),right+4,yy,w-right-6);
 if(mainLines.length)drawLegend(ctx,mainLines,left,12,w-110);
 renderMarkers();
}
function previewGroup(group){
 const box=$('eventPreview');if(!group){box.hidden=true;return;}
 const e=group.events[0],single=group.events.length===1;
 box.innerHTML=`<b>${single?escape(e.displayLabel):group.events.length+' 个大额事件'}</b>
  <span>${time(group.start)}${group.end>group.start?'–'+time(group.end):''} UTC+8</span>
  <strong>${single?'':'合计 '}${money(group.notional)}</strong>
  ${single?'':'<small>含多个事件，点击逐项查看</small>'}`;
 box.style.left=Math.max(8,Math.min(group.x-85,(geometry?.w||300)-185))+'px';box.hidden=false;
}
function renderMarkers(){
 const layer=$('whaleLayer');if(!geometry||!markersEnabled()){layer.textContent='';lastMarkerMarkup='';trackGroups=[];previewGroup(null);return;}
 const {shown,span,left,step}=geometry;
 trackGroups=eventTrackGroups(visibleEvents(),{bars:shown,span,left,step,collisionPx:42});
 const markup=trackGroups.map((g,i)=>`<button type="button" class="whale-marker" style="left:${Math.max(22,g.x)}px" data-group="${i}" aria-label="${ASSETS[asset].name} ${time(g.start)} ${g.events.length} 个大额事件 ${money(g.notional,true)}"><span class="whale-glyph" aria-hidden="true">◆</span>${g.events.length>1?`<small>${g.events.length}</small>`:''}</button>`).join('');
 if(lastMarkerMarkup===markup){
  if(hoverKey)previewGroup(trackGroups.find(g=>g.key===hoverKey));
  return;
 }
 lastMarkerMarkup=markup;
 layer.innerHTML=markup;
 for(const button of layer.querySelectorAll('button')){
  button.onmouseenter=button.onfocus=()=>{const group=trackGroups[+button.dataset.group];hoverKey=group?.key;previewGroup(group);};
  button.onmouseleave=button.onblur=()=>{hoverKey=null;previewGroup(null);};
  button.onclick=()=>{
   const group=trackGroups[+button.dataset.group];
   if(!group)return;
   previewGroup(null);
   if(group.events.length===1)selectEvent(group.events[0].id,false);
   else showEventGroup(group.events);
  };
 }
 if(hoverKey)previewGroup(trackGroups.find(g=>g.key===hoverKey));
}
function showEventGroup(list,returnTo){
 ++detailToken;
 const dialog=$('detailDialog');
 renderPicker(list,undefined,undefined,list);
 if(!dialog.open)dialog.showModal();
 dialog.scrollTop=0;
 if(returnTo){
  [...$('detailContent').querySelectorAll('[data-pick]')]
   .find(button=>button.dataset.pick===returnTo)?.focus({preventScroll:true});
 }
}
function renderPicker(list,title='',note='',group){
 const heading=title||list.length+' 个大额事件';
 const range=list.length?time(Math.min(...list.map(e=>e.time)))+'–'+time(Math.max(...list.map(e=>e.lastTime))):'';
 $('detailContent').innerHTML=`<h2>${escape(heading)}</h2><p class="detail-sub">${range} · ${escape(note||'分别查看成交')}</p>`+list.map(e=>row(e,'data-pick')).join('');
 for(const button of $('detailContent').querySelectorAll('[data-pick]')){
  const event=list.find(e=>e.id===button.dataset.pick);
  button.onclick=()=>selectEvent(event.id,false,event,group);
 }
}
const actionDescriptions={
 开多:'建立了多头仓位',加多:'增加了多头仓位',减多:'减少了多头仓位',平多:'关闭了多头仓位',
 开空:'建立了空头仓位',加空:'增加了空头仓位',减空:'减少了空头仓位',平空:'关闭了空头仓位',
 多转空:'从多头转为空头',空转多:'从空头转为多头'
};
function eventBarIndex(bars,event){
 return bars.findIndex(bar=>event.time>=bar.t&&event.time<bar.t+period*60000);
}
function locateEvent(event){
 const bars=currentBars();
 const index=eventBarIndex(bars,event);
 if(index<0)return false;
 const capacity=chartCapacity($('chart').getBoundingClientRect().width);
 const following=Math.floor(capacity*.35);
 viewOffset=Math.max(0,bars.length-index-1-following);
 scheduleChart();
 return true;
}
function renderExecution(event,data,done=false){
 const fresh=summarizeExecution(data.fills,event);
 const d=preferVerifiedExecution(fresh,proof(event)?.summary),opening=originalOpening(data.tracing,event,matchEventFills(data.fills,event)),label=d.action?(d.action.label.includes(' / ')?'组合操作':d.action.label):`主动${event.side==='B'?'买入':'卖出'}`;
 $('detailTitle').textContent=ASSETS[asset].name+' · '+label;
 $('actionSummary').textContent=d.action
  ? '该账户'+(actionDescriptions[d.action.label]||'执行了多种仓位动作')
  : '该账户主动'+(event.side==='B'?'买入':'卖出');
 $('positionChange').textContent=d.action?.before!=null
  ? `${positionText(d.action.before)} → ${positionText(d.action.after)} 合约单位`
  : d.action?'本组成交包含：'+d.action.label:done?'仓位动作无法确认':'正在核对仓位变化…';
 $('executionFee').textContent=d.fees?d.fees.map(f=>`${precise(f.amount)} ${f.token}`).join(' + '):done?'未能核验':'查询中…';
 $('executionPnl').textContent=d.realizedPnl===null?(done?'未能核验':'查询中…'):`${d.realizedPnl>0?'+':''}${number(d.realizedPnl)} USD`;$('executionPnl').className=directionClass(d.realizedPnl);
 $('openingLabel').textContent=d.action?.label==='多转空'?'原多头首笔开仓价':d.action?.label==='空转多'?'原空头首笔开仓价':'首笔开仓价';$('openingPrice').textContent=opening?number(opening.price)+' USD':done?'无法确认':'查询中…';$('openingTime').textContent=opening?dateTime(opening.time):'';
 $('executionMatch').textContent=done&&!d.complete?`已匹配 ${d.matched}/${d.total} 笔，费用与盈亏未合计。`:'';
 if(fresh.action||done)verifier?.publish(event,d,data.fills);
}
async function selectEvent(id,pan,snapshot,group){
 if(!isVip)return;
 const event=snapshot??events.find(e=>e.id===id)??otherEvents.find(e=>e.id===id);
 if(!event)return;
 selected=event;
 renderFeed();
 if(pan)locateEvent(event);
 scheduleChart();
 const token=++detailToken;
 const dialog=$('detailDialog');
 const cached=proof(event);
 const label=event.displayLabel||`主动${event.side==='B'?'买入':'卖出'}`;
 const eventDate=new Date(event.time).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'});
 const bars=currentBars(),eventBar=bars[eventBarIndex(bars,event)];
 $('detailContent').innerHTML=`
  ${group?'<button type="button" class="detail-back" id="backToGroup">‹ 返回这组事件</button>':''}
  <div class="detail-title"><span aria-hidden="true">◆</span><div>
   <h2 id="detailTitle">${ASSETS[asset].name} · ${escape(label)}</h2>
   <p>${eventDate} ${eventRange(event)} · UTC+8</p>
  </div></div>
  <section class="trade-reading">
   <strong id="actionSummary"></strong>
   <p id="positionChange"></p>
  </section>
  <div class="detail-facts">
   <div><span>成交名义额</span><b>${money(event.notional)}</b></div>
   <div><span>合约成交均价</span><b>${number(event.price)} <small>USD</small></b></div>
  </div>
  <div class="detail-context"><span>${escape(event.coin)} · Hyperliquid</span>${eventBar?`<span>对应图表收盘价 ${number(eventBar.c)}</span>`:''}</div>
  <button type="button" class="detail-chart-link" id="viewOnChart">在图上查看</button>
  <section class="detail-card" aria-labelledby="positionHeading">
   <header class="detail-card-heading">
    <h3 id="positionHeading">当前仓位</h3>
    <small id="positionTime"></small>
   </header>
   <div class="position-box" id="positionBox">正在查询…</div>
  </section>
  <section class="detail-card" aria-labelledby="executionHeading">
   <header class="detail-card-heading"><h3 id="executionHeading">成交明细</h3></header>
   <div class="detail-grid">
    <div><span>成交数量</span><b>${number(event.size,4)} 合约单位</b></div>
    <div><span>成交方向</span><b>主动${event.side==='B'?'买入':'卖出'}</b></div>
    <div><span>本组手续费</span><b id="executionFee">查询中…</b></div>
    <div><span>本组已实现盈亏</span><b id="executionPnl">查询中…</b><small>手续费单列</small></div>
    <div><span id="openingLabel" title="本轮仓位首笔开仓成交价">首笔开仓价</span><b id="openingPrice">查询中…</b><small id="openingTime"></small></div>
    <div><span>成交笔数</span><b>${event.count} 笔 · 10秒内合并</b></div>
   </div>
   <p class="execution-match" id="executionMatch"></p>
  </section>
  <div class="wallet-box"><span>成交地址</span><b class="wallet-address">${escape(event.wallet||'未提供地址')}</b>
   ${event.wallet?`<div class="wallet-links"><button type="button" id="copyWallet">复制地址</button><span id="copyStatus" role="status"></span></div>`:''}
  </div>`;
 $('actionSummary').textContent=actionDescriptions[label]?'该账户'+actionDescriptions[label]:'该账户主动'+(event.side==='B'?'买入':'卖出');
 $('positionChange').textContent='正在核对仓位变化…';
 if(group)$('backToGroup').onclick=()=>showEventGroup(group,event.id);
 $('viewOnChart').onclick=()=>{
  if(!locateEvent(event)){
   $('viewOnChart').textContent='暂无对应 K 线';
   return;
  }
  dialog.close('show-chart');
  $('trackDialog').close();
  const chart=$('chart');
  chart.focus({preventScroll:true});
  chart.scrollIntoView({block:'center'});
 };
 if(!dialog.open)dialog.showModal();
 dialog.scrollTop=0;
 if(group)$('backToGroup').focus({preventScroll:true});
 const current=()=>token===detailToken&&$('detailDialog').open;
 if(cached?.summary.complete)renderExecution(event,{fills:[],tracing:[]});
 if(!event.wallet){renderExecution(event,{fills:[],tracing:[]},true);$('positionBox').textContent='无地址，无法查询。';return;}
 $('copyWallet').onclick=async()=>{
  const status=$('copyStatus');
  try{await navigator.clipboard.writeText(event.wallet);status.textContent='地址已复制';}
  catch{status.textContent='请选中地址手动复制';}
 };
 const position=info({type:'clearinghouseState',user:event.wallet,dex:'xyz'}).then(data=>{
  if(!current())return;
  if(!Array.isArray(data.assetPositions))throw Error('Invalid position response');
  const position=data.assetPositions.find(item=>item.position?.coin===event.coin)?.position;
  const box=$('positionBox');
  if(position&&!Number.isFinite(+position.szi))throw Error('Invalid position size');
  $('positionTime').textContent='查询于 '+time(Date.now());
  if(!position||+position.szi===0){
   box.textContent='无该合约持仓。';
   return;
  }
  const pnl=+position.unrealizedPnl;
  const leverage=position.leverage?.value;
  box.innerHTML=`
   <div class="position-overview">
    <div class="position-main">
     <span class="position-side">${+position.szi>0?'多头':'空头'}</span>
     <b>${money(+position.positionValue,true)}</b>
     <small>持仓名义价值</small>
    </div>
    <span class="position-leverage">杠杆 <b>${leverage==null?'—':escape(leverage)+'x'}</b></span>
   </div>
   <div class="detail-grid">
    <div><span>持仓数量</span><b>${number(Math.abs(+position.szi),4)} <small>合约单位</small></b></div>
    <div><span>持仓均价</span><b>${position.entryPx?number(+position.entryPx):'—'}</b></div>
    <div><span>未实现盈亏</span><b class="${directionClass(pnl)}">${signedMoney(pnl)}</b></div>
    <div><span>强平参考价</span><b>${position.liquidationPx?number(+position.liquidationPx):'—'}</b></div>
   </div>`;
 }).catch(()=>{if(current())$('positionBox').textContent='查询失败，请稍后重试。';});
 const execution=loadExecutionHistory(event,info,current,data=>{if(current())renderExecution(event,data);}).then(data=>{if(current())renderExecution(event,data,true);}).catch(()=>{if(current())renderExecution(event,{fills:[],tracing:[]},true);});await Promise.allSettled([position,execution]);
}
async function loadMeta(){try{const [meta,ctxs]=await info({type:'metaAndAssetCtxs',dex:'xyz'});contexts=Object.fromEntries(meta.universe.map((a,i)=>[a.name,ctxs[i]]));scheduleUI();}catch{}}
async function loadPeerQuotes(){await Promise.allSettled(Object.entries(ASSETS).filter(([key])=>key!==asset).map(async([,a])=>{const raw=await info({type:'recentTrades',coin:a.coin});quotes[a.coin]=latestTradeQuote(raw,a.coin,quotes[a.coin]);}));scheduleUI();}
async function startMarket(){
 const g=++generation,coin=ASSETS[asset].coin,cutoff=Date.now();
 marketStarted=cutoff;
 verifier?.dispose();
 verifier=createActionVerifier(info,(event,fills)=>{
  if(fills.length){
   const evidence=historicalFills(fills,event.wallet,coin,event.time,event.lastTime);
   trades=recentRecords(evidence,trades,coin);
   persistRecent();
  }
  scheduleUI();
 });
 presentation=createEventPresentation();
 eventsPending=false;events=[];otherEvents=[];candles=[];selected=null;viewOffset=0;filter='all';feedExpanded=false;
 periodHistory={};
 book=null;
 lastHttp=0;lastMessage=0;wsHealthy=false;reconnectCount=0;lastPersist=0;
 for(const button of $('filters').querySelectorAll('[data-filter]')){
  button.classList.toggle('active',button.dataset.filter==='all');
  button.setAttribute('aria-pressed',String(button.dataset.filter==='all'));
 }
 historyCoverage={loading:true,queried:0,success:0,failed:0,capped:false};
 try{trades=readRecentCache(localStorage,coin);}catch{trades=[];}
 historyLoader=createHistoryLoader({
  coin,cutoff,request:info,active:()=>g===generation&&!stopped,
  onBatch:rows=>{
   // Keep the richer public trade when a wallet fill duplicates it.
   trades=recentRecords(rows,trades,coin);
   persistRecent(true);
   scheduleUI();
  },
  onState:state=>{historyCoverage=state;scheduleUI();}
 });
 clearTimeout(retry);clearInterval(pollTimer);clearInterval(heartbeat);if(ws){ws.onclose=null;ws.close();}ws=null;$('chartLoading').innerHTML='<span class="loading-ring"></span><b>正在加载行情</b>';$('chartLoading').hidden=false;scheduleUI();
 void loadExtendedPeriod(period);
 const now=Date.now(),results=await Promise.allSettled([info({type:'candleSnapshot',req:{coin,interval:'1m',startTime:now-86400000,endTime:now}}),info({type:'recentTrades',coin})]);if(g!==generation)return;
 if(results[0].status==='fulfilled'&&Array.isArray(results[0].value)){for(const c of results[0].value)candles=upsertCandle(candles,c);lastHttp=Date.now();}if(results[1].status==='fulfilled'&&Array.isArray(results[1].value)){processTrades(results[1].value);lastHttp=Date.now();}if(!candles.length)$('chartLoading').innerHTML='<b>行情暂未连接</b><span>正在重试</span>';scheduleUI();connectSocket(g,coin);
 let polls=0,pollBusy=false;
 pollTimer=setInterval(async()=>{
  if(pollBusy||g!==generation)return;
  pollBusy=true;
  try{
   const quoteRequest=info({type:'recentTrades',coin});
   const now=Date.now();
   const candleRequest=polls%6===0?info({type:'candleSnapshot',req:{coin,interval:'1m',startTime:now-(candles.length?3:1440)*60000,endTime:now}}):null;
   const bookRequest=(!book||now-book.time>10000)&&polls%2===0?info({type:'l2Book',coin}):null;
   if(polls%6===0)void loadExtendedPeriod(period,true);
   const [recent,history,depth]=await Promise.allSettled([quoteRequest,candleRequest,bookRequest]);
   if(g!==generation)return;
   if(recent.status==='fulfilled'&&Array.isArray(recent.value)){lastHttp=Date.now();processTrades(recent.value);}
   if(history.status==='fulfilled'&&Array.isArray(history.value))for(const bar of history.value)candles=upsertCandle(candles,bar);
   if(depth.status==='fulfilled'&&depth.value?.coin===coin&&depth.value.time>= (book?.time||0)){
    const [bids,asks]=depth.value.levels;
    book={time:depth.value.time,bbo:[bids[0],asks[0]]};
   }
   if(polls++%12===0)loadMeta();
   scheduleUI();
  }finally{pollBusy=false;}
 },5000);
}
function connectSocket(g,coin){
 if(g!==generation)return;const socket=new WebSocket('wss://api.hyperliquid.xyz/ws');ws=socket;
 socket.onopen=()=>{
  if(g!==generation){socket.close();return;}
  lastMessage=Date.now();
  for(const subscription of [{type:'trades',coin},{type:'candle',coin,interval:'1m'},{type:'bbo',coin}]){
   socket.send(JSON.stringify({method:'subscribe',subscription}));
  }
  clearInterval(heartbeat);
  heartbeat=setInterval(()=>{if(socket.readyState===1){socket.send(JSON.stringify({method:'ping'}));if(Date.now()-lastMessage>45000)socket.close();}},15000);
 };
 socket.onmessage=msg=>{
  if(g!==generation)return;
  try{
   const message=JSON.parse(msg.data),{channel,data}=message;
   if(channel==='trades'&&Array.isArray(data)){lastMessage=Date.now();wsHealthy=true;processTrades(data);}
   else if(channel==='candle'){
    lastMessage=Date.now();wsHealthy=true;
    for(const bar of Array.isArray(data)?data:[data])if(bar.s===coin)candles=upsertCandle(candles,bar);
    scheduleUI();
   }else if(channel==='bbo'&&data?.coin===coin&&Array.isArray(data.bbo)&&data.time>=(book?.time||0)){
    lastMessage=Date.now();book=data;
    $('bidPrice').textContent=book.bbo[0]?.px?quoteNumber(book.bbo[0].px):'—';
    $('askPrice').textContent=book.bbo[1]?.px?quoteNumber(book.bbo[1].px):'—';
   }else if(channel==='pong')lastMessage=Date.now();
   updateStatus();
  }catch{}
 };
 socket.onerror=()=>{wsHealthy=false;updateStatus();};socket.onclose=()=>{if(g!==generation||stopped)return;wsHealthy=false;reconnectCount++;updateStatus();clearInterval(heartbeat);retry=setTimeout(()=>connectSocket(g,coin),Math.min(30000,2000*2**Math.min(reconnectCount,4)));};setTimeout(()=>{if(g===generation&&socket.readyState===0)socket.close();},15000);
}
function switchAsset(key){
 if(!ASSETS[key]||key===asset)return;
 persistRecent(true);
 asset=key;
 const url=new URL(location.href);
 url.searchParams.set('asset',asset);
 history.replaceState(history.state,'',url);
 $('detailDialog').close();
 ++detailToken;
 startMarket();
 loadPeerQuotes();
}
function filterAssets(){
 const query=$('assetSearch').value.trim().toLowerCase();
 for(const button of assetButtons)button.hidden=!button.textContent.toLowerCase().includes(query);
}
function openAssets(focusSearch=false){
 $('assetSearch').value='';
 filterAssets();
 $('assetDialog').showModal();
 if(focusSearch)$('assetSearch').focus();
}
$('assetSearch').oninput=filterAssets;
$('openAssets').onclick=$('backAssets').onclick=()=>openAssets();
$('searchAssets').onclick=()=>openAssets(true);
for(const button of assetButtons){
 button.onclick=()=>{
  $('assetDialog').close();
  switchAsset(button.dataset.asset);
 };
}
$('threshold').onchange=event=>{threshold=+event.target.value;feedExpanded=false;scheduleUI();};
const timeframeButtons=[...$('timeframes').querySelectorAll('button')];
for(const button of timeframeButtons){
 button.onclick=()=>{
  lineView=button.dataset.period==='line';
  period=lineView?1:+button.dataset.period;
  viewOffset=0;
  for(const option of timeframeButtons){
   option.classList.toggle('active',option===button);
   option.setAttribute('aria-pressed',String(option===button));
  }
  void loadExtendedPeriod(period);
  scheduleChart();
 };
}
const filterButtons=[...$('filters').querySelectorAll('button')];
for(const button of filterButtons){
 button.onclick=()=>{
  filter=button.dataset.filter;
  feedExpanded=false;
  for(const option of filterButtons){
   option.classList.toggle('active',option===button);
   option.setAttribute('aria-pressed',String(option===button));
  }
  scheduleUI();
 };
}
$('expandEvents').onclick=()=>{feedExpanded=!feedExpanded;renderFeed();};
const mainButtons=[...document.querySelectorAll('[data-main-indicator]')];
const subButtons=[...document.querySelectorAll('[data-sub-indicator]')];
function updateIndicatorControls(){
 for(const button of mainButtons)button.setAttribute('aria-pressed',String(button.dataset.mainIndicator===mainStudy));
 for(const button of subButtons)button.setAttribute('aria-pressed',String(button.dataset.subIndicator===subStudy));
 const mainLabel=mainStudy==='off'?'主图指标关闭':`主图 ${mainStudy.toUpperCase()}`;
 const subLabel=subStudy==='off'?'副图指标关闭':`副图 ${subStudy==='volume'?'成交量':subStudy.toUpperCase()}`;
 $('chart').dataset.subStudy=subStudy;
 $('candles').setAttribute('aria-label',`实时价格，${mainLabel}，${subLabel}`);
 scheduleChart();
}
for(const button of mainButtons)button.onclick=()=>{
 mainStudy=button.dataset.mainIndicator;
 $('indicatorDialog').close();
 updateIndicatorControls();
};
for(const button of subButtons)button.onclick=()=>{
 subStudy=subStudy===button.dataset.subIndicator?'off':button.dataset.subIndicator;
 updateIndicatorControls();
};
$('moreIndicators').onclick=$('chartSettings').onclick=()=>$('indicatorDialog').showModal();
$('trackDisclosure').onclick=()=>$('trackDialog').showModal();
function updateMarkerPreference(){
 const enabled=markersEnabled();
 $('chart').dataset.markers=enabled?'on':'off';
 $('trackDisclosure').dataset.markers=enabled?'on':'off';
 $('whaleToggle').checked=showMarkers;
 scheduleChart();
}
$('whaleToggle').onchange=event=>{
 showMarkers=event.currentTarget.checked;
 if(!showMarkers)clearEventSelection();
 updateMarkerPreference();
};
$('resetChart').onclick=()=>{viewOffset=0;clearEventSelection();scheduleChart();};
$('deltaHelp').onclick=()=>$('methodDialog').showModal();
for(const dialog of document.querySelectorAll('dialog')){
 dialog.querySelector('.close-dialog').onclick=()=>dialog.close();
 dialog.addEventListener('click',event=>{
  if(event.target!==dialog)return;
  const bounds=dialog.getBoundingClientRect();
  if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)dialog.close();
 });
}
$('detailDialog').addEventListener('close',event=>{
 const dialog=event.currentTarget;
 const keepSelection=dialog.returnValue==='show-chart';
 dialog.returnValue='';
 if(dialog.open)return;
 ++detailToken;
 if(!keepSelection)clearEventSelection();
});
const roleOptions=[...$('vipDialog').querySelectorAll('[data-role]')];
function renderRole(){
 $('vipContent').hidden=!isVip;
 $('vipLocked').hidden=isVip;
 $('coverageRow').hidden=!isVip;
 $('openVip').textContent=isVip?'PRO':'VIP';
 $('openVip').dataset.roleState=isVip?'vip':'guest';
 $('openVip').title=isVip?'钻石 VIP 演示':'普通用户演示';
 for(const option of roleOptions)option.setAttribute('aria-pressed',String((option.dataset.role==='vip')===isVip));
 if(!isVip)clearEventSelection();
 updateMarkerPreference();
 scheduleUI();
}
$('openVip').onclick=$('previewVip').onclick=()=>$('vipDialog').showModal();
for(const option of roleOptions){
 option.onclick=()=>{
  isVip=option.dataset.role==='vip';
  const url=new URL(location.href);
  if(isVip)url.searchParams.delete('role');
  else url.searchParams.set('role','guest');
  history.replaceState(history.state,'',url);
  $('vipDialog').close();
  renderRole();
 };
}
$('appStatsToggle').onclick=event=>{
 const button=event.currentTarget;
 const opening=button.getAttribute('aria-expanded')==='false';
 button.setAttribute('aria-expanded',String(opening));
 $('statsScope').hidden=!opening;
 $('flowStats').hidden=!opening;
};
$('recentTradesInfo').onclick=()=>$('methodDialog').showModal();
$('quoteSource').onclick=()=>$('methodDialog').showModal();

function showNativeTool(name){
 $('nativeToolHeading').textContent=name;
 $('nativeToolDialog').showModal();
}
for(const button of document.querySelectorAll('[data-native-tool]'))button.onclick=()=>showNativeTool(button.dataset.nativeTool);
for(const button of document.querySelectorAll('[data-scroll-target]'))button.onclick=()=>{
 const target=$(button.dataset.scrollTarget);
 if($('snapshotPanels').hidden){showNativeTool(button.textContent.trim());return;}
 target.scrollIntoView({block:'start',behavior:'smooth'});
};
$('backTop').onclick=$('showChartTab').onclick=()=>window.scrollTo({top:0,behavior:'smooth'});
$('expandQuote').onclick=event=>{
 const button=event.currentTarget,show=$('quoteExtras').hidden;
 button.setAttribute('aria-expanded',String(show));
 $('quoteExtras').hidden=!show;
};
$('chartLayout').onclick=event=>{
 const expanded=$('chart').classList.toggle('expanded');
 event.currentTarget.setAttribute('aria-label',expanded?'还原图表高度':'展开图表');
};
$('watchlist').onclick=()=>{
 const label=$('watchlistLabel');
 label.textContent=label.textContent==='删自选'?'加自选':'删自选';
};
let noticeTimer;
$('copyPage').onclick=async()=>{
 const message=$('pageNotice'),url=new URL(location.href);
 url.searchParams.delete('role');
 try{await navigator.clipboard.writeText(url.href);message.textContent='预览链接已复制';}
 catch{message.textContent='可从浏览器地址栏复制预览链接';}
 message.hidden=false;
 clearTimeout(noticeTimer);
 noticeTimer=setTimeout(()=>{message.hidden=true;},3000);
};
const nativeHeader=document.querySelector('.native-header');
new ResizeObserver(()=>document.documentElement.style.setProperty('--header-height',`${nativeHeader.offsetHeight}px`)).observe(nativeHeader);
window.addEventListener('scroll',()=>nativeHeader.classList.toggle('compact',$('nativeQuote').getBoundingClientRect().bottom<=nativeHeader.offsetHeight),{passive:true});
renderReferencePanels();

const chart=$('chart');
let chartDrag=null;
const chartDragThreshold=8;
function clearEventSelection(){
 if(!selected)return;
 selected=null;
 renderFeed();
 scheduleChart();
}
function moveChart(offset){
 const next=Math.max(0,Math.min(geometry.maxOffset,offset));
 if(next===viewOffset)return;
 viewOffset=next;
 scheduleChart();
}
chart.addEventListener('pointerdown',event=>{
 if(!geometry||!event.isPrimary||event.button!==0||event.target.closest('button'))return;
 chartDrag={id:event.pointerId,x:event.clientX,y:event.clientY,offset:viewOffset,step:geometry.step,active:false};
});
chart.addEventListener('pointermove',event=>{
 if(!geometry||chartDrag?.id!==event.pointerId)return;
 const dx=event.clientX-chartDrag.x,dy=event.clientY-chartDrag.y;
 if(!chartDrag.active){
  if(Math.max(Math.abs(dx),Math.abs(dy))<chartDragThreshold)return;
  if(Math.abs(dy)>=Math.abs(dx)){chartDrag=null;return;}
  chartDrag.active=true;
  chart.setPointerCapture(event.pointerId);
 }
 moveChart(chartDrag.offset+Math.round(dx/chartDrag.step));
});
chart.addEventListener('pointerup',event=>{
 if(chartDrag?.id!==event.pointerId)return;
 const gesture=chartDrag;
 chartDrag=null;
 const distance=Math.max(Math.abs(event.clientX-gesture.x),Math.abs(event.clientY-gesture.y));
 if(!gesture.active&&distance<chartDragThreshold&&!event.target.closest('button'))clearEventSelection();
});
for(const type of ['pointercancel','lostpointercapture']){
 chart.addEventListener(type,event=>{if(chartDrag?.id===event.pointerId)chartDrag=null;});
}
chart.addEventListener('pointermove',e=>{if(!geometry||chartDrag?.active||e.pointerType==='touch'||e.target.closest('button')){$('crosshair').hidden=true;return;}const r=chart.getBoundingClientRect(),g=geometry,mx=e.clientX-r.left,my=e.clientY-r.top,c=g.shown[Math.floor((mx-g.left)/g.step)];if(!c||my<g.top||my>g.bottom){$('crosshair').hidden=true;return;}$('crosshair').textContent=`${time(c.t)} UTC+8\n开 ${number(c.o)} 高 ${number(c.h)}\n低 ${number(c.l)} 收 ${number(c.c)}`;$('crosshair').style.left=Math.max(5,Math.min(mx+15,g.w-215))+'px';$('crosshair').style.top=Math.max(5,my-60)+'px';$('crosshair').hidden=false;});
chart.onpointerleave=()=>{if(!chartDrag?.active)chartDrag=null;$('crosshair').hidden=true;hoverKey=null;previewGroup(null);};
new ResizeObserver(scheduleChart).observe($('chart'));clockTimer=setInterval(()=>{updateStatus();if(trades[0]?.time<Date.now()-HISTORY_WINDOW||eventsPending)scheduleUI();},1000);peerTimer=setInterval(loadPeerQuotes,30000);updateIndicatorControls();renderRole();renderTabs();loadMeta();loadPeerQuotes();startMarket();
window.addEventListener('pagehide',()=>{persistRecent(true);stopped=true;++generation;++detailToken;verifier?.dispose();clearInterval(clockTimer);clearInterval(peerTimer);clearInterval(pollTimer);clearInterval(heartbeat);clearTimeout(retry);ws?.close();});
