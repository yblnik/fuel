export function hasRange(range) {
  return range?.min != null && range.max > range.min;
}

export function macro(range,lang,unit='') {
  if (range?.min == null) return '—';
  const n = new Intl.NumberFormat(lang,{maximumFractionDigits:1});
  return n.format(range.min) + (hasRange(range) ? '–'+n.format(range.max) : '') + (unit?' '+unit:'');
}

export function carbEstimate(range,lang,unit='') {
  if (range?.min == null) return '—';
  const estimated = hasRange(range);
  const value = estimated ? range.midpoint ?? (range.min+range.max)/2 : range.min;
  const n = new Intl.NumberFormat(lang,{maximumFractionDigits:estimated && value>=1?0:1});
  return (estimated?'≈ ':'') + n.format(value) + (unit?' '+unit:'');
}
