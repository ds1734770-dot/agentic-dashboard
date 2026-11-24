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
document.querySelectorAll('[data-split]').forEach((el) => SplitText(el, { delay: 22 }));

// Greeting by time of day; arriving from "Hold to launch" gets its own line.
const h = new Date().getHours();
const greeting = new URLSearchParams(location.search).get('from') === 'launch'
  ? 'Launch sequence armed'
  : h < 5 ? 'Up late? Same.' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
const title = document.getElementById('title');
title.textContent = greeting === 'Launch sequence armed' ? 'Almost there.' : 'Welcome back.';
DecryptedText(title, { speed: 45 });
document.getElementById('greet').textContent = greeting === 'Launch sequence armed' ? greeting : `${greeting} · broker online`;
if (greeting === 'Launch sequence armed' && !reduced) {
  const un = document.createElement('div');
  un.className = 'launched';
  document.body.append(un);
  un.addEventListener('animationend', () => un.remove());
}

/* ---------- show / hide password */
const pw = document.getElementById('password');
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
  if (!data.username || !data.password) {
    fail('Username and password, both please.');
    form.querySelector(data.username ? '#password' : 'input[name=username]').focus();
    return;
  }
  submit.disabled = true;
  submit.classList.add('busy');
  label.textContent = 'Checking…';
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (res.ok) {
      submit.classList.remove('busy');
      submit.classList.add('ok');
      label.textContent = 'You\'re in';
      const r = submit.getBoundingClientRect();
      const welcome = document.getElementById('welcome');
      welcome.style.setProperty('--wx', `${r.left + r.width / 2}px`);
      welcome.style.setProperty('--wy', `${r.top + r.height / 2}px`);
      welcome.classList.add('go');
      setTimeout(() => { location.href = '/'; }, reduced ? 0 : 900);
      return;
    }
    fail((await res.json().catch(() => ({}))).error || 'Sign in failed');
  } catch {
    fail('Can\'t reach the Delta server. Is it running?');
  }
  submit.disabled = false;
  submit.classList.remove('busy');
  label.textContent = 'Enter Delta';
});
