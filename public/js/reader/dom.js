/** Element builder. Text only ever goes in as text. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'text') el.textContent = value;
    else if (name.startsWith('on')) el.addEventListener(name.slice(2), value);
    else el.setAttribute(name, value === true ? '' : value);
  }
  el.append(...children.filter(Boolean));
  return el;
}

const ICONS = {
  back: 'M14.5 5 7.5 12l7 7',
  close: 'M6 6l12 12M18 6 6 18',
  skipRight: 'M7 6l7 6-7 6zM17 6v12',
  skipLeft: 'M17 6l-7 6 7 6zM7 6v12',
  list: 'M4 7h16M4 12h16M4 17h10',
  sliders: 'M4 8h9M17 8h3M4 16h3M11 16h9M15 5.5v5M9 13.5v5',
};

const SVG = 'http://www.w3.org/2000/svg';

export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export function setIcon(button, name) {
  button.querySelector('svg').replaceWith(icon(name));
}

/** Only web addresses may become links; labels and URLs come from foreign pages. */
export const isWebUrl = (url) => /^https?:\/\//i.test(url ?? '');

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
