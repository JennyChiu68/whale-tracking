const referenceColors = { red: '#c9464f', green: '#5da17a', blue: '#536a91', grid: '#e0e4e3' };
const byId = id => document.getElementById(id);

function observeChart(id, paint) {
  const canvas = byId(id);
  new ResizeObserver(() => {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const scale = devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    paint(ctx, width, height);
  }).observe(canvas);
}

function horizontal(ctx, left, right, y) {
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(right, y);
  ctx.stroke();
}

function samplePath(ctx, values, x, y, baseline = null) {
  ctx.beginPath();
  values.forEach((value, index) => index === 0 ? ctx.moveTo(x(index), y(value)) : ctx.lineTo(x(index), y(value)));
  if (baseline !== null) {
    ctx.lineTo(x(values.length - 1), baseline);
    ctx.lineTo(x(0), baseline);
    ctx.closePath();
  }
}

function drawFundReference(ctx, width, height) {
  const left = 25, right = width - 21, top = 6, bottom = height - 15;
  const emptyOrders = [3,3.2,3.5,3.5,3.7,3.8,3.8,4.3,4.4,4.35,4.1,4.05,4.3,4.45,4.4,4.55,4.5,4.6,4.7,4.66,4.85,4.75,4.81,5.04,5.02,5.03,5.12,5.18,5.25,5.46,5.06];
  const buyOrders = [2.05,2.08,2,1.92,1.82,1.59,1.55,1.58,1.42,1.35,1.56,1.18,1.20,1.53,1.24,1.1,1.34,1.31,1.53,1.52,1.59,1.67,1.52,1.43,1.50,1.64,1.61,1.7,1.43,1.65,1.94];
  const x = index => left + index / (emptyOrders.length - 1) * (right - left);
  const y = value => bottom - value / 6 * (bottom - top);
  ctx.font = '8px sans-serif';
  ctx.textBaseline = 'middle';
  for (let label = 0; label <= 6; label++) {
    ctx.strokeStyle = referenceColors.grid;
    horizontal(ctx, left, right, y(label));
    ctx.fillStyle = '#797d7e';
    ctx.fillText(label ? label + '.0亿' : '0', 0, y(label));
  }
  for (let label = 0; label <= 5; label++) ctx.fillText(10 + 2 * label + '万', right + 1, y(label * 1.2), 20);
  for (const [values, color] of [[emptyOrders, referenceColors.green], [buyOrders, referenceColors.red]]) {
    const fill = ctx.createLinearGradient(0, top, 0, bottom);
    fill.addColorStop(0, color + 'a3');
    fill.addColorStop(1, color + '15');
    samplePath(ctx, values, x, y, bottom);
    ctx.fillStyle = fill;
    ctx.fill();
    samplePath(ctx, values, x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  const pulse = Array.from({ length: 135 }, (_, i) => {
    const daily = .18 + .24 * Math.abs(Math.sin(i * 1.9) + .25 * Math.cos(i * 3.1));
    return daily + ({ 13: 5.1, 32: 3.45, 57: 2.5, 70: 2.95, 114: .9, 129: .71 }[i] || 0);
  });
  samplePath(ctx, pulse, index => left + index / (pulse.length - 1) * (right - left), y);
  ctx.strokeStyle = referenceColors.blue;
  ctx.lineWidth = .8;
  ctx.stroke();
  ctx.fillStyle = '#777';
  ['00:00','02:59','05:58','09:57','12:56','15:55'].forEach((label, index) => {
    ctx.fillText(label, left - 8 + index * (right - left) / 5, height - 6);
  });
}

function drawBookReference(ctx, width, height) {
  const bottom = height - 17, baseline = bottom * .48, left = 2, right = width - 3;
  const count = 85, spacing = (right - left) / count;
  ctx.strokeStyle = referenceColors.grid;
  for (let line = 0; line <= 4; line++) horizontal(ctx, left, right, line * bottom / 4);
  for (let index = 0; index < count; index++) {
    const wave = Math.abs(Math.sin(index * 1.48));
    const cluster = Math.exp(-((index - 23) ** 2) / 21);
    const second = Math.exp(-((index - 44) ** 2) / 4);
    const topSize = 1.2 + wave * 3 + cluster * (12 + wave * 20) + (index === 22 ? 16 : 0) + second * 15;
    const bottomSize = 1.1 + wave * 2 + cluster * (6 + wave * 8) + ([19, 22].includes(index) ? 23 : 0) + second * 8;
    ctx.fillStyle = referenceColors.red;
    ctx.fillRect(left + index * spacing, baseline - topSize, Math.max(1, spacing * .72), topSize);
    ctx.fillStyle = referenceColors.green;
    ctx.fillRect(left + index * spacing, baseline, Math.max(1, spacing * .72), bottomSize);
  }
  const center = width * .507;
  ctx.strokeStyle = '#deb04e';
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(center, 0);
  ctx.lineTo(center, bottom);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = '10px sans-serif';
  ctx.fillStyle = '#777';
  ctx.textAlign = 'center';
  ['3580','3606','3632','3658','3684','3708','3734','3760','3786','3812'].forEach((label, index, labels) => {
    const x=12+index/(labels.length-1)*(width-24);
    if(Math.abs(x-center)>36)ctx.fillText(label,x,height-4);
  });
  ctx.fillStyle = '#e6af4b';
  ctx.fillRect(center - 30, bottom + 2, 60, 15);
  ctx.fillStyle = '#fff';
  ctx.fillText('3696.0744', center, height - 4);
}

function drawEtfReference(ctx, width, height) {
  const top=8,bottom=height-8,left=36;
  const y=tons=>top+(1070-tons)/45*(bottom-top);
  ctx.font='10px sans-serif';
  ctx.textBaseline='middle';
  ctx.setLineDash([3,4]);
  for(const level of [1070,1060,1050,1040,1030]){
    ctx.strokeStyle=referenceColors.grid;
    horizontal(ctx,left,width,y(level));
    ctx.fillStyle='#777';
    ctx.fillText(level.toLocaleString('en-US'),0,y(level));
  }
  ctx.setLineDash([]);
  ctx.fillStyle='#bf826f';
  ctx.beginPath();ctx.arc(width-7,y(1034.433),3,0,2*Math.PI);ctx.fill();
}

export function renderReferencePanels() {
  const prices = [3763.58, 3757.75, 3751.91, 3746.08, 3740.24, 3734.40, 3728.57, 3722.73, 3716.90, 3711.06, 3699.39, 3693.55, 3687.72, 3681.88, 3676.04, 3670.20, 3664.37, 3658.54, 3652.70];
  const widths = [23, 8, 61, 25, 0, 58, 10, 54, 95, 41, 6, 24, 66, 37, 27, 3, 20, 32, 0];
  byId('confluenceBars').innerHTML = prices.map((price, index) => {
    const width = widths[index], color = width > 76 ? '#536bc2' : width > 40 ? '#8ea5f1' : '#c0d1f3';
    return `<div class="confluence-bar" style="--strength:${width}%;--bar-color:${color}"><i aria-hidden="true"></i><span>${price.toFixed(2)}</span></div>`;
  }).join('');

  const sentiment = [['amarkets',56.2],['dukascopy',58.5],['ftroanda',80.3],['fxblue',36.9],['instfor',69.9],['myfxbook',54.6],['xm',47.4],['平均',59]];
  byId('sentimentGrid').innerHTML = sentiment.map(([name, percent]) => `
    <div class="sentiment-row${name === '平均' ? ' average' : ''}">
      <span>${name}</span><div class="sentiment-values"><span style="--share:${percent}">${percent.toFixed(1)}%</span><span style="--share:${100-percent}">${(100-percent).toFixed(1)}%</span></div>
    </div>`).join('');

  observeChart('fundCanvas', drawFundReference);
  observeChart('orderbookCanvas', drawBookReference);
  observeChart('etfCanvas', drawEtfReference);
}
