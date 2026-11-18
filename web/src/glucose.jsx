import React, {useEffect, useState} from 'react';

export const glucoseLabels = {
  glucose:['Glucose','Глюкоза'], glucoseEmpty:['No recorded readings for this date.','За цю дату немає показників.'],
  readings:['readings','показників'], coverage:['coverage','покриття'], average:['Average','Середнє'], response:['Meal response','Реакція на їжу'],
  before:['Baseline','Початковий рівень'], peak:['Observed peak','Зафіксований пік'], twoHours:['At 2 h','Через 2 год'],
  threeHours:['At 3 h','Через 3 год'], after:['Hours after meal','Години після їжі'], graph:['Recorded glucose chart','Графік виміряної глюкози'],
  recorded:['Recorded CGM data. Food, insulin and other factors can affect the curve.','Записані дані CGM. На криву можуть впливати їжа, інсулін та інші чинники.'],
  overlapping_meal:['Overlapping meals','Прийоми їжі перетинаються'], workout_within_two_hours:['Workout within two hours','Тренування в межах двох годин'],
  workout_time_unknown:['Workout time unknown','Час тренування невідомий'], data_gaps:['Data gaps','Прогалини в даних'], missing_baseline:['Insufficient pre-meal readings','Недостатньо вимірювань перед їжею'],
  clarity:['Dexcom Clarity CSV','CSV з Dexcom Clarity'], csvZone:['Time zone in the CSV','Часовий пояс у CSV'], csvFile:['Clarity file','Файл Clarity'],
  upload:['Import CSV','Імпортувати CSV'], imported:['Readings imported','Імпортовано показників'], repeated:['Duplicates','Дублікати'], unreadable:['Unreadable rows','Непридатні рядки'],
  dexcom:['Dexcom connection','Підключення Dexcom'], connect:['Connect Dexcom','Підключити Dexcom'], linked:['Connected','Підключено'],
  dexcomFailed:['Dexcom connection failed.','Не вдалося підключити Dexcom.'], productionPending:['Dexcom API credentials are required.','Потрібні облікові дані Dexcom API.'],
  delete:['Delete glucose data','Видалити дані глюкози'], deletePrompt:['Delete the saved personal glucose readings and disconnect Dexcom? Older server backups expire on schedule.','Видалити збережені особисті показники глюкози та від’єднати Dexcom? Старі резервні копії видаляються за розкладом.'],
  workoutStart:['Workout start (Kyiv)','Початок тренування (Київ)'],
};

const base = '/fuel-private';
const nextDay = (date) => new Date(Date.parse(date)+86400000).toISOString().slice(0,10);
const fmtTime = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit'});
const center = (low,high) => (low+high)/2;
const unitValue = (value,unit) => value == null ? '—' : value+' '+unit;

function glucosePoint(index, width, start, end) {
  return width * Math.max(0,Math.min(1,(index-start)/(end-start)));
}
function Chart({ rows, start, end, unit, markers = [], onSelect, t, relative = false }) {
  const width = 328;
  const height = 112;
  const pad = 6;
  const values = rows.map(row=>row.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (time) => 45 + glucosePoint(Date.parse(time),width,start,end);
  const y = (value) => pad + (high===low ? height/2 : height*(high-value)/(high-low));
  const trace = rows.map((row,i) => (i===0 || Date.parse(row.ts)-Date.parse(rows[i-1].ts)>10*60000 ? 'M' : 'L') + x(row.ts) + ',' + y(row.value)).join(' ');
  const ticks = relative ? [0,1,2,3,4,5].map(hour=>start+hour*3600000) : [0,1,2,3,4].map(i=>start+((end-start)/4)*i);
  return <div className="chart">
    <svg viewBox="0 0 385 147" role="img" aria-label={t('graph')}>
      <text className="chart-unit" x="0" y="14">{unit}</text>
      {[high,center(low,high),low].map((value,index)=><g key={index}>
        <path d={'M45 '+y(value)+'H373'} className="chart-grid" />
        <text x="0" y={Math.max(29,y(value)+4)}>{Number(value.toFixed(1))}</text>
      </g>)}
      <path className="chart-trace" d={trace} />
      {rows.length===1 && <circle className="chart-sample" cx={x(rows[0].ts)} cy={y(rows[0].value)} r="3" />}
      {markers.filter(row=>Date.parse(row.eaten_at)>=start && Date.parse(row.eaten_at)<end).map(row=>{
        const at=x(row.eaten_at);
        return <path className="chart-marker" key={row.id} d={'M'+at+' 6V118'} />
      })}
      {ticks.map((time,index)=><text key={time} textAnchor={index===0?'start':index===ticks.length-1?'end':'middle'}
        x={46+glucosePoint(time,width,start,end)} y="140">{relative ? String(index) : fmtTime.format(new Date(time))}</text>)}
    </svg>
    {!!markers.length && <div className="actions compact">{markers.map(row=><button className="secondary" key={row.id}
      onClick={()=>onSelect(row.id)}>{fmtTime.format(new Date(row.eaten_at))} · {row.display_name ?? row.free_text}</button>)}</div>}
  </div>;
}

export function GlucosePanel({ day, date, revision, t, useRead, reload, write, timestamp }) {
  const state = useRead('get_glucose',{start:date,end:date,include_points:true},revision);
  const [selected,select] = useState(null);
  const [status,setStatus] = useState(null);
  const [notice,setNotice] = useState(null);
  const [busy,setBusy] = useState(false);
  const [timezone,setTimezone] = useState('Europe/Kyiv');
  useEffect(()=>{
    const controller = new AbortController();
    fetch(base+'/api/dexcom/status',{signal:controller.signal}).then(response=>response.ok ? response.json() : null)
      .then(setStatus).catch(()=>{});
    return ()=>controller.abort();
  },[revision]);

  async function importFile(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get('file');
    if (!file?.size || file.size > 5000000) {setNotice({error:t('failed')});return;}
    setBusy(true);
    try {
      const response = await fetch(base+'/api/glucose/import?zone='+encodeURIComponent(timezone), {
        method:'POST',headers:{'Content-Type':'text/csv'},body:file,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('failed'));
      form.reset();
      setNotice(result);
      reload();
    } catch (error) {
      setNotice({error: error instanceof SyntaxError ? t('failed') : error.message });
    } finally {setBusy(false);}
  }
  const points = state.data?.points ?? [];
  const markers = day.slots.flatMap(group=>group.entries).filter(row=>row.eaten_at && ['eaten','partially_eaten'].includes(row.status));
  const start = Date.parse(timestamp(date,'00:00'));
  const end = Date.parse(timestamp(nextDay(date),'00:00'));
  const callbackStatus = new URLSearchParams(window.location.search).get('dexcom');
  return <section className="panel glucose">
    <h2>{t('glucose')}</h2>
    {state.error && <p role="alert">{t('failed')}</p>}
    {state.data && !points.length && <p className="muted">{t('glucoseEmpty')}</p>}
    {!!points.length && <>
      <p className="muted">{t('average')} {unitValue(state.data.summary.average,state.data.unit)} · {state.data.summary.n} {t('readings')} · {state.data.summary.coverage_pct}% {t('coverage')}</p>
      <Chart rows={points} unit={state.data.unit} start={start} end={end} markers={markers} onSelect={select} t={t} />
      {selected && <Response key={selected} selected={selected} useRead={useRead} revision={revision} t={t} close={()=>select(null)} />}
    </>}
    <details>
      <summary>{t('dexcom')}</summary>
      {callbackStatus==='failed' && <p role="alert">{t('dexcomFailed')}</p>}
      {status?.region ? <form method="post" action={base+'/dexcom/connect'} className="actions">
        {status.connected && <span>{t('linked')}{status.region==='sandbox'?' · Sandbox':''}</span>}
        <button className="secondary">{t('connect')}</button>
      </form> : <p className="muted">{t('productionPending')}</p>}
      <form className="editor clarity" onSubmit={importFile}>
        <h3>{t('clarity')}</h3>
        <label>{t('csvFile')}<input type="file" name="file" accept=".csv,text/csv" required /></label>
        <label>{t('csvZone')}<input value={timezone} onChange={e=>setTimezone(e.target.value)} required /></label>
        <div><button disabled={busy}>{t('upload')}</button></div>
      </form>
      {notice && <p className="muted" role={notice.error ? 'alert' : 'status'}>
        {notice.error ?? [t('imported')+' '+notice.inserted,t('repeated')+' '+notice.duplicates,t('unreadable')+' '+notice.unreadable].join(' · ')}
      </p>}
      <button className="plain danger" onClick={()=>{
        if(window.confirm(t('deletePrompt'))) write('glucose/delete',{confirm:true},()=>select(null));
      }}>{t('delete')}</button>
    </details>
  </section>;
}
function Response({selected,useRead,revision,t,close}) {
  const state = useRead('get_meal_response',{entry_id:selected},revision);
  return <section className="meal-response">
    <div className="between"><h3>{t('response')}</h3><button className="plain" onClick={close}>{t('cancel')}</button></div>
    {state.error && <p role="alert">{t('failed')}</p>}
    {!state.error && !state.data && <p role="status">{t('loading')}</p>}
    {state.data && <MealResponse data={state.data} t={t} />}
  </section>;
}
function MealResponse({data,t}) {
  const start=Date.parse(data.start_ts);
  return <>
    <p>{data.items.map(row=>row.name).join(', ')}</p>
    <dl>{[['before','baseline'],['peak','peak'],['twoHours','value_at_2h'],['threeHours','value_at_3h']]
      .map(([label,key])=><div key={key}><dt>{t(label)}</dt><dd>{unitValue(data[key],data.unit)}</dd></div>)}</dl>
    {!!data.curve.length && <Chart unit={data.unit} rows={data.curve} start={start} end={start+5*3600000} relative t={t} />}
    <p className="muted">{data.n} {t('readings')} · {data.coverage_pct}% {t('coverage')}</p>
    {!!data.warnings.length && <p className="muted">{data.warnings.map(flag=>t(flag)).join(' · ')}</p>}
    <p className="muted">{t('recorded')}</p>
  </>;
}
