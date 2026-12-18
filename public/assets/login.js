import { Grainient, Noise, ClickSpark, SpecularButton, BorderGlow, SplitText, DecryptedText, reduced } from './site/fx.js';

const form = document.getElementById('form');
const error = document.getElementById('error');
const submit = document.getElementById('submit');
const label = submit.querySelector('.label');

/* ---------- React Bits flair */
if (!reduced) {
  Grainient(document.getElementById('grain'), {
    colors: ['#0a0612', '#2a1060', '#7c4dff', '#ff5bd8', '#d4ff3a'], angle: 40, flow: 1.1, silk: 0.5, grainAmount: 0.1, speed: 1.1,
  });
} else document.getElementById('grain').classList.add('fx-fallback');
Noise({ opacity: 0.05 });
ClickSpark();
SpecularButton(submit);
BorderGlow(form, { colors: ['#d4ff3a', '#ff5bd8', '#3ee6ff'], glowColor: '75 100 62' });
// Until the real handler is attached (after the state check below), Enter must never fall back to a native GET submit
// that would put the password in the URL.
form.addEventListener('submit', (e) => e.preventDefault());

/* ---------- first run or sign in? Decide BEFORE the text effects run: SplitText and DecryptedText capture the text
   they are given and keep re-drawing it (DecryptedText again on every hover), so any later change would be overwritten. */
const st = await fetch('/api/auth/state').then((r) => r.json()).catch(() => ({}));
const setup = Boolean(st.setupRequired);

const title = document.getElementById('title');
const greet = document.getElementById('greet');
const userInput = form.querySelector('input[name=username]');
const pw = document.getElementById('password');
const confirmField = document.getElementById('confirm-field');
const confirmInput = document.getElementById('confirm');
const fromLaunch = new URLSearchParams(location.search).get('from') === 'launch';

if (setup) {
  // A brand-new install: this same form creates the account the owner signs in with from now on.
  document.title = 'Create your account · Delta';
  document.getElementById('story-title').textContent = 'Set up mission control.';
  document.getElementById('story-lede').textContent = 'Your squad is ready. Create your account and tell the broker what we\'re shipping first.';
  title.textContent = 'Create your account';
  document.getElementById('subtitle').textContent = 'First time here. Pick a username and password — you\'ll sign in with them next time. Everything stays on this computer.';
  greet.textContent = 'First run · broker online';
  document.getElementById('username-label').textContent = st.userFixed ? 'Username (set by DASHBOARD_USER)' : 'Choose a username';
  if (st.userFixed) { userInput.value = st.user || ''; userInput.readOnly = true; }
  pw.autocomplete = 'new-password';
  confirmField.hidden = false;
  confirmInput.disabled = false;
  confirmInput.required = true;
  label.textContent = 'Create account';
  document.getElementById('enter-hint').innerHTML = 'Press <kbd>↵</kbd> to create it';
} else {
  // Greeting by time of day; arriving from "Hold to launch" gets its own line.
  const h = new Date().getHours();
  const greeting = fromLaunch ? 'Launch sequence armed'
    : h < 5 ? 'Up late? Same.' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  title.textContent = fromLaunch ? 'Almost there.' : 'Welcome back.';
  greet.textContent = fromLaunch ? greeting : `${greeting} · broker online`;
  // Delta is a one-account local app and /api/auth/state already names that account, so fill it in and go to the password.
  if (st.user) userInput.value = st.user;
}
(st.userFixed || (!setup && userInput.value) ? pw : userInput).focus();

document.querySelectorAll('[data-split]').forEach((el) => SplitText(el, { delay: 22 }));
DecryptedText(title, { speed: 45 });
if (fromLaunch && !reduced) {
  const un = document.createElement('div');
  un.className = 'launched';
  document.body.append(un);
  un.addEventListener('animationend', () => un.remove());
}

/* ---------- show / hide password */
const peek = document.getElementById('peek');
peek.addEventListener('click', () => {
  const show = pw.type === 'password';
  pw.type = show ? 'text' : 'password';
  peek.setAttribute('aria-pressed', String(show));
  peek.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  pw.focus();
});

/* ---------- sign in */
const fail = (message) => {
  error.textContent = message;
  form.classList.remove('shake');
  void form.offsetWidth; // restart the animation
  form.classList.add('shake');
};

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  error.textContent = '';
  const data = Object.fromEntries(new FormData(form));
  data.username = (data.username || '').trim();
  if (!data.username || !data.password) {
    fail(setup ? 'Pick a username and a password.' : 'Username and password, both please.');
    (data.username ? pw : userInput).focus();
    return;
  }
  if (setup) {
    if (data.password.length < 8) { fail('Use at least 8 characters for the password.'); pw.focus(); return; }
    if (data.confirm !== data.password) { fail('The two passwords don\'t match.'); confirmInput.focus(); return; }
  }
  submit.disabled = true;
  submit.classList.add('busy');
  label.textContent = setup ? 'Creating…' : 'Checking…';
  try {
    const res = await fetch(setup ? '/api/setup' : '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (res.ok) {
      submit.classList.remove('busy');
      submit.classList.add('ok');
      label.textContent = 'You\'re in';
      // The Delta logo flies out of the corner and the dashboard opens through it (enter.js), then we go there.
      const go = () => { location.href = '/'; };
      if (reduced || !window.DeltaEnter) { go(); return; }
      // Warm the cache while the animation plays so the dashboard is ready when we arrive.
      ['/', '/assets/style.css', '/assets/app.js', '/assets/terminals.js', '/assets/workspace.js'].forEach((u) => fetch(u, { credentials: 'same-origin' }).catch(() => {}));
      window.DeltaEnter.play({ mark: document.querySelector('.signin-story .brand-mark'), layer: document.getElementById('login-layer'), onDone: go });
      return;
    }
    fail((await res.json().catch(() => ({}))).error || (setup ? 'Couldn\'t create the account' : 'Sign in failed'));
  } catch {
    fail('Can\'t reach the Delta server. Is it running?');
  }
  submit.disabled = false;
  submit.classList.remove('busy');
  label.textContent = setup ? 'Create account' : 'Enter Delta';
});
