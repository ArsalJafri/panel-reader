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
  webtoon: ['We cannot open WEBTOON links yet.',
    'WEBTOON shows its images on its own pages only. Read it there, or paste a link from another site.'],
  'slots-full': ['You can keep 3 series here.',
    'Remove one to make room, or wait until one runs out.'],
  'links-used': ['That was the third new link today.',
    'Three a day is the limit for one connection. Add another tomorrow.'],
  'tries-used': ['That was a lot of links for one day.',
    'Try again tomorrow.'],
  'no-pass': ['This link has run out.',
    'Paste it again to keep reading.'],
  'slow-down': ['That was a lot of links at once.',
    'Wait a few seconds, then try again.'],
  'busy-today': ['We cannot open new links right now.',
    'This free reader has fetched all it may for today. Try again tomorrow.'],
};

const APP = {
  offline: ['Panel Reader cannot be reached.', 'Check your connection, then try again.'],
  'not-found': ['That is not in the library.', 'It may have been removed.'],
  'restore-failed': ['The server lost the library and it could not be put back yet.',
    'The copy on this device is safe. Try again in a moment.'],
  'library-unreachable': ['Your saved library cannot be reached right now.',
    'Nothing is lost. Try again in a moment.'],
  'library-closed': ['This browser did not let Panel Reader open your library.',
    'Allow this site to store data, then try again.'],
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

/** At the bottom of the library: where it is kept, and what signing out does to it. */
export const KEPT = {
  browser: 'Your links and your place are kept in this browser only. A link stays for 7 days. Clearing the browser’s data or closing a private window deletes them sooner.',
  saved: 'Your library is saved in your private GitHub repository. It comes back after a restart, in a private window and on a new device. Signing out only deletes the copy on this device.',
  failing: 'Your latest changes could not be saved to your private GitHub repository. Panel Reader keeps trying. Until this message is gone, export the library before you sign out or close a private window.',
  none: 'Only this device keeps a copy of your library, to put it back when the server forgets it. Signing out or closing a private window deletes that copy. If you read on no other device, export the library first or it will be lost.',
};

/** After pasting what is there already. `added` is null when no chapters could be added now. */
export function existsMessage(added) {
  if (added === null) return 'That link already exists! It could not be updated right now.';
  return `That link already exists! ${added > 0 ? `${count(added, 'new chapter')} added.` : 'It has no new chapters.'}`;
}

/** The outcome of looking for new chapters. */
export function refreshMessage(before, after) {
  const found = after - before;
  return found > 0 ? `${count(found, 'new chapter')} found.` : 'No new chapters.';
}

const DAY = 24 * 60 * 60 * 1000;
/** How long a visitor's link still stays. */
export function daysLeft(until, now) {
  const days = Math.ceil((until - now) / DAY);
  return days > 1 ? `${days} days left` : 'Last day';
}
