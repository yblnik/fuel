const ordinary: [RegExp, string][] = [
  [/\b(cheeseburger|cheese burger)\b/, 'single_cheeseburger'],
  [/\b(burger|hamburger)\b/, 'single_hamburger'],
  [/\b(pepperoni pizza|salami pizza)\b/, 'pepperoni_pizza'],
  [/\bpizza\b/, 'cheese_pizza'],
  [/\b(pancakes?|crepes?|crêpes?)\b/, 'pancakes_plain'],
  [/\b(oil|olive oil)\b/, 'olive_oil'],
  [/\b(marinara|tomato sauce)\b/, 'tomato_sauce'],
  [/\bsoy sauce\b/, 'soy_sauce'],
  [/\b(peanut butter)\b/, 'peanut_butter'],
  [/\bhoney\b/, 'honey'],
  [/\b(milk chocolate|chocolate bar)\b/, 'milk_chocolate'],
  [/\b(snickers)\b/, 'snickers'],
  [/\b(vanilla ice cream|ice cream)\b/, 'vanilla_ice_cream'],
  [/\b(greek yogurt|greek yoghurt)\b/, 'greek_yogurt_whole_milk'],
  [/\bcottage cheese\b/, 'cottage_cheese'],
  [/\bwhite toast\b|\btoast\b/, 'white_toast'],
  [/\b(whole wheat|whole grain) bread\b/, 'whole_wheat_bread'],
  [/\b(sourdough|baguette)\b/, 'sourdough'],
  [/\bbread\b/, 'white_bread'],
  [/\btortillas?\b/, 'tortilla'],
  [/\bbananas?\b/, 'banana'],
  [/\bapples?\b/, 'apple'],
  [/\bstrawberr(?:y|ies)\b/, 'strawberries'],
  [/\bblueberr(?:y|ies)\b/, 'blueberries'],
  [/\bavocados?\b/, 'avocado'],
  [/\btomato(?:es)?\b/, 'tomato'],
  [/\bcucumbers?\b/, 'cucumber'],
  [/\bcarrots?\b/, 'carrot'],
  [/\bbroccoli\b/, 'broccoli_cooked'],
  [/\bgreen beans\b/, 'green_beans_cooked'],
  [/\bgreen peas\b/, 'green_peas_cooked'],
  [/\b(lettuce|salad greens|leafy greens)\b/, 'lettuce'],
  [/\bwhey protein\b/, 'whey_protein_powder'],
  [/\bwh(?:ite|eat) flour\b|\bflour\b/, 'white_flour'],
  [/\btuna\b/, 'tuna_in_water_drained'],
  [/\bcod\b/, 'cod_cooked'],
  [/\bham\b/, 'deli_ham'],
  [/\bcheddar\b/, 'cheddar'],
  [/\bmozzarella\b/, 'mozzarella'],
  [/\bparmesan\b/, 'parmesan'],
  [/\b(?:whole )?milk\b/, 'whole_milk'],
  [/\b(?:heavy|whipping) cream\b/, 'heavy_cream'],
  [/\bbutter\b/, 'butter'],
  [/\bmayonnaise\b/, 'mayonnaise'],
  [/\bketchup\b/, 'ketchup'],
  [/\bcrackers?\b/, 'plain_crackers'],
  [/\bsugar\b/, 'table_sugar'],
];

export const syrnykyName = /(?<![\p{L}\p{N}])(?:с[иы]рник\p{L}*|s[yi]rn[yi]ks?[iy]?|(?:cottage cheese|curd cheese|farmer['’]?s cheese|quark)\s+(?:pancakes?|fritters?))(?![\p{L}\p{N}])/iu;

export function referenceKey(name: string) {
  if (syrnykyName.test(name)) return 'syrnyky_classic';
  const food = name.toLowerCase()
    .replace(/куряч\p{L}*\s+(?:крил|криль)\p{L}*/gu, 'chicken wings')
    .replace(/куряч\p{L}*\s+(?:груд|філе)\p{L}*/gu, 'chicken breast')
    .replace(/курк\p{L}*|курятин\p{L}*/gu, 'chicken')
    .replace(/макарон\p{L}*|спагет\p{L}*/gu, 'pasta')
    .replace(/картопл\p{L}*\s+фрі|картопл\p{L}*/gu, (word) => word.includes('фрі') ? 'french fries' : 'potato')
    .replace(/печен\p{L}*/gu, 'baked')
    .replace(/сух\p{L}*/gu, 'dry')
    .replace(/сир(?:а|ої|ого|им|і)(?=\s|$)/gu, 'raw')
    .replace(/гречк\p{L}*/gu, 'buckwheat')
    .replace(/хліб\p{L}*/gu, 'bread')
    .replace(/(?<!\p{L})мед(?:у|ом)?(?!\p{L})/gu, 'honey')
    .replace(/банан\p{L}*/gu, 'banana')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const raw = /\b(raw|uncooked)\b/.test(food);
  const dry = /\b(dry|dried|uncooked)\b/.test(food);
  if (/\b(pasta|spaghetti|macaroni|vermicelli|noodles?|penne)\b/.test(food)) return dry ? 'pasta_dry' : 'pasta_cooked';
  if (/\b(rice)\b/.test(food) && !/\b(sushi|pudding|cake)\b/.test(food)) return dry ? 'white_rice_dry' : 'white_rice_cooked';
  if (/\bbuckwheat\b/.test(food)) return dry ? 'buckwheat_dry' : 'buckwheat_cooked';
  if (/\b(fries)\b/.test(food)) return /\b(oven|air fryer)\b/.test(food) ? 'oven_fries' : 'french_fries';
  if (/\bpotato(?:es)?\b/.test(food)) {
    if (raw) return 'potato_raw';
    if (/\bmash(?:ed)?\b/.test(food)) return 'mashed_potatoes';
    if (/\b(baked|roasted)\b/.test(food)) return 'potato_baked';
    return 'potato_boiled';
  }
  if (/\bchicken\b/.test(food) && !/\b(sandwich|burger|pizza|soup|salad|wrap|quesadilla)\b/.test(food)) {
    if (/\bwings?\b/.test(food)) return raw ? undefined : 'chicken_wings_roasted';
    if (/\bthighs?\b/.test(food)) return raw ? undefined : 'chicken_thigh_roasted';
    if (/\bbreasts?\b/.test(food)) return raw ? 'chicken_breast_raw' : /\bfried\b/.test(food) ? 'chicken_breast_fried' : 'chicken_breast_roasted';
    return raw ? undefined : 'chicken_roasted';
  }
  if (/\b(beef|burger) patty\b|\bground beef\b/.test(food)) return raw ? 'ground_beef_85_raw' : 'ground_beef_85_patty_cooked';
  if (/\bpork tenderloin\b/.test(food)) return raw ? 'pork_tenderloin_raw' : 'pork_tenderloin_cooked';
  if (/\bsalmon\b/.test(food)) return raw ? 'salmon_raw' : 'salmon_cooked';
  if (/\beggs?\b/.test(food) && !/\b(salad|sandwich|wrap)\b/.test(food)) {
    if (raw) return 'egg_raw';
    if (/\bfried\b/.test(food)) return 'egg_fried';
    if (/\bscrambled\b/.test(food)) return 'egg_scrambled';
    return 'egg_hard_boiled';
  }
  return ordinary.find(([pattern]) => pattern.test(food))?.[1];
}
