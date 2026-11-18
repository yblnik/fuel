import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { GlucosePanel, glucoseLabels } from './glucose.jsx';

const base = '/fuel-private';
const timeZone = 'Europe/Kyiv';
const nutrients = ['carbs', 'protein', 'fat', 'kcal'];
const slots = ['breakfast','school_1','school_2','lunch','snack','dinner','dessert','other'];
const labels = {
  ...glucoseLabels,
  diary:['Diary','Щоденник'], plan:['Plan','План'], gym:['Gym','Зал'], today:['Today','Сьогодні'],
  date:['Date','Дата'], prev:['Previous day','Попередній день'], next:['Next day','Наступний день'],
  add:['Log food','Записати їжу'], addPlan:['Plan a meal','Запланувати прийом їжі'],
  save:['Save','Зберегти'], cancel:['Cancel','Скасувати'], edit:['Edit','Редагувати'], logout:['Sign out','Вийти'],
  retry:['Retry','Повторити'], loading:['Loading…','Завантаження…'], failed:['Could not save or load data.','Не вдалося зберегти або завантажити дані.'],
  saved:['Saved','Збережено'], duplicate:['Saved. Check the similar entry.','Збережено. Перевірте схожий запис.'],
  unauthorized:['Session expired.','Сеанс завершився.'], login:['Sign in','Увійти'],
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
};
const dateNow = () => new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const shift = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0,10);
const dateText = (date, lang) => new Intl.DateTimeFormat(lang,{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'}).format(new Date(date));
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
function macro(range, lang, unit = '') {
  if (range?.min == null) return '—';
  const n = new Intl.NumberFormat(lang,{maximumFractionDigits:1});
  return n.format(range.min) + (range.min === range.max ? '' : '–' + n.format(range.max)) + (unit ? ' ' + unit : '');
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
  if (state.error?.status === 401) return <p role="alert">{t('unauthorized')} <a href={base+'/'}>{t('login')}</a></p>;
  if (state.error) return <p role="alert">{t('failed')} <button className="plain" onClick={reload}>{t('retry')}</button></p>;
  return state.data ? children(state.data) : <p role="status">{t('loading')}</p>;
}
function DayPicker({date,setDate,t,lang}) {
  return <div className="dates">
    <button className="icon" aria-label={t('prev')} onClick={() => setDate(shift(date,-1))}>‹</button>
    <label><span>{date === dateNow() ? t('today') : dateText(date,lang)}</span><input type="date" value={date} aria-label={t('date')}
      onChange={e => {if (e.target.value) setDate(e.target.value);}} /></label>
    <button className="icon" aria-label={t('next')} onClick={() => setDate(shift(date,1))}>›</button>
  </div>;
}
function Slot({t,value,onChange}) {
  return <label>{t('meal')}<select value={value} onChange={e=>onChange(e.target.value)}>
    {slots.map(key=><option key={key} value={key}>{t(key)}</option>)}</select></label>;
}
function FoodForm({ entry,date,t,plan,close,write }) {
  const [name,setName] = useState(entry?.display_name ?? entry?.free_text ?? '');
  const [choice,choose] = useState(null);
  const [results,show] = useState([]);
  const [error,setError] = useState(false);
  const [grams,setGrams] = useState(entry?.effective_grams ?? '');
  const [slot,setSlot] = useState(entry?.slot ?? 'breakfast');
  const [status,setStatus] = useState(entry?.status ?? 'eaten');
  const [time,setTime] = useState(timeText(entry?.eaten_at ?? (!entry && date===dateNow() ? new Date() : null)));
  const [values,setValues] = useState({});
  const retry = useRef(null);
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
  function save(event) {
    event.preventDefault();
    if (plan && !choice) {setError(true);return;}
    const eaten_at = ['eaten','partially_eaten'].includes(status) ? timestamp(date,time) : null;
    const amount = grams === '' || (entry && Number(grams) === entry.effective_grams) ? {} : {grams:Number(grams)};
    if (entry) return write('correct_entry',{entry_id:entry.id,changes:{...amount,slot,status,eaten_at}},close);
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
  return <form className="panel editor" onSubmit={save}>
    <h2>{t(entry ? 'edit' : plan ? 'addPlan' : 'add')}</h2>
    {entry ? <strong>{name}</strong> : <>
      <label>{t('name')}<input value={name} placeholder={t('search')} maxLength="200" required
        onChange={e=>{setName(e.target.value);choose(null);show([]);setError(false);}} /></label>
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
    {manual && <fieldset><legend>{t('estimate')}</legend><div className="fields">{nutrients.map(key=><label key={key}>{t(key)}
      <input type="number" min="0" max="10000000" step="any" inputMode="decimal" value={values[key] ?? ''} onChange={e=>setValues({...values,[key]:e.target.value})} />
    </label>)}</div></fieldset>}
    <div className="actions"><button>{t('save')}</button><button type="button" className="secondary" onClick={close}>{t('cancel')}</button></div>
  </form>;
}
function Entry({ row,t,lang,date,write,edit }) {
  const [partial,setPartial] = useState(false);
  const resolve = (status,portion_fraction) => write('set_entry_status',{
    entry_id:row.id,status,portion_fraction,eaten_at:status !== 'skipped' && date === dateNow() ? new Date().toISOString() : undefined,
  },()=>setPartial(false));
  return <li className="entry">
    <div className="between"><div><strong>{row.display_name ?? row.free_text}</strong>
      <div className="muted">{row.effective_grams == null ? '' : row.effective_grams+' '+t('gram')+' · '}{t(row.status)}
        {row.eaten_at ? ' · '+timeText(row.eaten_at) : ''}</div></div>
      <div className="carbs"><strong>{macro(row.macros.carbs,lang,t('gram'))}</strong><small>{t('carbs')}</small></div></div>
    {row.note && <details><summary>{t('note')}</summary><p>{row.note}</p></details>}
    <div className="actions compact">
      {['pending','planned'].includes(row.status) && <>
        <button className="secondary" onClick={()=>resolve('eaten')}>{t('eaten')}</button>
        <button className="secondary" onClick={()=>resolve('skipped')}>{t('skipped')}</button>
        <button className="secondary" onClick={()=>setPartial(!partial)}>{t('partially_eaten')}</button></>}
      <button className="plain" onClick={()=>edit(row)}>{t('edit')}</button>
    </div>
    {partial && <form className="actions compact" onSubmit={e=>{
      e.preventDefault();resolve('partially_eaten',Number(new FormData(e.currentTarget).get('percent'))/100);
    }}><label>{t('percent')}<input name="percent" type="number" min="1" max="99" defaultValue="50" required /></label><button>{t('resolve')}</button></form>}
  </li>;
}
function Diary(props) {
  const {date,setDate,lang,t,revision,reload} = props;
  const state = useRead('get_day',{date},revision);
  const context = useRead('get_context',{},revision);
  const [editor,edit] = useState(null);
  const pending = [...new Set(context.data?.pending.map(item=>item.date) ?? [])].filter(day=>day!==date);
  return <>
    <div className="between section-top"><h1>{t('diary')}</h1><button onClick={()=>edit({})}>+ {t('add')}</button></div>
    <DayPicker {...props} />
    {editor && <FoodForm {...props} entry={editor.id ? editor : null} close={()=>edit(null)} />}
    <Read state={state} t={t} reload={reload}>{day=><>
      <section className="totals"><h2>{t('totals')}</h2><div className="totals-grid">{nutrients.map(key=><div key={key}>
        <span>{t(key)}</span><strong>{macro(day.totals[key],lang,t(key==='kcal'?'kcalUnit':'gram'))}</strong>
        {!!day.totals[key]?.known_subtotal && <small>{t('subtotal')} {macro(day.totals[key].known_subtotal,lang)}</small>}
      </div>)}</div></section>
      <GlucosePanel {...props} day={day} useRead={useRead} timestamp={timestamp} />
      {!!pending.length && <aside className="panel"><strong>{t('pendingReview')}</strong><div className="actions">
        {pending.map(key=><button className="secondary" key={key} onClick={()=>setDate(key)}>{dateText(key,lang)}</button>)}
      </div></aside>}
      {day.note && <p className="panel">{day.note}</p>}
      {!day.slots.length && <p className="panel muted">{t('empty')}</p>}
      {day.slots.map(group=><section className="panel meal" key={group.slot}>
        <header className="between"><h2>{t(group.slot)}</h2><span>{macro(group.totals.carbs,lang,t('gram'))} · {t('carbs')}</span></header>
        <ul>{group.entries.map(row=><Entry key={row.id} row={row} {...props} edit={item=>{edit(item);window.scrollTo({top:0});}} />)}</ul>
      </section>)}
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
  const {date,t,lang,revision,reload,write} = props;
  const state = useRead('get_plan',{start:date,end:shift(date,6)},revision);
  const [editor,edit] = useState(false);
  const [moving,setMoving] = useState(null);
  const [dragged,drag] = useState(null);
  const move = (id,date,slot,close) => write('plan_meals',{operation:{action:'move',id,date,slot}},close);
  return <>
    <div className="between section-top"><h1>{t('plan')}</h1><button onClick={()=>edit(true)}>+ {t('addPlan')}</button></div>
    <DayPicker {...props} />
    {editor && <FoodForm {...props} plan close={()=>edit(false)} />}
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
    <div className="panel between"><h2>{t('workout')} {template.code}</h2><span className="muted">{t('version')} {template.version}</span></div>
    {template.exercises.map(exercise=>{
      const {exercise_id:id,last_sets:last} = exercise;
      const timed = exercise.seconds_min!=null;
      const field = timed ? 'seconds':'reps';
      const target = timed ? [exercise.seconds_min,exercise.seconds_max] : [exercise.rep_min,exercise.rep_max];
      return <details className="panel exercise" key={id}>
        <summary><strong>{exercise.name}</strong><span>{exercise.sets} × {target.join('–')} {t(timed?'sec':'reps')}{exercise.per_side?' · '+t('side'):''}</span></summary>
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
function App() {
  const [lang,setLang] = useState(()=>localStorage.getItem('fuel-language')==='uk'?'uk':'en');
  const [tab,setTab] = useState('diary');
  const [date,setDate] = useState(dateNow);
  const [revision,rev] = useState(0);
  const [message,notify] = useState(null);
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const t = key => labels[key]?.[lang==='uk'?1:0] ?? key;
  const reload = () => rev(value=>value+1);
  useEffect(()=>{localStorage.setItem('fuel-language',lang);document.documentElement.lang=lang;},[lang]);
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
  const page = {diary:Diary,plan:Plan,gym:Gym}[tab];
  return <>
    <header className="masthead"><div className="shell between">
      <a href={base+'/'} className="brand">Fuel<span>.</span></a><div className="actions">
        <button className="language" onClick={()=>setLang(lang==='en'?'uk':'en')}>{lang==='en'?'UA':'EN'}</button>
        <form method="post" action={base+'/logout'}><button className="sign-out">{t('logout')}</button></form>
      </div></div></header>
    <main className="shell" aria-busy={busy}>
      {React.createElement(page,{key:date,date,setDate,lang,t,revision,reload,write})}
      {tab==='diary' && <footer className="actions panel">
        <button className="plain" onClick={()=>{
          if (window.confirm(t('undoConfirm'))) write('undo_last',{idempotency_key:crypto.randomUUID()});
        }}>{t('undo')}</button>
        <a href={base+'/api/export?format=json'}>{t('export')} JSON</a><a href={base+'/api/export?format=csv'}>CSV</a>
      </footer>}
    </main>
    {message && <div className={'toast'+(message.error?' error':'')} role={message.error?'alert':'status'}>{t(message.key)}
      {message.key==='unauthorized' && <> <a href={base+'/'}>{t('login')}</a></>}</div>}
    <nav aria-label={t('diary')}><div className="shell nav-inner">{['diary','plan','gym'].map(key=><button key={key}
      aria-current={tab===key?'page':undefined} onClick={()=>{setTab(key);notify(null);window.scrollTo({top:0});}}>{t(key)}</button>)}</div></nav>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
if ('serviceWorker' in navigator) navigator.serviceWorker.register(base+'/sw.js').catch(()=>{});
