import React, { useEffect, useRef, useState } from 'react';

const nutrients = ['carbs','protein','fat','kcal'];
export const mealItemLabels = {
  editItem:['Edit food','Змінити продукт'],
  applyItem:['Apply correction','Застосувати виправлення'],
  estimateWeight:['Estimated weight','Приблизна вага'],
  itemNutrition:['Nutrition for this portion','Харчова цінність порції'],
  manualNutrition:['Nutrition entered manually','Харчова цінність введена вручну'],
  modelNutrition:['AI nutrition estimate','Оцінка харчової цінності від ШІ'],
  mealAssumption:['Assumption','Припущення'],
};

export async function resolveMealItem(base,{name,grams,measured},signal) {
  const response = await fetch(base+'/api/meal-estimate/item',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name,grams,measured}),signal,
  });
  if (!response.ok) throw new Error('Could not correct this food.');
  return response.json();
}

export function nutritionOverride(macros,values,multiplier=1) {
  return Object.fromEntries(nutrients.map(key=>{
    if (values[key] != null && values[key]!=='') {
      const value=Number(values[key]);
      return [key,{min:value,max:value}];
    }
    const range=macros[key];
    return [key,range ? {
      min:range.min*multiplier,max:range.max*multiplier,
      ...(range.estimate==null?{}:{estimate:range.estimate*multiplier}),
    } : null];
  }));
}

export function estimateNote(item,t) {
  return [
    item.amount && !item.amount.measured ? t(item.amount.typical?'typicalPortion':'estimatedAmount')+' '+item.amount.min+'–'+item.amount.max+' '+t('gram') : null,
    item.reference ? t('nutritionSource')+' · '+item.reference : null,
    item.source==='estimate' ? t('modelNutrition') : null,
    item.assumption ? t('mealAssumption')+' · '+item.assumption : null,
    item.customNutrition ? t('manualNutrition') : null,
  ].filter(Boolean).join('\n') || null;
}

export function estimateEntry(item,t,photo) {
  return {
    ...(item.amount && item.food_id ? {food_id:item.food_id} : {free_text:item.name}),
    ...(item.amount ? {grams:item.amount.grams} : {portion_fraction:1}),
    macros:item.macros, basis:item.basis,
    confidence:item.source==='label' && !item.customNutrition
      ? (item.amount?.measured ? 'label_weighed' : 'label_estimated_portion')
      : photo ? 'photo_estimate' : 'guess',
    note:estimateNote(item,t),
  };
}

export function PortionNutrition({t,values,onChange}) {
  return <details className="extra-fields"><summary>{t('itemNutrition')}</summary>
    <div className="fields">{nutrients.map(key=><label key={key}>{t(key)}
      <input type="number" min="0" max="10000000" step="any" inputMode="decimal"
        value={values[key] ?? ''} onChange={event=>onChange({...values,[key]:event.target.value})} />
    </label>)}</div>
  </details>;
}

export function MealItemEditor({base,item,t,onCancel,onApply}) {
  const [name,setName] = useState(item.name);
  const [grams,setGrams] = useState(item.amount?.grams ?? '');
  const [approximate,setApproximate] = useState(item.amount ? !item.amount.measured : false);
  const [values,setValues] = useState({});
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState(false);
  const request = useRef(null);
  useEffect(()=>()=>request.current?.abort(),[]);

  function cancel() {
    request.current?.abort();
    onCancel();
  }

  async function apply(event) {
    event.preventDefault();
    if (saving || !name.trim()) return;
    const amount = grams==='' ? null : Number(grams);
    const sameName = name.trim()===item.name;
    const sameAmount = amount===(item.amount?.grams ?? null) && (!item.amount || !approximate===item.amount.measured);
    const manual = Object.values(values).some(value=>value!=='');
    const controller = new AbortController();
    request.current=controller;
    setSaving(true);setError(false);
    try {
      const updated = sameName && sameAmount ? item
        : await resolveMealItem(base,{name:name.trim(),grams:amount,measured:!approximate},controller.signal);
      const keepManual = sameName && item.customNutrition && (sameAmount || (item.amount && updated.amount));
      const keepEstimate = sameName && item.source==='estimate' && !updated.reference && (sameAmount || (item.amount && updated.amount));
      const keepNutrition = keepManual || keepEstimate;
      const multiplier = keepNutrition && item.amount && updated.amount ? updated.amount.grams/item.amount.grams : 1;
      const macros = nutritionOverride(keepNutrition?item.macros:updated.macros,values,multiplier);
      onApply({...updated,macros,customNutrition:manual || Boolean(keepManual),
        ...(keepEstimate ? {source:item.source,assumption:item.assumption,basis:item.basis} : {}),
      });
    } catch (reason) {
      if (reason.name!=='AbortError') setError(true);
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <form className="editor estimate-item-form" onSubmit={apply} aria-busy={saving}>
    <label>{t('name')}<input required value={name} maxLength="200" onChange={event=>setName(event.target.value)} /></label>
    <div className="fields item-portion-fields">
      <label>{t('grams')}<input value={grams} type="number" min=".01" max="100000" step="any" inputMode="decimal"
        onChange={event=>setGrams(event.target.value)} /></label>
      <label className="estimate-weight"><input type="checkbox" checked={approximate} disabled={grams===''}
        onChange={event=>setApproximate(event.target.checked)} />{t('estimateWeight')}</label>
    </div>
    <PortionNutrition t={t} values={values} onChange={setValues} />
    {error && <p className="form-error" role="alert">{t('failed')}</p>}
    <div className="actions compact"><button disabled={saving || !name.trim()}>{t('applyItem')}</button>
      <button type="button" className="secondary" onClick={cancel}>{t('cancel')}</button></div>
  </form>;
}
