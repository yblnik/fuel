import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './ui.jsx';
import { MealAiPicker, subscriptionMessages } from './meal-ai.jsx';
import { estimateEntry, MealItemEditor } from './meal-item.jsx';
import { summarizeMacros } from '../../src/domain/macros.ts';
import { hasMacroRange, hasRange, macro, macroEstimate, otherMacros } from './nutrition-format.js';

export const photoLabels = {
  takePhoto:['Take photo','Зробити фото'], pickPhoto:['Choose photo','Обрати фото'],
  removePhoto:['Remove photo','Прибрати фото'], optionalNote:['Anything to add? (optional)','Щось додати? (необов’язково)'],
  noteExample:['e.g. 150 g cooked pasta, half the chicken','Наприклад, 150 г готових макаронів, половина курки'],
  estimateMeal:['Estimate meal','Оцінити прийом їжі'], estimating:['Looking at your meal…','Оцінюємо прийом їжі…'],
  readyEstimate:['Meal estimate','Оцінка прийому їжі'], estimatedAmount:['Estimated portion','Приблизна порція'],
  typicalPortion:['Typical portion','Типова порція'],
  unknownAmount:['Portion unknown','Порція невідома'], unknownCarbs:['Carbs unknown','Вуглеводи невідомі'],
  nutritionSource:['Nutrition reference','Джерело харчової цінності'],
  wantChange:['Change photo or notes','Змінити фото або примітку'], useCatalog:['Use food catalog','Вибрати з каталогу'],
  saveMeal:['Save meal','Зберегти прийом їжі'], photoReadError:['Couldn’t open this photo. Try another one.','Не вдалося відкрити фото. Спробуйте інше.'],
  estimateError:['Couldn’t estimate this meal. Try again.','Не вдалося оцінити прийом їжі. Спробуйте ще раз.'],
  noFood:['Add a short note about what you ate or try a clearer photo.','Додайте коротку примітку про їжу або спробуйте чіткіше фото.'],
  estimateBusy:['Fuel is estimating another meal. Try again in a moment.','Fuel оцінює інший прийом їжі. Спробуйте трохи пізніше.'],
  optionalDetails:['Meal and time','Прийом їжі й час'], removeItem:['Remove item','Прибрати продукт'],
  mealCarbs:['Meal carbs','Вуглеводи за прийом їжі'],
  nutritionDetails:['Nutrition details','Деталі харчової цінності'], carbRange:['Carb range','Діапазон вуглеводів'],
  basis_cooked:['Cooked','Готовий'], basis_raw:['Raw','Сирий'], basis_dry:['Dry','Сухий'],
  basis_drained:['Drained','Без рідини'], basis_as_sold:['As sold','У вигляді продажу'],
};

async function compressedPhoto(file) {
  if (file.size > 26_000_000) throw new Error('Photo is too large');
  const picture = new Image();
  const url = URL.createObjectURL(file);
  try {
    picture.src = url;
    await picture.decode();
    if (!picture.naturalWidth || !picture.naturalHeight) throw new Error('No photo dimensions');
    const scale = Math.min(1, 544 / Math.max(picture.naturalWidth, picture.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(scale * picture.naturalWidth));
    canvas.height = Math.max(1, Math.round(scale * picture.naturalHeight));
    const context = canvas.getContext('2d', { alpha:false });
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .87));
    if (!blob) throw new Error('Photo could not be encoded');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
const initialMeal = hour => hour < 5 ? 'other' : hour < 9 ? 'breakfast' : hour < 11 ? 'school_1'
  : hour < 13 ? 'school_2' : hour < 16 ? 'lunch' : hour < 18 ? 'snack' : hour < 23 ? 'dinner' : 'other';

export function PhotoLog({base,t,lang,date,now,dateNow,timestamp,Slot,write,busy,message,close,useCatalog,ai}) {
  const [photo,setPhoto] = useState(null);
  const [preview,setPreview] = useState(null);
  const [note,setNote] = useState('');
  const [items,setItems] = useState(null);
  const [editing,setEditing] = useState(null);
  const [time,setTime] = useState(()=>date===dateNow() ? now() : '');
  const [slot,setSlot] = useState(()=>initialMeal(Number(now().slice(0,2))));
  const [waiting,setWaiting] = useState(false);
  const [error,setError] = useState(null);
  const camera = useRef(null);
  const gallery = useRef(null);
  const request = useRef(null);
  const retry = useRef(null);
  const [retryLocal,setRetryLocal] = useState(false);
  const useLocal = !ai.provider.connected || retryLocal;
  const canEstimate = !waiting && (photo || note.trim());
  useEffect(() => {
    const url = photo ? URL.createObjectURL(photo) : null;
    setPreview(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  },[photo]);
  useEffect(() => () => request.current?.abort(),[]);

  async function select(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setError(null);
    setWaiting(true);
    try { setPhoto(await compressedPhoto(file)); }
    catch { setError('photoReadError'); }
    finally { setWaiting(false); }
  }

  async function estimate(event) {
    event.preventDefault();
    if (!canEstimate) return;
    const selection = useLocal ? ai.options.default : ai.selection;
    if (useLocal) { ai.choose(selection);setRetryLocal(false); }
    const body = new FormData();
    body.set('lang',lang);
    body.set('note',note.trim());
    for (const [key,value] of Object.entries(selection)) body.set(key,value);
    if (photo) body.set('photo',photo,'meal.jpg');
    const controller = new AbortController();
    request.current = controller;
    setWaiting(true);setError(null);
    try {
      const response = await fetch(base+'/api/meal-estimate',{method:'POST',body,signal:controller.signal});
      if (!response.ok) {
        const failure = response.status===409 ? await response.json().catch(()=>null) : null;
        if (selection.provider==='openai' && response.status===409) setRetryLocal(true);
        setError(subscriptionMessages[failure?.code] ?? (response.status===429 ? 'estimateBusy'
          : response.status===422 ? 'noFood' : response.status===401 ? 'unauthorized' : 'estimateError'));
        return;
      }
      const estimate = await response.json();
      setItems(estimate.items.map((item,i)=>({...item,id:i})));
    } catch (reason) {
      if (reason.name!=='AbortError') setError('estimateError');
    } finally {
      if (request.current===controller) request.current=null;
      if (!controller.signal.aborted) setWaiting(false);
    }
  }

  function save() {
    if (!items?.length || busy || editing!=null) return;
    const entries = items.map(item=>({
      date, eaten_at:timestamp(date,time), slot, status:'eaten',
      ...estimateEntry(item,t,photo),
    }));
    const signature = JSON.stringify(entries);
    if (retry.current?.signature!==signature) retry.current = {signature,key:crypto.randomUUID()};
    write('log_food',{idempotency_key:retry.current.key,entries},close);
  }

  const totals = items ? summarizeMacros(items.map(item=>item.macros)) : null;
  const carbTotal = totals?.carbs;
  const carbSubtotal = carbTotal?.known_subtotal;
  if (items) return <div className="editor sheet-form photo-review">
    <div className="between photo-review-title"><h3>{t('readyEstimate')}</h3>
      <button className="plain" type="button" disabled={busy} onClick={()=>{setEditing(null);setItems(null);}}>{t('wantChange')}</button></div>
    <ul className="estimate-items">{items.map(item=><li key={item.id} className="estimate-item">
      {editing===item.id ? <MealItemEditor base={base} t={t} item={item} onCancel={()=>setEditing(null)}
        onApply={updated=>{
          setItems(current=>current.map(row=>row.id===item.id?{...updated,id:item.id}:row));
          setEditing(null);
        }} /> : <>
      <div><strong>{item.name}</strong><small>{item.amount
        ? (item.amount.measured?'':'≈ ')+macro({min:item.amount.grams,max:item.amount.grams},lang,t('gram'))
        : t('unknownAmount')}{item.basis?' · '+t('basis_'+item.basis):''}</small></div>
      <div className="estimate-macro"><strong>{macroEstimate(item.macros.carbs,lang,t('gram'))}</strong><small>{t('carbs')}</small></div>
      <div className="estimate-actions">
        <button type="button" className="icon entry-edit" aria-label={t('editItem')+' '+item.name} disabled={busy || editing!=null}
          onClick={()=>setEditing(item.id)}><Icon name="edit" size={17} /></button>
        <button type="button" className="icon entry-edit" aria-label={t('removeItem')+' '+item.name} disabled={busy || editing!=null}
          onClick={()=>setItems(current=>current.filter(row=>row.id!==item.id))}><Icon name="close" size={16} /></button>
      </div>
      <small className="estimate-secondary">{otherMacros(item.macros,t,lang)}</small>
      <details className="estimate-details"><summary>{t('nutritionDetails')}</summary>
        {hasRange(item.macros.carbs) && <small>{t('carbRange')} · {macro(item.macros.carbs,lang,t('gram'))}</small>}
        {item.amount && !item.amount.measured && <small>{t(item.amount.typical?'typicalPortion':'estimatedAmount')} · {macro(item.amount,lang,t('gram'))}</small>}
        {['kcal','protein','fat'].some(key=>hasRange(item.macros[key])) && <small>{otherMacros(item.macros,t,lang,macro)}</small>}
        {item.reference && <small>{item.reference}</small>}
        {item.source==='estimate' && <small>{t('modelNutrition')}</small>}
        {item.assumption && <small>{t('mealAssumption')} · {item.assumption}</small>}
        {item.customNutrition && <small>{t('manualNutrition')}</small>}
      </details>
      </>}
    </li>)}</ul>
    {!!items.length && <div className="estimate-summary">
      <div className="between">
        <span>{t(carbSubtotal?'subtotal':'mealCarbs')}</span>
        <strong>{macroEstimate(carbSubtotal ?? carbTotal,lang,t('gram'))}</strong>
      </div>
      {carbTotal.min==null && <small>{t('unknownCarbs')}</small>}
      <small className="estimate-summary-macros">{otherMacros(totals,t,lang)}</small>
      {hasMacroRange(totals) && <details><summary>{t('nutritionDetails')}</summary>
        {hasRange(carbSubtotal ?? carbTotal) && <small>{t('carbRange')} · {macro(carbSubtotal ?? carbTotal,lang,t('gram'))}</small>}
        {['kcal','protein','fat'].some(key=>hasRange(totals[key].known_subtotal ?? totals[key])) && <small>{otherMacros(totals,t,lang,macro)}</small>}
      </details>}
    </div>}
    <details className="extra-fields"><summary>{t('optionalDetails')}</summary><div className="fields">
      <Slot t={t} value={slot} onChange={setSlot} /><label>{t('time')}<input type="time" value={time} onChange={e=>setTime(e.target.value)} /></label>
    </div></details>
    {message?.error && <p className="form-error" role="alert">{t(message.key)}</p>}
    <div className="sheet-footer"><button type="button" disabled={busy || !items.length || editing!=null} onClick={save}>{t('saveMeal')}</button></div>
  </div>;

  return <form className="editor sheet-form photo-form" onSubmit={estimate} aria-busy={waiting}>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={select} aria-label={t('takePhoto')} />
    <input ref={gallery} type="file" accept="image/*" hidden onChange={select} aria-label={t('pickPhoto')} />
    {preview ? <div className="meal-photo-preview"><img src={preview} alt="" />
      <button type="button" className="icon" aria-label={t('removePhoto')} disabled={waiting} onClick={()=>setPhoto(null)}><Icon name="close" size={18} /></button>
    </div> : <div className="meal-photo-actions">
      <button type="button" onClick={()=>camera.current.click()} disabled={waiting}><Icon name="camera" size={26} />{t('takePhoto')}</button>
      <button type="button" className="secondary" onClick={()=>gallery.current.click()} disabled={waiting}><Icon name="photo" size={24} />{t('pickPhoto')}</button>
    </div>}
    <label>{t('optionalNote')}<textarea maxLength="800" placeholder={t('noteExample')} value={note} disabled={waiting}
      onChange={e=>setNote(e.target.value)} /></label>
    <MealAiPicker ai={ai} t={t} disabled={waiting} onChange={()=>{setRetryLocal(false);setError(null);}} />
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    {waiting && <p className="estimation-status" role="status"><span className="loader" />{t('estimating')}</p>}
    <div className="sheet-footer photo-footer">
      <button disabled={!canEstimate}>{t(useLocal?'estimateOnServer':'estimateMeal')}</button>
      <button type="button" className="plain" disabled={waiting} onClick={useCatalog}>{t('useCatalog')}</button>
    </div>
  </form>;
}
