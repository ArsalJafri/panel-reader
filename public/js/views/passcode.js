import { h, svg, wakingText } from './dom.js';
import { signIn } from '../api.js';
import { passcodeMessage } from './messages.js';

/**
 * A comic page whose middle panel asks the owner for the passcode. `error` explains a failed
 * /#key= link, `canLeave` offers a visitor the way out.
 */
export function mountPasscode(root, { onOpen, error, canLeave }) {
  const message = h('p', { class: 'gate-message', role: 'alert', id: 'passcode-message' });
  const input = h('input', {
    id: 'passcode', class: 'field', type: 'password', name: 'passcode',
    autocomplete: 'current-password', required: true, 'aria-describedby': 'passcode-message',
  });
  const button = h('button', { class: 'button', type: 'submit' }, 'Open');

  const say = (text) => {
    message.textContent = text;
    message.classList.toggle('is-trouble', Boolean(text));
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!input.value) {
      input.focus();
      return;
    }
    button.disabled = true;
    say('');
    wakingText(message, () => button.disabled && message.isConnected);
    try {
      await signIn(input.value);
      onOpen();
    } catch (failure) {
      button.disabled = false;
      say(passcodeMessage(failure));
      input.select();
    }
  };

  root.append(h('main', { class: 'gate' },
    h('div', { class: 'gate-page' },
      tier(120, [['tone', '0,0 176,0 152,120 0,120'], ['solid', '184,0 320,0 320,120 160,120']]),
      h('form', { class: 'gate-panel', onsubmit: submit, novalidate: true },
        h('h1', null, 'Panel Reader'),
        h('label', { for: 'passcode' }, 'Passcode'),
        h('div', { class: 'field-row' }, input, button),
        message,
        canLeave && h('a', { class: 'quiet', href: '/' }, 'Read without signing in')),
      tier(84, [['open', '0,0 88,0 104,84 0,84'], ['tone', '96,0 218,0 206,84 112,84'], ['open', '226,0 320,0 320,84 214,84']]))));
  if (error) say(passcodeMessage(error));
  input.focus({ preventScroll: true });
}

const tier = (height, panels) => svg('svg', { class: 'gate-tier', viewBox: `0 0 320 ${height}`, 'aria-hidden': 'true' },
  ...panels.map(([fill, points]) => svg('polygon', { class: `gate-${fill}`, points })));
