/*
  What a visit page (/for/<slug>/) reports about its own use, and nothing
  else: that it was opened, which of its links were followed, and how long it
  stayed in view. No IP, no user agent, no cookie: `session` is a random id
  per browser tab, so the events of one visit can be read together.
*/

/** The path the visit page posts its events to; nginx proxies /api/ to the API. */
export const VISIT_EVENT_PATH = '/api/visit';

/** `open` on load, `click` on one of the page's links, `leave` when it is hidden. */
export const VISIT_EVENT_KINDS = ['open', 'click', 'leave'] as const;
export type VisitEventKind = (typeof VISIT_EVENT_KINDS)[number];

/** Upper bounds the API enforces on an event's free fields. */
export const VISIT_EVENT_LIMITS = { session: 40, target: 200, seconds: 24 * 60 * 60 } as const;

/** The link a `click` followed: a path on the site, or `mailto` for the email link. */
export const MAILTO_TARGET = 'mailto';

export interface VisitEvent {
	slug: string;
	session: string;
	kind: VisitEventKind;
	/** For `click`: the link followed. */
	target?: string;
	/** For `leave`: whole seconds the page was in view, in total. */
	seconds?: number;
}
