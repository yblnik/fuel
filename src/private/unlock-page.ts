const copy = {
  en: {
    title: 'Unlock Fuel', label: 'Password', legacyLabel: 'Fuel access key', button: 'Unlock',
    wrong: 'That password didn’t match. Try again.', legacyWrong: 'That access key didn’t match. Try again.',
    wait: 'Too many attempts. Try again in a few minutes.',
  },
  uk: {
    title: 'Відкрити Fuel', label: 'Пароль', legacyLabel: 'Ключ доступу Fuel', button: 'Відкрити',
    wrong: 'Неправильний пароль. Спробуйте ще раз.', legacyWrong: 'Неправильний ключ доступу. Спробуйте ще раз.',
    wait: 'Забагато спроб. Повторіть через кілька хвилин.',
  },
};

export function unlockPage(path: string, acceptLanguage: string | undefined, usesPassword: boolean, status?: 401 | 429) {
  const lang = acceptLanguage?.toLowerCase().startsWith('uk') ? 'uk' : 'en';
  const words = copy[lang];
  const failure = status === 429 ? words.wait : usesPassword ? words.wrong : words.legacyWrong;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f4f6ef">
<link rel="manifest" href="${path}/manifest.webmanifest">
<link rel="apple-touch-icon" href="${path}/icons/fuel-192.png">
<link rel="stylesheet" href="${path}/login.css">
<title>${words.title}</title>
</head>
<body>
<main>
  <img class="mark" src="${path}/icons/fuel-192.png" width="56" height="56" alt="">
  <h1>${words.title}</h1>
  <form method="post" action="${path}/login">
    <label for="unlock-password">${usesPassword ? words.label : words.legacyLabel}</label>
    <input id="unlock-password" type="password" name="key" required autocomplete="current-password" autocapitalize="none" spellcheck="false"${usesPassword ? ' maxlength="6" minlength="6" inputmode="numeric" pattern="[0-9]{6}"' : ''}${status ? ' aria-invalid="true" aria-describedby="unlock-error"' : ''}>
    ${status ? `<p id="unlock-error" role="alert">${failure}</p>` : ''}
    <button>${words.button}</button>
  </form>
</main>
</body>
</html>`;
}
