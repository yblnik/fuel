import React, { useEffect, useState } from 'react';

export const mealAiLabels = {
  mealAi:['Meal AI','ШІ для оцінки їжі'], aiProvider:['Provider','Провайдер'], aiModel:['Model','Модель'],
  aiEffort:['Effort','Рівень міркування'],
  local:['On-server AI','ШІ на сервері'], openai:['ChatGPT (OpenAI)','ChatGPT (OpenAI)'], anthropic:['Claude (Anthropic)','Claude (Anthropic)'],
  standard:['Standard','Стандартний'], none:['None','Без міркування'], low:['Low','Низький'], medium:['Medium','Середній'],
  high:['High','Високий'], xhigh:['Extra high','Дуже високий'], max:['Maximum','Максимальний'],
  aiNone:['Add an API key to use this provider.','Додайте ключ API, щоб використовувати цей сервіс.'],
  aiSendOpenai:['Estimate sends this photo and note to OpenAI.','Фото й примітка буде надіслано до OpenAI для оцінки.'],
  aiSendClaude:['Estimate sends this photo and note to Anthropic.','Фото й примітка буде надіслано до Anthropic для оцінки.'],
  aiApiKey:['API key','Ключ API'], aiGetKey:['Get an API key','Отримати ключ API'],
  aiSaveKey:['Save key','Зберегти ключ'], aiRemoveKey:['Remove key','Видалити ключ'],
  aiKeySaved:['Key saved','Ключ збережено'], aiKeyMissing:['No key saved','Ключ не збережено'],
  aiKeyError:['Couldn’t update the API key. Check it and try again.','Не вдалося оновити ключ API. Перевірте його й повторіть спробу.'],
  aiKeyRejected:['The provider rejected the key or access to this model. Check the key in Settings.','Сервіс відхилив ключ або доступ до моделі. Перевірте ключ у налаштуваннях.'],
  aiRateLimited:['The provider reached its rate or usage limit. Try again or change providers.','Досягнуто ліміту сервісу. Спробуйте ще раз або змініть провайдера.'],
  aiFailed:['The provider couldn’t finish the estimate. Try again or change models.','Сервіс не завершив оцінку. Спробуйте ще раз або змініть модель.'],
  aiUnavailable:['Cloud AI setup is temporarily unavailable.','Налаштування хмарного ШІ тимчасово недоступне.'],
};
const storageKey = 'fuel-meal-ai';
const fallback = {
  default: {provider:'local',model:'qwen3.5-0.8b',effort:'standard'},
  providers: [{id:'local',connected:true,models:[{id:'qwen3.5-0.8b',label:'Qwen3.5 0.8B',efforts:['standard']}]}],
  enabled: false,
};
const keyPages = {
  openai:'https://platform.openai.com/api-keys',
  anthropic:'https://platform.claude.com/settings/keys',
};
const preferredEffort = model => model.efforts.includes('low') ? 'low' : model.efforts[0];

export function useMealAi(base) {
  const [options,setOptions] = useState(null);
  const [failed,setFailed] = useState(false);
  const [saved,setSaved] = useState(()=>{
    try { return JSON.parse(localStorage.getItem(storageKey)); }
    catch { return null; }
  });
  useEffect(()=>{
    const controller = new AbortController();
    fetch(base+'/api/meal-ai',{signal:controller.signal}).then(response=>{
      if (!response.ok) throw new Error();
      return response.json();
    }).then(setOptions).catch(()=>{
      if (!controller.signal.aborted) setFailed(true);
    });
    return ()=>controller.abort();
  },[base]);

  const config = options ?? fallback;
  const provider = config.providers.find(option=>option.id===saved?.provider);
  const model = provider?.models.find(option=>option.id===saved?.model);
  const selection = model?.efforts.includes(saved.effort) ? saved : config.default;
  function choose(next) {
    setSaved(next);
    localStorage.setItem(storageKey,JSON.stringify(next));
  }
  async function updateKey(provider,key) {
    const response = await fetch(base+'/api/meal-ai/key',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider,key}),
    });
    if (!response.ok) throw new Error();
    const updated = await response.json();
    setOptions(current=>current ? {
      ...current, providers:current.providers.map(option=>option.id===provider
        ? updated.providers.find(next=>next.id===provider) : option),
    } : updated);
  }
  return {config,selection,choose,updateKey,loading:!options && !failed};
}

function AiKey({id,ai,t,disabled=false}) {
  const [key,setKey] = useState('');
  const [working,setWorking] = useState(false);
  const [error,setError] = useState(false);
  const connected = ai.config.providers.find(option=>option.id===id).connected;
  async function submit(value) {
    setWorking(true);setError(false);
    try { await ai.updateKey(id,value);setKey(''); }
    catch { setError(true); }
    finally { setWorking(false); }
  }
  return <div className="ai-key">
    <p role="status">{t(connected?'aiKeySaved':'aiKeyMissing')}</p>
    {connected ? <button type="button" className="secondary"
      disabled={disabled || working} onClick={()=>submit(null)}>{t('aiRemoveKey')}</button>
      : <>
        <label>{t('aiApiKey')}
          <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
            maxLength={512} disabled={disabled || working || !ai.config.enabled} value={key}
            onChange={event=>setKey(event.target.value)} onKeyDown={event=>{if (event.key==='Enter') event.preventDefault();}} />
        </label>
        <div className="ai-key-actions">
          <button type="button" className="secondary" disabled={disabled || working || !ai.config.enabled || key.trim().length<20}
            onClick={()=>submit(key.trim())}>{t('aiSaveKey')}</button>
          <a href={keyPages[id]} target="_blank" rel="noopener noreferrer">{t('aiGetKey')}</a>
        </div>
      </>}
    {error && <p className="form-error" role="alert">{t('aiKeyError')}</p>}
  </div>;
}

export function MealAiSettings({ai,t}) {
  return <section className="panel meal-ai-settings">
    <h2>{t('mealAi')}</h2>
    {ai.loading ? <span className="loader" role="status" aria-label={t('mealAi')} />
      : !ai.config.enabled && <p>{t('aiUnavailable')}</p>}
    {ai.config.providers.filter(option=>option.id!=='local').map(option=>
      <details className="extra-fields" key={option.id}><summary>{t(option.id)}</summary>
        <AiKey id={option.id} ai={ai} t={t} />
      </details>)}
  </section>;
}

export function MealAiPicker({ai,t,disabled}) {
  const {config,selection,choose} = ai;
  const provider = config.providers.find(option=>option.id===selection.provider);
  const model = provider.models.find(option=>option.id===selection.model);
  return <>
    <details className="extra-fields meal-ai-picker">
      <summary>{t('mealAi')}<small>{t(provider.id)} · {model.label} · {t(selection.effort)}</small></summary>
      <div className="ai-fields">
        <label>{t('aiProvider')}<select value={provider.id} disabled={disabled} onChange={event=>{
          const next = config.providers.find(option=>option.id===event.target.value);
          choose({provider:next.id,model:next.models[0].id,effort:preferredEffort(next.models[0])});
        }}>{config.providers.map(option=><option key={option.id} value={option.id}>{t(option.id)}</option>)}</select></label>
        <div className="fields">
          <label>{t('aiModel')}<select value={model.id} disabled={disabled} onChange={event=>{
            const next = provider.models.find(option=>option.id===event.target.value);
            const effort = next.efforts.includes(selection.effort) ? selection.effort : preferredEffort(next);
            choose({provider:provider.id,model:next.id,effort});
          }}>{provider.models.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <label>{t('aiEffort')}<select value={selection.effort} disabled={disabled}
            onChange={event=>choose({...selection,effort:event.target.value})}>
            {model.efforts.map(effort=><option key={effort} value={effort}>{t(effort)}</option>)}</select></label>
        </div>
        {provider.id!=='local' && !provider.connected && <AiKey key={provider.id} id={provider.id} ai={ai} t={t} disabled={disabled} />}
      </div>
    </details>
    {provider.id!=='local' && <p className="ai-disclosure">{t(!provider.connected?'aiNone'
      : provider.id==='openai'?'aiSendOpenai':'aiSendClaude')}</p>}
  </>;
}
