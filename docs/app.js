import {ASSETS,aggregateCandles,upsertCandle} from './core.js';
import {HISTORY_WINDOW,recentRecords,historicalFills,readRecentCache,writeRecentCache,createHistoryLoader} from './recent-history.js';
import {loadExecutionHistory,summarizeExecution,originalOpening,matchEventFills,preferVerifiedExecution} from './execution-details.js';
import {createEventPresentation,observationEvents,observationTotals,latestTradeQuote,eventTrackGroups} from './event-model.js';
import {createActionVerifier} from './action-verifier.js';
const $=id=>document.getElementById(id),local=['localhost','127.0.0.1'].includes(location.hostname),infoURL=local?'/api/info':'https://api.hyperliquid.xyz/info';
const number=(n,d=2)=>Number(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const money=(n,compact=false)=>!Number.isFinite(n)?'—':compact&&Math.abs(n)>=1e6?`$${number(n/1e6)}M`:compact&&Math.abs(n)>=1e3?`$${number(n/1e3,1)}K`:`$${number(n)}`;
const time=t=>new Date(t).toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour12:false}),dateTime=t=>new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const short=a=>a?`${a.slice(0,6)}…${a.slice(-4)}`:'地址未提供',escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const colors={rise:'#ed7c88',fall:'#43c9a0',flat:'#91a0b5'},directionClass=v=>v>0?'positive':v<0?'negative':'';
const signedMoney=v=>(v>0?'+':'')+money(v),positionText=n=>n===0?'空仓':`${n>0?'多头':'空头'} ${number(Math.abs(n),4)}`;
const precise=n=>Math.abs(n)>0&&Math.abs(n)<.0001?(n<0?'> -0.0001':'< 0.0001'):Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});
const eventRange=e=>time(e.time)+(time(e.lastTime)!==time(e.time)?'–'+time(e.lastTime):'');
const requested=new URLSearchParams(location.search).get('asset');
let asset=ASSETS[requested]?requested:'GOLD',period=1,threshold=10000,filter='all',generation=0;
let candles=[],trades=[],events=[],otherEvents=[],contexts={},quotes={};
let historyLoader=null,historyCoverage={loading:false,queried:0,success:0,failed:0,capped:false},lastPersist=0;
let selected=null,geometry=null,viewOffset=0,verifier=null,ws=null,retry=null,pollTimer=null,heartbeat=null,peerTimer=null,clockTimer=null;
let wsHealthy=false,lastMessage=0,lastHttp=0,reconnectCount=0,pendingUI=false,pendingChart=false,detailToken=0,toastTimer;
let trackGroups=[],hoverKey=null,stopped=false;
const FEED_LIMIT=100;
let presentation=createEventPresentation(),eventsPending=false;
let lastFeedMarkup='';
const requestCache=new Map();
async function info(body){
 const cacheable=body.type==='userFills',key=JSON.stringify(body),entry=requestCache.get(key);
 if(cacheable&&entry&&Date.now()-entry.at<10000)return entry.promise;
 const promise=(async()=>{const r=await fetch(infoURL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error(`行情接口 HTTP ${r.status}`);return r.json();})();
 if(cacheable){requestCache.set(key,{at:Date.now(),promise});if(requestCache.size>40)requestCache.delete(requestCache.keys().next().value);promise.catch(()=>requestCache.delete(key));}
 return promise;
}
function notify(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4000);}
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
  `近 1 小时已加载 ${trades.length} 笔原始成交${state?` · ${state}`:''}。钱包历史回查成功 ${coverage.success} 个，失败 ${coverage.failed} 个。`;
}
function proof(event){return verifier?.get(event);}
function renderTabs(){
 $('assets').innerHTML=Object.entries(ASSETS).map(([key,a])=>{const q=quotes[a.coin],ctx=contexts[a.coin],change=q&&+ctx?.prevDayPx>0?(q.price/+ctx.prevDayPx-1)*100:null;return `<button class="asset-tab ${asset===key?'active':''}" data-asset="${key}" aria-pressed="${asset===key}"><span class="tab-icon">${{GOLD:'Au',SILVER:'Ag',CL:'WTI',BRENTOIL:'Br'}[key]}</span><span class="tab-name"><b>${a.name}</b><small>${key==='CL'?'WTI':key} · PERP</small></span><span class="tab-price" title="${q?'最新成交 '+time(q.time)+' UTC+8':'等待最新成交'}">${q?number(q.price):'—'}<small class="${directionClass(change)}">${change===null?'最新成交':`${change>=0?'+':''}${number(change)}%`}</small></span></button>`;}).join('');
 for(const b of $('assets').querySelectorAll('button'))b.onclick=()=>switchAsset(b.dataset.asset);
}
function renderQuote(){
 const a=ASSETS[asset],q=quotes[a.coin],ctx=contexts[a.coin];$('assetName').innerHTML=`${a.name} <span>${asset} / USD</span>`;$('assetIcon').textContent={GOLD:'Au',SILVER:'Ag',CL:'WTI',BRENTOIL:'Br'}[asset];$('coinLabel').textContent=a.coin;$('price').textContent=q?number(q.price):'—';
 $('quoteTime').textContent=q?'最新成交 '+time(q.time):'等待最新成交';
 if(q&&+ctx?.prevDayPx>0){const diff=q.price- +ctx.prevDayPx,pct=diff/+ctx.prevDayPx*100;$('change').textContent=`${diff>=0?'+':''}${number(diff)} (${pct>=0?'+':''}${number(pct)}%) · 24h`;$('change').className=directionClass(diff);}else{$('change').textContent='—';$('change').className='';}
 $('volume').textContent=ctx?money(+ctx.dayNtlVlm,true):'—';$('high').textContent=candles.length?number(Math.max(...candles.map(c=>c.h))):'—';$('low').textContent=candles.length?number(Math.min(...candles.map(c=>c.l))):'—';
}
function updateStatus(){
 const now=Date.now(),s=$('connection');if(wsHealthy&&now-lastMessage<30000){s.className='connection live';s.innerHTML='<i></i>实时行情';}else if(now-lastHttp<20000){s.className='connection warn';s.innerHTML='<i></i>行情轮询中';}else{s.className='connection offline';s.innerHTML='<i></i>连接中断 · 重试中';}
 $('clock').textContent=time(now)+' UTC+8';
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
 verifier?.enqueue(candidates.slice(0,FEED_LIMIT));
 const next=presentation.update(candidates,event=>proof(event)?.summary.action?.label);
 events=next.events;
 otherEvents=next.otherEvents;
 eventsPending=next.pending;
 renderCoverageDetails();
 renderTabs();renderQuote();renderStats();renderFeed();updateStatus();scheduleChart();
 });}
function renderStats(){const s=observationTotals(events);$('eventCount').innerHTML=`${s.count} <small>个</small>`;$('buyTotal').textContent=money(s.buy,true);$('sellTotal').textContent=money(s.sell,true);$('delta').textContent=(s.difference>0?'+':'')+money(s.difference,true);$('flowStats').hidden=false;}
function row(event,attribute='data-event'){
 return `<button class="event-row ${selected?.id===event.id?'selected':''}" ${attribute}="${escape(event.id)}">
  <span class="event-symbol" aria-hidden="true">🐋</span>
  <span class="event-summary">
   <b>${escape(event.displayLabel)}</b>
   <small>${eventRange(event)} · ${escape(short(event.wallet))}</small>
  </span>
  <span class="event-value">${money(event.notional,true)}<small>${event.count} 笔合并 · ${number(event.price)}</small></span>
 </button>`;
}
function renderFeed(){
 const list=visibleEvents();
 const other=otherEvents.filter(matchesDirection);
 const otherButton=$('otherEvents');
 otherButton.hidden=!other.length;
 otherButton.textContent='其他成交 · '+other.length+' 个 ›';
 otherButton.onclick=()=>{
  ++detailToken;
  renderPicker(other,'其他大额成交','可查看成交方向与明细');
  $('detailDialog').showModal();
 };
 const emptyText=other.length?'暂无已确认的仓位动作':
  historyCoverage.loading||eventsPending?'正在加载近期成交':'暂无达标成交';
 const markup=list.length?list.slice(0,FEED_LIMIT).map(e=>row(e)).join(''):`<div class="empty-state"><span class="empty-whale">🐋</span><b>${emptyText}</b><p>≥ ${money(threshold,true)}</p>${threshold>1000?'<button id="lowerThreshold">降低门槛</button>':''}</div>`;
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
function isAppView(){return document.documentElement.dataset.view==='app';}
function chartCapacity(width){return Math.max(20,Math.floor((width-(isAppView()?95:116))/8));}
function drawChart(){
 const canvas=$('candles'),r=$('chart').getBoundingClientRect(),w=r.width,h=r.height,dpr=devicePixelRatio||1;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);
 const appView=isAppView();
 const left=appView?29:46,right=w-(appView?66:74),top=appView?34:43,bottom=h-(appView?126:142);
 const volTop=h-(appView?113:110),volBottom=h-(appView?92:86),span=period*60000;
 const all=aggregateCandles(candles,period);
 const cap=chartCapacity(w);
 const maxOffset=Math.max(0,all.length-cap);
 viewOffset=Math.min(viewOffset,maxOffset);
 const end=Math.max(1,all.length-viewOffset),shown=all.slice(Math.max(0,end-cap),end);
 $('chartLoading').hidden=!!shown.length;
 if(!shown.length){geometry=null;$('whaleLayer').innerHTML='';return;}
 let min=Math.min(...shown.map(c=>c.l)),max=Math.max(...shown.map(c=>c.h));const pad=(max-min||max*.0005)*.16;min-=pad;max+=pad;
 const step=(right-left)/(shown.length+1),x=i=>left+(i+.5)*step,y=p=>top+(max-p)/(max-min)*(bottom-top);geometry={shown,left,right,top,bottom,step,x,y,span,w,h,maxOffset};
 const selectedBar=selected?eventBarIndex(shown,selected):-1;
 if(selectedBar>=0){
  const center=x(selectedBar);
  ctx.fillStyle='#eac47b22';
  ctx.fillRect(center-step/2,top,step,volBottom-top);
  ctx.strokeStyle='#eac47b99';
  ctx.strokeRect(center-step/2,top,step,volBottom-top);
 }
 ctx.font='10px ui-monospace,monospace';ctx.textBaseline='middle';ctx.lineWidth=.5;
 for(let i=0;i<=5;i++){const yy=top+(bottom-top)*i/5;ctx.strokeStyle='#233043';ctx.setLineDash([3,5]);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();ctx.fillStyle='#7b8aa1';ctx.fillText(number(max-(max-min)*i/5),right+9,yy);}ctx.setLineDash([]);
 const maxVol=Math.max(...shown.map(c=>c.v),1);
 for(let i=0;i<shown.length;i++){const c=shown[i],xx=x(i),cw=Math.max(2,step*.58);ctx.fillStyle=c.c>c.o?colors.rise:c.c<c.o?colors.fall:colors.flat;ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(xx,y(c.h));ctx.lineTo(xx,y(c.l));ctx.stroke();ctx.fillRect(xx-cw/2,Math.min(y(c.o),y(c.c)),cw,Math.max(1,Math.abs(y(c.o)-y(c.c))));ctx.globalAlpha=.4;ctx.fillRect(xx-cw/2,volBottom-(c.v/maxVol)*(volBottom-volTop),cw,Math.max(1,c.v/maxVol*(volBottom-volTop)));ctx.globalAlpha=1;}
 const timeTicks=appView?3:5;
 ctx.fillStyle='#71839d';for(let i=0;i<timeTicks;i++){const ix=Math.floor(i*(shown.length-1)/(timeTicks-1));ctx.fillText(time(shown[ix].t).slice(0,5),Math.max(left,Math.min(x(ix)-17,right-30)),h-(appView?75:65));}
 const last=shown.at(-1),direction=Math.sign(last.c-last.o),color=direction>0?colors.rise:direction<0?colors.fall:colors.flat,yy=y(last.c);ctx.strokeStyle=color+'80';ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle=direction>0?'#913f4c':direction<0?'#1b7058':'#42516a';ctx.fillRect(right+3,yy-10,appView?60:69,20);ctx.fillStyle='#e8f5ef';ctx.fillText(number(last.c),right+8,yy);
 ctx.fillStyle='#91a0b5';ctx.font='9px ui-monospace,monospace';ctx.fillText(`O ${number(last.o)}   H ${number(last.h)}   L ${number(last.l)}   C ${number(last.c)}`,appView?10:left,22,w-20);renderMarkers();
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
 const layer=$('whaleLayer');if(!geometry||!$('whaleToggle').checked){layer.innerHTML='';trackGroups=[];previewGroup(null);return;}
 const {shown,span,left,step}=geometry;
 const appView=isAppView();
 trackGroups=eventTrackGroups(visibleEvents(),{bars:shown,span,left,step,collisionPx:appView?52:42});
 layer.innerHTML=trackGroups.map((g,i)=>`<button class="whale-marker" style="left:${g.x}px;top:${appView?30:25}px" data-group="${i}" aria-label="${ASSETS[asset].name} ${time(g.start)} ${g.events.length}个大额事件 ${money(g.notional,true)}" title="${time(g.start)}${g.end>g.start?'–'+time(g.end):''} · ${g.events.length}个事件"><span class="whale-glyph" aria-hidden="true">🐋</span>${g.events.length>1?`<small>${g.events.length}</small>`:''}</button>`).join('');
 for(const button of layer.querySelectorAll('button')){
  const group=trackGroups[+button.dataset.group];
  button.onmouseenter=button.onfocus=()=>{hoverKey=group.key;previewGroup(group);};
  button.onmouseleave=button.onblur=()=>{hoverKey=null;previewGroup(null);};
  button.onclick=()=>{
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
 const bars=aggregateCandles(candles,period);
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
  ? '该钱包'+(actionDescriptions[d.action.label]||'执行了多种仓位动作')
  : '该钱包主动'+(event.side==='B'?'买入':'卖出');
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
 $('detailContent').innerHTML=`
  ${group?'<button type="button" class="detail-back" id="backToGroup">‹ 返回这组事件</button>':''}
  <div class="detail-title"><span aria-hidden="true">🐋</span><div>
   <h2 id="detailTitle">${ASSETS[asset].name} · ${escape(label)}</h2>
   <p>${eventDate} ${eventRange(event)} · UTC+8</p>
  </div></div>
  <section class="trade-reading">
   <strong id="actionSummary"></strong>
   <p id="positionChange"></p>
  </section>
  <div class="detail-facts">
   <div><span>成交名义额</span><b>${money(event.notional)}</b></div>
   <div><span>成交均价</span><b>${number(event.price)} <small>USD</small></b></div>
  </div>
  <div class="detail-context"><span>钱包 ${escape(short(event.wallet))}</span><span>${escape(event.coin)} · Hyperliquid</span></div>
  <button type="button" class="detail-chart-link" id="viewOnChart">在图上查看 <span aria-hidden="true">↗</span></button>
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
  <div class="wallet-box"><span>成交钱包</span><b class="wallet-address">${escape(event.wallet||'未提供地址')}</b>
   ${event.wallet?`<div class="wallet-links"><a href="https://hypurrscan.io/address/${encodeURIComponent(event.wallet)}" target="_blank" rel="noopener">浏览钱包 ↗</a><button id="copyWallet">复制地址</button></div>`:''}
  </div>`;
 $('actionSummary').textContent=actionDescriptions[label]?'该钱包'+actionDescriptions[label]:'该钱包主动'+(event.side==='B'?'买入':'卖出');
 $('positionChange').textContent='正在核对仓位变化…';
 if(group)$('backToGroup').onclick=()=>showEventGroup(group,event.id);
 $('viewOnChart').onclick=()=>{
  if(!locateEvent(event)){
   $('viewOnChart').textContent='暂无对应 K 线';
   return;
  }
  dialog.close('show-chart');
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
 $('copyWallet').onclick=async()=>{try{await navigator.clipboard.writeText(event.wallet);notify('地址已复制');}catch{notify('请选中地址手动复制');}};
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
 eventsPending=false;events=[];otherEvents=[];candles=[];selected=null;viewOffset=0;filter='all';
 lastHttp=0;lastMessage=0;wsHealthy=false;reconnectCount=0;lastPersist=0;
 for(const button of $('filters').querySelectorAll('[data-filter]')){
  button.classList.toggle('active',button.dataset.filter==='all');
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
 const now=Date.now(),results=await Promise.allSettled([info({type:'candleSnapshot',req:{coin,interval:'1m',startTime:now-86400000,endTime:now}}),info({type:'recentTrades',coin})]);if(g!==generation)return;
 if(results[0].status==='fulfilled'&&Array.isArray(results[0].value)){for(const c of results[0].value)candles=upsertCandle(candles,c);lastHttp=Date.now();}if(results[1].status==='fulfilled'&&Array.isArray(results[1].value)){processTrades(results[1].value);lastHttp=Date.now();}if(!candles.length)$('chartLoading').innerHTML='<b>行情暂未连接</b><span>正在重试</span>';scheduleUI();connectSocket(g,coin);
 let polls=0,pollBusy=false;pollTimer=setInterval(async()=>{if(pollBusy||g!==generation)return;pollBusy=true;try{const batch=[info({type:'recentTrades',coin})];if(polls%6===0)batch.push(info({type:'candleSnapshot',req:{coin,interval:'1m',startTime:Date.now()-(candles.length?3:1440)*60000,endTime:Date.now()}}));const res=await Promise.allSettled(batch);if(g!==generation)return;if(res[0].status==='fulfilled'){lastHttp=Date.now();processTrades(res[0].value);}if(res[1]?.status==='fulfilled')for(const c of res[1].value)candles=upsertCandle(candles,c);if(polls++%12===0)loadMeta();scheduleUI();}finally{pollBusy=false;}},5000);
}
function connectSocket(g,coin){
 if(g!==generation)return;const socket=new WebSocket('wss://api.hyperliquid.xyz/ws');ws=socket;
 socket.onopen=()=>{if(g!==generation){socket.close();return;}lastMessage=Date.now();socket.send(JSON.stringify({method:'subscribe',subscription:{type:'trades',coin}}));socket.send(JSON.stringify({method:'subscribe',subscription:{type:'candle',coin,interval:'1m'}}));clearInterval(heartbeat);heartbeat=setInterval(()=>{if(socket.readyState===1){socket.send(JSON.stringify({method:'ping'}));if(Date.now()-lastMessage>45000)socket.close();}},15000);};
 socket.onmessage=msg=>{if(g!==generation)return;try{const m=JSON.parse(msg.data);lastMessage=Date.now();if(m.channel==='trades'&&Array.isArray(m.data)){wsHealthy=true;processTrades(m.data);}else if(m.channel==='candle'){wsHealthy=true;for(const c of Array.isArray(m.data)?m.data:[m.data])if(c.s===coin)candles=upsertCandle(candles,c);scheduleUI();}else if(m.channel==='subscriptionResponse')wsHealthy=true;updateStatus();}catch{}};
 socket.onerror=()=>{wsHealthy=false;updateStatus();};socket.onclose=()=>{if(g!==generation||stopped)return;wsHealthy=false;reconnectCount++;updateStatus();clearInterval(heartbeat);retry=setTimeout(()=>connectSocket(g,coin),Math.min(30000,2000*2**Math.min(reconnectCount,4)));};setTimeout(()=>{if(g===generation&&socket.readyState===0)socket.close();},15000);
}
function switchAsset(key){if(!ASSETS[key]||key===asset)return;persistRecent(true);asset=key;$('detailDialog').close();++detailToken;startMarket();loadPeerQuotes();}
$('threshold').onchange=e=>{threshold=+e.target.value;scheduleUI();};for(const b of $('timeframes').querySelectorAll('button'))b.onclick=()=>{period=+b.dataset.period;viewOffset=0;for(const c of $('timeframes').querySelectorAll('button'))c.classList.toggle('active',c===b);scheduleChart();};for(const b of $('filters').querySelectorAll('button'))b.onclick=()=>{filter=b.dataset.filter;for(const c of $('filters').querySelectorAll('button'))c.classList.toggle('active',c===b);scheduleUI();};
$('whaleToggle').onchange=scheduleChart;$('resetChart').onclick=()=>{viewOffset=0;selected=null;scheduleChart();};$('deltaHelp').onclick=()=>$('methodDialog').showModal();$('marketNav').onclick=()=>window.scrollTo({top:0,behavior:'smooth'});
for(const dialog of document.querySelectorAll('dialog')){
 dialog.querySelector('.close-dialog').onclick=()=>dialog.close();
}
$('detailDialog').addEventListener('close',event=>{
 const dialog=event.currentTarget;
 const keepSelection=dialog.returnValue==='show-chart';
 dialog.returnValue='';
 if(dialog.open)return;
 ++detailToken;
 if(!keepSelection)clearEventSelection();
});
const phoneWidth=matchMedia('(max-width: 700px)');
let preferredView=new URLSearchParams(location.search).get('view');
function applyView(){
 const view=preferredView==='web'||preferredView==='app'?preferredView:phoneWidth.matches?'app':'web';
 document.documentElement.dataset.view=view;
 for(const button of $('viewSwitch').querySelectorAll('[data-view]')){
  button.setAttribute('aria-pressed',String(button.dataset.view===view));
 }
 hoverKey=null;
 previewGroup(null);
 scheduleChart();
}
for(const button of $('viewSwitch').querySelectorAll('[data-view]')){
 button.onclick=()=>{
  preferredView=button.dataset.view;
  const url=new URL(location.href);
  url.searchParams.set('view',preferredView);
  history.replaceState(history.state,'',url);
  applyView();
  window.scrollTo(0,0);
 };
}
phoneWidth.addEventListener('change',applyView);
$('appStatsToggle').onclick=event=>{
 const button=event.currentTarget;
 button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')==='false'));
};
$('recentTradesInfo').onclick=()=>$('methodDialog').showModal();
applyView();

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
chart.addEventListener('wheel',event=>{
 if(!geometry||isAppView())return;
 event.preventDefault();
 moveChart(viewOffset+Math.sign(event.deltaY)*7);
},{passive:false});
chart.addEventListener('pointerdown',event=>{
 if(!geometry||!event.isPrimary||event.button!==0||event.target.closest('button'))return;
 chartDrag={id:event.pointerId,x:event.clientX,y:event.clientY,offset:viewOffset,step:geometry.step,active:false};
});
chart.addEventListener('pointermove',event=>{
 if(!geometry||chartDrag?.id!==event.pointerId)return;
 const dx=event.clientX-chartDrag.x,dy=event.clientY-chartDrag.y;
 if(!chartDrag.active){
  if(Math.max(Math.abs(dx),Math.abs(dy))<chartDragThreshold)return;
  if(!isAppView()||Math.abs(dy)>=Math.abs(dx)){chartDrag=null;return;}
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
new ResizeObserver(scheduleChart).observe($('chart'));clockTimer=setInterval(()=>{updateStatus();if(trades[0]?.time<Date.now()-HISTORY_WINDOW||eventsPending)scheduleUI();},1000);peerTimer=setInterval(loadPeerQuotes,30000);renderTabs();loadMeta();loadPeerQuotes();startMarket();
window.addEventListener('pagehide',()=>{persistRecent(true);stopped=true;++generation;++detailToken;verifier?.dispose();clearInterval(clockTimer);clearInterval(peerTimer);clearInterval(pollTimer);clearInterval(heartbeat);clearTimeout(retry);ws?.close();});
