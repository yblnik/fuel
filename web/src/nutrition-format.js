export function hasRange(range) {
  return range?.min != null && range.max > range.min;
}

export function macro(range,lang,unit='') {
  if (range?.min == null) return '—';
  const n = new Intl.NumberFormat(lang,{maximumFractionDigits:1});
  return n.format(range.min) + (hasRange(range) ? '–'+n.format(range.max) : '') + (unit?' '+unit:'');
}

export function macroEstimate(range,lang,unit='') {
  if (range?.min == null) return '—';
  const estimated = hasRange(range);
  const value = range.estimate ?? range.midpoint ?? (range.min+range.max)/2;
  const n = new Intl.NumberFormat(lang,{maximumFractionDigits:estimated && value>=1?0:1});
  return (estimated?'≈ ':'') + n.format(value) + (unit?' '+unit:'');
}

export function hasMacroRange(macros) {
  return Object.values(macros).some(range=>hasRange(range?.known_subtotal ?? range));
}

export function otherMacros(macros,t,lang,format=macroEstimate) {
  return ['kcal','protein','fat'].map(key=>{
    const range = macros[key];
    const subtotal = range?.known_subtotal;
    const value = format(subtotal ?? range,lang,t(key==='kcal'?'kcalUnit':'gram'));
    const prefix = key==='kcal' && value!=='—' ? '' : t(key)+' ';
    return prefix + value + (subtotal?' ('+t('subtotal')+')':'');
  }).join(' · ');
}
