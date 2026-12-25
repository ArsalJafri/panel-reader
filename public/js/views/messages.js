/** What the app says when something goes wrong. No DOM. */

const LINK = {
  'bad-link': ['That is not a web link.',
    'Copy the address from your browser and paste all of it here.'],
  'not-found': ['The site has no page at that address.',
    'Open the link in your browser to check it, then copy it again.'],
  blocked: ['The site refused to send the page.',
    'It turns away readers like this one. Try the same series on another site.'],
  unreachable: ['The site did not answer.',
    'It may be down for a moment. Wait a little, then try again.'],
  'no-images': ['No comic pages were found there.',
    'Paste the link to a chapter, or to the page that lists the chapters.'],
  'needs-javascript': ['That site builds its pages with scripts, which Panel Reader cannot run.',
    'Try the same series on another site.'],
  login: ['That page needs an account.',
    'Panel Reader cannot sign in to other sites. Try a page that opens without one.'],
  challenge: ['The site wants proof that you are human before it shows the page.',
    'Panel Reader does not get around that check. Try later, or another site.'],
};

const APP = {
  offline: ['Panel Reader cannot be reached.', 'Check your connection, then try again.'],
  'not-found': ['That is not in the library.', 'It may have been removed.'],
  'restore-failed': ['The server lost the library and it could not be put back yet.',
    'The copy on this device is safe. Try again in a moment.'],
  'server-error': ['Panel Reader ran into a problem.', 'Try again in a moment.'],
};

const PASSCODE = {
  'wrong-passcode': 'That passcode is not right.',
  'slow-down': 'Too many tries. Wait a minute, then try again.',
  offline: 'Panel Reader cannot be reached. Check your connection, then try again.',
};

const pair = ([what, todo]) => ({ what, todo });
const codeOf = (error) => error?.reason ?? error?.code;

/** For a link that could not be opened. */
export const linkMessage = (error) => pair(LINK[codeOf(error)] ?? APP[codeOf(error)] ?? APP['server-error']);
/** For the library's own requests. */
export const appMessage = (error) => pair(APP[codeOf(error)] ?? APP['server-error']);
export const passcodeMessage = (error) =>
  PASSCODE[codeOf(error)] ?? 'Panel Reader ran into a problem. Try again in a moment.';

export const STEPS = {
  fetching: 'Fetching the page',
  chapters: 'Finding the chapters',
  saving: 'Filing it in the library',
};

export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** The outcome of looking for new chapters. */
export function refreshMessage(before, after) {
  const found = after - before;
  return found > 0 ? `${count(found, 'new chapter')} found.` : 'No new chapters.';
}
