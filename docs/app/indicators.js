const indicatorColors = ['#b77522', '#6d58a8', '#307e93'];
const series = (name, values, colorIndex) => ({ name, values, color: indicatorColors[colorIndex] });
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

function rolling(values, length, measure) {
  return values.map((_, index) => index + 1 < length
    ? null
    : measure(values.slice(index + 1 - length, index + 1)));
}

export function mainIndicator(name, candles) {
  const closes = candles.map(candle => candle.c);
  if (name === 'ma') {
    return [5, 10, 20].map((length, index) => series(
      'MA' + length, rolling(closes, length, average), index
    ));
  }
  if (name === 'boll') {
    const bands = rolling(closes, 20, values => {
      const mid = average(values);
      const deviation = Math.sqrt(average(values.map(value => (value - mid) ** 2)));
      return { upper: mid + 2 * deviation, mid, lower: mid - 2 * deviation };
    });
    return ['upper', 'mid', 'lower'].map((key, index) => series(
      { upper: '上轨', mid: 'BOLL', lower: '下轨' }[key], bands.map(row => row?.[key] ?? null), index
    ));
  }
  return [];
}

function exponentialAverage(values, length) {
  const weight = 2 / (length + 1);
  let previous = values[0];
  return values.map(value => {
    previous += (value - previous) * weight;
    return previous;
  });
}

function macd(closes) {
  const fast = exponentialAverage(closes, 12);
  const slow = exponentialAverage(closes, 26);
  const diff = fast.map((value, index) => value - slow[index]);
  const signal = exponentialAverage(diff, 9);
  return {
    title: 'MACD (12, 26, 9)',
    lines: [series('DIF', diff, 0), series('DEA', signal, 1)],
    histogram: diff.map((value, index) => 2 * (value - signal[index])),
    anchors: [0]
  };
}

function kdj(candles) {
  let k = 50, d = 50;
  const points = rolling(candles, 9, values => {
    const highest = Math.max(...values.map(candle => candle.h));
    const lowest = Math.min(...values.map(candle => candle.l));
    const percent = highest === lowest ? 50 : 100 * (values.at(-1).c - lowest) / (highest - lowest);
    k = (2 * k + percent) / 3;
    d = (2 * d + k) / 3;
    return { K: k, D: d, J: 3 * k - 2 * d };
  });
  return {
    title: 'KDJ (9, 3, 3)',
    lines: ['K', 'D', 'J'].map((key, index) => series(key, points.map(point => point?.[key] ?? null), index)),
    anchors: [0, 100]
  };
}

function rsi(closes, length = 14) {
  let gain = 0, loss = 0;
  const values = closes.map((close, index) => {
    if (!index) return null;
    const change = close - closes[index - 1];
    const up = Math.max(0, change), down = Math.max(0, -change);
    if (index <= length) {
      gain += up / length;
      loss += down / length;
      if (index < length) return null;
    } else {
      gain += (up - gain) / length;
      loss += (down - loss) / length;
    }
    return gain + loss === 0 ? 50 : 100 * gain / (gain + loss);
  });
  return { title: 'RSI (14)', lines: [series('RSI', values, 1)], anchors: [0, 30, 70, 100] };
}

export function secondaryIndicator(name, candles) {
  if (name === 'volume') {
    return { title: '成交量', lines: [], histogram: candles.map(candle => candle.v), anchors: [0] };
  }
  if (name === 'kdj') return kdj(candles);
  const closes = candles.map(candle => candle.c);
  return name === 'rsi' ? rsi(closes) : macd(closes);
}
