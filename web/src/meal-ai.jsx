import React, { useState } from 'react';

export const mealAiLabels = {
  mealAi:['Meal AI','ШІ для оцінки їжі'], chatProvider:['Provider','Провайдер'],
  local:['On-server AI','ШІ на сервері'], openai:['ChatGPT','ChatGPT'], anthropic:['Claude','Claude'],
  chatControls:['Use your subscription. Choose the model and effort in the chat.','Використайте свою підписку й оберіть модель та рівень міркування у чаті.'],
  shareMeal:['Share photo and prompt','Поділитися фото й запитом'],
  copyPrompt:['Copy prompt','Скопіювати запит'], promptCopied:['Prompt copied','Запит скопійовано'],
  showPrompt:['View prompt','Переглянути запит'],
  openOpenai:['Open ChatGPT','Відкрити ChatGPT'], openAnthropic:['Open Claude','Відкрити Claude'],
  chatInstructions:['Send the prompt with your photo, then copy the JSON reply back here.','Надішліть запит із фото, а потім скопіюйте сюди відповідь у форматі JSON.'],
  chatResult:['Paste the JSON reply','Вставте відповідь у форматі JSON'],
  reviewChat:['Review estimate','Переглянути оцінку'],
  chatInvalid:['Copy the entire JSON block from the chat and paste it here.','Скопіюйте весь блок JSON із чату та вставте його сюди.'],
  shareFailed:['Couldn’t share the photo. Copy the prompt and attach the photo in the chat.','Не вдалося поділитися фото. Скопіюйте запит і прикріпіть фото в чаті.'],
  saveChatPhoto:['Save photo for chat','Зберегти фото для чату'],
};

const chats = {
  openai: { url:'https://chatgpt.com/', open:'openOpenai' },
  anthropic: { url:'https://claude.ai/new', open:'openAnthropic' },
};
const storageKey = 'fuel-meal-ai';
let nativePort;
if (document.documentElement.hasAttribute('data-native')) {
  window.addEventListener('message',event=>{
    if (event.data==='fuel-meal-share' && event.ports.length===1) nativePort = event.ports[0];
  });
}

export function useMealAi() {
  const [provider,setProvider] = useState(()=>{
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      return Object.hasOwn(chats,saved?.provider) ? saved.provider : 'local';
    } catch { return 'local'; }
  });
  return {
    provider,
    choose(next) {
      setProvider(next);
      localStorage.setItem(storageKey,JSON.stringify({provider:next}));
    },
  };
}

export function MealAiPicker({ai,t,disabled,onChange}) {
  return <details className="extra-fields meal-ai-picker">
    <summary>{t('mealAi')}<small>{t(ai.provider)}</small></summary>
    <label className="ai-fields">{t('chatProvider')}
      <select value={ai.provider} disabled={disabled} onChange={event=>{
        ai.choose(event.target.value);
        onChange();
      }}>{['local',...Object.keys(chats)].map(id=><option value={id} key={id}>{t(id)}</option>)}</select>
    </label>
  </details>;
}

function photoData(photo) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(photo);
  });
}

export function ChatHandoff({provider,t,note,photo,preview,result,setResult,waiting}) {
  const [copied,setCopied] = useState('');
  const [showPrompt,setShowPrompt] = useState(false);
  const [shareFailed,setShareFailed] = useState(false);
  const chat = chats[provider];
  const prompt = [
    'Estimate the meal I ate from the attached photo and/or my note. My note takes priority.',
    'Use short English food names and edible portion weights in grams. Keep stated weights and preparation details. Include up to six foods. Use null for an unknown weight and an empty items array if there is no meal information.',
    'Reply with exactly one JSON code block so I can copy it into Fuel. Use this shape and replace the example with the actual meal:',
    '{"items":[{"food":"cooked chicken","grams":120}]}',
    'My meal note: ' + (note.trim() || '(none)'),
  ].join('\n\n');
  const files = photo ? [new File([photo],'meal.jpg',{type:'image/jpeg'})] : [];
  const canShare = files.length > 0 && (nativePort || navigator.canShare?.({files}));
  const native = document.documentElement.hasAttribute('data-native');

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(prompt);
    } catch { setShowPrompt(true); }
  }

  async function share() {
    setShareFailed(false);
    try {
      if (nativePort) nativePort.postMessage(JSON.stringify({prompt,photo:await photoData(photo)}));
      else await navigator.share({files,text:prompt});
    } catch (error) {
      if (error.name!=='AbortError') setShareFailed(true);
    }
  }

  return <div className="chat-handoff">
    <p>{t('chatControls')}</p>
    <p>{t('chatInstructions')}</p>
    {canShare && <button type="button" className="secondary" disabled={waiting} onClick={share}>{t('shareMeal')}</button>}
    {shareFailed && <p className="form-error" role="alert">{t('shareFailed')}</p>}
    <div className="chat-actions">
      <button type="button" className="secondary" disabled={waiting} onClick={copy}>{t(copied===prompt?'promptCopied':'copyPrompt')}</button>
      <a href={chat.url} target={native?undefined:'_blank'} rel="noopener noreferrer">{t(chat.open)}</a>
      {preview && !native && <a href={preview} download="meal.jpg">{t('saveChatPhoto')}</a>}
    </div>
    {showPrompt && <label>{t('showPrompt')}<textarea readOnly value={prompt} onFocus={event=>event.target.select()} /></label>}
    <label>{t('chatResult')}
      <textarea maxLength={12000} value={result} disabled={waiting} placeholder='{"items":[…]}'
        onChange={event=>setResult(event.target.value)} />
    </label>
  </div>;
}
