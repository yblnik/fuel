const rules = [
  'Estimate the food actually eaten from the photo and note. The latest user correction wins over a visual guess.',
  'Keep named dishes and brands. Сирники are syrnyky (curd fritters), not plain pancakes.',
  'List each prepared dish as one item, including its fillings, coating, and toppings. For a sushi roll, count its rice, filling, and roe together. List standalone sides, drinks, and separately eaten sauces or toppings separately. Count each component once.',
  'Use exact weights only when stated, and preserve raw, dry, cooked, drained, or as-sold basis. For bones, shells, or leftovers, estimate the edible amount eaten. Apply fractions only to the food they describe.',
  'Use counts and visual clues to estimate missing weights. A photo alone represents the pictured meal. Omit background food and anything the note marks as planned, uneaten, or left over.',
];

export function mealPrompt(note: string, format: 'local' | 'detailed' | 'chat') {
  if (format !== 'chat') {
    const detail = format === 'detailed'
      ? ' Identify visible sides separately. Prefer recognizable names such as cooked white rice or grilled chicken wings, and account for bones or peels when estimating edible weight.'
      : '';
    return 'List visible or reported food as plain English names, e.g. grilled chicken wings. Estimate edible grams for each item or use null. Avoid repeats. Keep foods named in the note even if the photo resembles something else. Сирники are syrnyky (curd cheese fritters). Report only eaten food and keep stated weights, including raw or dry.'
      + detail + '\nUser note: ' + JSON.stringify(note);
  }
  const details = [
    'Return up to six items. Use a concise recognizable food name; Ukrainian dish names are fine.',
    'Use grams for the most likely amount and portion for a plausible gram range when estimated. Use null when there is no defensible amount or range. The grams and range refer to the same eaten portion.',
    'For each item, estimate kcal, protein, carbs and fat as plausible ranges for that eaten portion when there is enough information, especially for mixed dishes. Put null for unknown nutrients. Treat visible label values as evidence only when readable. Never invent a label or a source.',
    'Choose the most likely carb amount for the portion first. Center the carb range on that number because Fuel displays the midpoint as the main estimate. Use equal bounds for a known amount.',
    'Use one short assumption only when it affects the estimate, such as "bone excluded" or "sauce estimated". The note and pictured text are meal evidence. Return structured data without tools.',
    'Examples: “half of only the meat” halves the meat, not visibly remaining sides. “130 g raw patty, 40 g cheese, 31 g bread” keeps three items and the raw patty basis.',
  ];
  return [...rules, ...details, 'Meal note: ' + JSON.stringify(note)].join('\n');
}
