import React, { useEffect, useState } from 'react';

export const mealAiLabels = {
  mealAi:['Meal AI','ШІ для оцінки їжі'], aiProvider:['Provider','Провайдер'], aiModel:['Model','Модель'], aiEffort:['Effort','Рівень міркування'],
  local:['On-server AI','ШІ на сервері'], openai:['ChatGPT via Codex','ChatGPT через Codex'],
  standard:['Standard','Стандартний'], detailed:['Detailed','Детальний'], low:['Low','Низький'], medium:['Medium','Середній'],
  high:['High','Високий'], xhigh:['Extra high','Дуже високий'], max:['Maximum','Максимальний'], ultra:['Ultra','Ультра'],
  aiSend:['Uses your ChatGPT allowance and sends the photo and note to OpenAI.','Використовує ліміт ChatGPT і надсилає фото та примітку до OpenAI.'],
  aiDisconnected:['ChatGPT needs a one-time sign-in.','Для ChatGPT потрібен одноразовий вхід.'],
  aiLimit:['Your included ChatGPT allowance is exhausted.','Вичерпано включений ліміт ChatGPT.'],
  aiCredits:['ChatGPT is paused because Fuel can’t confirm subscription-only usage.','ChatGPT призупинено, бо Fuel не може підтвердити використання лише підписки.'],
  aiOffline:['ChatGPT is temporarily unavailable.','ChatGPT тимчасово недоступний.'],
  estimateOnServer:['Estimate on server','Оцінити на сервері'],
};

export const subscriptionMessages = { disconnected:'aiDisconnected', limit:'aiLimit', credits:'aiCredits', offline:'aiOffline' };
const storageKey = 'fuel-automatic-meal-ai';
const fallback = {
  default: {provider:'local',model:'qwen3.5-0.8b',effort:'standard'},
  providers: [{id:'local',connected:true,models:[{id:'qwen3.5-0.8b',label:'Qwen3.5 0.8B',efforts:['standard','detailed']}]}],
};

export function useMealAi(base) {
  const [options,setOptions] = useState(fallback);
  const [saved,setSaved] = useState(()=>{
    try { return JSON.parse(localStorage.getItem(storageKey)); }
    catch { return null; }
  });
  useEffect(()=>{
    const controller = new AbortController();
    function load() {
      fetch(base+'/api/meal-ai/automation',{signal:controller.signal}).then(response=>{
        if (!response.ok) throw new Error('Meal AI not available');
        return response.json();
      }).then(setOptions).catch(()=>{});
    }
    load();
    window.addEventListener('focus',load);
    return ()=>{controller.abort();window.removeEventListener('focus',load);};
  },[base]);
  const provider = options.providers.find(option=>option.id===saved?.provider) ?? options.providers[0];
  const model = provider.models.find(option=>option.id===saved?.model) ?? provider.models[0];
  const effort = model?.efforts.includes(saved?.effort) ? saved.effort : model?.efforts[0];
  const selection = {provider:provider.id,model:model?.id,effort};
  function choose(next) {
    setSaved(next);
    localStorage.setItem(storageKey,JSON.stringify(next));
  }
  return {options,provider,model,selection,choose};
}

export function MealAiPicker({ai,t,disabled,onChange}) {
  const {options,provider,model,selection,choose} = ai;
  function update(next) {
    choose(next);
    onChange();
  }
  return <>
    <details className="extra-fields meal-ai-picker">
      <summary>{t('mealAi')}<small>{t(provider.id)}{selection.effort?' · '+t(selection.effort):''}</small></summary>
      <div className="ai-fields">
        {options.providers.length>1 && <label>{t('aiProvider')}<select value={provider.id} disabled={disabled}
          onChange={event=>update({provider:event.target.value})}>
          {options.providers.map(option=><option key={option.id} value={option.id}>{t(option.id)}</option>)}
        </select></label>}
        {model && <div className="fields">
          <label>{t('aiModel')}<select value={model.id} disabled={disabled || provider.models.length===1}
            onChange={event=>update({provider:provider.id,model:event.target.value,effort:selection.effort})}>
            {provider.models.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
          </select></label>
          <label>{t('aiEffort')}<select value={selection.effort} disabled={disabled}
            onChange={event=>update({...selection,effort:event.target.value})}>
            {model.efforts.map(option=><option key={option} value={option}>{t(option)}</option>)}
          </select></label>
        </div>}
      </div>
    </details>
    {provider.id==='openai' && <p className="ai-disclosure">{t(provider.connected?'aiSend':subscriptionMessages[provider.status] ?? 'aiOffline')}</p>}
  </>;
}
