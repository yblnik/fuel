import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { GlucosePanel, glucoseLabels } from './glucose.jsx';
import { Icon, Sheet } from './ui.jsx';
import { PhotoLog, photoLabels } from './photo-log.jsx';
import { mealAiLabels, useMealAi } from './meal-ai.jsx';
import { estimateEntry, mealItemLabels, nutritionOverride, PortionNutrition, resolveMealItem } from './meal-item.jsx';
import { hasMacroRange, hasRange, macro, macroEstimate, otherMacros } from './nutrition-format.js';

const base = '/fuel-private';
const native = document.documentElement.hasAttribute('data-native');
const tabs = ['diary','plan','gym','glucose'];
const timeZone = 'Europe/Kyiv';
const nutrients = ['carbs', 'protein', 'fat', 'kcal'];
const slots = ['breakfast','school_1','school_2','lunch','snack','dinner','dessert','other'];
const labels = {
  ...glucoseLabels,
  ...photoLabels,
  ...mealAiLabels,
  ...mealItemLabels,
  diary:['Diary','Щоденник'], plan:['Plan','План'], gym:['Gym','Зал'], today:['Today','Сьогодні'],
  date:['Date','Дата'], prev:['Previous day','Попередній день'], next:['Next day','Наступний день'],
  add:['Log food','Записати їжу'], addPlan:['Plan a meal','Запланувати прийом їжі'],
  save:['Save','Зберегти'], cancel:['Cancel','Скасувати'], edit:['Edit','Редагувати'], logout:['Lock Fuel','Заблокувати Fuel'],
  retry:['Retry','Повторити'], loading:['Loading…','Завантаження…'], failed:['Could not save or load data.','Не вдалося зберегти або завантажити дані.'],
  saved:['Saved','Збережено'], duplicate:['Saved. Check the similar entry.','Збережено. Перевірте схожий запис.'],
  unauthorized:['Fuel is locked.','Fuel заблоковано.'], login:['Unlock','Відкрити'],
  totals:['Daily totals','Підсумок дня'], carbs:['Carbs','Вуглеводи'], protein:['Protein','Білки'], fat:['Fat','Жири'],
  kcal:['Energy','Енергія'], gram:['g','г'], kcalUnit:['kcal','ккал'], subtotal:['Known subtotal','Відома сума'],
  empty:['No entries for this date.','За цю дату немає записів.'], note:['Note','Примітка'], meal:['Meal','Прийом їжі'],
  breakfast:['Breakfast','Сніданок'], school_1:['School 1','Школа 1'], school_2:['School 2','Школа 2'],
  lunch:['Lunch','Обід'], snack:['Snack','Перекус'], dinner:['Dinner','Вечеря'], dessert:['Dessert','Десерт'], other:['Other','Інше'],
  name:['Food or recipe','Продукт або рецепт'], search:['Search foods and recipes','Пошук продуктів і рецептів'],
  draft:['Draft','Чернетка'], grams:['Grams','Грами'], estimate:['Macros for this portion','Макроси цієї порції'],
  time:['Time eaten (Kyiv)','Час прийому їжі (Київ)'], status:['Status','Статус'], pending:['Pending','Очікує'],
  eaten:['Eaten','З’їдено'], skipped:['Skipped','Пропущено'], partially_eaten:['Partial','Частково'], planned:['Planned','Заплановано'],
  percent:['Percent eaten','Відсоток з’їденого'], resolve:['Confirm','Підтвердити'], pendingReview:['Review pending entries','Переглянути записи, що очікують'],
  move:['Move','Перенести'], remove:['Remove','Видалити'], drag:['Drag meals between dates or use Move.','Перетягніть страву на іншу дату або натисніть «Перенести».'],
  emptyPlan:['Nothing planned.','Немає запланованих страв.'], choose:['Choose a saved food or recipe.','Виберіть збережений продукт або рецепт.'],
  workout:['Workout','Тренування'], noWorkout:['No workout template yet.','Шаблону тренування ще немає.'], version:['Version','Версія'],
  side:['per side','на бік'], previous:['Last logged','Минулі підходи'], noSets:['No sets logged yet.','Ще немає підходів.'],
  set:['Set','Підхід'], weight:['Weight','Вага'], reps:['Reps','Повтори'], seconds:['Seconds','Секунди'], kg:['kg','кг'], sec:['s','с'],
  finish:['Save workout','Зберегти тренування'], skip:['Skip workout','Пропустити тренування'],
  export:['Export','Експорт'], undo:['Undo last diary change','Скасувати останню зміну'], undoConfirm:['Undo the last diary change?','Скасувати останню зміну в щоденнику?'],
  nothingToUndo:['No diary change to undo.','Немає змін, які можна скасувати.'],
  meals:['Meals','Прийоми їжі'], firstMeal:['Log your first meal','Записати перший прийом їжі'],
  settings:['Settings','Налаштування'], language:['Language','Мова'], downloads:['Data and downloads','Дані й завантаження'],
  installAndroid:['Install on Android','Встановити на Android'], installIphone:['Add to iPhone Home Screen','Додати на початковий екран iPhone'],
  iphoneSteps:['In Safari, tap Share, then Add to Home Screen.','У Safari натисніть «Поділитися», потім «На початковий екран».'],
  refresh:['Refresh','Оновити'], offline:['Connect to the internet to open Fuel.','Підключіться до інтернету, щоб відкрити Fuel.'],
  overview:['Nutrition','Харчування'], exerciseCount:['exercises','вправ'], quickAdd:['Quick add','Швидкий запис'],
};
const dateNow = () => new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const shift = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0,10);
const dateText = (date, lang) => new Intl.DateTimeFormat(lang,{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'}).format(new Date(date));
const fullDate = (date, lang) => new Intl.DateTimeFormat(lang,{timeZone:'UTC',weekday:'long',month:'long',day:'numeric'}).format(new Date(date));
const timeText = (date) => date ? new Intl.DateTimeFormat('en-GB',{timeZone,hour:'2-digit',minute:'2-digit'}).format(new Date(date)) : '';
function timestamp(day, time) {
  if (!time) return null;
  const wall = day + 'T' + time + ':00';
  const formatter = new Intl.DateTimeFormat('en',{timeZone,timeZoneName:'longOffset'});
  const convert = (value) => {
    const offset = formatter.formatToParts(value).find(part => part.type === 'timeZoneName').value.slice(3);
    return Date.parse(wall + (offset || 'Z'));
  };
  return new Date(convert(convert(Date.parse(wall+'Z')))).toISOString();
}
async function api(tool, input, signal) {
  const response = await fetch(base + '/api/' + tool,{
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(input), signal,
  });
  if (!response.ok) throw Object.assign(new Error('Fuel request failed'),{status:response.status});
  return response.json();
}
function useRead(tool, input, revision) {
  const key = JSON.stringify(input);
  const [state,set] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    api(tool,JSON.parse(key),controller.signal).then(
      data => set({key,data}),
      error => {if (error.name !== 'AbortError') set({key,error});},
    );
    return () => controller.abort();
  },[tool,key,revision]);
  return state.key === key ? state : {};
}
function Read({ state,t,reload,children }) {
  if (state.error?.status === 401) return <div className="panel state-panel" role="alert">{t('unauthorized')} <a href={base+'/unlock'}>{t('login')}</a></div>;
  if (state.error) return <div className="panel state-panel" role="alert">{t('failed')} <button className="plain" onClick={reload}>{t('retry')}</button></div>;
  return state.data ? children(state.data) : <div className="panel state-panel" role="status"><span className="loader" />{t('loading')}</div>;
}
function DayPicker({date,setDate,t,lang,week=false}) {
  const today = dateNow();
  const start = shift(date,-((new Date(date).getUTCDay()+6)%7));
  const weekday = new Intl.DateTimeFormat(lang,{timeZone:'UTC',weekday:'short'});
  return <div className="calendar">
    <div className="dates">
      <button className="icon" aria-label={t('prev')} onClick={() => setDate(shift(date,-1))}><Icon name="left" size={18} /></button>
      <label className="date-select"><Icon name="plan" size={18} /><span>{dateText(date,lang)}</span><input type="date" value={date} aria-label={t('date')}
        onChange={e => {if (e.target.value) setDate(e.target.value);}} /></label>
      <button className="icon" aria-label={t('next')} onClick={() => setDate(shift(date,1))}><Icon name="right" size={18} /></button>
    </div>
    {week && <div className="date-strip">{Array.from({length:7},(_,i)=>shift(start,i)).map(day=><button
      key={day} className={day===today?'is-today':''} aria-pressed={day===date} aria-label={fullDate(day,lang)} onClick={()=>setDate(day)}>
      <span>{weekday.format(new Date(day))}</span><strong>{new Date(day).getUTCDate()}</strong>
    </button>)}</div>}
  </div>;
}
function Slot({t,value,onChange}) {
  return <label>{t('meal')}<select value={value} onChange={e=>onChange(e.target.value)}>
    {slots.map(key=><option key={key} value={key}>{t(key)}</option>)}</select></label>;
}
function FoodForm({ entry,date,t,plan,close,write,busy,message }) {
  const [name,setName] = useState(entry?.display_name ?? entry?.free_text ?? '');
  const [choice,choose] = useState(null);
  const [results,show] = useState([]);
  const [error,setError] = useState(false);
  const [grams,setGrams] = useState(entry?.effective_grams ?? '');
  const [slot,setSlot] = useState(entry?.slot ?? 'breakfast');
  const [status,setStatus] = useState(entry?.status ?? 'eaten');
  const [time,setTime] = useState(timeText(entry?.eaten_at ?? (!entry && date===dateNow() ? new Date() : null)));
  const [values,setValues] = useState({});
  const [correcting,setCorrecting] = useState(false);
  const retry = useRef(null);
  const correction = useRef(null);
  useEffect(()=>()=>correction.current?.abort(),[]);
  const manual = !plan && (!entry ? !choice || choice.draft || (choice.type === 'recipe' && !choice.cooked_yield_g) : false);
  useEffect(() => {
    if (entry || choice || !name.trim()) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const [foods,recipes] = await Promise.all(['search_foods','search_recipes'].map(tool => api(tool,{query:name.trim(),limit:5},controller.signal)));
        show([...foods.foods.map(row=>({...row,type:'food'})),...recipes.recipes.map(row=>({...row,type:'recipe'}))]);
      } catch (reason) {if (reason.name !== 'AbortError') setError(true);}
    },180);
    return () => {clearTimeout(timer);controller.abort();};
  },[name,entry,choice]);
  async function save(event) {
    event.preventDefault();
    if (busy || correcting || !name.trim()) return;
    if (plan && !choice) {setError(true);return;}
    const eaten_at = ['eaten','partially_eaten'].includes(status) ? timestamp(date,time) : null;
    const amount = grams === '' || (entry && Number(grams) === entry.effective_grams) ? {} : {grams:Number(grams)};
    if (entry) {
      const changes = {...amount,slot,status,eaten_at};
      const renamed = name.trim() !== (entry.display_name ?? entry.free_text);
      const manualNutrition = Object.values(values).some(value=>value!=='');
      if (!renamed && !manualNutrition) return write('correct_entry',{entry_id:entry.id,changes},close);
      const controller = new AbortController();
      correction.current = controller;
      setCorrecting(true);setError(false);
      try {
        if (renamed) {
          const weight = grams==='' ? null : Number(grams);
          const generatedAmount = [...photoLabels.estimatedAmount,...photoLabels.typicalPortion];
          const originalWasEstimated = generatedAmount.some(label=>entry.note?.split('\n').some(line=>line.startsWith(label+' ')));
          const measured = weight!==entry.effective_grams || !originalWasEstimated;
          const updated = await resolveMealItem(base,{name:name.trim(),grams:weight,measured},controller.signal);
          const corrected = estimateEntry({...updated,macros:nutritionOverride(updated.macros,values),customNutrition:manualNutrition},
            t,entry.confidence==='photo_estimate');
          const generated = [...generatedAmount,...photoLabels.nutritionSource,...mealItemLabels.manualNutrition,
            ...mealItemLabels.modelNutrition,...mealItemLabels.mealAssumption];
          const originalNote = entry.note?.split('\n').filter(line=>!generated.some(label=>line===label || line.startsWith(label+' '))).join('\n');
          Object.assign(changes,corrected,{
            note:[originalNote,corrected.note].filter(Boolean).join('\n') || null,
            ...(corrected.portion_fraction ? {portion_grams:null} : {}),
          });
        } else {
          const multiplier = amount.grams!=null && entry.effective_grams!=null ? amount.grams/entry.effective_grams : 1;
          changes.macros=nutritionOverride(entry.macros,values,multiplier);
          const manualNote=t('manualNutrition');
          changes.note = entry.note?.includes(manualNote) ? entry.note : [entry.note,manualNote].filter(Boolean).join('\n');
        }
        return write('correct_entry',{entry_id:entry.id,changes},close);
      } catch (reason) {
        if (reason.name!=='AbortError') setError(true);
      } finally {
        if (!controller.signal.aborted) setCorrecting(false);
      }
      return;
    }
    const item = {date,slot,...amount,...(choice?.type === 'food' ? {food_id:choice.id} : choice ? {recipe_id:choice.id} : {free_text:name.trim()})};
    if (plan) return write('plan_meals',{operation:{action:'add',items:[item]}},close);
    const macros = manual ? Object.fromEntries(nutrients.map(key => {
      const v = values[key];
      return [key,v == null || v === '' ? null : {min:Number(v),max:Number(v)}];
    })) : undefined;
    const payload = {...item,eaten_at,status,macros,confidence:choice?.label_confirmed ? 'label_weighed' : 'guess'};
    const signature = JSON.stringify(payload);
    if (signature !== retry.current?.signature) retry.current = {signature,key:crypto.randomUUID()};
    write('log_food',{idempotency_key:retry.current.key,entries:[payload]},close);
  }
  return <form className="editor sheet-form" onSubmit={save}>
    {entry ? <label>{t('name')}<input required maxLength="200" value={name}
      onChange={event=>{setName(event.target.value);setError(false);}} /></label> : <>
      <label>{t('name')}<span className="search-input"><Icon name="search" size={19} />
        <input value={name} placeholder={t('search')} maxLength="200" required
          onChange={e=>{setName(e.target.value);choose(null);show([]);setError(false);}} />
      </span></label>
      {!!results.length && <ul className="choices">{results.map(row=><li key={row.type+row.id}><button type="button" onClick={()=>{
        choose(row);setName(row.name);show([]);setError(false);
      }}>{row.name}{row.draft ? ' · '+t('draft') : ''}</button></li>)}</ul>}
      {error && <p role="alert">{t(plan ? 'choose' : 'failed')}</p>}
    </>}
    <div className="fields">
      <label>{t('grams')}<input type="number" min=".01" max="100000" step="any" inputMode="decimal" value={grams}
        required={!entry || entry.effective_grams != null} onChange={e=>setGrams(e.target.value)} /></label>
      <Slot t={t} value={slot} onChange={setSlot} />
      {!plan && <><label>{t('time')}<input type="time" value={time} onChange={e=>setTime(e.target.value)} /></label>
        <label>{t('status')}<select value={status} onChange={e=>setStatus(e.target.value)}>
          {(entry ? ['eaten','pending','planned','skipped','partially_eaten'] : ['eaten','pending']).map(key=><option key={key} value={key}>{t(key)}</option>)}
        </select></label></>}
    </div>
    {manual && <details className="extra-fields"><summary>{t('estimate')}</summary><div className="fields">{nutrients.map(key=><label key={key}>{t(key)}
      <input type="number" min="0" max="10000000" step="any" inputMode="decimal" value={values[key] ?? ''} onChange={e=>setValues({...values,[key]:e.target.value})} />
    </label>)}</div></details>}
    {entry && <PortionNutrition t={t} values={values} onChange={setValues} />}
    {entry && error && <p className="form-error" role="alert">{t('failed')}</p>}
    {message?.error && <p className="form-error" role="alert">{t(message.key)}</p>}
    <div className="sheet-footer"><button disabled={busy || correcting || !name.trim()}>{t('save')}</button></div>
  </form>;
}
function Entry({ row,t,lang,date,write,edit }) {
  const [partial,setPartial] = useState(false);
  const resolve = (status,portion_fraction) => write('set_entry_status',{
    entry_id:row.id,status,portion_fraction,eaten_at:status !== 'skipped' && date === dateNow() ? new Date().toISOString() : undefined,
  },()=>setPartial(false));
  return <li className="entry">
    <div className="entry-line"><div className="entry-description"><strong>{row.display_name ?? row.free_text}</strong>
      <div className="muted">{[row.effective_grams == null ? null : row.effective_grams+' '+t('gram'),
        row.eaten_at ? timeText(row.eaten_at) : null,row.status==='eaten' ? null : t(row.status)].filter(Boolean).join(' · ')}</div></div>
      <div className="carbs"><strong>{macroEstimate(row.macros.carbs,lang,t('gram'))}</strong><small>{t('carbs')}</small></div>
      <button className="icon entry-edit" aria-label={t('edit')} onClick={()=>edit(row)}><Icon name="edit" size={17} /></button></div>
    <small className="entry-nutrition">{otherMacros(row.macros,t,lang)}</small>
    {(row.note || hasMacroRange(row.macros)) && <details><summary>{t(hasMacroRange(row.macros)?'nutritionDetails':'note')}</summary>
      {hasRange(row.macros.carbs) && <p>{t('carbRange')} · {macro(row.macros.carbs,lang,t('gram'))}</p>}
      {['kcal','protein','fat'].some(key=>hasRange(row.macros[key])) && <p>{otherMacros(row.macros,t,lang,macro)}</p>}
      {row.note && <p>{row.note}</p>}
    </details>}
    {['pending','planned'].includes(row.status) && <div className="actions compact">
        <button className="secondary" onClick={()=>resolve('eaten')}>{t('eaten')}</button>
        <button className="secondary" onClick={()=>resolve('skipped')}>{t('skipped')}</button>
        <button className="secondary" onClick={()=>setPartial(!partial)}>{t('partially_eaten')}</button>
    </div>}
    {partial && <form className="actions compact" onSubmit={e=>{
      e.preventDefault();resolve('partially_eaten',Number(new FormData(e.currentTarget).get('percent'))/100);
    }}><label>{t('percent')}<input name="percent" type="number" min="1" max="99" defaultValue="50" required /></label><button>{t('resolve')}</button></form>}
  </li>;
}
function Nutrition({ day, t, lang }) {
  const carbs = day.totals.carbs;
  return <section className="totals" aria-label={t('totals')}>
    <div className="hero-top"><div>
      <h2>{t('carbs')}</h2>
      <strong className="hero-value">{macroEstimate(carbs,lang)}{carbs.min!=null && <small>{t('gram')}</small>}</strong>
      {!!carbs.known_subtotal && <p className="hero-subtotal">{t('subtotal')} {macroEstimate(carbs.known_subtotal,lang,t('gram'))}</p>}
    </div><span className="hero-icon"><Icon name="meal" size={25} /></span></div>
    <div className="totals-grid">{['kcal','protein','fat'].map(key=><div key={key}>
      <span>{t(key)}</span><strong>{macroEstimate(day.totals[key],lang,t(key==='kcal'?'kcalUnit':'gram'))}</strong>
      {!!day.totals[key]?.known_subtotal && <small>{t('subtotal')} {macroEstimate(day.totals[key].known_subtotal,lang,t(key==='kcal'?'kcalUnit':'gram'))}</small>}
    </div>)}</div>
    {hasMacroRange(day.totals) && <details className="hero-subtotal"><summary>{t('nutritionDetails')}</summary>
      {hasRange(carbs.known_subtotal ?? carbs) && <p>{t('carbRange')} · {macro(carbs.known_subtotal ?? carbs,lang,t('gram'))}</p>}
      {['kcal','protein','fat'].some(key=>hasRange(day.totals[key].known_subtotal ?? day.totals[key])) &&
        <p>{otherMacros(day.totals,t,lang,macro)}</p>}
    </details>}
  </section>;
}
function Diary(props) {
  const {date,setDate,lang,t,revision,reload,edit} = props;
  const state = useRead('get_day',{date},revision);
  const context = useRead('get_context',{},revision);
  const pending = [...new Set(context.data?.pending.map(item=>item.date) ?? [])].filter(day=>day!==date);
  return <>
    <div className="section-top"><h1>{date===dateNow() ? t('today') : t('diary')}</h1><p>{fullDate(date,lang)}</p></div>
    <DayPicker {...props} week />
    <Read state={state} t={t} reload={reload}>{day=><>
      <Nutrition day={day} t={t} lang={lang} />
      <h2 className="section-label">{t('meals')}</h2>
      {day.note && <div className="panel day-note"><Icon name="note" size={19} /><p>{day.note}</p></div>}
      {!day.slots.length && <div className="panel empty-state"><span className="meal-icon"><Icon name="meal" /></span>
        <p>{t('empty')}</p><button className="secondary" onClick={()=>edit(null)}>{t('firstMeal')}</button></div>}
      {day.slots.map(group=><section className="panel meal" key={group.slot}>
        <header className="between"><div className="meal-heading"><span className="meal-icon"><Icon name="meal" size={18} /></span><h2>{t(group.slot)}</h2></div>
          <span className="meal-total">{macroEstimate(group.totals.carbs,lang,t('gram'))}</span></header>
        <ul>{group.entries.map(row=><Entry key={row.id} row={row} {...props} />)}</ul>
      </section>)}
      {!!pending.length && <details className="panel pending-card"><summary><Icon name="clock" size={18} />{t('pendingReview')}</summary><div className="actions compact">
        {pending.map(key=><button className="secondary" key={key} onClick={()=>setDate(key)}>{dateText(key,lang)}</button>)}
      </div></details>}
    </>}</Read>
  </>;
}
function Move({item,t,move,close}) {
  const [date,setDate] = useState(item.date);
  const [slot,setSlot] = useState(item.slot);
  return <form className="editor" onSubmit={e=>{e.preventDefault();move(item.id,date,slot,close);}}>
    <div className="fields"><label>{t('date')}<input type="date" value={date} required onChange={e=>setDate(e.target.value)} /></label>
      <Slot t={t} value={slot} onChange={setSlot} /></div>
    <div className="actions"><button>{t('move')}</button><button type="button" className="secondary" onClick={close}>{t('cancel')}</button></div>
  </form>;
}
function Plan(props) {
  const {date,t,lang,revision,reload,write,edit} = props;
  const state = useRead('get_plan',{start:date,end:shift(date,6)},revision);
  const [moving,setMoving] = useState(null);
  const [dragged,drag] = useState(null);
  const move = (id,date,slot,close) => write('plan_meals',{operation:{action:'move',id,date,slot}},close);
  return <>
    <div className="between section-top"><h1>{t('plan')}</h1><button className="secondary" onClick={()=>edit(null,true)}><Icon name="plus" size={17} /> {t('addPlan')}</button></div>
    <DayPicker {...props} week />
    <Read state={state} t={t} reload={reload}>{plan=><>
      {!!plan.items.length && <p className="muted">{t('drag')}</p>}
      {Array.from({length:7},(_,i)=>shift(date,i)).map(day=>{
        const items = plan.items.filter(row=>row.date===day);
        return <section className={'panel plan-day'+(dragged ? ' drop-target' : '')} key={day}
          onDragOver={e=>{if (dragged) e.preventDefault();}} onDrop={e=>{
            e.preventDefault();if (dragged && dragged.date!==day) move(dragged.id,day);drag(null);
          }}>
          <h2>{dateText(day,lang)}</h2>
          {items.length ? items.map(item=><div className="planned" key={item.id} draggable={moving !== item.id}
            onDragStart={e=>{e.dataTransfer.setData('text/plain',item.id);drag(item);}} onDragEnd={()=>drag(null)}>
            <strong>{item.display_name}</strong><div className="muted">{t(item.slot)} · {item.grams} {t('gram')}</div>
            {moving===item.id ? <Move item={item} t={t} move={move} close={()=>setMoving(null)} /> :
              <div className="actions compact"><button className="secondary" onClick={()=>setMoving(item.id)}>{t('move')}</button>
                <button className="plain" onClick={()=>write('plan_meals',{operation:{action:'remove',id:item.id}})}>{t('remove')}</button></div>}
          </div>) : <p className="muted">{t('emptyPlan')}</p>}
        </section>;
      })}
    </>}</Read>
  </>;
}
function Workout({template,date,t,write}) {
  const [sets,setSets] = useState({});
  const [notes,note] = useState('');
  const [started,setStarted] = useState('');
  const retry = useRef(null);
  const update = (exercise_id,set_no,key,field,value) => setSets(old=>({
    ...old,[key]:{...old[key],exercise_id,set_no,[field]:value==='' ? null : Number(value)},
  }));
  function submit(status) {
    const payload = {date,status,notes:notes||null,template_id:template.id,started_at:status==='done' ? timestamp(date,started) : null,
      sets:status==='done' ? Object.values(sets).filter(row=>row.reps!=null || row.seconds!=null) : []};
    const signature = JSON.stringify(payload);
    if (signature!==retry.current?.signature) retry.current={signature,key:crypto.randomUUID()};
    write('log_workout',{...payload,idempotency_key:retry.current.key},()=>{setSets({});note('');setStarted('');});
  }
  return <form onSubmit={e=>{e.preventDefault();submit('done');}}>
    <div className="totals workout-banner between"><div><h2>{t('workout')} {template.code}</h2><p>{template.exercises.length} {t('exerciseCount')}</p></div><span className="hero-icon"><Icon name="gym" size={27} /></span></div>
    {template.exercises.map(exercise=>{
      const {exercise_id:id,last_sets:last} = exercise;
      const timed = exercise.seconds_min!=null;
      const field = timed ? 'seconds':'reps';
      const target = timed ? [exercise.seconds_min,exercise.seconds_max] : [exercise.rep_min,exercise.rep_max];
      return <details className="panel exercise" key={id}>
        <summary><span className="meal-icon"><Icon name="gym" size={18} /></span><div><strong>{exercise.name}</strong>
          <small>{exercise.sets} × {target.join('–')} {t(timed?'sec':'reps')}{exercise.per_side?' · '+t('side'):''}</small></div>
          <Icon name="right" size={18} /></summary>
        {exercise.notes && <p>{exercise.notes}</p>}
        <p className="muted">{t('previous')} · {last.length ? last.map(row=>[
          row.weight_kg==null ? '' : row.weight_kg+' '+t('kg'),row.reps==null ? row.seconds+' '+t('sec') : row.reps+' '+t('reps'),
        ].filter(Boolean).join(' × ')).join(', ') : t('noSets')}</p>
        {Array.from({length:exercise.sets},(_,i)=>i+1).map(number=>{
          const key = id+':'+number;
          const set = sets[key] ?? {};
          return <div className="fields set" key={number}><span>{t('set')} {number}</span>
            <label>{t('weight')} ({t('kg')})<input type="number" min="0" max="2000" step="any" value={set.weight_kg ?? ''}
              onChange={e=>update(id,number,key,'weight_kg',e.target.value)} /></label>
            <label>{t(field)}<input type="number" min="1" max={timed?'86400':'1000'} required={set.weight_kg!=null}
              value={set[field] ?? ''} onChange={e=>update(id,number,key,field,e.target.value)} /></label>
          </div>;
        })}
      </details>;
    })}
    <div className="panel editor">
      <label>{t('workoutStart')}<input type="time" value={started} onChange={e=>setStarted(e.target.value)} /></label>
      <label>{t('note')}<textarea value={notes} maxLength="4000" onChange={e=>note(e.target.value)} /></label>
      <div className="actions"><button>{t('finish')}</button><button type="button" className="secondary" onClick={()=>submit('skipped')}>{t('skip')}</button></div></div>
  </form>;
}
function Gym(props) {
  const {date,t,revision,reload} = props;
  const state = useRead('get_next_workout',{},revision);
  return <><div className="section-top"><h1>{t('gym')}</h1></div><DayPicker {...props} />
    <Read state={state} t={t} reload={reload}>{data=>data.template
      ? <Workout {...props} key={date+data.template.id} template={data.template} /> : <p className="panel">{t('noWorkout')}</p>}</Read></>;
}
function Glucose(props) {
  const {date,t,revision,reload} = props;
  const state = useRead('get_day',{date},revision);
  return <><div className="section-top"><h1>{t('glucose')}</h1></div><DayPicker {...props} />
    <Read state={state} t={t} reload={reload}>{day=><GlucosePanel {...props} day={day} useRead={useRead} timestamp={timestamp} />}</Read></>;
}
function Settings({lang,setLang,t,write}) {
  const iphone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  return <>
    <div className="section-top"><h1>{t('settings')}</h1></div>
    <section className="panel settings-card">
      <h2>{t('language')}</h2>
      <div className="language-pick">{[['en','English'],['uk','Українська']].map(([id,name])=>
        <button key={id} lang={id} aria-pressed={lang===id} onClick={()=>setLang(id)}>{name}</button>)}</div>
    </section>
    <section className="panel settings-card">
      <h2>{t('downloads')}</h2>
      <a href={base+'/api/export?format=json'}><Icon name="download" size={20} />{t('export')} JSON</a>
      <a href={base+'/api/export?format=csv'}><Icon name="download" size={20} />{t('export')} CSV</a>
      {!native && !iphone && <a href={base+'/download/android'}><Icon name="download" size={20} />{t('installAndroid')}</a>}
      {!native && iphone && <details><summary>{t('installIphone')}</summary><p>{t('iphoneSteps')}</p></details>}
    </section>
    <section className="panel settings-card">
      <button className="row-button" onClick={()=>{
        if (window.confirm(t('undoConfirm'))) write('undo_last',{idempotency_key:crypto.randomUUID()});
      }}><Icon name="undo" size={20} />{t('undo')}</button>
      <form method="post" action={base+'/logout'}><button className="row-button"><Icon name="lock" size={20} />{t('logout')}</button></form>
    </section>
  </>;
}
function currentTab() {
  const hash = window.location.hash.slice(1);
  return [...tabs,'settings'].includes(hash) ? hash : window.location.search.includes('dexcom=') ? 'glucose' : 'diary';
}
function App() {
  const ai = useMealAi(base);
  const [lang,setLang] = useState(()=>localStorage.getItem('fuel-language')==='uk'?'uk':'en');
  const [tab,setTab] = useState(currentTab);
  const [date,setDate] = useState(dateNow);
  const [revision,rev] = useState(0);
  const [message,notify] = useState(null);
  const [busy,setBusy] = useState(false);
  const [editor,setEditor] = useState(null);
  const lock = useRef(false);
  const t = key => labels[key]?.[lang==='uk'?1:0] ?? key;
  const reload = () => rev(value=>value+1);
  useEffect(()=>{localStorage.setItem('fuel-language',lang);document.documentElement.lang=lang;},[lang]);
  useEffect(()=>{
    const update = () => {setTab(currentTab());setEditor(null);};
    const checkPage = event => {if (event.persisted) window.location.reload();};
    window.addEventListener('popstate',update);
    window.addEventListener('pageshow',checkPage);
    return ()=>{window.removeEventListener('popstate',update);window.removeEventListener('pageshow',checkPage);};
  },[]);
  useEffect(()=>{
    if (!message || message.error) return;
    const timer = setTimeout(()=>notify(null),3000);
    return ()=>clearTimeout(timer);
  },[message]);
  async function write(tool,payload,done) {
    if (lock.current) return;
    lock.current=true;setBusy(true);notify(null);
    try {
      const result = await api(tool,payload);
      reload();done?.();
      notify({key:result.undone === false ? 'nothingToUndo' : result.duplicate_warnings?.length ? 'duplicate' : 'saved'});
    } catch (error) {
      notify({key:error.status===401?'unauthorized':'failed',error:true});
    } finally {lock.current=false;setBusy(false);}
  }
  const edit = (entry,plan=false) => {notify(null);setEditor({entry,plan});};
  function selectTab(key) {
    if (tab===key) return;
    window.history.pushState(null,'','#'+key);
    setTab(key);notify(null);setEditor(null);window.scrollTo({top:0});
  }
  const page = {diary:Diary,plan:Plan,gym:Gym,glucose:Glucose,settings:Settings}[tab];
  const shared = {date,setDate,lang,setLang,t,revision,reload,write,edit,ai};
  return <>
    <header className="masthead"><div className="shell between">
      <button className="brand" onClick={()=>selectTab('diary')}><img src={base+'/icons/fuel-192.png'} width="34" height="34" alt="" /> Fuel</button>
      <button className="icon settings-button" aria-label={t('settings')} aria-current={tab==='settings'?'page':undefined} onClick={()=>selectTab('settings')}><Icon name="settings" /></button>
    </div></header>
    <main className="shell" aria-busy={busy}>
      {React.createElement(page,{key:date,...shared})}
    </main>
    {editor && <Sheet title={t(editor.entry?'edit':editor.plan?'addPlan':'add')} t={t} close={()=>setEditor(null)}>
      {editor.entry || editor.plan || editor.manual
        ? <FoodForm {...shared} {...editor} close={()=>setEditor(null)} busy={busy} message={message} />
        : <PhotoLog {...shared} base={base} Slot={Slot} dateNow={dateNow} now={()=>timeText(new Date())}
          timestamp={timestamp} close={()=>setEditor(null)} busy={busy} message={message}
          useCatalog={()=>setEditor(current=>({...current,manual:true}))} />}
    </Sheet>}
    {message && !editor && <div className={'toast'+(message.error?' error':'')} role={message.error?'alert':'status'}>{t(message.key)}
      {message.key==='unauthorized' && <> <a href={base+'/unlock'}>{t('login')}</a></>}</div>}
    <nav className="bottom-bar" aria-label="Fuel"><div className="shell nav-inner">
      {['diary','plan','add','gym','glucose'].map(key=>key==='add'
        ? <button key={key} className="quick-add" aria-label={t('quickAdd')} onClick={()=>edit(null,tab==='plan')}><Icon name="plus" size={28} /></button>
        : <button key={key} aria-current={tab===key?'page':undefined} onClick={()=>selectTab(key)}>
          <span><Icon name={key} /></span>{t(key==='diary'?'today':key)}
        </button>)}
    </div></nav>
  </>;
}

function NativeBoot() {
  const [state,setState] = useState('loading');
  const [retry,refresh] = useState(0);
  const uk = navigator.language.startsWith('uk');
  useEffect(()=>{
    const controller = new AbortController();
    fetch(base+'/api/session',{signal:controller.signal,cache:'no-store'}).then(response=>{
      if (response.status===401) window.location.replace(base+'/unlock');
      else setState(response.ok?'open':'offline');
    }).catch(error=>{if (error.name!=='AbortError') setState('offline');});
    return ()=>controller.abort();
  },[retry]);
  if (state==='open') return <App />;
  return <main className="launch-screen"><img src={base+'/icons/fuel-192.png'} width="64" height="64" alt="Fuel" />
    {state==='offline' ? <><p role="alert">{labels.offline[Number(uk)]}</p>
      <button onClick={()=>{setState('loading');refresh(value=>value+1);}}>{labels.retry[Number(uk)]}</button></>
      : <p role="status">{labels.loading[Number(uk)]}</p>}
  </main>;
}

createRoot(document.getElementById('root')).render(native ? <NativeBoot /> : <App />);
if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register(base+'/sw.js').catch(()=>{});
