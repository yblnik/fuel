import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './ui.jsx';
import { ChatHandoff, MealAiPicker } from './meal-ai.jsx';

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

export function PhotoLog({base,t,lang,date,now,dateNow,timestamp,macro,Slot,write,busy,message,close,useCatalog,ai}) {
  const [photo,setPhoto] = useState(null);
  const [preview,setPreview] = useState(null);
  const [note,setNote] = useState('');
  const [chatResult,setChatResult] = useState('');
  const [items,setItems] = useState(null);
  const [time,setTime] = useState(()=>date===dateNow() ? now() : '');
  const [slot,setSlot] = useState(()=>initialMeal(Number(now().slice(0,2))));
  const [waiting,setWaiting] = useState(false);
  const [error,setError] = useState(null);
  const camera = useRef(null);
  const gallery = useRef(null);
  const request = useRef(null);
  const retry = useRef(null);
  const useChat = ai.provider!=='local';
  const canEstimate = !waiting && (useChat ? chatResult.trim() : photo || note.trim());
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
    const endpoint = base+'/api/meal-estimate';
    let body;
    const headers = {};
    if (useChat) {
      body = JSON.stringify({note:note.trim(),result:chatResult.trim()});
      headers['Content-Type'] = 'application/json';
    } else {
      body = new FormData();
      body.set('lang',lang);
      body.set('note',note.trim());
      if (photo) body.set('photo',photo,'meal.jpg');
    }
    const controller = new AbortController();
    request.current = controller;
    setWaiting(true);setError(null);
    try {
      const response = await fetch(useChat?endpoint+'/import':endpoint,{method:'POST',body,headers,signal:controller.signal});
      if (!response.ok) {
        setError(response.status===429 ? 'estimateBusy' : response.status===422 ? 'noFood'
          : response.status===401 ? 'unauthorized' : useChat && response.status===400 ? 'chatInvalid' : 'estimateError');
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

  function save(event) {
    event.preventDefault();
    if (!items?.length || busy) return;
    const entries = items.map(item=>({
      date, eaten_at:timestamp(date,time), slot, status:'eaten',
      ...(item.amount && item.food_id ? {food_id:item.food_id} : {free_text:item.name}),
      ...(item.amount ? {grams:item.amount.grams} : {portion_fraction:1}),
      macros:item.macros, basis:item.basis,
      confidence:item.source==='label' ? (item.amount?.measured ? 'label_weighed' : 'label_estimated_portion')
        : photo ? 'photo_estimate' : 'guess',
      note:[
        item.amount && !item.amount.measured ? t(item.amount.typical?'typicalPortion':'estimatedAmount')+' '+item.amount.min+'–'+item.amount.max+' '+t('gram') : null,
        item.reference ? t('nutritionSource')+' · '+item.reference : null,
      ].filter(Boolean).join('\n') || null,
    }));
    const signature = JSON.stringify(entries);
    if (retry.current?.signature!==signature) retry.current = {signature,key:crypto.randomUUID()};
    write('log_food',{idempotency_key:retry.current.key,entries},close);
  }

  if (items) return <form className="editor sheet-form photo-review" onSubmit={save}>
    <div className="between photo-review-title"><h3>{t('readyEstimate')}</h3>
      <button className="plain" type="button" onClick={()=>setItems(null)}>{t('wantChange')}</button></div>
    <ul className="estimate-items">{items.map(item=><li key={item.id} className="estimate-item">
      <div><strong>{item.name}</strong><small>{item.amount ? item.amount.measured
        ? item.amount.grams+' '+t('gram') : '≈ '+item.amount.min+'–'+item.amount.max+' '+t('gram')+(item.amount.typical?' · '+t('typicalPortion'):'')
        : t('unknownAmount')}</small></div>
      <div className="estimate-macro"><strong>{macro(item.macros.carbs,lang,t('gram'))}</strong><small>{t('carbs')}</small></div>
      <button type="button" className="icon entry-edit" aria-label={t('removeItem')+' '+item.name}
        onClick={()=>setItems(current=>current.filter(row=>row.id!==item.id))}><Icon name="close" size={16} /></button>
      <small className="estimate-reference">
        {macro(item.macros.kcal,lang,t('kcalUnit'))} · {t('protein')} {macro(item.macros.protein,lang,t('gram'))} · {t('fat')} {macro(item.macros.fat,lang,t('gram'))}
      </small>
      {item.reference && <small className="estimate-reference">{item.reference}</small>}
    </li>)}</ul>
    <details className="extra-fields"><summary>{t('optionalDetails')}</summary><div className="fields">
      <Slot t={t} value={slot} onChange={setSlot} /><label>{t('time')}<input type="time" value={time} onChange={e=>setTime(e.target.value)} /></label>
    </div></details>
    {message?.error && <p className="form-error" role="alert">{t(message.key)}</p>}
    <div className="sheet-footer"><button disabled={busy || !items.length}>{t('saveMeal')}</button></div>
  </form>;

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
    <MealAiPicker ai={ai} t={t} disabled={waiting} onChange={()=>{setChatResult('');setError(null);}} />
    {useChat && <ChatHandoff key={ai.provider} provider={ai.provider} t={t} note={note} photo={photo} preview={preview}
      result={chatResult} setResult={setChatResult} waiting={waiting} />}
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    {waiting && <p className="estimation-status" role="status"><span className="loader" />{t('estimating')}</p>}
    <div className="sheet-footer photo-footer">
      <button disabled={!canEstimate}>{t(useChat?'reviewChat':'estimateMeal')}</button>
      <button type="button" className="plain" disabled={waiting} onClick={useCatalog}>{t('useCatalog')}</button>
    </div>
  </form>;
}
