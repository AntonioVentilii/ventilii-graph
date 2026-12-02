import { MAILTO_TARGET, VISIT_EVENT_PATH, type VisitEvent } from '#lib/types/visit-event.types.ts';

/*
  The visit page's own analytics, the same idea as sfrido's: one small POST
  per event, fire and forget, never shown to the reader and never in the way.
  A failed post is dropped silently.
*/

const mintSession = (): string =>
	`v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// One id per browser tab, so a reload stays the same visit.
const tabSession = (): string => {
	try {
		const stored = sessionStorage.getItem('visit-session');
		if (stored) {
			return stored;
		}
		const fresh = mintSession();
		sessionStorage.setItem('visit-session', fresh);
		return fresh;
	} catch {
		return mintSession();
	}
};

const post = (event: VisitEvent): void => {
	try {
		void fetch(VISIT_EVENT_PATH, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(event),
			// Lets the request outlive the page when a click navigates away.
			keepalive: true
		}).catch(() => undefined);
	} catch {
		/* analytics never break the page */
	}
};

// What a click on a link records: its path and query on this site, or
// `mailto` for the email link (the address is the page's own, not news).
const linkTarget = (anchor: HTMLAnchorElement): string | undefined => {
	if (anchor.protocol === 'mailto:') {
		return MAILTO_TARGET;
	}
	if (anchor.origin !== location.origin) {
		return undefined;
	}
	return `${anchor.pathname}${anchor.search}${anchor.hash}`;
};

/**
 * Starts tracking a visit page: posts `open` now, `click` for every link
 * followed inside `root`, and `leave` with the seconds in view so far each
 * time the tab is hidden or the page is left for another page of the site.
 * Returns the clean-up for `onMount`.
 */
export const trackVisit = ({ slug, root }: { slug: string; root: HTMLElement }): (() => void) => {
	const session = tabSession();
	post({ slug, session, kind: 'open' });

	let visibleMs = 0;
	let shownAt: number | undefined = document.visibilityState === 'visible' ? Date.now() : undefined;
	let sentSeconds: number | undefined;

	// The time in view stops counting and is sent, unless it was already sent.
	const leave = () => {
		if (shownAt !== undefined) {
			visibleMs += Date.now() - shownAt;
			shownAt = undefined;
		}
		const seconds = Math.round(visibleMs / 1000);
		if (seconds !== sentSeconds) {
			sentSeconds = seconds;
			post({ slug, session, kind: 'leave', seconds });
		}
	};

	const onClick = (event: MouseEvent) => {
		const anchor = (event.target as Element | null)?.closest('a');
		const target = anchor ? linkTarget(anchor) : undefined;
		if (target) {
			post({ slug, session, kind: 'click', target });
		}
	};

	const onVisibility = () => {
		if (document.visibilityState === 'hidden') {
			leave();
		} else {
			shownAt = Date.now();
		}
	};

	root.addEventListener('click', onClick);
	document.addEventListener('visibilitychange', onVisibility);
	return () => {
		root.removeEventListener('click', onClick);
		document.removeEventListener('visibilitychange', onVisibility);
		// A link to another page of the site unmounts the page without hiding the tab.
		leave();
	};
};
