/** Building elements. Text only ever becomes text nodes, so foreign titles cannot carry markup. */
import { isWebUrl } from './routes.js';

export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  set(node, props);
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';
export function svg(tag, attributes, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function set(node, props) {
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'value' || name === 'checked') node[name] = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
}

/** A link out of the app; plain text when the address is not a web address. */
export function outLink(url, props, ...children) {
  if (!isWebUrl(url)) return h('span', props, ...children);
  return h('a', { ...props, href: url, target: '_blank', rel: 'noreferrer noopener' }, ...children);
}

export function mark() {
  return h('img', { class: 'mark', src: '/icons/mark.svg', alt: '', width: 24, height: 33 });
}

const icon = (path) => svg('svg', { class: 'icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, svg('path', { d: path }));
export const checkIcon = () => icon('M3 8.5 6.5 12 13 4.5');
export const outIcon = () => icon('M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5 7.5 8.5');
export const chevronIcon = () => icon('M4 6l4 4 4-4');
export const crossIcon = () => icon('M4 4l8 8M12 4l-8 8');

/** How far read, as a bar. The same fact is always given in words beside it. */
export function meter(fraction) {
  const node = h('div', { class: 'meter', 'aria-hidden': 'true' });
  setMeter(node, fraction);
  return node;
}
export const setMeter = (node, fraction) =>
  node.style.setProperty('--read', String(Math.round(fraction * 1000) / 1000));

/** A small set of either-or buttons. */
export function choice({ label, name, options, value, onchange, hideLabel }) {
  return h('fieldset', { class: 'choice' },
    h('legend', { class: hideLabel ? 'unseen' : null }, label),
    h('div', { class: 'choice-options' }, options.map(([key, text]) => h('label', null,
      h('input', { type: 'radio', name, value: key, checked: key === value, onchange: () => onchange(key) }),
      h('span', null, text)))));
}

/** What happened, what to do, and optionally a way to do it. */
export function trouble({ what, todo }, ...actions) {
  return h('div', { class: 'trouble', role: 'alert' },
    h('p', { class: 'trouble-what' }, what),
    todo && h('p', null, todo),
    actions.length > 0 && h('div', { class: 'actions' }, actions));
}

/** A free server that has slept needs about a minute, which is worth saying once it shows. */
export function waiting(text) {
  const node = h('p', { class: 'waiting', role: 'status' }, text);
  wakingText(node, () => node.isConnected);
  return node;
}

export function wakingText(node, stillWaiting) {
  setTimeout(() => {
    if (stillWaiting()) node.textContent = 'Waking the server. This can take a minute.';
  }, 3000);
}

/** Words in letters cut from different pages. Read aloud as plain words. */
export function cutout(text) {
  let i = 0;
  const letter = (char) => {
    const node = h('span', { class: `cutout-letter cutout-${[0, 2, 1, 0, 3, 2, 0, 4][i % 8]}` }, char);
    node.style.setProperty('--tilt', `${[-5, 3, -2, 6, -3, 2, -6, 4, 1][i % 9]}deg`);
    node.style.setProperty('--drop', `${[0, 0.06, -0.05, 0.03, -0.03][i % 5]}em`);
    node.style.setProperty('--i', String(i));
    i += 1;
    return node;
  };
  return [
    h('span', { class: 'unseen' }, text),
    h('span', { class: 'cutout', 'aria-hidden': 'true' },
      text.split(' ').map((word) => h('span', { class: 'cutout-word' }, [...word].map(letter)))),
  ];
}
